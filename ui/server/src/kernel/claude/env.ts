// ui/server/src/kernel/claude/env.ts
export type ClaudeCodeEnvInput = {
  provider: {
    id: string
    api_format: string
    auth_type?: string
    default_base_url?: string
    custom_headers?: Record<string, string>
  }
  model: {
    model_name: string
    reasoning_effort?: string
  }
  apiKey?: string
}

export type ClaudeBridgeUpstreamFormat = 'openai_compatible' | 'gemini' | 'codex_responses'

export type ClaudeCodeEnvResult =
  | {
      ok: true
      env: Record<string, string>
      unsetEnvKeys: string[]
      modelName: string
      effort?: string
      useCliLogin: boolean
      bridgeFormat?: ClaudeBridgeUpstreamFormat
    }
  | {
      ok: false
      error_code: 'PROVIDER_TRANSLATE_FAILED'
      message: string
    }

const VALID_CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const CLAUDE_MODEL_ALIASES = new Set(['opus', 'sonnet', 'haiku', 'default'])
const BRIDGED_FORMATS = new Set<ClaudeBridgeUpstreamFormat>(['openai_compatible', 'gemini', 'codex_responses'])

export function normalizeAnthropicBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  return trimmed
    .replace(/\/v1\/messages$/i, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '')
}

export function normalizeClaudeEffort(raw?: string): string | undefined {
  const value = String(raw || '').trim().toLowerCase()
  if (!value) return undefined
  if (VALID_CLAUDE_EFFORTS.has(value)) return value
  return undefined
}

export function buildClaudeCodeEnv(input: ClaudeCodeEnvInput): ClaudeCodeEnvResult {
  const format = String(input.provider?.api_format || '').trim().toLowerCase()
  const normalizedFormat = format === 'gemini_native' ? 'gemini' : format
  const isDirectAnthropic = normalizedFormat === 'claude_code' || normalizedFormat === 'anthropic'
  const bridgeFormat = BRIDGED_FORMATS.has(normalizedFormat as ClaudeBridgeUpstreamFormat)
    ? (normalizedFormat as ClaudeBridgeUpstreamFormat)
    : undefined
  if (!isDirectAnthropic && !bridgeFormat) {
    return {
      ok: false,
      error_code: 'PROVIDER_TRANSLATE_FAILED',
      message: `provider ${input.provider?.id || ''} api_format=${input.provider?.api_format || ''} is not supported by claude-code driver`,
    }
  }

  const authType = String(input.provider?.auth_type || '').trim().toLowerCase()
  const useCliLogin = isDirectAnthropic && (authType === 'cli_login' || authType === 'none')
  const apiKey = String(input.apiKey || '').trim()
  if (!useCliLogin && !apiKey) {
    return {
      ok: false,
      error_code: 'PROVIDER_TRANSLATE_FAILED',
      message: `provider ${input.provider.id} requires an api key unless auth_type is cli_login`,
    }
  }

  const modelName = String(input.model?.model_name || '').trim()
  const env: Record<string, string> = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  }
  const unsetEnvKeys: string[] = []

  // Map Claude tier aliases to the user's selected model so subagents (narrative-writer,
  // story-architect, consistency-checker, etc.) never fail with 400 unknown Claude alias
  // when running GPT, Gemini, Grok, DeepSeek, or custom proxy models.
  if (modelName && !CLAUDE_MODEL_ALIASES.has(modelName.toLowerCase())) {
    env.ANTHROPIC_DEFAULT_OPUS_MODEL = modelName
    env.ANTHROPIC_DEFAULT_SONNET_MODEL = modelName
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = modelName
    env.CLAUDE_CODE_SUBAGENT_MODEL = modelName
  }

  if (bridgeFormat) {
    // Local protocol bridge will supply ANTHROPIC_BASE_URL and accept a local token.
    env.ANTHROPIC_API_KEY = 'mangaforge-local-bridge'
    unsetEnvKeys.push('ANTHROPIC_AUTH_TOKEN')
  } else if (!useCliLogin) {
    if (authType === 'x-api-key' || authType === 'api_key' || authType === 'apikey') {
      env.ANTHROPIC_API_KEY = apiKey
      unsetEnvKeys.push('ANTHROPIC_AUTH_TOKEN')
    } else if (authType === 'bearer' || authType === 'auth_token') {
      env.ANTHROPIC_AUTH_TOKEN = apiKey
      unsetEnvKeys.push('ANTHROPIC_API_KEY')
    } else {
      env.ANTHROPIC_API_KEY = apiKey
      unsetEnvKeys.push('ANTHROPIC_AUTH_TOKEN')
    }

    const baseUrl = normalizeAnthropicBaseUrl(String(input.provider.default_base_url || ''))
    if (baseUrl) env.ANTHROPIC_BASE_URL = baseUrl

    const headers = Object.entries(input.provider.custom_headers || {})
      .filter(([key, val]) => key.trim() && String(val ?? '').trim())
    if (headers.length > 0) {
      env.ANTHROPIC_CUSTOM_HEADERS = headers
        .map(([key, val]) => `${key.trim()}: ${String(val).trim()}`)
        .join('\n')
    }
  }

  return {
    ok: true,
    env,
    unsetEnvKeys,
    modelName,
    effort: normalizeClaudeEffort(input.model?.reasoning_effort),
    useCliLogin,
    bridgeFormat,
  }
}
