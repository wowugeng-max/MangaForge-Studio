// ui/server/src/kernel/claude/claude-driver.test.ts
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNovelChapter, createNovelOutline, createNovelProject, getNovelChapter, listNovelReviewsByType } from '../../novel'
import { OH_STORY_REVIEWER_AGENTS, ohStoryCoreAgentsDir, ohStoryCoreClaudeAgentsDir, ohStoryCoreRoot } from '../../novel-writing/oh-story-core/store'
import { BUILTIN_KERNEL_CONTRACTS } from '../contracts/builtin'
import { getKernelJobDetail } from '../jobs/repo'
import { createAndRunKernelJob, validateCreateKernelJob } from '../jobs/run-job'
import { convertCodexAgentTomlToClaudeMarkdown, deployKernelPackMounts } from '../projection/pack-mounts'
import { buildClaudeCodeEnv, normalizeAnthropicBaseUrl } from './env'
import { runClaudeKernelCandidate } from './run-candidate'
import { buildClaudeCliArgs, formatClaudeSkillPrompt, runClaudePrintSession } from './session'
import { extractAnySpawnEvidence, extractClaudeSpawnEvidence } from './spawn-evidence'

const FAKE_CLAUDE = join(import.meta.dir, 'fixtures', 'fake-claude.ts')

function seedClaudeWorkspace(opts: { authType?: string; withSkill?: boolean; skillName?: string } = {}) {
  const ws = mkdtempSync(join(tmpdir(), 'claude-driver-'))
  writeFileSync(join(ws, 'providers.json'), JSON.stringify([
    {
      id: 'anthropic-proxy',
      api_format: 'claude_code',
      auth_type: opts.authType || 'bearer',
      default_base_url: 'https://relay.example.com/v1',
      custom_headers: { 'X-Trace': '1' },
    },
  ]))
  writeFileSync(join(ws, 'models.json'), JSON.stringify([
    {
      id: 11,
      api_key_id: 7,
      provider: 'anthropic-proxy',
      display_name: 'Claude Sonnet',
      model_name: 'claude-sonnet-4-6',
      context_ui_params: { reasoning_effort: 'high' },
    },
  ]))
  writeFileSync(join(ws, 'keys.json'), JSON.stringify([
    { id: 7, provider: 'anthropic-proxy', key: 'sk-ant-test', is_active: true },
  ]))
  if (opts.withSkill !== false) {
    const skillName = opts.skillName || 'story-review'
    const skillDir = join(ohStoryCoreRoot(ws), 'skills', skillName)
    mkdirSync(skillDir, { recursive: true })
    writeFileSync(join(skillDir, 'SKILL.md'), `---\nname: ${skillName}\n---\n`)
    writeFileSync(join(ohStoryCoreRoot(ws), 'pack.json'), JSON.stringify({
      source_url: 'https://github.com/worldwonderer/oh-story-claudecode',
      revision: 'rev-claude',
      installed_at: '2026-09-02T00:00:00Z',
      agents_version: 25,
    }))
    mkdirSync(ohStoryCoreAgentsDir(ws), { recursive: true })
    for (const agent of OH_STORY_REVIEWER_AGENTS) {
      writeFileSync(join(ohStoryCoreAgentsDir(ws), `${agent}.toml`), [
        `name = "${agent}"`,
        'description = "reviewer"',
        'sandbox_mode = "read-only"',
        'developer_instructions = """',
        '读取 .codex/skills/story-setup/references/agent-references/quality-checklist.md',
        '"""',
      ].join('\n'))
    }
  }
  return ws
}

describe('claude-code env & prompt translation', () => {
  test('normalizes Anthropic base URL and maps bearer / x-api-key / cli_login', () => {
    expect(normalizeAnthropicBaseUrl('https://api.example.com/v1/messages/')).toBe('https://api.example.com')
    expect(normalizeAnthropicBaseUrl('https://api.example.com/v1')).toBe('https://api.example.com')

    const bearer = buildClaudeCodeEnv({
      provider: { id: 'p', api_format: 'claude_code', auth_type: 'bearer', default_base_url: 'https://relay.example.com/v1', custom_headers: { 'X-A': '1' } },
      model: { model_name: 'claude-sonnet-4-6', reasoning_effort: 'high' },
      apiKey: 'sk-1',
    })
    expect(bearer.ok).toBe(true)
    if (!bearer.ok) return
    expect(bearer.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-1')
    expect(bearer.unsetEnvKeys).toContain('ANTHROPIC_API_KEY')
    expect(bearer.env.ANTHROPIC_BASE_URL).toBe('https://relay.example.com')
    expect(bearer.env.ANTHROPIC_CUSTOM_HEADERS).toBe('X-A: 1')
    expect(bearer.effort).toBe('high')

    const apiKeyMode = buildClaudeCodeEnv({
      provider: { id: 'p', api_format: 'anthropic', auth_type: 'x-api-key', default_base_url: '' },
      model: { model_name: 'claude-opus-4-6' },
      apiKey: 'sk-2',
    })
    expect(apiKeyMode.ok).toBe(true)
    if (apiKeyMode.ok) {
      expect(apiKeyMode.env.ANTHROPIC_API_KEY).toBe('sk-2')
      expect(apiKeyMode.unsetEnvKeys).toContain('ANTHROPIC_AUTH_TOKEN')
    }

    const cliLogin = buildClaudeCodeEnv({
      provider: { id: 'p', api_format: 'claude_code', auth_type: 'cli_login' },
      model: { model_name: 'opus' },
    })
    expect(cliLogin.ok).toBe(true)
    if (cliLogin.ok) {
      expect(cliLogin.useCliLogin).toBe(true)
      expect(cliLogin.env.ANTHROPIC_API_KEY).toBeUndefined()
      expect(cliLogin.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    }
  })

  test('translates $skill mention to /skill and builds headless CLI args', () => {
    expect(formatClaudeSkillPrompt('$story-review', '检查第 2 章')).toBe('/story-review\n检查第 2 章')
    expect(formatClaudeSkillPrompt('', '直接改稿')).toBe('直接改稿')
    const args = buildClaudeCliArgs({ model: 'claude-sonnet-4-6', effort: 'high', sandbox: 'workspace-write' })
    expect(args).toContain('-p')
    expect(args).toContain('stream-json')
    expect(args).toContain('--setting-sources')
    expect(args).toContain('project')
    expect(args).toContain('--forward-subagent-text')
    expect(args).toContain('--model')
    expect(args).toContain('claude-sonnet-4-6')
    expect(args).toContain('--effort')
    expect(args).toContain('high')
  })
})

describe('claude-code pack mounts & agent conversion', () => {
  test('converts codex reviewer toml to claude markdown with .claude references path', () => {
    const md = convertCodexAgentTomlToClaudeMarkdown([
      'name = "consistency-checker"',
      'description = """',
      '事实一致性检查专家',
      '"""',
      'sandbox_mode = "read-only"',
      'developer_instructions = """',
      '读取 .codex/skills/story-setup/references/agent-references/quality-checklist.md',
      '---',
      'Codex adaptation notes:',
      '- only codex',
      '"""',
    ].join('\n'), 'consistency-checker')
    expect(md).toContain('name: consistency-checker')
    expect(md).toContain('tools: Read, Grep, Glob')
    expect(md).toContain('.claude/skills/story-setup/references/agent-references/quality-checklist.md')
    expect(md).not.toContain('Codex adaptation notes')
  })

  test('deploys .claude/skills, .claude/agents/*.md and .story-deployed (target_cli: claude-code)', () => {
    const ws = seedClaudeWorkspace()
    const projectDir = mkdtempSync(join(tmpdir(), 'claude-proj-'))
    const result = deployKernelPackMounts({
      workspace: ws,
      projectDir,
      skillName: 'story-review',
      mounts: ['skill_tree', 'agents'],
      targetCli: 'claude-code',
    })
    expect(result.missingReviewers).toEqual([])
    expect(result.skillPath).toBe(join(projectDir, '.claude', 'skills', 'story-review'))
    expect(existsSync(join(projectDir, '.claude', 'skills', 'story-review', 'SKILL.md'))).toBe(true)
    for (const agent of OH_STORY_REVIEWER_AGENTS) {
      const mdPath = join(projectDir, '.claude', 'agents', `${agent}.md`)
      expect(existsSync(mdPath)).toBe(true)
      expect(readFileSync(mdPath, 'utf8')).toContain('.claude/skills/story-setup/references/agent-references')
    }
    const sentinel = readFileSync(join(projectDir, '.story-deployed'), 'utf8')
    expect(sentinel).toContain('target_cli: claude-code')
    expect(sentinel).toContain('references_dir: .claude/skills/story-setup/references/agent-references')
  })

  test('prefers native agents/claude/*.md when present in installed pack', () => {
    const ws = seedClaudeWorkspace()
    mkdirSync(ohStoryCoreClaudeAgentsDir(ws), { recursive: true })
    writeFileSync(join(ohStoryCoreClaudeAgentsDir(ws), 'story-architect.md'), '---\nname: story-architect\n---\nNATIVE CLAUDE AGENT\n')
    const projectDir = mkdtempSync(join(tmpdir(), 'claude-native-'))
    deployKernelPackMounts({ workspace: ws, projectDir, skillName: 'story-review', mounts: ['agents'], targetCli: 'claude-code' })
    expect(readFileSync(join(projectDir, '.claude', 'agents', 'story-architect.md'), 'utf8')).toContain('NATIVE CLAUDE AGENT')
  })
})

describe('claude-code session & spawn evidence', () => {
  test('parses stream-json events, extracts Agent subagent spawn evidence, and handles timeout/error', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'claude-sess-'))
    const events: Array<{ direction: string; message: any }> = []
    const res = await runClaudePrintSession({
      binary: 'claude',
      projectDir: cwd,
      prompt: '/story-review\n审查',
      argv: [process.execPath, FAKE_CLAUDE],
      extraEnv: { FAKE_CLAUDE_SPAWN: '1', FAKE_CLAUDE_RESULT: '四审完成' },
      sink: (direction, message) => events.push({ direction, message }),
    })
    expect(res.sessionId).toBe('claude-sess-1')
    expect(res.turnId).toBe('claude-turn-1')
    expect(res.lastAgentMessage).toBe('四审完成')

    const evidence = extractClaudeSpawnEvidence(events)
    expect(evidence.subagent_threads.length).toBe(2)
    expect(evidence.agent_hints).toEqual(['story-architect', 'consistency-checker'])
    expect(extractAnySpawnEvidence(events).subagent_threads.length).toBe(2)

    await expect(runClaudePrintSession({
      binary: 'claude',
      projectDir: cwd,
      prompt: 'hang',
      argv: [process.execPath, FAKE_CLAUDE],
      extraEnv: { FAKE_CLAUDE_HANG: '1' },
      idleTimeoutMs: 250,
      hardTimeoutMs: 2000,
    })).rejects.toThrow(/timeout/)

    await expect(runClaudePrintSession({
      binary: 'claude',
      projectDir: cwd,
      prompt: 'err',
      argv: [process.execPath, FAKE_CLAUDE],
      extraEnv: { FAKE_CLAUDE_ERROR: 'upstream 429' },
    })).rejects.toThrow(/upstream 429/)
  })
})

describe('claude-code candidate & run-job integration', () => {
  test('review_chapter via claude-code routes automatically, passes spawn gate, and commits review', async () => {
    const ws = seedClaudeWorkspace({ skillName: 'story-review' })
    const project = await createNovelProject(ws, { title: '长篇测试' })
    const ch2 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 2, title: '夜雨', chapter_text: '他推门而出。' })
    const body = {
      project_id: project.id,
      subject_type: 'chapter',
      subject_id: ch2.id,
      verb: 'review_chapter',
      model_id: 11,
    }

    const validated = await validateCreateKernelJob(ws, body, { skipRuntimeCheck: true })
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.driver).toBe('claude-code')

    const created = await createAndRunKernelJob(ws, body, {
      skipRuntimeCheck: true,
      engineArgv: [process.execPath, FAKE_CLAUDE],
      engineEnv: {
        FAKE_CLAUDE_SPAWN: '1',
        FAKE_CLAUDE_WRITE_FILE: '审稿/第002章.md',
        FAKE_CLAUDE_WRITE_CONTENT: 'Fallback: none\n# 第2章审稿报告\n结构紧凑。',
        FAKE_CLAUDE_RESULT: '审稿完毕',
      },
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await created.done

    const detail = getKernelJobDetail(ws, created.jobId)!
    expect(detail.job.status).toBe('committed')
    expect(detail.candidates[0].status).toBe('committed')
    const meta = JSON.parse(detail.candidates[0].metadata)
    expect(meta.driver).toBe('claude-code')
    expect(meta.spawn_evidence.subagent_threads.length).toBe(2)
    expect((await listNovelReviewsByType(ws, project.id, 'oh_story_review')).length).toBe(1)
  })

  test('write_chapter via claude-code passes tracking gate and commits chapter text', async () => {
    const ws = seedClaudeWorkspace({ skillName: 'story-long-write' })
    const project = await createNovelProject(ws, { title: '长篇写章' })
    const outline = await createNovelOutline(ws, {
      project_id: project.id,
      outline_type: 'chapter',
      title: '第2章 夜雨',
      summary: '冲突升级',
      raw_payload: JSON.stringify({ chapter_no: 2, kernel_rel_path: '大纲/细纲_第002章.md' }),
    })
    const ch2 = await createNovelChapter(ws, {
      project_id: project.id,
      chapter_no: 2,
      title: '夜雨',
      outline_id: outline.id,
      chapter_text: '',
    })

    const created = await createAndRunKernelJob(ws, {
      project_id: project.id,
      subject_type: 'chapter',
      subject_id: ch2.id,
      verb: 'write_chapter',
      model_id: 11,
    }, {
      skipRuntimeCheck: true,
      engineArgv: [process.execPath, FAKE_CLAUDE],
      engineEnv: {
        FAKE_CLAUDE_WRITE_FILES: JSON.stringify([
          { path: '正文/第002章_夜雨.md', content: '雨砸在青石板上，他没有回头。' },
          { path: '追踪/_tracking-state.json', content: JSON.stringify({ last_committed_chapter: 2, state_revision: 1 }) },
          { path: '追踪/逐章记录/第002章.md', content: '# 第002章\n- 主角入城并触发伏笔。' },
        ]),
        FAKE_CLAUDE_RESULT: '第 2 章已写完并提交追踪',
      },
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await created.done

    const detail = getKernelJobDetail(ws, created.jobId)!
    expect(detail.job.status).toBe('committed')
    const updated = await getNovelChapter(ws, ch2.id, project.id)
    expect(updated?.chapter_text).toBe('雨砸在青石板上，他没有回头。')
  })

  test('missing claude skill returns SKILL_NOT_FOUND before spawning CLI', async () => {
    const ws = seedClaudeWorkspace({ withSkill: false })
    const project = await createNovelProject(ws, { title: '缺技能' })
    const ch2 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 2, title: '二', chapter_text: '正文。' })
    const reviewContract = BUILTIN_KERNEL_CONTRACTS.find(c => c.id === 'oh-story-core.story-review.full')!
    const res = await runClaudeKernelCandidate({
      workspace: ws,
      projectId: project.id,
      chapterId: ch2.id,
      contract: reviewContract,
      modelId: 11,
      sessionArgv: [process.execPath, FAKE_CLAUDE],
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error_code).toBe('SKILL_NOT_FOUND')
  })
})
