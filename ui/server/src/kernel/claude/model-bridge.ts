// ui/server/src/kernel/claude/model-bridge.ts
// Local ephemeral Anthropic Messages API (/v1/messages) <-> OpenAI Chat Completions / Gemini / Responses bridge.
// Allows Claude Code CLI (and all oh-story subagents) to run seamlessly on ANY model (GPT, Gemini, Grok, DeepSeek, etc.).
import type { ClaudeBridgeUpstreamFormat } from './env'

export type AnthropicBridgeConfig = {
  upstreamFormat: ClaudeBridgeUpstreamFormat
  baseUrl: string
  apiKey: string
  authType?: string
  modelName: string
  customHeaders?: Record<string, string>
  fetchImpl?: typeof fetch
}

export type RunningAnthropicBridge = {
  baseUrl: string
  port: number
  close(): void
}

function extractTextFromAnthropicContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    } else if (typeof block.content === 'string') {
      parts.push(block.content)
    }
  }
  return parts.join('\n')
}

function sanitizeJsonSchema(schema: any, forGemini = false): any {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} }
  }
  if (Array.isArray(schema)) {
    return schema.map(item => sanitizeJsonSchema(item, forGemini))
  }
  const out: Record<string, any> = {}
  const skipGemini = new Set([
    '$schema', '$id', '$ref', '$defs', 'definitions', 'additionalProperties',
    'default', 'const', 'examples', 'exclusiveMinimum', 'exclusiveMaximum',
    'patternProperties', 'propertyNames', 'minProperties', 'maxProperties',
    'format', 'title',
  ])
  for (const [k, v] of Object.entries(schema)) {
    if (forGemini && skipGemini.has(k)) continue
    if (!forGemini && k === '$schema') continue
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.find((t: any) => t !== 'null') || 'string'
      out.type = nonNull
      continue
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props: Record<string, any> = {}
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = sanitizeJsonSchema(pv, forGemini)
      }
      out.properties = props
      continue
    }
    if (k === 'items' && v && typeof v === 'object') {
      out.items = sanitizeJsonSchema(v, forGemini)
      continue
    }
    if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) {
      if (forGemini) {
        // Collapse simple nullable union to first non-null branch for Gemini compatibility
        const firstNonNull = v.find((branch: any) => branch && branch.type !== 'null')
        if (firstNonNull && typeof firstNonNull === 'object') {
          Object.assign(out, sanitizeJsonSchema(firstNonNull, true))
        }
      } else {
        out[k] = v.map(branch => sanitizeJsonSchema(branch, false))
      }
      continue
    }
    out[k] = v
  }
  if (forGemini && !out.type && out.properties) {
    out.type = 'object'
  }
  if (forGemini && out.type === 'object' && (!out.properties || Object.keys(out.properties).length === 0)) {
    // Gemini rejects OBJECT schemas with empty properties in functionDeclarations unless omitted or populated
    out.properties = { _placeholder: { type: 'string', description: 'Optional unused parameter' } }
  }
  return out
}

export function translateAnthropicToOpenAiChat(body: any, modelName: string): Record<string, any> {
  const messages: Array<Record<string, any>> = []
  const systemText = extractTextFromAnthropicContent(body?.system)
  if (systemText.trim()) {
    messages.push({ role: 'system', content: systemText })
  }

  for (const msg of Array.isArray(body?.messages) ? body.messages : []) {
    const role = msg?.role === 'assistant' ? 'assistant' : 'user'
    const content = msg?.content
    if (typeof content === 'string') {
      messages.push({ role, content })
      continue
    }
    if (!Array.isArray(content)) continue

    if (role === 'user') {
      const textParts: Array<Record<string, any>> = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'tool_result') {
          const text = extractTextFromAnthropicContent(block.content)
          messages.push({
            role: 'tool',
            tool_call_id: String(block.tool_use_id || ''),
            content: text || (block.is_error ? 'Tool returned an error.' : 'OK'),
          })
        } else if (block.type === 'text' && typeof block.text === 'string') {
          textParts.push({ type: 'text', text: block.text })
        } else if (block.type === 'image' && block.source?.type === 'base64') {
          const mime = block.source.media_type || 'image/png'
          textParts.push({
            type: 'image_url',
            image_url: { url: `data:${mime};base64,${block.source.data || ''}` },
          })
        }
      }
      if (textParts.length === 1 && textParts[0].type === 'text') {
        messages.push({ role: 'user', content: textParts[0].text })
      } else if (textParts.length > 0) {
        messages.push({ role: 'user', content: textParts })
      }
    } else {
      const textChunks: string[] = []
      const toolCalls: Array<Record<string, any>> = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string') {
          textChunks.push(block.text)
        } else if (block.type === 'tool_use') {
          toolCalls.push({
            id: String(block.id || `call_${toolCalls.length + 1}`),
            type: 'function',
            function: {
              name: String(block.name || ''),
              arguments: JSON.stringify(block.input ?? {}),
            },
          })
        }
      }
      const assistantMsg: Record<string, any> = {
        role: 'assistant',
        content: textChunks.length > 0 ? textChunks.join('\n') : (toolCalls.length > 0 ? null : ''),
      }
      if (toolCalls.length > 0) assistantMsg.tool_calls = toolCalls
      if (assistantMsg.content !== '' || toolCalls.length > 0) {
        messages.push(assistantMsg)
      }
    }
  }

  const tools: Array<Record<string, any>> = []
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!tool || typeof tool !== 'object' || !tool.name) continue
    tools.push({
      type: 'function',
      function: {
        name: String(tool.name),
        description: String(tool.description || ''),
        parameters: sanitizeJsonSchema(tool.input_schema, false),
      },
    })
  }

  const out: Record<string, any> = {
    model: modelName,
    messages,
    stream: Boolean(body?.stream),
  }
  if (typeof body?.max_tokens === 'number' && body.max_tokens > 0) {
    out.max_tokens = body.max_tokens
  }
  if (typeof body?.temperature === 'number') {
    out.temperature = body.temperature
  }
  if (Array.isArray(body?.stop_sequences) && body.stop_sequences.length > 0) {
    out.stop = body.stop_sequences
  }
  if (tools.length > 0) {
    out.tools = tools
    const tc = body?.tool_choice
    if (tc && typeof tc === 'object') {
      if (tc.type === 'auto') out.tool_choice = 'auto'
      else if (tc.type === 'any') out.tool_choice = 'required'
      else if (tc.type === 'none') out.tool_choice = 'none'
      else if (tc.type === 'tool' && tc.name) out.tool_choice = { type: 'function', function: { name: String(tc.name) } }
    }
  }
  if (out.stream) {
    out.stream_options = { include_usage: true }
  }
  return out
}

export function translateAnthropicToGemini(body: any): Record<string, any> {
  const systemText = extractTextFromAnthropicContent(body?.system)
  const toolIdToName = new Map<string, string>()
  const contents: Array<{ role: string; parts: Array<Record<string, any>> }> = []

  for (const msg of Array.isArray(body?.messages) ? body.messages : []) {
    const role = msg?.role === 'assistant' ? 'model' : 'user'
    const content = msg?.content
    const parts: Array<Record<string, any>> = []
    if (typeof content === 'string') {
      if (content) parts.push({ text: content })
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text) {
          parts.push({ text: block.text })
        } else if (block.type === 'image' && block.source?.type === 'base64') {
          parts.push({
            inlineData: {
              mimeType: block.source.media_type || 'image/png',
              data: block.source.data || '',
            },
          })
        } else if (block.type === 'tool_use') {
          const id = String(block.id || '')
          const name = String(block.name || '')
          if (id && name) toolIdToName.set(id, name)
          parts.push({
            functionCall: {
              name,
              args: block.input && typeof block.input === 'object' ? block.input : {},
            },
          })
        } else if (block.type === 'tool_result') {
          const id = String(block.tool_use_id || '')
          const name = toolIdToName.get(id) || 'tool'
          const resultText = extractTextFromAnthropicContent(block.content)
          parts.push({
            functionResponse: {
              name,
              response: block.is_error ? { error: resultText || 'error' } : { result: resultText || 'ok' },
            },
          })
        }
      }
    }
    if (parts.length > 0) {
      // Gemini requires alternating roles; merge consecutive same-role entries
      const prev = contents[contents.length - 1]
      if (prev && prev.role === role) prev.parts.push(...parts)
      else contents.push({ role, parts })
    }
  }

  const out: Record<string, any> = { contents }
  if (systemText.trim()) {
    out.systemInstruction = { parts: [{ text: systemText }] }
  }
  const generationConfig: Record<string, any> = {}
  if (typeof body?.max_tokens === 'number' && body.max_tokens > 0) {
    generationConfig.maxOutputTokens = body.max_tokens
  }
  if (typeof body?.temperature === 'number') {
    generationConfig.temperature = body.temperature
  }
  if (Array.isArray(body?.stop_sequences) && body.stop_sequences.length > 0) {
    generationConfig.stopSequences = body.stop_sequences
  }
  if (Object.keys(generationConfig).length > 0) {
    out.generationConfig = generationConfig
  }

  const decls: Array<Record<string, any>> = []
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!tool || typeof tool !== 'object' || !tool.name) continue
    decls.push({
      name: String(tool.name),
      description: String(tool.description || ''),
      parameters: sanitizeJsonSchema(tool.input_schema, true),
    })
  }
  if (decls.length > 0) {
    out.tools = [{ functionDeclarations: decls }]
  }
  return out
}

export function translateAnthropicToOpenAiResponses(body: any, modelName: string): Record<string, any> {
  const instructions = extractTextFromAnthropicContent(body?.system)
  const input: Array<Record<string, any>> = []

  for (const msg of Array.isArray(body?.messages) ? body.messages : []) {
    const role = msg?.role === 'assistant' ? 'assistant' : 'user'
    const content = msg?.content
    if (typeof content === 'string') {
      input.push({ type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: content }] })
      continue
    }
    if (!Array.isArray(content)) continue

    if (role === 'user') {
      const textParts: Array<Record<string, any>> = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'tool_result') {
          input.push({
            type: 'function_call_output',
            call_id: String(block.tool_use_id || ''),
            output: extractTextFromAnthropicContent(block.content) || 'OK',
          })
        } else if (block.type === 'text' && typeof block.text === 'string') {
          textParts.push({ type: 'input_text', text: block.text })
        }
      }
      if (textParts.length > 0) input.push({ type: 'message', role: 'user', content: textParts })
    } else {
      const textParts: Array<Record<string, any>> = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' && typeof block.text === 'string' && block.text) {
          textParts.push({ type: 'output_text', text: block.text })
        } else if (block.type === 'tool_use') {
          if (textParts.length > 0) {
            input.push({ type: 'message', role: 'assistant', content: textParts.splice(0) })
          }
          input.push({
            type: 'function_call',
            call_id: String(block.id || `call_${input.length + 1}`),
            name: String(block.name || ''),
            arguments: JSON.stringify(block.input ?? {}),
          })
        }
      }
      if (textParts.length > 0) input.push({ type: 'message', role: 'assistant', content: textParts })
    }
  }

  const tools: Array<Record<string, any>> = []
  for (const tool of Array.isArray(body?.tools) ? body.tools : []) {
    if (!tool || typeof tool !== 'object' || !tool.name) continue
    tools.push({
      type: 'function',
      name: String(tool.name),
      description: String(tool.description || ''),
      parameters: sanitizeJsonSchema(tool.input_schema, false),
    })
  }

  const out: Record<string, any> = {
    model: modelName,
    input,
    stream: Boolean(body?.stream),
  }
  if (instructions.trim()) out.instructions = instructions
  if (typeof body?.max_tokens === 'number' && body.max_tokens > 0) out.max_output_tokens = body.max_tokens
  if (tools.length > 0) out.tools = tools
  return out
}

function sseLine(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
}

function mapOpenAiFinishReason(reason: string | null | undefined, sawToolUse: boolean): string {
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool_use'
  if (reason === 'length') return 'max_tokens'
  if (sawToolUse) return 'tool_use'
  return 'end_turn'
}

function buildOpenAiChatUrl(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/chat/completions`
  return `${trimmed}/v1/chat/completions`
}

function buildOpenAiResponsesUrl(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '')
  if (/\/responses$/i.test(trimmed)) return trimmed
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/responses`
  return `${trimmed}/v1/responses`
}

function buildGeminiUrl(baseUrl: string, modelName: string, stream: boolean): string {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '') || 'https://generativelanguage.googleapis.com/v1beta'
  const base = /\/v\d+(?:beta|alpha)?$/i.test(raw) ? raw : `${raw}/v1beta`
  const encodedModel = encodeURIComponent(modelName.replace(/^models\//, ''))
  return stream
    ? `${base}/models/${encodedModel}:streamGenerateContent?alt=sse`
    : `${base}/models/${encodedModel}:generateContent`
}

function anthropicErrorResponse(status: number, message: string): Response {
  return new Response(
    JSON.stringify({ type: 'error', error: { type: 'api_error', message } }),
    { status, headers: { 'content-type': 'application/json' } },
  )
}

async function handleOpenAiChatRequest(body: any, config: AnthropicBridgeConfig): Promise<Response> {
  const fetchFn = config.fetchImpl || fetch
  const payload = translateAnthropicToOpenAiChat(body, config.modelName)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
    ...(config.customHeaders || {}),
  }

  const upstream = await fetchFn(buildOpenAiChatUrl(config.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => upstream.statusText)
    return anthropicErrorResponse(upstream.status, `Upstream openai_compatible error (${upstream.status}): ${errText.slice(0, 600)}`)
  }

  const msgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`
  if (!payload.stream) {
    const data: any = await upstream.json()
    const choice = data?.choices?.[0]
    const msg = choice?.message || {}
    const content: Array<Record<string, any>> = []
    if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) {
      content.push({ type: 'thinking', thinking: msg.reasoning_content })
    }
    if (typeof msg.content === 'string' && msg.content) {
      content.push({ type: 'text', text: msg.content })
    }
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
    for (const tc of toolCalls) {
      let parsedInput: any = {}
      try { parsedInput = JSON.parse(tc?.function?.arguments || '{}') } catch { parsedInput = {} }
      content.push({
        type: 'tool_use',
        id: String(tc?.id || `toolu_${crypto.randomUUID().slice(0, 12)}`),
        name: String(tc?.function?.name || ''),
        input: parsedInput,
      })
    }
    return Response.json({
      id: msgId,
      type: 'message',
      role: 'assistant',
      model: config.modelName,
      content,
      stop_reason: mapOpenAiFinishReason(choice?.finish_reason, toolCalls.length > 0),
      stop_sequence: null,
      usage: {
        input_tokens: Number(data?.usage?.prompt_tokens || 0),
        output_tokens: Number(data?.usage?.completion_tokens || 0),
      },
    })
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: string, data: unknown) => controller.enqueue(encoder.encode(sseLine(event, data)))
      let nextBlockIndex = 0
      let activeKind: 'none' | 'thinking' | 'text' = 'none'
      let activeIndex = -1
      let sawToolUse = false
      let finishReason: string | null = null
      let inputTokens = 0
      let outputTokens = 0
      const toolBlocks = new Map<number, { blockIndex: number; id: string; name: string }>()

      const closeActiveTextOrThinking = () => {
        if (activeKind !== 'none' && activeIndex >= 0) {
          emit('content_block_stop', { type: 'content_block_stop', index: activeIndex })
          activeKind = 'none'
          activeIndex = -1
        }
      }

      emit('message_start', {
        type: 'message_start',
        message: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          model: config.modelName,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      })

      const reader = upstream.body?.getReader()
      if (!reader) {
        emit('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } })
        emit('message_stop', { type: 'message_stop' })
        controller.close()
        return
      }

      const decoder = new TextDecoder()
      let buffer = ''
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf('\n')
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim()
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf('\n')
            if (!line.startsWith('data:')) continue
            const raw = line.slice(5).trim()
            if (!raw || raw === '[DONE]') continue
            let chunk: any
            try { chunk = JSON.parse(raw) } catch { continue }

            if (chunk?.usage) {
              inputTokens = Number(chunk.usage.prompt_tokens || inputTokens)
              outputTokens = Number(chunk.usage.completion_tokens || outputTokens)
            }
            const choice = chunk?.choices?.[0]
            if (!choice) continue
            if (choice.finish_reason) finishReason = choice.finish_reason
            const delta = choice.delta || {}

            const reasoning = typeof delta.reasoning_content === 'string'
              ? delta.reasoning_content
              : (typeof delta.reasoning === 'string' ? delta.reasoning : '')
            if (reasoning) {
              if (activeKind !== 'thinking') {
                closeActiveTextOrThinking()
                activeIndex = nextBlockIndex++
                activeKind = 'thinking'
                emit('content_block_start', {
                  type: 'content_block_start',
                  index: activeIndex,
                  content_block: { type: 'thinking', thinking: '' },
                })
              }
              emit('content_block_delta', {
                type: 'content_block_delta',
                index: activeIndex,
                delta: { type: 'thinking_delta', thinking: reasoning },
              })
            }

            if (typeof delta.content === 'string' && delta.content.length > 0) {
              if (activeKind !== 'text') {
                closeActiveTextOrThinking()
                activeIndex = nextBlockIndex++
                activeKind = 'text'
                emit('content_block_start', {
                  type: 'content_block_start',
                  index: activeIndex,
                  content_block: { type: 'text', text: '' },
                })
              }
              emit('content_block_delta', {
                type: 'content_block_delta',
                index: activeIndex,
                delta: { type: 'text_delta', text: delta.content },
              })
            }

            if (Array.isArray(delta.tool_calls)) {
              closeActiveTextOrThinking()
              for (const tc of delta.tool_calls) {
                const tcIdx = Number(tc?.index ?? 0)
                let state = toolBlocks.get(tcIdx)
                if (!state) {
                  sawToolUse = true
                  state = {
                    blockIndex: nextBlockIndex++,
                    id: String(tc?.id || `toolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`),
                    name: String(tc?.function?.name || ''),
                  }
                  toolBlocks.set(tcIdx, state)
                  emit('content_block_start', {
                    type: 'content_block_start',
                    index: state.blockIndex,
                    content_block: { type: 'tool_use', id: state.id, name: state.name, input: {} },
                  })
                }
                const partialArgs = tc?.function?.arguments
                if (typeof partialArgs === 'string' && partialArgs.length > 0) {
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: state.blockIndex,
                    delta: { type: 'input_json_delta', partial_json: partialArgs },
                  })
                }
              }
            }
          }
        }
      } finally {
        reader.releaseLock()
      }

      closeActiveTextOrThinking()
      for (const state of toolBlocks.values()) {
        emit('content_block_stop', { type: 'content_block_stop', index: state.blockIndex })
      }
      emit('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: mapOpenAiFinishReason(finishReason, sawToolUse), stop_sequence: null },
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      })
      emit('message_stop', { type: 'message_stop' })
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  })
}

async function handleGeminiRequest(body: any, config: AnthropicBridgeConfig): Promise<Response> {
  const fetchFn = config.fetchImpl || fetch
  const streamMode = Boolean(body?.stream)
  const payload = translateAnthropicToGemini(body)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-goog-api-key': config.apiKey,
    ...(config.customHeaders || {}),
  }
  if (String(config.authType || '').toLowerCase() === 'bearer') {
    headers.authorization = `Bearer ${config.apiKey}`
  }

  const upstream = await fetchFn(buildGeminiUrl(config.baseUrl, config.modelName, streamMode), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => upstream.statusText)
    return anthropicErrorResponse(upstream.status, `Upstream gemini error (${upstream.status}): ${errText.slice(0, 600)}`)
  }

  const msgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`
  if (!streamMode) {
    const data: any = await upstream.json()
    const parts = data?.candidates?.[0]?.content?.parts || []
    const content: Array<Record<string, any>> = []
    let sawToolUse = false
    for (const part of parts) {
      if (part?.thought && typeof part.text === 'string') {
        content.push({ type: 'thinking', thinking: part.text })
      } else if (typeof part?.text === 'string' && part.text) {
        content.push({ type: 'text', text: part.text })
      } else if (part?.functionCall) {
        sawToolUse = true
        content.push({
          type: 'tool_use',
          id: `toolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
          name: String(part.functionCall.name || ''),
          input: part.functionCall.args && typeof part.functionCall.args === 'object' ? part.functionCall.args : {},
        })
      }
    }
    return Response.json({
      id: msgId,
      type: 'message',
      role: 'assistant',
      model: config.modelName,
      content,
      stop_reason: sawToolUse ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: Number(data?.usageMetadata?.promptTokenCount || 0),
        output_tokens: Number(data?.usageMetadata?.candidatesTokenCount || 0),
      },
    })
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: string, data: unknown) => controller.enqueue(encoder.encode(sseLine(event, data)))
      let nextBlockIndex = 0
      let activeKind: 'none' | 'thinking' | 'text' = 'none'
      let activeIndex = -1
      let sawToolUse = false
      let inputTokens = 0
      let outputTokens = 0

      const closeActive = () => {
        if (activeKind !== 'none' && activeIndex >= 0) {
          emit('content_block_stop', { type: 'content_block_stop', index: activeIndex })
          activeKind = 'none'
          activeIndex = -1
        }
      }

      emit('message_start', {
        type: 'message_start',
        message: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          model: config.modelName,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      })

      const reader = upstream.body?.getReader()
      if (reader) {
        const decoder = new TextDecoder()
        let buffer = ''
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let nl = buffer.indexOf('\n')
            while (nl !== -1) {
              const line = buffer.slice(0, nl).trim()
              buffer = buffer.slice(nl + 1)
              nl = buffer.indexOf('\n')
              if (!line.startsWith('data:')) continue
              const raw = line.slice(5).trim()
              if (!raw) continue
              let chunk: any
              try { chunk = JSON.parse(raw) } catch { continue }
              if (chunk?.usageMetadata) {
                inputTokens = Number(chunk.usageMetadata.promptTokenCount || inputTokens)
                outputTokens = Number(chunk.usageMetadata.candidatesTokenCount || outputTokens)
              }
              const parts = chunk?.candidates?.[0]?.content?.parts || []
              for (const part of parts) {
                if (part?.thought && typeof part.text === 'string' && part.text) {
                  if (activeKind !== 'thinking') {
                    closeActive()
                    activeIndex = nextBlockIndex++
                    activeKind = 'thinking'
                    emit('content_block_start', {
                      type: 'content_block_start',
                      index: activeIndex,
                      content_block: { type: 'thinking', thinking: '' },
                    })
                  }
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: activeIndex,
                    delta: { type: 'thinking_delta', thinking: part.text },
                  })
                } else if (typeof part?.text === 'string' && part.text) {
                  if (activeKind !== 'text') {
                    closeActive()
                    activeIndex = nextBlockIndex++
                    activeKind = 'text'
                    emit('content_block_start', {
                      type: 'content_block_start',
                      index: activeIndex,
                      content_block: { type: 'text', text: '' },
                    })
                  }
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: activeIndex,
                    delta: { type: 'text_delta', text: part.text },
                  })
                } else if (part?.functionCall) {
                  closeActive()
                  sawToolUse = true
                  const idx = nextBlockIndex++
                  const id = `toolu_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
                  emit('content_block_start', {
                    type: 'content_block_start',
                    index: idx,
                    content_block: { type: 'tool_use', id, name: String(part.functionCall.name || ''), input: {} },
                  })
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: idx,
                    delta: { type: 'input_json_delta', partial_json: JSON.stringify(part.functionCall.args ?? {}) },
                  })
                  emit('content_block_stop', { type: 'content_block_stop', index: idx })
                }
              }
            }
          }
        } finally {
          reader.releaseLock()
        }
      }

      closeActive()
      emit('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: sawToolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      })
      emit('message_stop', { type: 'message_stop' })
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  })
}

async function handleOpenAiResponsesRequest(body: any, config: AnthropicBridgeConfig): Promise<Response> {
  const fetchFn = config.fetchImpl || fetch
  const payload = translateAnthropicToOpenAiResponses(body, config.modelName)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${config.apiKey}`,
    ...(config.customHeaders || {}),
  }

  const upstream = await fetchFn(buildOpenAiResponsesUrl(config.baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  })
  if (!upstream.ok) {
    const errText = await upstream.text().catch(() => upstream.statusText)
    return anthropicErrorResponse(upstream.status, `Upstream codex_responses error (${upstream.status}): ${errText.slice(0, 600)}`)
  }

  const msgId = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`
  if (!payload.stream) {
    const data: any = await upstream.json()
    const content: Array<Record<string, any>> = []
    let sawToolUse = false
    for (const item of Array.isArray(data?.output) ? data.output : []) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (typeof c?.text === 'string' && c.text) content.push({ type: 'text', text: c.text })
        }
      } else if (item?.type === 'function_call') {
        sawToolUse = true
        let parsed: any = {}
        try { parsed = JSON.parse(item.arguments || '{}') } catch { parsed = {} }
        content.push({
          type: 'tool_use',
          id: String(item.call_id || item.id || `toolu_${crypto.randomUUID().slice(0, 12)}`),
          name: String(item.name || ''),
          input: parsed,
        })
      }
    }
    return Response.json({
      id: msgId,
      type: 'message',
      role: 'assistant',
      model: config.modelName,
      content,
      stop_reason: sawToolUse ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: {
        input_tokens: Number(data?.usage?.input_tokens || 0),
        output_tokens: Number(data?.usage?.output_tokens || 0),
      },
    })
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (event: string, data: unknown) => controller.enqueue(encoder.encode(sseLine(event, data)))
      let nextBlockIndex = 0
      let textIndex = -1
      let sawToolUse = false
      let inputTokens = 0
      let outputTokens = 0
      const fnBlocks = new Map<string, number>()

      const closeText = () => {
        if (textIndex >= 0) {
          emit('content_block_stop', { type: 'content_block_stop', index: textIndex })
          textIndex = -1
        }
      }

      emit('message_start', {
        type: 'message_start',
        message: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          model: config.modelName,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      })

      const reader = upstream.body?.getReader()
      if (reader) {
        const decoder = new TextDecoder()
        let buffer = ''
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let nl = buffer.indexOf('\n')
            while (nl !== -1) {
              const line = buffer.slice(0, nl).trim()
              buffer = buffer.slice(nl + 1)
              nl = buffer.indexOf('\n')
              if (!line.startsWith('data:')) continue
              const raw = line.slice(5).trim()
              if (!raw || raw === '[DONE]') continue
              let ev: any
              try { ev = JSON.parse(raw) } catch { continue }

              if (ev?.type === 'response.output_text.delta' && typeof ev.delta === 'string') {
                if (textIndex < 0) {
                  textIndex = nextBlockIndex++
                  emit('content_block_start', {
                    type: 'content_block_start',
                    index: textIndex,
                    content_block: { type: 'text', text: '' },
                  })
                }
                emit('content_block_delta', {
                  type: 'content_block_delta',
                  index: textIndex,
                  delta: { type: 'text_delta', text: ev.delta },
                })
              } else if (ev?.type === 'response.output_item.added' && ev.item?.type === 'function_call') {
                closeText()
                sawToolUse = true
                const idx = nextBlockIndex++
                const key = String(ev.item.id || ev.item.call_id || idx)
                fnBlocks.set(key, idx)
                emit('content_block_start', {
                  type: 'content_block_start',
                  index: idx,
                  content_block: {
                    type: 'tool_use',
                    id: String(ev.item.call_id || ev.item.id || `toolu_${idx}`),
                    name: String(ev.item.name || ''),
                    input: {},
                  },
                })
              } else if (ev?.type === 'response.function_call_arguments.delta' && typeof ev.delta === 'string') {
                const key = String(ev.item_id || ev.call_id || '')
                const idx = fnBlocks.get(key)
                if (idx !== undefined) {
                  emit('content_block_delta', {
                    type: 'content_block_delta',
                    index: idx,
                    delta: { type: 'input_json_delta', partial_json: ev.delta },
                  })
                }
              } else if (ev?.type === 'response.completed' && ev.response?.usage) {
                inputTokens = Number(ev.response.usage.input_tokens || inputTokens)
                outputTokens = Number(ev.response.usage.output_tokens || outputTokens)
              }
            }
          }
        } finally {
          reader.releaseLock()
        }
      }

      closeText()
      for (const idx of fnBlocks.values()) {
        emit('content_block_stop', { type: 'content_block_stop', index: idx })
      }
      emit('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: sawToolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { input_tokens: inputTokens, output_tokens: outputTokens },
      })
      emit('message_stop', { type: 'message_stop' })
      controller.close()
    },
  })

  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
  })
}

export function startAnthropicProtocolBridge(config: AnthropicBridgeConfig): RunningAnthropicBridge {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (req.method === 'POST' && /\/v1\/messages\/count_tokens$/i.test(url.pathname)) {
        const body = await req.json().catch(() => ({}))
        const approx = Math.max(1, Math.ceil(JSON.stringify(body).length / 4))
        return Response.json({ input_tokens: approx })
      }
      if (req.method === 'POST' && /\/v1\/messages$/i.test(url.pathname)) {
        const body = await req.json().catch(() => null)
        if (!body) return anthropicErrorResponse(400, 'Invalid JSON body')
        try {
          if (config.upstreamFormat === 'openai_compatible') {
            return await handleOpenAiChatRequest(body, config)
          }
          if (config.upstreamFormat === 'gemini') {
            return await handleGeminiRequest(body, config)
          }
          if (config.upstreamFormat === 'codex_responses') {
            return await handleOpenAiResponsesRequest(body, config)
          }
          return anthropicErrorResponse(400, `Unsupported upstream bridge format: ${config.upstreamFormat}`)
        } catch (error: any) {
          return anthropicErrorResponse(502, `Bridge request failed: ${String(error?.message || error)}`)
        }
      }
      return anthropicErrorResponse(404, `Bridge route not found: ${req.method} ${url.pathname}`)
    },
  })

  const port = Number(server.port)
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    close() {
      try { server.stop(true) } catch { /* ignore */ }
    },
  }
}
