// ui/server/src/kernel/claude/spawn-evidence.ts
import { extractSpawnEvidence as extractCodexSpawnEvidence, type SpawnEvidence } from '../codex/spawn-evidence'

const SUBAGENT_TOOL_NAMES = new Set(['Agent', 'Task', 'agent', 'task'])

export function extractClaudeSpawnEvidence(events: Array<{ direction: string; message: any }>): SpawnEvidence {
  const candidates: SpawnEvidence['subagent_threads'] = []
  const seen = new Set<string>()
  const failedToolUseIds = new Set<string>()
  const failedTaskIds = new Set<string>()
  const taskToToolUse = new Map<string, string>()

  const pushThread = (threadId: string, parentThreadId: string, agent: string) => {
    if (!threadId || !parentThreadId || seen.has(threadId)) return
    seen.add(threadId)
    candidates.push({ thread_id: threadId, parent_thread_id: parentThreadId, agent })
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
        const threadId = String(block.id || '').trim() || `claude-sub-${candidates.length + 1}`
        pushThread(threadId, parentId, agent)
      }
    }

    // 2. Forwarded subagent events carrying parent_tool_use_id (--forward-subagent-text)
    const parentToolUseId = String(msg.parent_tool_use_id || '').trim()
    if (parentToolUseId) {
      const hint = String(msg.agent_name || msg.subagent_type || '').trim()
      if (!seen.has(parentToolUseId)) {
        pushThread(parentToolUseId, parentId, hint || 'subagent')
      }
    }

    // 3. Detect failed subagent launches (sync tool_result error or async task_notification/task_updated failed)
    if (msg.type === 'user' && Array.isArray(msg.message?.content)) {
      for (const block of msg.message.content) {
        if (!block || block.type !== 'tool_result') continue
        const tid = String(block.tool_use_id || '').trim()
        if (!tid) continue
        if (block.is_error === true) {
          failedToolUseIds.add(tid)
        }
        const rawText = typeof block.content === 'string'
          ? block.content
          : Array.isArray(block.content)
            ? block.content.map((c: any) => String(c?.text || '')).join('\n')
            : ''
        const agentIdMatch = rawText.match(/agentId:\s*([A-Za-z0-9_-]+)/)
        if (agentIdMatch) {
          taskToToolUse.set(agentIdMatch[1], tid)
        }
      }
    }

    if (msg.type === 'system' && msg.subtype === 'task_notification') {
      const tid = String(msg.tool_use_id || '').trim()
      const taskId = String(msg.task_id || '').trim()
      if (tid && taskId) taskToToolUse.set(taskId, tid)
      if (msg.status === 'failed' || msg.status === 'error') {
        if (tid) failedToolUseIds.add(tid)
        if (taskId) failedTaskIds.add(taskId)
      }
    }

    if (msg.type === 'system' && msg.subtype === 'task_updated') {
      const taskId = String(msg.task_id || '').trim()
      if (taskId && (msg.patch?.status === 'failed' || msg.patch?.status === 'error' || msg.patch?.error)) {
        failedTaskIds.add(taskId)
      }
    }
  }

  for (const taskId of failedTaskIds) {
    const tid = taskToToolUse.get(taskId)
    if (tid) failedToolUseIds.add(tid)
  }

  const subagentThreads = candidates.filter(item => !failedToolUseIds.has(item.thread_id))
  const agentHints: string[] = []
  for (const item of subagentThreads) {
    if (item.agent && !agentHints.includes(item.agent)) agentHints.push(item.agent)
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
