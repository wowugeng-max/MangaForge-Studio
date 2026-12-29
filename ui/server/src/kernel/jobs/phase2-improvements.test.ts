// ui/server/src/kernel/jobs/phase2-improvements.test.ts
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNovelChapter, createNovelProject } from '../../novel'
import { buildQuickPolishPrompts, cleanQuickPolishOutput, runQuickPolish } from '../../routes/novel-quick-polish-route'
import { BUILTIN_KERNEL_CONTRACTS } from '../contracts/builtin'
import { projectKernelSubject } from '../projection/project'
import { harvestKernelArtifacts, writeKernelSnapshot } from '../projection/snapshot'
import { getKernelJobDetail, insertKernelCandidate, insertKernelCommit, insertKernelJob } from './repo'
import { createAndRunKernelJob, validateCreateKernelJob } from './run-job'
import { normalizeTrackingRelPath, readProjectTrackingLedger, saveManualTrackingFix } from './tracking-ledger'

function seedMixedEngineStores(ws: string) {
  writeFileSync(join(ws, 'providers.json'), JSON.stringify([
    { id: 'claude-local', api_format: 'claude_code', auth_type: 'cli_login', default_base_url: '' },
    { id: 'codex-any', api_format: 'codex_responses', auth_type: 'bearer', default_base_url: 'https://a/v1' },
  ]))
  writeFileSync(join(ws, 'models.json'), JSON.stringify([
    { id: 101, api_key_id: null, provider: 'claude-local', display_name: 'Claude Opus', model_name: 'claude-opus-4-6' },
    { id: 202, api_key_id: 5, provider: 'codex-any', display_name: 'GPT-5.6', model_name: 'gpt-5.6' },
  ]))
  writeFileSync(join(ws, 'keys.json'), JSON.stringify([
    { id: 5, provider: 'codex-any', key: 'sk-codex', is_active: true },
  ]))
}

describe('history_chapters read-only projection mount', () => {
  test('mounts earlier written chapters under 参考/已写正文/ with INDEX.md and excludes current/previous', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'hist-mount-'))
    const project = await createNovelProject(ws, { title: '百章测试' })
    await createNovelChapter(ws, { project_id: project.id, chapter_no: 1, title: '起风', chapter_text: '第一章的伏笔：黑玉佩。', chapter_summary: '埋下黑玉佩' })
    await createNovelChapter(ws, { project_id: project.id, chapter_no: 2, title: '入城', chapter_text: '第二章的细节：老乞丐的口癖。', chapter_summary: '遇见老乞丐' })
    await createNovelChapter(ws, { project_id: project.id, chapter_no: 3, title: '夜审', chapter_text: '第三章紧邻上一章正文。' })
    const ch4 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 4, title: '破局', chapter_text: '' })

    const contract = BUILTIN_KERNEL_CONTRACTS.find(c => c.id === 'oh-story-core.story-long-write.chapter')!
    const projectDir = mkdtempSync(join(tmpdir(), 'hist-proj-'))
    const { vars } = await projectKernelSubject({ workspace: ws, projectId: project.id, chapterId: ch4.id, contract, projectDir })

    expect(existsSync(join(projectDir, '参考/已写正文/INDEX.md'))).toBe(true)
    expect(existsSync(join(projectDir, '参考/已写正文/第001章_起风.md'))).toBe(true)
    expect(existsSync(join(projectDir, '参考/已写正文/第002章_入城.md'))).toBe(true)
    expect(existsSync(join(projectDir, '参考/已写正文/第003章_夜审.md'))).toBe(false)
    expect(readFileSync(join(projectDir, '参考/已写正文/INDEX.md'), 'utf8')).toContain('埋下黑玉佩')

    // Modifying 参考/ must trigger write_outside_scope warning and never be harvested as chapter_text
    const manifest = writeKernelSnapshot(projectDir, join(projectDir, '.snap'))
    writeFileSync(join(projectDir, '参考/已写正文/第001章_起风.md'), '擅自篡改历史章')
    const harvested = harvestKernelArtifacts({
      projectDir,
      artifactsDir: mkdtempSync(join(tmpdir(), 'hist-art-')),
      manifest,
      contract,
      vars,
    })
    expect(harvested.warnings.some(w => w.rel_path === '参考/已写正文/第001章_起风.md')).toBe(true)
  })
})

describe('tracking ledger read + manual fix + projection replay', () => {
  test('validates paths/JSON, persists manual fix, and replays fixed tracking into next chapter projection', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'track-ledger-'))
    const project = await createNovelProject(ws, { title: '追踪测试' })
    const ch5 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 5, title: '对峙', chapter_text: '' })

    expect(normalizeTrackingRelPath('正文/第001章.md').ok).toBe(false)
    expect(normalizeTrackingRelPath('追踪/../逃逸.md').ok).toBe(false)
    expect(normalizeTrackingRelPath('追踪/_tracking-state.json')).toEqual({ ok: true, relPath: '追踪/_tracking-state.json' })

    const badJson = await saveManualTrackingFix(ws, project.id, {
      files: [{ rel_path: '追踪/_tracking-state.json', content: '{not json' }],
    })
    expect(badJson.ok).toBe(false)
    if (!badJson.ok) expect(badJson.code).toBe('TRACKING_JSON_INVALID')

    const saved = await saveManualTrackingFix(ws, project.id, {
      files: [
        { rel_path: '追踪/_tracking-state.json', content: JSON.stringify({ last_committed_chapter: 4, state_revision: 7 }, null, 2) },
        { rel_path: '追踪/伏笔.md', content: '# 伏笔\n- 黑玉佩：第4章已确认来源\n' },
      ],
      note: '修正黑玉佩状态',
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.ledger.state_summary.has_state_json).toBe(true)
    expect(saved.ledger.state_summary.last_committed_chapter).toBe(4)
    expect(saved.ledger.state_summary.state_revision).toBe(7)
    expect(saved.ledger.stale_after_apply_review).toBe(false)

    // Replay into next chapter projection
    const contract = BUILTIN_KERNEL_CONTRACTS.find(c => c.id === 'oh-story-core.story-long-write.chapter')!
    const projectDir = mkdtempSync(join(tmpdir(), 'track-proj-'))
    await projectKernelSubject({ workspace: ws, projectId: project.id, chapterId: ch5.id, contract, projectDir })
    expect(readFileSync(join(projectDir, '追踪/伏笔.md'), 'utf8')).toContain('黑玉佩：第4章已确认来源')
    expect(JSON.parse(readFileSync(join(projectDir, '追踪/_tracking-state.json'), 'utf8')).state_revision).toBe(7)

    // Simulate a later apply_review commit -> stale_after_apply_review turns true
    const applyJobId = 'job-apply-later'
    insertKernelJob(ws, {
      id: applyJobId, project_id: project.id, workspace_scope: 'novel', title: 'apply',
      status: 'committed', capability: 'rewrite', subject_type: 'chapter', subject_id: ch5.id,
      model_provider_id: 'claude-local', model_id: 101, error_code: '', error_message: '',
      verb: 'apply_review', verb_params: '{}', subject_key: '', brief_json: '',
    })
    insertKernelCandidate(ws, {
      id: 'cand-apply-later', job_id: applyJobId, contract_id: 'oh-story-core.story-apply.surgical',
      pack_id: 'oh-story-core', pack_revision: 'r', skill_name: 'story-apply', status: 'committed',
    })
    await Bun.sleep(1100)
    insertKernelCommit(ws, {
      id: 'commit-apply-later', job_id: applyJobId, candidate_id: 'cand-apply-later',
      domain_table: 'chapters', domain_row_id: ch5.id,
    })
    const afterApply = readProjectTrackingLedger(ws, project.id)
    expect(afterApply.stale_after_apply_review).toBe(true)
  })
})

describe('multi-model cross-driver compete jobs', () => {
  test('expands single contract across claude-code + codex models and enters awaiting_selection', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'compete-drivers-'))
    seedMixedEngineStores(ws)
    const project = await createNovelProject(ws, { title: '跨引擎PK' })
    const ch2 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 2, title: '双龙', chapter_text: '旧稿。' })

    const body = {
      project_id: project.id,
      subject_type: 'chapter',
      subject_id: ch2.id,
      verb: 'review_chapter',
      model_id: 101,
      candidate_model_ids: [101, 202],
    }
    const validated = await validateCreateKernelJob(ws, body, { skipRuntimeCheck: true })
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.candidateSpecs.map(s => s.driver)).toEqual(['claude-code', 'codex'])

    const seenModelIds: number[] = []
    const created = await createAndRunKernelJob(ws, body, {
      skipRuntimeCheck: true,
      candidateRunner: (async (input: any) => {
        seenModelIds.push(input.modelId)
        const dir = mkdtempSync(join(tmpdir(), `pk-${input.modelId}-`))
        mkdirSync(join(dir, '审稿'), { recursive: true })
        const text = `Fallback: none\n来自模型 ${input.modelId} 的审稿报告`
        writeFileSync(join(dir, '审稿/第002章.md'), text)
        return {
          ok: true, jobDir: dir, projectDir: dir, threadId: `t-${input.modelId}`, turnId: 'turn-1',
          artifacts: [{ rel_path: '审稿/第002章.md', artifact_kind: 'review_report', sha256: `h-${input.modelId}`, byte_size: text.length, copied_path: join(dir, '审稿/第002章.md') }],
          warnings: [], lastMessage: `完成 ${input.modelId}`,
          spawnEvidence: { subagent_threads: [{ thread_id: `s-${input.modelId}`, parent_thread_id: `t-${input.modelId}`, agent: 'story-architect' }], agent_hints: ['story-architect'] },
          eventsPath: join(dir, 'events.jsonl'),
        }
      }) as any,
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await created.done

    expect(seenModelIds.sort()).toEqual([101, 202])
    const detail = getKernelJobDetail(ws, created.jobId)!
    expect(detail.job.status).toBe('awaiting_selection')
    expect(detail.candidates.length).toBe(2)
    const metas = detail.candidates.map(c => JSON.parse(c.metadata))
    expect(metas.map(m => m.driver).sort()).toEqual(['claude-code', 'codex'])
    expect(metas.map(m => m.model_name).sort()).toEqual(['Claude Opus', 'GPT-5.6'])
  })
})

describe('quick-polish lightweight direct API', () => {
  test('builds compact prompt, strips code fences, and routes cli_login vs API key models', async () => {
    const prompts = buildQuickPolishPrompts({
      chapterTitle: '夜雨',
      selectedText: '他非常愤怒地大吼了一声。',
      beforeContext: '屋檐滴水。',
      afterContext: '门外脚步停住。',
      instruction: '去掉抽象情绪词，改成动作与细节体现克制的怒意',
    })
    expect(prompts.user).toContain('【待修改片段】')
    expect(prompts.user).toContain('屋檐滴水。')
    expect(cleanQuickPolishOutput('```markdown\n他捏碎了茶盏。\n```')).toBe('他捏碎了茶盏。')

    const ws = mkdtempSync(join(tmpdir(), 'quick-polish-ws-'))
    seedMixedEngineStores(ws)
    const project = await createNovelProject(ws, { title: '精修' })
    const ch = await createNovelChapter(ws, { project_id: project.id, chapter_no: 1, title: '夜雨', chapter_text: '正文' })

    const cliRes = await runQuickPolish(ws, ch.id, {
      selected_text: '他非常愤怒。',
      instruction: '改成动作描写',
      model_id: 101,
    }, {
      executeClaudeCli: async () => '他指节发白，茶盏咔地裂开一道细纹。',
    })
    expect(cliRes.ok).toBe(true)
    if (cliRes.ok) {
      expect(cliRes.polished_text).toBe('他指节发白，茶盏咔地裂开一道细纹。')
      expect(cliRes.model_name).toBe('Claude Opus')
    }

    const apiRes = await runQuickPolish(ws, ch.id, {
      selected_text: '他非常愤怒。',
      instruction: '更简洁',
      model_id: 202,
    }, {
      executeAdapter: async () => '```\n他没说话，只把茶盏按在桌上。\n```',
    })
    expect(apiRes.ok).toBe(true)
    if (apiRes.ok) {
      expect(apiRes.polished_text).toBe('他没说话，只把茶盏按在桌上。')
    }
  })
})
