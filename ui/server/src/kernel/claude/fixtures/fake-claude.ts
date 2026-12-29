// ui/server/src/kernel/claude/fixtures/fake-claude.ts
// 模拟 `claude -p --output-format stream-json --verbose --forward-subagent-text`
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

function emit(obj: Record<string, any>) {
  process.stdout.write(JSON.stringify(obj) + '\n')
}

async function readAllStdin(): Promise<string> {
  const chunks: Uint8Array[] = []
  for await (const chunk of Bun.stdin.stream()) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function main() {
  const prompt = await readAllStdin()
  const sessionId = process.env.FAKE_CLAUDE_SESSION_ID || 'claude-sess-1'

  if (process.env.FAKE_CLAUDE_HANG === '1') {
    emit({ type: 'system', subtype: 'init', session_id: sessionId })
    setInterval(() => {}, 1000)
    await new Promise(() => {})
  }

  emit({ type: 'system', subtype: 'init', session_id: sessionId, cwd: process.cwd() })

  if (process.env.FAKE_CLAUDE_PROMPT_ECHO_FILE) {
    const target = join(process.cwd(), process.env.FAKE_CLAUDE_PROMPT_ECHO_FILE)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, prompt)
  }

  if (process.env.FAKE_CLAUDE_SPAWN === '1') {
    emit({
      type: 'assistant',
      session_id: sessionId,
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_agent_1',
            name: 'Agent',
            input: { subagent_type: 'story-architect', prompt: 'review structure' },
          },
          {
            type: 'tool_use',
            id: 'toolu_agent_2',
            name: 'Agent',
            input: { subagent_type: 'consistency-checker', prompt: 'check facts' },
          },
        ],
      },
    })
    emit({
      type: 'assistant',
      session_id: sessionId,
      parent_tool_use_id: 'toolu_agent_1',
      message: { role: 'assistant', content: [{ type: 'text', text: 'structure ok' }] },
    })
  }

  const filesRaw = process.env.FAKE_CLAUDE_WRITE_FILES
  if (filesRaw) {
    const entries = JSON.parse(filesRaw) as Array<{ path: string; content: string }>
    for (const entry of entries) {
      const target = join(process.cwd(), entry.path)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, entry.content)
    }
  } else if (process.env.FAKE_CLAUDE_WRITE_FILE) {
    const target = join(process.cwd(), process.env.FAKE_CLAUDE_WRITE_FILE)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, process.env.FAKE_CLAUDE_WRITE_CONTENT || '')
  }

  if (process.env.FAKE_CLAUDE_ERROR) {
    emit({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      session_id: sessionId,
      uuid: 'claude-turn-err',
      result: process.env.FAKE_CLAUDE_ERROR,
    })
    process.exit(1)
  }

  const finalText = process.env.FAKE_CLAUDE_RESULT || '完成'
  emit({
    type: 'assistant',
    session_id: sessionId,
    message: { role: 'assistant', content: [{ type: 'text', text: finalText }] },
  })
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: sessionId,
    uuid: 'claude-turn-1',
    result: finalText,
  })
}

main()
