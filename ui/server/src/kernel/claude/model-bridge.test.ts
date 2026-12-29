// ui/server/src/kernel/claude/model-bridge.test.ts
import { describe, expect, test } from 'bun:test'
import { normalizeClaudeAgentMarkdown } from '../projection/pack-mounts'
import { buildClaudeCodeEnv } from './env'
import {
  startAnthropicProtocolBridge,
  translateAnthropicToGemini,
  translateAnthropicToOpenAiChat,
} from './model-bridge'
import { extractClaudeSpawnEvidence } from './spawn-evidence'

describe('model-agnostic subagent inheritance & spawn verification', () => {
  test('normalizeClaudeAgentMarkdown strips hardcoded model: opus/sonnet/haiku from frontmatter', () => {
    const src = [
      '---',
      'name: narrative-writer',
      'tools: [Read, Write]',
      'model: opus',
      'maxTurns: 30',
      '---',
      '',
      '# Body mentions model: opus in prose',
    ].join('\n')
    const out = normalizeClaudeAgentMarkdown(src)
    expect(out).toContain('name: narrative-writer')
    expect(out).toContain('maxTurns: 30')
    expect(out).not.toMatch(/^model:/m)
    expect(out).toContain('# Body mentions model: opus in prose')
  })

  test('buildClaudeCodeEnv maps all Claude tier aliases to selected GPT/Gemini model and detects bridgeFormat', () => {
    const gptViaClaude = buildClaudeCodeEnv({
      provider: { id: 'cpa', api_format: 'claude_code', auth_type: 'bearer', default_base_url: 'https://cpa.example/v1' },
      model: { model_name: 'gpt-6-luna' },
      apiKey: 'sk-1',
    })
    expect(gptViaClaude.ok).toBe(true)
    if (!gptViaClaude.ok) return
    expect(gptViaClaude.bridgeFormat).toBeUndefined()
    expect(gptViaClaude.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gpt-6-luna')
    expect(gptViaClaude.env.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('gpt-6-luna')
    expect(gptViaClaude.env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gpt-6-luna')
    expect(gptViaClaude.env.CLAUDE_CODE_SUBAGENT_MODEL).toBe('gpt-6-luna')

    const geminiNative = buildClaudeCodeEnv({
      provider: { id: 'gem', api_format: 'gemini_native', auth_type: 'bearer', default_base_url: 'https://generativelanguage.googleapis.com/v1beta' },
      model: { model_name: 'gemini-2.5-pro' },
      apiKey: 'AIza-test',
    })
    expect(geminiNative.ok).toBe(true)
    if (!geminiNative.ok) return
    expect(geminiNative.bridgeFormat).toBe('gemini')
    expect(geminiNative.env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gemini-2.5-pro')

    const openaiCompat = buildClaudeCodeEnv({
      provider: { id: 'oai', api_format: 'openai_compatible', auth_type: 'bearer', default_base_url: 'https://goai.example/v1' },
      model: { model_name: 'gemini-3-pro' },
      apiKey: 'sk-2',
    })
    expect(openaiCompat.ok).toBe(true)
    if (!openaiCompat.ok) return
    expect(openaiCompat.bridgeFormat).toBe('openai_compatible')
  })

  test('extractClaudeSpawnEvidence excludes subagents that failed with API error', () => {
    const events = [
      { direction: 'recv', message: { type: 'system', subtype: 'init', session_id: 'sess-1' } },
      {
        direction: 'recv',
        message: {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'call_bad', name: 'Agent', input: { subagent_type: 'narrative-writer' } },
              { type: 'tool_use', id: 'call_ok', name: 'Agent', input: { subagent_type: 'consistency-checker' } },
            ],
          },
        },
      },
      {
        direction: 'recv',
        message: {
          type: 'system',
          subtype: 'task_notification',
          task_id: 't1',
          tool_use_id: 'call_bad',
          status: 'failed',
          summary: 'API Error: 400 unknown provider for model claude-opus-5-5',
        },
      },
      {
        direction: 'recv',
        message: {
          type: 'system',
          subtype: 'task_notification',
          task_id: 't2',
          tool_use_id: 'call_ok',
          status: 'completed',
          summary: 'Done',
        },
      },
    ]
    const ev = extractClaudeSpawnEvidence(events)
    expect(ev.subagent_threads.map(t => t.thread_id)).toEqual(['call_ok'])
    expect(ev.agent_hints).toEqual(['consistency-checker'])
  })
})

describe('universal Anthropic protocol bridge (OpenAI & Gemini)', () => {
  test('translates Anthropic messages + tools to OpenAI Chat and streams tool_use SSE back', async () => {
    let capturedPayload: any = null
    const bridge = startAnthropicProtocolBridge({
      upstreamFormat: 'openai_compatible',
      baseUrl: 'https://mock-openai.local/v1',
      apiKey: 'sk-mock',
      modelName: 'gpt-6-luna',
      fetchImpl: (async (_url, init) => {
        capturedPayload = JSON.parse(String(init?.body || '{}'))
        const sse = [
          'data: {"choices":[{"delta":{"reasoning_content":"先查细纲"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"delta":{"content":"准备写第 1 章。"},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"Read","arguments":"{\\"file_path\\":"}}]},"finish_reason":null}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"a.md\\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n',
          'data: [DONE]\n\n',
        ].join('')
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }) as typeof fetch,
    })

    try {
      // count_tokens works cleanly
      const countRes = await fetch(`${bridge.baseUrl}/v1/messages/count_tokens`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hello' }] }),
      })
      expect(countRes.status).toBe(200)
      const countJson: any = await countRes.json()
      expect(countJson.input_tokens).toBeGreaterThan(0)

      // streaming /v1/messages forces configured modelName and emits Anthropic SSE events
      const res = await fetch(`${bridge.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'claude-opus-5-5',
          stream: true,
          system: [{ type: 'text', text: 'You are narrative-writer' }],
          messages: [{ role: 'user', content: '写第一章' }],
          tools: [{ name: 'Read', description: 'Read file', input_schema: { type: 'object', properties: { file_path: { type: 'string' } } } }],
        }),
      })
      expect(res.status).toBe(200)
      const sseText = await res.text()
      expect(capturedPayload.model).toBe('gpt-6-luna')
      expect(capturedPayload.tools[0].function.name).toBe('Read')
      expect(sseText).toContain('event: message_start')
      expect(sseText).toContain('"type":"thinking_delta"')
      expect(sseText).toContain('"type":"text_delta"')
      expect(sseText).toContain('"type":"tool_use"')
      expect(sseText).toContain('"type":"input_json_delta"')
      expect(sseText).toContain('"stop_reason":"tool_use"')
      expect(sseText).toContain('event: message_stop')
    } finally {
      bridge.close()
    }
  })

  test('translates Anthropic messages + tools to native Gemini API and streams functionCall back', async () => {
    const geminiPayload = translateAnthropicToGemini({
      system: '你是长篇写手',
      messages: [
        { role: 'user', content: '读一下细纲' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { path: 'a.md' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: '细纲内容' }] },
      ],
      tools: [{ name: 'Read', description: 'Read file', input_schema: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object', additionalProperties: false, properties: { path: { type: 'string' } } } }],
    })
    expect(geminiPayload.systemInstruction.parts[0].text).toBe('你是长篇写手')
    expect(geminiPayload.tools[0].functionDeclarations[0].parameters.additionalProperties).toBeUndefined()
    expect(geminiPayload.contents[2].parts[0].functionResponse.name).toBe('Read')

    let capturedUrl = ''
    const bridge = startAnthropicProtocolBridge({
      upstreamFormat: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-mock',
      modelName: 'gemini-2.5-pro',
      fetchImpl: (async (url) => {
        capturedUrl = String(url)
        const sse = [
          'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"先看规则"},{"text":"开始写作"}]}}]}\n\n',
          'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"Write","args":{"path":"ch1.md"}}}]}}],"usageMetadata":{"promptTokenCount":88,"candidatesTokenCount":33}}\n\n',
        ].join('')
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      }) as typeof fetch,
    })

    try {
      const res = await fetch(`${bridge.baseUrl}/v1/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'gemini-2.5-pro',
          stream: true,
          messages: [{ role: 'user', content: '开写' }],
        }),
      })
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(capturedUrl).toContain('/models/gemini-2.5-pro:streamGenerateContent?alt=sse')
      expect(text).toContain('"type":"thinking_delta"')
      expect(text).toContain('"type":"text_delta"')
      expect(text).toContain('"name":"Write"')
      expect(text).toContain('"stop_reason":"tool_use"')
    } finally {
      bridge.close()
    }
  })

  test('translateAnthropicToOpenAiChat converts tool_result blocks into tool role messages before user text', () => {
    const out = translateAnthropicToOpenAiChat({
      messages: [
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_9', content: 'ok' }, { type: 'text', text: '继续' }] },
      ],
    }, 'gpt-6-luna')
    expect(out.messages[0]).toEqual({ role: 'tool', tool_call_id: 'call_9', content: 'ok' })
    expect(out.messages[1]).toEqual({ role: 'user', content: '继续' })
  })
})
