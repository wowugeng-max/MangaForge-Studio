// ui/server/src/kernel/claude/spawn-evidence.ts
import { extractSpawnEvidence as extractCodexSpawnEvidence, type SpawnEvidence } from '../codex/spawn-evidence'

const SUBAGENT_TOOL_NAMES = new Set(['Agent', 'Task', 'agent', 'task'])

export function extractClaudeSpawnEvidence(events: Array<{ direction: string; message: any }>): SpawnEvidence {
  const subagentThreads: SpawnEvidence['subagent_threads'] = []
  const seen = new Set<string>()
  const agentHints: string[] = []

  const pushHint = (name: unknown) => {
    const hint = String(name || '').trim()
    if (hint && !agentHints.includes(hint)) agentHints.push(hint)
  }

  const pushThread = (threadId: string, parentThreadId: string, agent: string) => {
    if (!threadId || !parentThreadId || seen.has(threadId)) return
    seen.add(threadId)
    subagentThreads.push({ thread_id: threadId, parent_thread_id: parentThreadId, agent })
    pushHint(agent)
  }

  let rootSessionId = ''
  for (const event of events || []) {
    if (event?.direction !== 'recv') continue
    const msg = event?.message
    if (!msg || typeof msg !== 'object') continue

    if (typeof msg.session_id === 'string' && msg.session_id && !rootSessionId) {
      rootSessionId = msg.session_id
    }

    const parentId = rootSessionId || 'claude-main'

    // 1. Tool use blocks on assistant messages (Agent / Task subagent launches)
    if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
      for (const block of msg.message.content) {
        if (!block || block.type !== 'tool_use') continue
        const toolName = String(block.name || '')
        if (!SUBAGENT_TOOL_NAMES.has(toolName)) continue
        const input = block.input && typeof block.input === 'object' ? block.input : {}
        const agent = String(
          input.subagent_type
          ?? input.agent_type
          ?? input.name
          ?? input.agent
          ?? input.description
          ?? 'subagent',
        ).trim()
        const threadId = String(block.id || '').trim() || `claude-sub-${subagentThreads.length + 1}`
        pushThread(threadId, parentId, agent)
      }
    }

    // 2. Forwarded subagent events carrying parent_tool_use_id (--forward-subagent-text)
    const parentToolUseId = String(msg.parent_tool_use_id || '').trim()
    if (parentToolUseId) {
      const hint = String(msg.agent_name || msg.subagent_type || '').trim()
      if (!seen.has(parentToolUseId)) {
        pushThread(parentToolUseId, parentId, hint || 'subagent')
      } else if (hint) {
        pushHint(hint)
      }
    }
  }

  return { subagent_threads: subagentThreads, agent_hints: agentHints }
}

export function extractAnySpawnEvidence(events: Array<{ direction: string; message: any }>): SpawnEvidence {
  const codex = extractCodexSpawnEvidence(events)
  const claude = extractClaudeSpawnEvidence(events)
  const seen = new Set<string>()
  const subagentThreads: SpawnEvidence['subagent_threads'] = []
  const agentHints: string[] = []
  for (const item of [...codex.subagent_threads, ...claude.subagent_threads]) {
    if (seen.has(item.thread_id)) continue
    seen.add(item.thread_id)
    subagentThreads.push(item)
  }
  for (const hint of [...codex.agent_hints, ...claude.agent_hints]) {
    if (hint && !agentHints.includes(hint)) agentHints.push(hint)
  }
  return { subagent_threads: subagentThreads, agent_hints: agentHints }
}
