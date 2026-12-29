import { cleanChapterPlanTitle } from '../../novel/chapter-helpers'
import { openKernelDb } from '../db'

const SUMMARY_MAX = 4000

export function parseChapterNoFromRelPath(relPath: string, text = ''): number | null {
  const name = relPath.split('/').pop() || relPath
  const fromName = name.match(/第\s*(\d+)\s*章/)
  if (fromName) return Number(fromName[1])
  const heading = firstHeadingOf(text)
  const fromHeading = heading.match(/第\s*(\d+)\s*章/)
  if (fromHeading) return Number(fromHeading[1])
  return null
}

export function firstHeadingOf(text: string): string {
  const headings = [...String(text || '').matchAll(/^#+\s*(.+)$/gm)].map(m => m[1].trim()).filter(Boolean)
  if (headings.length === 0) return ''
  // oh-story chapter outlines start with `## 细纲（第 1 章）` followed by `### 第 1 章：章名`
  if (/^细纲\s*[（(]\s*第\s*\d+\s*章\s*[）)]$/.test(headings[0])) {
    const specific = headings.slice(1).find(h => /第\s*\d+\s*章/.test(h))
    if (specific) return specific
  }
  return headings[0]
}

export type BundledChapterOutlineSection = {
  chapterNo: number
  title: string
  relPath: string
  text: string
}

/**
 * oh-story frequently bundles multiple chapter outlines into a single file such as
 * `大纲/细纲_第001-010章.md` with `## 细纲（第1章）` / `### 第1章：标题` headings.
 * Split such bundled files into per-chapter outline sections so gates, domain upsert,
 * and chapter creation treat them identically to individual chapter outline files.
 */
export function splitBundledChapterOutlines(relPath: string, text: string): BundledChapterOutlineSection[] {
  if (parseChapterNoFromRelPath(relPath, text) !== null) return []
  const content = String(text || '')
  if (!content.trim()) return []

  const lines = content.split(/\r?\n/)
  const starts: Array<{ lineIdx: number; chapterNo: number; level: number; rawHeading: string }> = []
  const pattern = /^(#{2,3})\s*(?:细纲\s*[（(]\s*第\s*0*(\d+)\s*章\s*[）)]|第\s*0*(\d+)\s*章.*)$/
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(pattern)
    if (!match) continue
    const level = match[1].length
    const chapterNo = Number(match[2] || match[3])
    if (!Number.isInteger(chapterNo) || chapterNo <= 0) continue
    // If `## 细纲（第1章）` is immediately followed by `### 第1章：标题`, merge into one section.
    const prev = starts[starts.length - 1]
    if (prev && prev.chapterNo === chapterNo && i - prev.lineIdx <= 3) {
      prev.rawHeading = lines[i].replace(/^#+\s*/, '').trim()
      continue
    }
    starts.push({
      lineIdx: i,
      chapterNo,
      level,
      rawHeading: lines[i].replace(/^#+\s*/, '').trim(),
    })
  }
  if (starts.length === 0) return []

  const dir = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : '大纲'
  const sections: BundledChapterOutlineSection[] = []
  for (let i = 0; i < starts.length; i += 1) {
    const cur = starts[i]
    const endIdx = i + 1 < starts.length ? starts[i + 1].lineIdx : lines.length
    const slice = lines.slice(cur.lineIdx, endIdx).join('\n').trim()
    if (!slice) continue
    const title = cur.rawHeading || `第${cur.chapterNo}章`
    const pad = String(cur.chapterNo).padStart(3, '0')
    sections.push({
      chapterNo: cur.chapterNo,
      title,
      relPath: `${dir}/细纲_第${pad}章.md`,
      text: slice,
    })
  }
  return sections
}

type KernelDb = ReturnType<typeof openKernelDb>

function withDb<T>(ws: string, fn: (db: KernelDb) => T, db?: KernelDb): T {
  if (db) return fn(db)
  const opened = openKernelDb(ws)
  try { return fn(opened) } finally { opened.close() }
}

export function upsertWorldDoc(ws: string, projectId: number, relPath: string, text: string, db?: KernelDb): number {
  return withDb(ws, conn => {
    const summary = text.length > SUMMARY_MAX ? text.slice(0, SUMMARY_MAX) : text
    const payload = JSON.stringify({ kernel_rel_path: relPath, kernel_full_text: text })
    const existing = conn.query(`
      SELECT id FROM worldbuilding WHERE project_id = ? AND json_extract(raw_payload, '$.kernel_rel_path') = ?
    `).get(projectId, relPath) as any
    if (existing) {
      conn.query(`UPDATE worldbuilding SET world_summary = ?, raw_payload = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(summary, payload, existing.id)
      return Number(existing.id)
    }
    conn.query(`INSERT INTO worldbuilding (project_id, world_summary, raw_payload) VALUES (?,?,?)`)
      .run(projectId, summary, payload)
    return Number((conn.query('SELECT last_insert_rowid() AS id').get() as any).id)
  }, db)
}

export function upsertCharacterSheet(ws: string, projectId: number, relPath: string, text: string, db?: KernelDb): number {
  return withDb(ws, conn => {
    const stem = (relPath.split('/').pop() || '').replace(/\.md$/i, '')
    const name = firstHeadingOf(text) || stem || '未命名'
    const payload = JSON.stringify({ kernel_rel_path: relPath })
    const existing = conn.query(`
      SELECT id FROM characters WHERE project_id = ? AND json_extract(raw_payload, '$.kernel_rel_path') = ?
    `).get(projectId, relPath) as any
    if (existing) {
      conn.query(`UPDATE characters SET name = ?, backstory = ?, raw_payload = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(name, text, payload, existing.id)
      return Number(existing.id)
    }
    conn.query(`INSERT INTO characters (project_id, name, backstory, raw_payload) VALUES (?,?,?,?)`)
      .run(projectId, name, text, payload)
    return Number((conn.query('SELECT last_insert_rowid() AS id').get() as any).id)
  }, db)
}

export function upsertOutlineDoc(ws: string, projectId: number, relPath: string, text: string, db?: KernelDb): { outlineId: number; chapterNo: number | null } {
  return withDb(ws, conn => {
    const chapterNo = parseChapterNoFromRelPath(relPath, text)
    const outlineType = chapterNo === null ? 'master' : 'chapter'
    const title = firstHeadingOf(text) || (relPath.split('/').pop() || relPath).replace(/\.md$/i, '')
    const summary = text.length > SUMMARY_MAX ? text.slice(0, SUMMARY_MAX) : text
    const payload = JSON.stringify({ kernel_rel_path: relPath, kernel_full_text: text, ...(chapterNo === null ? {} : { chapter_no: chapterNo }) })
    const byPath = conn.query(`
      SELECT id FROM outlines WHERE project_id = ? AND json_extract(raw_payload, '$.kernel_rel_path') = ?
    `).get(projectId, relPath) as any
    const byChapter = !byPath && chapterNo !== null
      ? conn.query(`SELECT id FROM outlines WHERE project_id = ? AND json_extract(raw_payload, '$.chapter_no') = ?`).get(projectId, chapterNo) as any
      : null
    const byTitle = !byPath && !byChapter
      ? conn.query(`SELECT id FROM outlines WHERE project_id = ? AND title = ?`).get(projectId, title) as any
      : null
    const existing = byPath || byChapter || byTitle
    if (existing) {
      conn.query(`UPDATE outlines SET outline_type = ?, title = ?, summary = ?, raw_payload = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(outlineType, title, summary, payload, existing.id)
      return { outlineId: Number(existing.id), chapterNo }
    }
    conn.query(`INSERT INTO outlines (project_id, outline_type, title, summary, raw_payload) VALUES (?,?,?,?,?)`)
      .run(projectId, outlineType, title, summary, payload)
    return { outlineId: Number((conn.query('SELECT last_insert_rowid() AS id').get() as any).id), chapterNo }
  }, db)
}

export function extractChapterMetaFromOutline(text: string): {
  chapter_goal: string
  chapter_summary: string
  conflict: string
  ending_hook: string
} {
  const src = String(text || '')
  const pick = (patterns: RegExp[]) => {
    for (const re of patterns) {
      const m = src.match(re)
      if (m && m[1]?.trim()) return m[1].trim()
    }
    return ''
  }
  const coreEvent = pick([
    /^\s*[-*]\s*(?:\*\*)?核心事件(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?主线推进(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?起因(?:\*\*)?[：:]\s*(.+)$/m,
  ])
  const goal = pick([
    /^\s*[-*]\s*(?:\*\*)?主角目标(?:\/关键选择)?(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?(?:章节|核心)?目标(?:\*\*)?[：:]\s*(.+)$/m,
  ]) || coreEvent
  const conflict = pick([
    /^\s*[-*]\s*(?:\*\*)?(?:核心)?冲突(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?卡点(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?转折(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?高潮(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?爽点(?:\*\*)?[：:]\s*(.+)$/m,
  ]) || coreEvent
  const endingHook = pick([
    /^\s*[-*]\s*(?:\*\*)?结尾设定(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?(?:结尾|章末|收尾)钩子(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?结尾(?:\*\*)?[：:]\s*(.+)$/m,
    /^\s*[-*]\s*(?:\*\*)?章首钩子(?:\*\*)?[：:]\s*(.+)$/m,
  ])
  const fallbackSummary = src
    .replace(/^#+\s*.*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 260)
  return {
    chapter_goal: goal || fallbackSummary.slice(0, 120),
    chapter_summary: coreEvent || fallbackSummary,
    conflict: conflict || coreEvent || fallbackSummary.slice(0, 120),
    ending_hook: endingHook || coreEvent.slice(0, 120),
  }
}

export function ensureEmptyChapterRow(
  ws: string,
  projectId: number,
  chapterNo: number,
  title: string,
  outlineId: number,
  db?: KernelDb,
  outlineText = '',
): number | null {
  return withDb(ws, conn => {
    const existing = conn.query(`SELECT id FROM chapters WHERE project_id = ? AND chapter_no = ?`).get(projectId, chapterNo) as any
    if (existing) return null
    const meta = outlineText ? extractChapterMetaFromOutline(outlineText) : {
      chapter_goal: '',
      chapter_summary: '',
      conflict: '',
      ending_hook: '',
    }
    conn.query(`INSERT INTO chapters (project_id, outline_id, chapter_no, title, chapter_goal, chapter_summary, conflict, ending_hook, chapter_text) VALUES (?,?,?,?,?,?,?,?,'')`)
      .run(
        projectId,
        outlineId,
        chapterNo,
        cleanChapterPlanTitle(chapterNo, title),
        meta.chapter_goal,
        meta.chapter_summary,
        meta.conflict,
        meta.ending_hook,
      )
    return Number((conn.query('SELECT last_insert_rowid() AS id').get() as any).id)
  }, db)
}
