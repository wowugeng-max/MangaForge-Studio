// ui/server/src/kernel/jobs/story-flow.test.ts
import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createNovelChapter, createNovelOutline, createNovelProject, deleteNovelProject, getNovelChapter, listNovelChapters } from '../../novel'
import { listCommittedTrackingDocPaths } from '../db'
import { renderUserBriefMarkdown, resolveKernelWordBand } from '../projection/project'
import { extractChapterMetaFromOutline, splitBundledChapterOutlines } from './domain-upsert'
import { extractKernelLiveActivity } from './live-activity'
import { insertKernelArtifact, insertKernelCandidate, insertKernelCommit, insertKernelJob, updateKernelJob } from './repo'
import { createAndRunKernelJob } from './run-job'
import { buildProjectStoryFlow, syncMissingChaptersFromOutlines } from './story-flow'

function seedStores(ws: string) {
  writeFileSync(join(ws, 'providers.json'), JSON.stringify([
    { id: 'cpa', api_format: 'claude_code', auth_type: 'x-api-key', default_base_url: 'https://cpa.example/v1' },
  ]))
  writeFileSync(join(ws, 'models.json'), JSON.stringify([
    { id: 1, api_key_id: 1, provider: 'cpa', display_name: 'gpt-6-luna', model_name: 'gpt-6-luna' },
  ]))
  writeFileSync(join(ws, 'keys.json'), JSON.stringify([
    { id: 1, provider: 'cpa', key: 'sk-test', is_active: true },
  ]))
}

describe('extractKernelLiveActivity', () => {
  test('parses Claude Code stream-json steps, subagents, touched files, and usage', () => {
    const activity = extractKernelLiveActivity([
      { ts: 't0', direction: 'send', message: { driver: 'claude-code' } },
      { ts: 't1', direction: 'recv', message: { type: 'system', subtype: 'init', model: 'gpt-6-luna' } },
      { ts: 't2', direction: 'recv', message: { type: 'system', subtype: 'thinking_tokens', estimated_tokens_delta: 420 } },
      {
        ts: 't3', direction: 'recv',
        message: {
          type: 'assistant',
          message: {
            model: 'gpt-6-luna',
            usage: { input_tokens: 12000, output_tokens: 800 },
            content: [
              { type: 'tool_use', name: 'Read', input: { file_path: '/tmp/job/project/大纲/细纲_第003章.md' } },
              { type: 'tool_use', name: 'Agent', input: { subagent_type: 'narrative-writer', description: '执笔第3章' } },
              { type: 'tool_use', name: 'Write', input: { file_path: '/tmp/job/project/正文/第003章_伏杀.md' } },
              { type: 'tool_use', name: 'Bash', input: { command: 'node scripts/storyctl.js chapter commit --chapter 3' } },
            ],
          },
        },
      },
      { ts: 't4', direction: 'recv', message: { type: 'result', is_error: false, total_cost_usd: 0.12, usage: { input_tokens: 15000, output_tokens: 1100 } } },
    ])

    expect(activity.driver).toBe('claude-code')
    expect(activity.model_name).toBe('gpt-6-luna')
    expect(activity.active_agent).toBe('narrative-writer')
    expect(activity.tool_calls).toBe(4)
    expect(activity.touched_files).toEqual(['正文/第003章_伏杀.md'])
    expect(activity.usage.input_tokens).toBe(15000)
    expect(activity.usage.output_tokens).toBe(1100)
    expect(activity.usage.thinking_tokens).toBe(420)
    expect(activity.usage.cost_usd).toBe(0.12)
    expect(activity.steps.some(s => s.kind === 'agent' && s.label.includes('执笔写手'))).toBe(true)
    expect(activity.steps.some(s => s.kind === 'bash' && s.label.includes('storyctl'))).toBe(true)
  })
})

describe('syncMissingChaptersFromOutlines & buildProjectStoryFlow', () => {
  test('detects unlinked chapter outlines after expand_outline and syncs empty chapters cleanly', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'story-flow-'))
    const project = await createNovelProject(ws, { title: '流程书' })
    const o1 = await createNovelOutline(ws, {
      project_id: project.id, outline_type: 'chapter', title: '第1章 开篇', summary: '开篇',
      raw_payload: JSON.stringify({ chapter_no: 1, kernel_rel_path: '大纲/细纲_第001章.md' }),
    })
    await createNovelOutline(ws, {
      project_id: project.id, outline_type: 'chapter', title: '第2章 暗潮', summary: '暗潮',
      raw_payload: JSON.stringify({ chapter_no: 2, kernel_rel_path: '大纲/细纲_第002章.md' }),
    })
    await createNovelOutline(ws, {
      project_id: project.id, outline_type: 'chapter', title: '第3章 破局', summary: '破局',
      raw_payload: JSON.stringify({ chapter_no: 3, kernel_rel_path: '大纲/细纲_第003章.md' }),
    })
    await createNovelChapter(ws, { project_id: project.id, chapter_no: 1, title: '开篇', outline_id: o1.id, chapter_text: '已写正文。' })

    const before = await buildProjectStoryFlow(ws, project.id)
    expect(before.counts.written_chapters).toBe(1)
    expect(before.counts.unlinked_outline_chapters).toBe(2)
    expect(before.unlinked_outline_nos).toEqual([2, 3])
    expect(before.recommended_action.key).toBe('sync_outline_chapters')

    const synced = await syncMissingChaptersFromOutlines(ws, project.id)
    expect(synced.ok).toBe(true)
    if (!synced.ok) return
    expect(synced.created_count).toBe(2)
    expect(synced.total_chapters).toBe(3)

    const chapters = await listNovelChapters(ws, project.id)
    expect(chapters.map((c: any) => Number(c.chapter_no)).sort()).toEqual([1, 2, 3])

    const after = await buildProjectStoryFlow(ws, project.id)
    expect(after.counts.unlinked_outline_chapters).toBe(0)
    expect(after.next_empty_chapter?.chapter_no).toBe(2)
    expect(after.recommended_action.key).toBe('write_next_empty')
  })

  test('write_chapter strips redundant leading markdown heading matching current chapter_no on commit', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'strip-heading-'))
    seedStores(ws)
    const project = await createNovelProject(ws, { title: '去重标题' })
    const o2 = await createNovelOutline(ws, {
      project_id: project.id, outline_type: 'chapter', title: '第2章 伏杀', summary: '伏杀',
      raw_payload: JSON.stringify({ chapter_no: 2, kernel_rel_path: '大纲/细纲_第002章.md' }),
    })
    const ch2 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 2, title: '伏杀', outline_id: o2.id, chapter_text: '' })

    const created = await createAndRunKernelJob(ws, {
      project_id: project.id, subject_type: 'chapter', subject_id: ch2.id, verb: 'write_chapter', model_id: 1,
    }, {
      skipRuntimeCheck: true,
      candidateRunner: (async () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-head-'))
        mkdirSync(join(dir, '正文'), { recursive: true })
        mkdirSync(join(dir, '追踪/逐章记录'), { recursive: true })
        const prose = '## 第2章 伏杀\n\n雨落在长巷里，他握紧断刀。'
        const state = JSON.stringify({ last_chapter: 2, state_revision: 1 })
        const delta = '# 第002章\n- 完成伏杀。'
        writeFileSync(join(dir, '正文/第002章_伏杀.md'), prose)
        writeFileSync(join(dir, '追踪/_tracking-state.json'), state)
        writeFileSync(join(dir, '追踪/逐章记录/第002章.md'), delta)
        return {
          ok: true, jobDir: dir, projectDir: dir, threadId: 't1', turnId: 'u1',
          artifacts: [
            { rel_path: '正文/第002章_伏杀.md', artifact_kind: 'chapter_text', sha256: '1', byte_size: prose.length, copied_path: join(dir, '正文/第002章_伏杀.md') },
            { rel_path: '追踪/_tracking-state.json', artifact_kind: 'tracking_doc', sha256: '2', byte_size: state.length, copied_path: join(dir, '追踪/_tracking-state.json') },
            { rel_path: '追踪/逐章记录/第002章.md', artifact_kind: 'tracking_doc', sha256: '3', byte_size: delta.length, copied_path: join(dir, '追踪/逐章记录/第002章.md') },
          ],
          warnings: [], lastMessage: 'done', spawnEvidence: { subagent_threads: [], agent_hints: [] }, eventsPath: join(dir, 'events.jsonl'),
        }
      }) as any,
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    await created.done

    const updated = await getNovelChapter(ws, ch2.id, project.id)
    expect(updated?.chapter_text).toBe('雨落在长巷里，他握紧断刀。')
  })

  test('splits bundled multi-chapter outline markdown into canonical chapter outline paths and extracts chapter meta', () => {
    const bundled = [
      '# 第一卷细纲（第1-10章）',
      '',
      '## 细纲（第1章）',
      '### 第1章：先别开门',
      '- **目标**：先确认位置和出口，不贸然碰门外声音。',
      '- **核心冲突**：门外传来三声敲门，随后有人准确叫出他的名字。',
      '- **章末钩子**：他透过猫眼看出去，走廊里空无一人。',
      '',
      '## 细纲（第2章）',
      '### 第2章：画面里没人',
      '- **核心目标**：摸清直播弹幕延迟与走廊监控规律。',
      '- **卡点**：屏幕拍到他身后站着人影。',
      '- **结尾钩子**：1305 的门锁自己咔哒转开。',
    ].join('\n')

    const sections = splitBundledChapterOutlines('大纲/细纲_第001-010章.md', bundled)
    expect(sections.map(s => ({ chapterNo: s.chapterNo, relPath: s.relPath, title: s.title }))).toEqual([
      { chapterNo: 1, relPath: '大纲/细纲_第001章.md', title: '第1章：先别开门' },
      { chapterNo: 2, relPath: '大纲/细纲_第002章.md', title: '第2章：画面里没人' },
    ])

    const meta1 = extractChapterMetaFromOutline(sections[0].text)
    expect(meta1.chapter_goal).toContain('先确认位置和出口')
    expect(meta1.conflict).toContain('三声敲门')
    expect(meta1.ending_hook).toContain('空无一人')
  })

  test('suppresses recent_failed_job once a newer committed job succeeds for the same verb and subject', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'story-flow-failed-superseded-'))
    const project = await createNovelProject(ws, { title: '失败被覆盖' })
    const ch1 = await createNovelChapter(ws, { project_id: project.id, chapter_no: 1, title: '开篇', chapter_text: '' })

    const failedId = 'job-failed-001'
    insertKernelJob(ws, {
      id: failedId,
      project_id: project.id,
      workspace_scope: `project-${project.id}`,
      title: 'write_chapter',
      status: 'failed',
      capability: 'write_chapter',
      subject_type: 'chapter',
      subject_id: ch1.id,
      model_provider_id: 'cpa',
      model_id: 1,
      error_code: 'TRACKING_MISSING',
      error_message: 'missing tracking',
      verb: 'write_chapter',
      verb_params: '{}',
      subject_key: `chapter:${ch1.id}`,
      brief_json: '{}',
    })
    updateKernelJob(ws, failedId, { finished_at: new Date().toISOString() })

    const before = await buildProjectStoryFlow(ws, project.id)
    expect(before.recent_failed_job?.id).toBe(failedId)

    const okId = 'job-ok-002'
    insertKernelJob(ws, {
      id: okId,
      project_id: project.id,
      workspace_scope: `project-${project.id}`,
      title: 'write_chapter',
      status: 'committed',
      capability: 'write_chapter',
      subject_type: 'chapter',
      subject_id: ch1.id,
      model_provider_id: 'cpa',
      model_id: 1,
      error_code: '',
      error_message: '',
      verb: 'write_chapter',
      verb_params: '{}',
      subject_key: `chapter:${ch1.id}`,
      brief_json: '{}',
    })
    updateKernelJob(ws, okId, { finished_at: new Date().toISOString() })

    const after = await buildProjectStoryFlow(ws, project.id)
    expect(after.recent_failed_job).toBeNull()
  })

  test('resolves dynamic word target band for storyctl alignment and renders into user brief', () => {
    expect(resolveKernelWordBand('{}')).toEqual({ target: 2400, min: 2000, max: 2800 })
    expect(resolveKernelWordBand(JSON.stringify({ length_target: 'word_target_mode=standard' }))).toEqual({ target: 3000, min: 2550, max: 3450 })
    expect(resolveKernelWordBand(JSON.stringify({ length_target: 'word_target_mode=long' }))).toEqual({ target: 4500, min: 3850, max: 5200 })
    expect(resolveKernelWordBand(JSON.stringify({ length_target: '自定义 3600 字' }))).toEqual({ target: 3600, min: 3050, max: 4150 })

    const briefMd = renderUserBriefMarkdown(JSON.stringify({ length_target: 'word_target_mode=standard' }))
    expect(briefMd).toContain('--min-chars 2550 --max-chars 3450')
  })

  test('deleteNovelProject cascades deletion of kernel_jobs, artifacts, and commits', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'story-flow-cascade-del-'))
    const project = await createNovelProject(ws, { title: '待删项目' })
    const jobId = 'job-del-001'
    const candId = 'cand-del-001'
    insertKernelJob(ws, {
      id: jobId,
      project_id: project.id,
      workspace_scope: 'novel',
      title: 'write_chapter',
      status: 'committed',
      capability: 'rewrite',
      subject_type: 'chapter',
      subject_id: 1,
      model_provider_id: 'cpa',
      model_id: 1,
      error_code: '',
      error_message: '',
      verb: 'write_chapter',
      verb_params: '{}',
      subject_key: '',
      brief_json: '{}',
    })
    insertKernelCandidate(ws, {
      id: candId,
      job_id: jobId,
      contract_id: 'oh-story-core.story-long-write.chapter',
      pack_id: 'oh-story-core',
      pack_revision: 'r1',
      skill_name: 'story-long-write',
      status: 'succeeded',
    })
    insertKernelArtifact(ws, {
      id: 'art-del-001',
      candidate_id: candId,
      artifact_kind: 'tracking_doc',
      rel_path: '追踪/_tracking-state.json',
      sha256: 'abc',
      byte_size: 12,
      vault_path: join(ws, 'dummy.json'),
    })
    insertKernelCommit(ws, {
      id: 'com-del-001',
      job_id: jobId,
      candidate_id: candId,
      domain_table: 'chapters',
      domain_row_id: 1,
    })

    expect(listCommittedTrackingDocPaths(ws, project.id).length).toBe(1)
    expect(await deleteNovelProject(ws, project.id)).toBe(true)
    expect(listCommittedTrackingDocPaths(ws, project.id).length).toBe(0)
  })

  test('maps oh-story CLI script invocations to Chinese telemetry labels', () => {
    const activity = extractKernelLiveActivity([
      { ts: 't1', direction: 'recv', message: { type: 'assistant', message: { content: [
        { type: 'tool_use', name: 'Bash', input: { command: 'node .claude/skills/story-long-write/scripts/build_writer_prompt.js --project . --chapter 2' } },
        { type: 'tool_use', name: 'Bash', input: { command: 'node .claude/skills/story-long-write/scripts/check-outline-contract.js .' } },
        { type: 'tool_use', name: 'Bash', input: { command: 'node .claude/skills/story-long-write/scripts/tracking_commit.js draft --project . --chapter 2' } },
        { type: 'tool_use', name: 'Bash', input: { command: 'node .claude/skills/story-long-write/scripts/storyctl.js chapter commit --project . --chapter 2 --ack-all ok' } },
      ] } } },
    ])
    expect(activity.steps.map(s => s.label)).toEqual([
      '组装执笔提示词 build_writer_prompt',
      '校验大纲/细纲合同 check-outline-contract',
      '生成追踪草稿 tracking_commit draft',
      '提交章节与追踪 storyctl commit',
    ])
  })
})
