// ui/server/src/kernel/claude/run-candidate.ts
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readKeys } from '../../key-store'
import { readModels } from '../../model-store'
import { readProviders } from '../../provider-store'
import { createKernelEventsRecorder, readKernelEvents, writeKernelLastMessage } from '../codex/events'
import type { RunKernelCandidateInput, RunKernelCandidateResult } from '../codex/run-candidate'
import { turnTimeoutsForContract } from '../codex/turn-timeouts'
import { kernelJobDir } from '../paths'
import { deployKernelPackMounts } from '../projection/pack-mounts'
import { projectKernelSubject } from '../projection/project'
import { harvestKernelArtifacts, writeKernelSnapshot } from '../projection/snapshot'
import { loadKernelRuntime } from '../runtime'
import { renderKernelTemplate } from '../template'
import { buildClaudeCodeEnv } from './env'
import { startAnthropicProtocolBridge, type RunningAnthropicBridge } from './model-bridge'
import { formatClaudeSkillPrompt, runClaudePrintSession } from './session'
import { extractClaudeSpawnEvidence } from './spawn-evidence'

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export async function runClaudeKernelCandidate(input: RunKernelCandidateInput): Promise<RunKernelCandidateResult> {
  const { workspace, projectId, chapterId, contract, modelId } = input
  const jobId = input.jobId || `cand-${Date.now()}`
  const jobDir = kernelJobDir(workspace, jobId)
  const projectDir = join(jobDir, 'project')
  const artifactsDir = join(jobDir, 'artifacts')
  mkdirSync(projectDir, { recursive: true })

  // 1. 投影
  input.onPhase?.('projecting')
  let vars
  try {
    ;({ vars } = await projectKernelSubject({
      workspace, projectId, chapterId, contract, projectDir,
      subjectType: input.subjectType, briefJson: input.briefJson, verbParams: input.verbParams,
    }))
  } catch (error: any) {
    return { ok: false, error_code: String(error?.code || 'ENGINE_FAILED'), message: String(error?.message || error), jobDir }
  }

  // 2. Pack 挂载（.claude/skills + .claude/agents/*.md + .story-deployed）+ reviewer 前提门
  const mounts = deployKernelPackMounts({
    workspace,
    projectDir,
    skillName: contract.skill_name,
    mounts: contract.projection.mounts,
    targetCli: 'claude-code',
  })
  const missingReviewers = (input as any).__testForceMissingReviewers || mounts.missingReviewers
  if (contract.gates.includes('require_reviewer_agents') && missingReviewers.length > 0) {
    return { ok: false, error_code: 'REVIEWERS_MISSING', message: `缺少 reviewer：${missingReviewers.join(', ')}`, jobDir }
  }
  if (contract.invoke.mention) {
    const skillMd = join(projectDir, '.claude', 'skills', contract.skill_name, 'SKILL.md')
    if (!mounts.skillPath || !existsSync(skillMd)) {
      return { ok: false, error_code: 'SKILL_NOT_FOUND', message: `未发现 Claude skill：${contract.skill_name}`, jobDir }
    }
  }

  // 3. 快照
  const manifest = writeKernelSnapshot(projectDir, join(jobDir, 'snapshot'))

  // 4. 模型 / 供应商 / 认证环境翻译
  const models = await readModels(workspace)
  const model = models.find(item => Number(item.id) === Number(modelId))
  if (!model) return { ok: false, error_code: 'CONTRACT_INVALID', message: `model ${modelId} not found`, jobDir }
  const providers = await readProviders(workspace)
  const provider = providers.find(item => String(item.id) === String((model as any).provider))
  if (!provider) return { ok: false, error_code: 'PROVIDER_TRANSLATE_FAILED', message: `provider ${(model as any).provider} not found`, jobDir }

  const keys = await readKeys(workspace)
  const key = keys.find(item => Number(item.id) === Number((model as any).api_key_id))
  const reasoningEffort = String(
    (model as any).context_ui_params?.reasoning_effort
    || (model as any).context_ui_params?.model_reasoning_effort
    || '',
  ).trim() || undefined

  const envPlan = buildClaudeCodeEnv({
    provider: provider as any,
    model: {
      model_name: String((model as any).model_name || ''),
      reasoning_effort: reasoningEffort,
    },
    apiKey: key?.key,
  })
  if (!envPlan.ok) {
    return { ok: false, error_code: envPlan.error_code, message: envPlan.message, jobDir }
  }

  // 5. 启动 Claude Code 无头运行（若上游为 openai_compatible / gemini / codex_responses，自动挂本地协议桥）
  const recorder = createKernelEventsRecorder(jobDir)
  const runtime = loadKernelRuntime(workspace)
  const promptBody = renderKernelTemplate(contract.invoke.prompt, vars)
  const fullPrompt = formatClaudeSkillPrompt(contract.invoke.mention, promptBody)
  const timeouts = turnTimeoutsForContract(contract)

  let bridge: RunningAnthropicBridge | null = null
  const sessionEnv: Record<string, string> = { ...envPlan.env }
  if (envPlan.bridgeFormat) {
    bridge = startAnthropicProtocolBridge({
      upstreamFormat: envPlan.bridgeFormat,
      baseUrl: String((provider as any).default_base_url || ''),
      apiKey: String(key?.key || ''),
      authType: String((provider as any).auth_type || ''),
      modelName: envPlan.modelName,
      customHeaders: (provider as any).custom_headers || {},
    })
    sessionEnv.ANTHROPIC_BASE_URL = bridge.baseUrl
  }

  input.onPhase?.('starting')
  let runResult
  try {
    let phaseSwitched = false
    runResult = await runClaudePrintSession({
      binary: runtime.claude_binary,
      projectDir,
      prompt: fullPrompt,
      model: envPlan.modelName || undefined,
      effort: envPlan.effort,
      sandbox: contract.sandbox,
      env: sessionEnv,
      unsetEnvKeys: envPlan.unsetEnvKeys,
      extraEnv: input.sessionExtraEnv,
      argv: input.sessionArgv,
      idleTimeoutMs: input.idleTimeoutMs ?? timeouts.idleTimeoutMs,
      hardTimeoutMs: input.hardTimeoutMs ?? timeouts.hardTimeoutMs,
      sink: (direction, message) => {
        if (!phaseSwitched && direction === 'recv') {
          phaseSwitched = true
          input.onPhase?.('running')
        }
        recorder.sink(direction, message)
      },
      onHandle: (handle) => {
        input.onSession?.({
          threadId: '',
          async listSkills() { return [] },
          async runTurn() { throw new Error('not supported on claude-code print handle') },
          async interrupt() { handle.close() },
          close() { handle.close() },
        })
        if (!phaseSwitched) {
          phaseSwitched = true
          input.onPhase?.('running')
        }
      },
    })
  } catch (error: any) {
    return {
      ok: false,
      error_code: String(error?.code || 'ENGINE_FAILED'),
      message: String(error?.message || error),
      jobDir,
      spawnEvidence: extractClaudeSpawnEvidence(readKernelEvents(jobDir)),
    }
  } finally {
    bridge?.close()
  }

  writeKernelLastMessage(jobDir, runResult.lastAgentMessage)

  // 6. 收回 + last_message 兜底
  input.onPhase?.('harvesting')
  const harvest = harvestKernelArtifacts({ projectDir, artifactsDir, manifest, contract, vars })
  const artifacts = [...harvest.artifacts]
  let missingRequired = [...harvest.missingRequired]
  for (const output of contract.outputs) {
    if (!output.required || output.fallback !== 'last_message') continue
    const rendered = renderKernelTemplate(output.glob, vars)
    if (!missingRequired.includes(rendered) || rendered.includes('*') || !runResult.lastAgentMessage) continue
    const copied = join(artifactsDir, rendered)
    mkdirSync(dirname(copied), { recursive: true })
    writeFileSync(copied, runResult.lastAgentMessage)
    artifacts.push({
      rel_path: rendered,
      artifact_kind: output.artifact_kind,
      sha256: sha256Hex(runResult.lastAgentMessage),
      byte_size: Buffer.byteLength(runResult.lastAgentMessage, 'utf8'),
      copied_path: copied,
    })
    missingRequired = missingRequired.filter(glob => glob !== rendered)
  }

  const events = readKernelEvents(jobDir)
  const spawnEvidence = extractClaudeSpawnEvidence(events)
  if (missingRequired.length > 0) {
    const trackingMiss = missingRequired.some(glob => glob.startsWith('追踪/'))
    const sawAnyToolUse = events.some(
      ev => ev?.direction === 'recv'
        && ev?.message?.type === 'assistant'
        && Array.isArray(ev?.message?.message?.content)
        && ev.message.message.content.some((block: any) => block?.type === 'tool_use'),
    )
    const toolHint = !sawAnyToolUse && artifacts.length === 0
      ? '（Claude Code 本轮未观察到任何 tool_use 工具调用，请确认所选模型与中转端点完整支持 Anthropic tool_use）'
      : ''
    return {
      ok: false,
      error_code: trackingMiss ? 'TRACKING_MISSING' : 'OUTPUT_MISSING',
      message: `缺少约定产物：${missingRequired.join(', ')}${toolHint}`,
      jobDir,
      artifacts,
      warnings: harvest.warnings,
      lastMessage: runResult.lastAgentMessage,
      threadId: runResult.sessionId,
      turnId: runResult.turnId,
      spawnEvidence,
    }
  }

  return {
    ok: true,
    jobDir,
    projectDir,
    threadId: runResult.sessionId,
    turnId: runResult.turnId,
    artifacts,
    warnings: harvest.warnings,
    lastMessage: runResult.lastAgentMessage,
    spawnEvidence,
    eventsPath: recorder.path,
  }
}
