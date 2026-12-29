// ui/server/src/routes/novel-quick-polish-route.ts
// 轻编辑直调通道：划词局部润色/微调，不经过旧 11 万行 novel-writing-service 规则链。
import type { Express } from 'express'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readKeys } from '../key-store'
import { ConfiguredProviderAdapter } from '../llm/adapter'
import { readModels } from '../model-store'
import { getNovelChapter } from '../novel'
import { readProviders } from '../provider-store'
import { buildClaudeCodeEnv } from '../kernel/claude/env'
import { runClaudePrintSession } from '../kernel/claude/session'
import { loadKernelRuntime, resolveExecutableCommand } from '../kernel/runtime'

const MAX_SELECTED_CHARS = 6000
const MAX_CONTEXT_CHARS = 1200

export type QuickPolishInput = {
  selected_text: string
  before_context?: string
  after_context?: string
  instruction: string
  model_id: number
}

export function buildQuickPolishPrompts(input: {
  chapterTitle?: string
  selectedText: string
  beforeContext?: string
  afterContext?: string
  instruction: string
}): { system: string; user: string } {
  const system = [
    '你是资深长篇网文精修编辑。',
    '只改写【待修改片段】，严格承接前后文的语气、人称、时态与事实，不要新增未交代设定，不要解释修改理由。',
    '直接输出修改后的纯正文片段，不要加 Markdown 标题、代码块或引号包裹。',
  ].join('\n')

  const before = String(input.beforeContext || '').slice(-MAX_CONTEXT_CHARS).trim()
  const after = String(input.afterContext || '').slice(0, MAX_CONTEXT_CHARS).trim()
  const sections: string[] = []
  if (input.chapterTitle) sections.push(`章节：《${input.chapterTitle}》`)
  if (before) sections.push(`【前文承接（只读勿重复输出）】\n${before}`)
  sections.push(`【待修改片段】\n${input.selectedText.trim()}`)
  if (after) sections.push(`【后文衔接（只读勿重复输出）】\n${after}`)
  sections.push(`【作者修改要求】\n${input.instruction.trim()}`)
  sections.push('请直接输出替换【待修改片段】的新正文：')

  return { system, user: sections.join('\n\n') }
}

export function cleanQuickPolishOutput(raw: string): string {
  let text = String(raw || '').trim()
  const fenced = text.match(/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/)
  if (fenced) text = fenced[1].trim()
  return text
}

export async function runQuickPolish(
  workspace: string,
  chapterId: number,
  body: QuickPolishInput,
  opts: {
    executeAdapter?: (input: { provider: any; apiKey: any; model: any; system: string; user: string }) => Promise<string>
    executeClaudeCli?: (input: { prompt: string; model?: string; env: Record<string, string>; unsetEnvKeys: string[] }) => Promise<string>
  } = {},
): Promise<
  | { ok: true; polished_text: string; model_name: string; duration_ms: number }
  | { ok: false; status: 400 | 404 | 500; code: string; message: string }
> {
  const started = Date.now()
  const selectedText = String(body?.selected_text || '').trim()
  const instruction = String(body?.instruction || '').trim()
  const modelId = Number(body?.model_id || 0)
  if (!selectedText) return { ok: false, status: 400, code: 'SELECTED_TEXT_REQUIRED', message: '请先选中要微调的正文片段' }
  if (selectedText.length > MAX_SELECTED_CHARS) {
    return { ok: false, status: 400, code: 'SELECTED_TEXT_TOO_LONG', message: `单次划词微调不超过 ${MAX_SELECTED_CHARS} 字，大改请使用内核回炉或按建议改稿` }
  }
  if (!instruction) return { ok: false, status: 400, code: 'INSTRUCTION_REQUIRED', message: '请填写修改要求' }
  if (!modelId) return { ok: false, status: 400, code: 'MODEL_REQUIRED', message: '请选择用于微调的模型' }

  const chapter = chapterId > 0 ? await getNovelChapter(workspace, chapterId) : null
  const models = await readModels(workspace)
  const model = models.find(item => Number(item.id) === modelId)
  if (!model) return { ok: false, status: 404, code: 'MODEL_NOT_FOUND', message: `模型 ${modelId} 不存在` }
  const providers = await readProviders(workspace)
  const provider = providers.find(item => String(item.id) === String(model.provider))
  if (!provider) return { ok: false, status: 404, code: 'PROVIDER_NOT_FOUND', message: `厂商 ${model.provider} 不存在` }

  const prompts = buildQuickPolishPrompts({
    chapterTitle: chapter ? String(chapter.title || '') : undefined,
    selectedText,
    beforeContext: body.before_context,
    afterContext: body.after_context,
    instruction,
  })

  const keys = await readKeys(workspace)
  const apiKey = keys.find(item => Number(item.id) === Number(model.api_key_id))
  const authType = String(provider.auth_type || '').trim().toLowerCase()
  const isClaudeCliLogin = (provider.api_format === 'claude_code' || provider.api_format === 'anthropic')
    && (authType === 'cli_login' || authType === 'none')

  try {
    let rawOutput = ''
    if (isClaudeCliLogin) {
      const envPlan = buildClaudeCodeEnv({
        provider: provider as any,
        model: { model_name: String(model.model_name || '') },
      })
      if (!envPlan.ok) return { ok: false, status: 400, code: envPlan.error_code, message: envPlan.message }
      const combinedPrompt = `${prompts.system}\n\n${prompts.user}`
      if (opts.executeClaudeCli) {
        rawOutput = await opts.executeClaudeCli({
          prompt: combinedPrompt,
          model: envPlan.modelName || undefined,
          env: envPlan.env,
          unsetEnvKeys: envPlan.unsetEnvKeys,
        })
      } else {
        const runtime = loadKernelRuntime(workspace)
        const dir = mkdtempSync(join(tmpdir(), 'quick-polish-'))
        try {
          const cliArgs = [
            '-p',
            '--output-format', 'stream-json',
            '--verbose',
            '--tools', '',
            '--no-session-persistence',
            '--strict-mcp-config',
            ...(envPlan.modelName ? ['--model', envPlan.modelName] : []),
          ]
          const res = await runClaudePrintSession({
            binary: runtime.claude_binary,
            projectDir: dir,
            prompt: combinedPrompt,
            argv: resolveExecutableCommand(runtime.claude_binary, cliArgs),
            env: envPlan.env,
            unsetEnvKeys: envPlan.unsetEnvKeys,
            idleTimeoutMs: 60_000,
            hardTimeoutMs: 120_000,
          })
          rawOutput = res.lastAgentMessage
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
    } else {
      if (!apiKey?.key) {
        return { ok: false, status: 400, code: 'API_KEY_MISSING', message: `模型 ${model.display_name || model.model_name} 缺少可用 API Key` }
      }
      if (opts.executeAdapter) {
        rawOutput = await opts.executeAdapter({ provider, apiKey, model, system: prompts.system, user: prompts.user })
      } else {
        const adapter = new ConfiguredProviderAdapter(provider as any, apiKey as any, model as any)
        const response = await adapter.execute({
          model: model.model_name,
          temperature: 0.7,
          max_tokens: Math.min(4096, Math.max(1024, selectedText.length * 2)),
          messages: [
            { role: 'system', content: prompts.system },
            { role: 'user', content: prompts.user },
          ],
        })
        rawOutput = String(response?.content || '')
      }
    }

    const polished = cleanQuickPolishOutput(rawOutput)
    if (!polished) {
      return { ok: false, status: 500, code: 'POLISH_EMPTY_OUTPUT', message: '模型未返回有效微调正文' }
    }
    return {
      ok: true,
      polished_text: polished,
      model_name: String(model.display_name || model.model_name),
      duration_ms: Date.now() - started,
    }
  } catch (error: any) {
    return {
      ok: false,
      status: 500,
      code: 'POLISH_FAILED',
      message: String(error?.message || error),
    }
  }
}

export function registerNovelQuickPolishRoutes(app: Express, deps: { getWorkspace: () => string }) {
  app.post('/api/novel/chapters/:chapterId/quick-polish', async (req, res) => {
    const chapterId = Number(req.params?.chapterId || 0)
    const result = await runQuickPolish(deps.getWorkspace(), chapterId, req.body || {})
    if (!result.ok) {
      return res.status(result.status).json({ ok: false, code: result.code, error: result.message })
    }
    res.json(result)
  })
}
