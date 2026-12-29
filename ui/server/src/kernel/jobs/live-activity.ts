// ui/server/src/kernel/jobs/live-activity.ts
// 将 events.jsonl（同时兼容 Claude Code stream-json 与 Codex JSON-RPC）
// 实时解析为人类可读的活动轨迹、当前动作、已触碰文件与 token 消耗。

export type KernelActivityStepKind = 'agent' | 'read' | 'write' | 'bash' | 'search' | 'think' | 'message' | 'status'

export type KernelActivityStep = {
  ts: string
  kind: KernelActivityStepKind
  label: string
  detail?: string
}

export type KernelLiveActivity = {
  driver: 'claude-code' | 'codex' | ''
  model_name: string
  current_step: string
  active_agent: string
  tool_calls: number
  touched_files: string[]
  steps: KernelActivityStep[]
  usage: {
    input_tokens: number
    output_tokens: number
    thinking_tokens: number
    cost_usd: number | null
  }
}

const AGENT_LABELS: Record<string, string> = {
  'narrative-writer': '执笔写手 (narrative-writer)',
  'consistency-checker': '一致性检查员 (consistency-checker)',
  'story-architect': '结构架构师 (story-architect)',
  'character-designer': '角色设计师 (character-designer)',
  'chapter-extractor': '章节提取员 (chapter-extractor)',
  'story-explorer': '项目检索员 (story-explorer)',
  'story-researcher': '设定考据员 (story-researcher)',
}

function formatAgentLabel(agent: string): string {
  const clean = String(agent || '').trim()
  return AGENT_LABELS[clean] || clean
}

function shortPath(raw: unknown): string {
  const s = String(raw || '').trim().replaceAll('\\', '/')
  if (!s) return ''
  // Strip temp project prefix if absolute
  const marker = '/project/'
  const idx = s.lastIndexOf(marker)
  return idx >= 0 ? s.slice(idx + marker.length) : s
}

function shortCmd(raw: unknown): string {
  const s = String(raw || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  if (s.includes('build_writer_prompt')) return '组装执笔提示词 build_writer_prompt'
  if (s.includes('check-outline-contract')) return '校验大纲/细纲合同 check-outline-contract'
  if (s.includes('tracking_commit')) {
    if (/\binit\b/.test(s)) return '初始化追踪账本 tracking_commit init'
    if (/\bdraft\b/.test(s)) return '生成追踪草稿 tracking_commit draft'
    return '执行追踪事务脚本 tracking_commit'
  }
  if (s.includes('storyctl')) {
    if (/\bcommit\b/.test(s)) return '提交章节与追踪 storyctl commit'
    if (/\bcheck\b/.test(s)) return '运行章节检查 storyctl check'
    if (/\bwordcount\b/.test(s)) return '核对章节字数 storyctl wordcount'
    return '执行章节校验/提交脚本 storyctl'
  }
  if (s.includes('check-ai-patterns')) return '运行去AI味规则扫描'
  if (s.includes('check-degeneration')) return '运行文本退化检查'
  if (s.includes('normalize-punctuation')) return '运行标点规范化'
  if (s.includes('outline_view')) return '读取卷纲切片 outline_view'
  return s.slice(0, 72)
}

export function extractKernelLiveActivity(
  events: Array<{ ts?: string; direction?: string; message?: any }>,
  opts: { maxSteps?: number } = {},
): KernelLiveActivity {
  const maxSteps = opts.maxSteps ?? 12
  let driver: KernelLiveActivity['driver'] = ''
  let modelName = ''
  let activeAgent = ''
  let currentStep = ''
  let toolCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  let thinkingTokens = 0
  let costUsd: number | null = null
  const touchedSet = new Set<string>()
  const steps: KernelActivityStep[] = []

  const pushStep = (ts: string, kind: KernelActivityStepKind, label: string, detail?: string) => {
    const last = steps[steps.length - 1]
    // Deduplicate consecutive identical steps
    if (last && last.kind === kind && last.label === label && last.detail === detail) return
    steps.push({ ts, kind, label, ...(detail ? { detail } : {}) })
    currentStep = detail ? `${label}：${detail}` : label
  }

  for (const event of events || []) {
    const ts = String(event?.ts || '')
    const msg = event?.message
    if (!msg || typeof msg !== 'object') continue

    if (event.direction === 'send' && msg.driver === 'claude-code') {
      driver = 'claude-code'
      pushStep(ts, 'status', '启动 Claude Code 内核')
      continue
    }

    if (event.direction !== 'recv') continue

    // ── Claude Code stream-json ──
    if (msg.type === 'system' && msg.subtype === 'init') {
      driver = 'claude-code'
      if (typeof msg.model === 'string' && msg.model) modelName = msg.model
      if (toolCalls === 0) {
        pushStep(ts, 'status', '已加载项目与 Skill', modelName || undefined)
      }
      continue
    }

    if (msg.type === 'system' && msg.subtype === 'thinking_tokens') {
      const delta = Number(msg.estimated_tokens_delta || 0)
      if (delta > 0) thinkingTokens += delta
      if (!currentStep) currentStep = '模型深度思考中…'
      continue
    }

    if (msg.type === 'assistant' && msg.message) {
      if (typeof msg.message.model === 'string' && msg.message.model) modelName = msg.message.model
      const u = msg.message.usage
      if (u && typeof u === 'object') {
        if (Number(u.input_tokens || 0) > inputTokens) inputTokens = Number(u.input_tokens)
        if (Number(u.output_tokens || 0) > 0) outputTokens += Number(u.output_tokens)
      }
      const blocks = Array.isArray(msg.message.content) ? msg.message.content : []
      for (const block of blocks) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'thinking') {
          const preview = String(block.thinking || '').replace(/\s+/g, ' ').trim().slice(0, 60)
          if (preview) pushStep(ts, 'think', '推演思考', preview)
          continue
        }
        if (block.type === 'tool_use') {
          toolCalls += 1
          const name = String(block.name || '')
          const input = block.input && typeof block.input === 'object' ? block.input : {}
          if (name === 'Agent' || name === 'Task') {
            const agent = String(input.subagent_type || input.agent_type || input.name || input.description || 'subagent').trim()
            activeAgent = agent
            pushStep(ts, 'agent', `调用子代理 ${formatAgentLabel(agent)}`, String(input.description || '').slice(0, 50) || undefined)
          } else if (name === 'Write' || name === 'Edit' || name === 'NotebookEdit') {
            const fp = shortPath(input.file_path || input.path)
            if (fp) touchedSet.add(fp)
            pushStep(ts, 'write', name === 'Write' ? '写入文件' : '编辑文件', fp || undefined)
          } else if (name === 'Read') {
            const fp = shortPath(input.file_path || input.path)
            pushStep(ts, 'read', '读取文件', fp || undefined)
          } else if (name === 'Grep' || name === 'Glob') {
            const pattern = String(input.pattern || input.path || '').slice(0, 48)
            pushStep(ts, 'search', name === 'Grep' ? '检索文本' : '扫描目录', pattern || undefined)
          } else if (name === 'Bash') {
            pushStep(ts, 'bash', shortCmd(input.command))
          } else if (name === 'Skill') {
            pushStep(ts, 'status', '激活技能', String(input.skill || input.name || ''))
          } else if (name) {
            pushStep(ts, 'status', `执行工具 ${name}`)
          }
        }
      }
      continue
    }

    if (msg.type === 'result') {
      const u = msg.usage
      if (u && typeof u === 'object') {
        inputTokens = Math.max(inputTokens, Number(u.input_tokens || 0))
        outputTokens = Math.max(outputTokens, Number(u.output_tokens || 0))
      }
      if (typeof msg.total_cost_usd === 'number' && Number.isFinite(msg.total_cost_usd)) {
        costUsd = msg.total_cost_usd
      }
      pushStep(ts, 'message', msg.is_error ? '执行异常结束' : '模型本轮输出完成')
      continue
    }

    // ── Codex JSON-RPC notifications ──
    const method = String(msg.method || '')
    const params = msg.params || {}
    if (method === 'thread/started') {
      driver = driver || 'codex'
      const agent = String(params.agent ?? params.agentType ?? '').trim()
      if (agent) {
        activeAgent = agent
        pushStep(ts, 'agent', `调用子代理 ${formatAgentLabel(agent)}`)
      } else {
        pushStep(ts, 'status', '启动 Codex 会话')
      }
      continue
    }
    if (method.startsWith('item/')) {
      driver = driver || 'codex'
      const item = params.item || {}
      if (item.type === 'collabAgentToolCall' && item.tool === 'spawnAgent') {
        toolCalls += 1
        const agent = String(item.agent || item.agentType || 'subagent').trim()
        activeAgent = agent
        pushStep(ts, 'agent', `调用子代理 ${formatAgentLabel(agent)}`)
      } else if (item.type === 'commandExecution' || item.type === 'execCommand') {
        toolCalls += 1
        pushStep(ts, 'bash', shortCmd(item.command || item.cmd))
      } else if (item.type === 'fileChange' || item.type === 'writeFile') {
        toolCalls += 1
        const fp = shortPath(item.path || item.file_path)
        if (fp) touchedSet.add(fp)
        pushStep(ts, 'write', '写入文件', fp || undefined)
      }
    }
  }

  return {
    driver,
    model_name: modelName,
    current_step: currentStep || (activeAgent ? `正在运行 ${formatAgentLabel(activeAgent)}` : '正在准备上下文…'),
    active_agent: activeAgent,
    tool_calls: toolCalls,
    touched_files: [...touchedSet],
    steps: steps.slice(-maxSteps),
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      thinking_tokens: thinkingTokens,
      cost_usd: costUsd,
    },
  }
}
