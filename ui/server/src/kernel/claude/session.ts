// ui/server/src/kernel/claude/session.ts
import type { RpcEventSink } from '../codex/rpc'
import { DEFAULT_HARD_TIMEOUT_MS, DEFAULT_IDLE_TIMEOUT_MS } from '../codex/turn-timeouts'
import { resolveExecutableCommand } from '../runtime'

export type ClaudeSessionHandle = {
  close(): void
}

export type ClaudePrintRunInput = {
  binary: string
  projectDir: string
  prompt: string
  model?: string
  effort?: string
  sandbox?: string
  env?: Record<string, string>
  unsetEnvKeys?: string[]
  extraEnv?: Record<string, string>
  argv?: string[]
  idleTimeoutMs?: number
  hardTimeoutMs?: number
  sink?: RpcEventSink
  onHandle?: (handle: ClaudeSessionHandle) => void
}

export type ClaudePrintRunResult = {
  sessionId: string
  turnId: string
  lastAgentMessage: string
  resultEvent: any
}

export function formatClaudeSkillPrompt(mention: string, prompt: string): string {
  const cleanMention = String(mention || '').trim()
  if (!cleanMention) return prompt
  const slashMention = cleanMention.startsWith('$')
    ? `/${cleanMention.slice(1)}`
    : cleanMention.startsWith('/')
      ? cleanMention
      : `/${cleanMention}`
  return `${slashMention}\n${prompt}`
}

export function mapClaudePermissionMode(sandbox?: string): { permissionMode: string; extraArgs: string[] } {
  const value = String(sandbox || 'workspace-write').trim()
  if (value === 'read-only' || value === 'readOnly') {
    return {
      permissionMode: 'dontAsk',
      extraArgs: ['--disallowedTools', 'Edit', '--disallowedTools', 'Write', '--disallowedTools', 'NotebookEdit'],
    }
  }
  return {
    permissionMode: 'bypassPermissions',
    extraArgs: [],
  }
}

export function buildClaudeCliArgs(input: {
  model?: string
  effort?: string
  sandbox?: string
}): string[] {
  const { permissionMode, extraArgs } = mapClaudePermissionMode(input.sandbox)
  const args: string[] = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--permission-mode', permissionMode,
    '--setting-sources', 'project',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--forward-subagent-text',
    ...extraArgs,
  ]
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  return args
}

export function buildClaudeSpawnEnv(
  env: Record<string, string> = {},
  unsetEnvKeys: string[] = [],
  extraEnv: Record<string, string> = {},
): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') merged[k] = v
  }
  // Remove Claude Code nesting guard so child CLI can run cleanly from any parent agent shell.
  delete merged.CLAUDECODE
  for (const key of unsetEnvKeys) {
    delete merged[key]
  }
  return {
    ...merged,
    ...env,
    ...extraEnv,
  }
}

function extractTextFromAssistantMessage(msg: any): string {
  const content = msg?.message?.content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

export async function runClaudePrintSession(input: ClaudePrintRunInput): Promise<ClaudePrintRunResult> {
  const sink: RpcEventSink = input.sink || (() => {})
  const argv = input.argv ?? resolveExecutableCommand(
    input.binary || 'claude',
    buildClaudeCliArgs({
      model: input.model,
      effort: input.effort,
      sandbox: input.sandbox,
    }),
  )
  const spawnEnv = buildClaudeSpawnEnv(input.env, input.unsetEnvKeys, input.extraEnv)

  sink('send', {
    driver: 'claude-code',
    argv: argv.slice(0, 12),
    cwd: input.projectDir,
    prompt_chars: input.prompt.length,
  })

  let proc: ReturnType<typeof Bun.spawn>
  try {
    proc = Bun.spawn(argv, {
      cwd: input.projectDir,
      env: spawnEnv,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    })
  } catch (error: any) {
    throw Object.assign(new Error(`failed to spawn claude: ${String(error?.message || error)}`), { code: 'ENGINE_FAILED' })
  }

  let closed = false
  const handle: ClaudeSessionHandle = {
    close() {
      if (closed) return
      closed = true
      try { proc.kill() } catch { /* already exited */ }
    },
  }
  input.onHandle?.(handle)

  const idleTimeoutMs = input.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const hardTimeoutMs = input.hardTimeoutMs ?? DEFAULT_HARD_TIMEOUT_MS
  const hardDeadline = Date.now() + hardTimeoutMs
  let lastActivity = Date.now()
  let sessionId = ''
  let turnId = ''
  let lastAssistantText = ''
  let resultEvent: any = null
  let stderrText = ''

  try {
    if (proc.stdin && typeof proc.stdin !== 'number') {
      proc.stdin.write(input.prompt)
      proc.stdin.end()
    }
  } catch (error: any) {
    handle.close()
    throw Object.assign(new Error(`failed to write prompt to claude stdin: ${String(error?.message || error)}`), { code: 'ENGINE_FAILED' })
  }

  const readStdout = (async () => {
    if (!proc.stdout || typeof proc.stdout === 'number') return
    const decoder = new TextDecoder()
    let buffer = ''
    const consumeLines = () => {
      let idx
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        lastActivity = Date.now()
        let parsed: Record<string, any>
        try {
          parsed = JSON.parse(line)
        } catch {
          sink('meta', { raw: line })
          continue
        }
        sink('recv', parsed)
        if (typeof parsed.session_id === 'string' && parsed.session_id) {
          sessionId = parsed.session_id
        }
        if (parsed.type === 'assistant' && !parsed.parent_tool_use_id) {
          const text = extractTextFromAssistantMessage(parsed)
          if (text) lastAssistantText = text
        }
        if (parsed.type === 'result') {
          resultEvent = parsed
          if (typeof parsed.uuid === 'string' && parsed.uuid) turnId = parsed.uuid
        }
      }
    }
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true })
      consumeLines()
    }
    buffer += decoder.decode()
    consumeLines()
  })()

  const readStderr = (async () => {
    if (!proc.stderr || typeof proc.stderr === 'number') return
    const decoder = new TextDecoder()
    for await (const chunk of proc.stderr) {
      const text = decoder.decode(chunk, { stream: true })
      if (stderrText.length < 4096) stderrText += text.slice(0, 4096 - stderrText.length)
      if (text.trim()) {
        lastActivity = Date.now()
        sink('meta', { stderr: text.trim().slice(0, 1000) })
      }
    }
  })()

  let timedOut = false
  let exited = false
  let exitCode = 0
  const finished = Promise.all([proc.exited.then(code => { exitCode = code }), readStdout, readStderr]).then(() => {
    exited = true
  })

  while (!exited) {
    const idleRemaining = lastActivity + idleTimeoutMs - Date.now()
    const hardRemaining = hardDeadline - Date.now()
    const budget = Math.min(idleRemaining, hardRemaining)
    if (budget <= 0) {
      timedOut = true
      handle.close()
      break
    }
    await Promise.race([finished, new Promise(resolve => setTimeout(resolve, Math.min(budget, 500)))])
  }

  await finished.catch(() => {})

  if (timedOut) {
    throw Object.assign(new Error('claude turn timeout'), { code: 'ENGINE_FAILED' })
  }

  if (closed) {
    throw Object.assign(new Error('claude session cancelled'), { code: 'CANCELLED' })
  }

  if (resultEvent?.is_error) {
    const reason = String(resultEvent.result || resultEvent.error || stderrText || 'claude reported error').trim()
    throw Object.assign(new Error(reason), { code: 'ENGINE_FAILED' })
  }

  if (exitCode !== 0 && !resultEvent) {
    const reason = (stderrText || `claude exited with code ${exitCode}`).trim()
    throw Object.assign(new Error(reason), { code: 'ENGINE_FAILED' })
  }

  const finalMessage = typeof resultEvent?.result === 'string' && resultEvent.result.trim()
    ? resultEvent.result
    : lastAssistantText

  return {
    sessionId: sessionId || 'claude-session',
    turnId: turnId || 'claude-turn-1',
    lastAgentMessage: finalMessage,
    resultEvent,
  }
}
