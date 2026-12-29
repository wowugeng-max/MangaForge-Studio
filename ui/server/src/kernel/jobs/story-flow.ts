// ui/server/src/kernel/jobs/story-flow.ts
import {
  getNovelProject,
  listNovelChapters,
  listNovelCharacters,
  listNovelOutlines,
  listNovelWorldbuilding,
} from '../../novel'
import { openKernelDb } from '../db'
import { ensureEmptyChapterRow, firstHeadingOf, parseChapterNoFromRelPath } from './domain-upsert'
import { listKernelJobs } from './repo'
import { getKernelJobProgress } from './run-job'
import { readProjectTrackingLedger } from './tracking-ledger'
import { chapterTextHasProse } from './write-chapter-precheck'

function parseOutlineChapterMeta(row: any): { chapterNo: number | null; title: string } {
  let payload: any = {}
  try {
    payload = typeof row?.raw_payload === 'string' ? JSON.parse(row.raw_payload) : (row?.raw_payload || {})
  } catch {
    payload = {}
  }
  const explicitNo = Number(payload?.chapter_no || 0)
  if (Number.isInteger(explicitNo) && explicitNo >= 1) {
    return {
      chapterNo: explicitNo,
      title: String(row?.title || firstHeadingOf(String(payload?.kernel_full_text || row?.summary || '')) || `第${explicitNo}章`),
    }
  }
  const relPath = String(payload?.kernel_rel_path || '')
  const fullText = String(payload?.kernel_full_text || row?.summary || '')
  const parsedNo = relPath ? parseChapterNoFromRelPath(relPath, fullText) : null
  if (parsedNo && parsedNo >= 1) {
    return {
      chapterNo: parsedNo,
      title: String(row?.title || firstHeadingOf(fullText) || `第${parsedNo}章`),
    }
  }
  if (String(row?.outline_type || '') === 'chapter') {
    const m = String(row?.title || '').match(/第\s*(\d+)\s*章/)
    if (m) return { chapterNo: Number(m[1]), title: String(row.title) }
  }
  return { chapterNo: null, title: String(row?.title || '') }
}

export async function syncMissingChaptersFromOutlines(
  ws: string,
  projectId: number,
): Promise<
  | {
      ok: true
      created_count: number
      created_chapters: Array<{ id: number; chapter_no: number; title: string; outline_id: number }>
      total_chapters: number
    }
  | { ok: false; status: 404; code: string; message: string }
> {
  const project = await getNovelProject(ws, projectId)
  if (!project) {
    return { ok: false, status: 404, code: 'PROJECT_NOT_FOUND', message: `项目 ${projectId} 不存在` }
  }
  const outlines = await listNovelOutlines(ws, projectId)
  const existingChapters = await listNovelChapters(ws, projectId)
  const existingNos = new Set(existingChapters.map((c: any) => Number(c.chapter_no)))

  const toCreate: Array<{ chapterNo: number; title: string; outlineId: number; outlineText: string }> = []
  const seenNos = new Set<number>()
  for (const outline of outlines) {
    const { chapterNo, title } = parseOutlineChapterMeta(outline)
    if (!chapterNo || existingNos.has(chapterNo) || seenNos.has(chapterNo)) continue
    seenNos.add(chapterNo)
    let outlineText = String(outline?.summary || '')
    try {
      const payload = typeof outline?.raw_payload === 'string' ? JSON.parse(outline.raw_payload) : (outline?.raw_payload || {})
      if (typeof payload?.kernel_full_text === 'string' && payload.kernel_full_text.trim()) {
        outlineText = payload.kernel_full_text
      }
    } catch {}
    toCreate.push({ chapterNo, title, outlineId: Number(outline.id), outlineText })
  }
  toCreate.sort((a, b) => a.chapterNo - b.chapterNo)

  const created: Array<{ id: number; chapter_no: number; title: string; outline_id: number }> = []
  if (toCreate.length > 0) {
    const db = openKernelDb(ws)
    try {
      db.exec('BEGIN IMMEDIATE')
      try {
        for (const item of toCreate) {
          const id = ensureEmptyChapterRow(ws, projectId, item.chapterNo, item.title, item.outlineId, db, item.outlineText)
          if (id) created.push({ id, chapter_no: item.chapterNo, title: item.title, outline_id: item.outlineId })
        }
        db.exec('COMMIT')
      } catch (err) {
        try { db.exec('ROLLBACK') } catch {}
        throw err
      }
    } finally {
      db.close()
    }
  }

  return {
    ok: true,
    created_count: created.length,
    created_chapters: created,
    total_chapters: existingChapters.length + created.length,
  }
}

export async function buildProjectStoryFlow(ws: string, projectId: number) {
  const [worlds, characters, outlines, chapters] = await Promise.all([
    listNovelWorldbuilding(ws, projectId),
    listNovelCharacters(ws, projectId),
    listNovelOutlines(ws, projectId),
    listNovelChapters(ws, projectId),
  ])
  const tracking = readProjectTrackingLedger(ws, projectId)
  const sortedChapters = [...chapters].sort((a: any, b: any) => Number(a.chapter_no) - Number(b.chapter_no))
  const writtenChapters = sortedChapters.filter((c: any) => chapterTextHasProse(String(c.chapter_text || '')))

  const chapterOutlineNos = new Set<number>()
  for (const outline of outlines) {
    const { chapterNo } = parseOutlineChapterMeta(outline)
    if (chapterNo) chapterOutlineNos.add(chapterNo)
  }
  const existingChapterNos = new Set(sortedChapters.map((c: any) => Number(c.chapter_no)))
  const unlinkedOutlineNos = [...chapterOutlineNos].filter(no => !existingChapterNos.has(no)).sort((a, b) => a - b)

  const nextEmpty = sortedChapters.find((c: any) => !chapterTextHasProse(String(c.chapter_text || ''))) || null
  const recentJobs = listKernelJobs(ws, { projectId })
  const activeJobs = recentJobs
    .filter(j => ['queued', 'running', 'awaiting_selection'].includes(j.status))
    .map(j => ({
      id: j.id,
      verb: j.verb,
      status: j.status,
      subject_type: j.subject_type,
      subject_id: j.subject_id,
      error_code: j.error_code,
      error_message: j.error_message,
      created_at: j.created_at,
      progress: getKernelJobProgress(ws, j.id),
    }))

  const latestFailed = recentJobs.find(j => j.status === 'failed') || null
  const supersededByCommit = latestFailed
    ? recentJobs.some(j =>
        j.status === 'committed'
        && String(j.verb) === String(latestFailed.verb)
        && Number(j.subject_id || 0) === Number(latestFailed.subject_id || 0)
        && String(j.created_at || '') >= String(latestFailed.created_at || ''),
      )
    : false
  const recentFailed = latestFailed && !supersededByCommit
    ? {
        id: latestFailed.id,
        verb: latestFailed.verb,
        subject_id: latestFailed.subject_id,
        error_code: latestFailed.error_code,
        error_message: latestFailed.error_message,
        finished_at: latestFailed.finished_at,
        progress: getKernelJobProgress(ws, latestFailed.id),
      }
    : null

  let recommendedAction: { key: string; label: string; reason: string }
  if (activeJobs.length > 0) {
    const first = activeJobs[0]
    recommendedAction = first.status === 'awaiting_selection'
      ? { key: 'review_candidate', label: '查看并采纳候选结果', reason: `任务 ${first.verb} 已生成候选，待你拍板采纳` }
      : { key: 'watch_active_job', label: '正在执行内核任务', reason: first.progress?.activity?.current_step || '内核任务运行中' }
  } else if (outlines.length === 0) {
    recommendedAction = { key: 'expand_outline', label: '先完善大纲与首批细纲', reason: '项目尚无细纲，建议在规划区扩纲或开书' }
  } else if (unlinkedOutlineNos.length > 0) {
    recommendedAction = {
      key: 'sync_outline_chapters',
      label: `一键按细纲补齐 ${unlinkedOutlineNos.length} 个空章`,
      reason: `第 ${unlinkedOutlineNos[0]}${unlinkedOutlineNos.length > 1 ? `~${unlinkedOutlineNos[unlinkedOutlineNos.length - 1]}` : ''} 章已有细纲但尚未建章`,
    }
  } else if (nextEmpty) {
    const hasOutline = Boolean(nextEmpty.outline_id) || chapterOutlineNos.has(Number(nextEmpty.chapter_no))
    recommendedAction = hasOutline
      ? { key: 'write_next_empty', label: `去写第 ${nextEmpty.chapter_no} 章`, reason: `第 ${nextEmpty.chapter_no} 章细纲已就绪，可直接内核写章` }
      : { key: 'expand_outline', label: `为第 ${nextEmpty.chapter_no} 章扩写细纲`, reason: `第 ${nextEmpty.chapter_no} 章缺少细纲` }
  } else {
    recommendedAction = { key: 'expand_outline', label: '扩写下一批细纲', reason: `当前 ${writtenChapters.length} 章已全部写完，建议扩写后续章节细纲` }
  }

  return {
    project_id: projectId,
    counts: {
      worldbuilding: worlds.length,
      characters: characters.length,
      outlines: outlines.length,
      chapter_outlines: chapterOutlineNos.size,
      chapters: sortedChapters.length,
      written_chapters: writtenChapters.length,
      unlinked_outline_chapters: unlinkedOutlineNos.length,
    },
    unlinked_outline_nos: unlinkedOutlineNos,
    next_empty_chapter: nextEmpty
      ? {
          id: Number(nextEmpty.id),
          chapter_no: Number(nextEmpty.chapter_no),
          title: String(nextEmpty.title || ''),
          has_outline: Boolean(nextEmpty.outline_id) || chapterOutlineNos.has(Number(nextEmpty.chapter_no)),
        }
      : null,
    tracking: {
      ...tracking.state_summary,
      stale_after_apply_review: tracking.stale_after_apply_review,
      latest_tracking_at: tracking.latest_tracking_at,
    },
    active_jobs: activeJobs,
    recent_failed_job: recentFailed,
    recommended_action: recommendedAction,
  }
}
