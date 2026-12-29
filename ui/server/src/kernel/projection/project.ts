import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  getNovelChapter, listNovelChapters, listNovelCharacters, listNovelOutlines,
  listNovelReviewsByType, listNovelWorldbuilding,
} from '../../novel'
import {
  latestOhStoryReviewForChapter, ohStoryReviewMatchesChapterText, parseOhStoryReviewPayload,
} from '../../novel-writing/oh-story-core/review-match'
import type { KernelContract } from '../contracts/schema'
import { listCommittedTrackingDocPaths } from '../db'
import type { KernelPromptVars } from '../template'
import { chapterTextHasProse } from '../jobs/write-chapter-precheck'
import { writeContinueWindow } from '../jobs/write-continue-params'
import { chapterRelPath, padChapterNo, safeChapterTitle } from './naming'

const CHAPTER_LEVEL_MOUNTS = ['current_chapter', 'previous_chapter', 'review_report']

export type ProjectKernelSubjectInput = {
  workspace: string
  projectId: number
  chapterId: number
  contract: KernelContract
  projectDir: string
  subjectType?: 'chapter' | 'project' | 'pack'
  briefJson?: string
  verbParams?: Record<string, unknown>
}

function writeProjected(projectDir: string, relPath: string, content: string, files: string[]) {
  const target = join(projectDir, relPath)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
  files.push(relPath)
}

const SURGICAL_HEADER = [
  '# 改稿指令',
  '',
  '只落实下方审稿报告中的可执行「修改建议」。',
  '禁止整章重写、禁止风格通篇抛光、禁止改动与建议无关的段落。',
  '',
  '---',
  '',
].join('\n')

export function resolveKernelWordBand(briefJson: string): { target: number; min: number; max: number } {
  let brief: any = {}
  try { brief = JSON.parse(briefJson || '{}') } catch { brief = {} }
  const raw = String(brief.length_target || '').trim()
  const explicit = Number(brief.target_word_count || 0)
  let target = Number.isFinite(explicit) && explicit >= 800 ? Math.round(explicit) : 0
  if (!target && raw) {
    const customMatch = raw.match(/(\d{3,5})\s*字/)
    if (customMatch) {
      target = Math.max(800, Number(customMatch[1]))
    } else if (/word_target_mode\s*=\s*long/i.test(raw)) {
      target = 4500
    } else if (/word_target_mode\s*=\s*standard/i.test(raw)) {
      target = 3000
    } else if (/word_target_mode\s*=\s*short/i.test(raw)) {
      target = 2000
    }
  }
  if (!target) {
    return { target: 2400, min: 2000, max: 2800 }
  }
  const min = Math.max(1000, Math.round((target * 0.85) / 50) * 50)
  const max = Math.max(min + 400, Math.round((target * 1.15) / 50) * 50)
  return { target, min, max }
}

export function renderUserBriefMarkdown(briefJson: string): string {
  let brief: any = {}
  try { brief = JSON.parse(briefJson || '{}') } catch { brief = {} }
  const band = resolveKernelWordBand(briefJson)
  return [
    `# 创作创意`,
    ``,
    `书名方向：${String(brief.title || '（未定）')}`,
    `粗略分类标签：${String(brief.genre || '（未定）')}（请按下方创意的核心冲突、金手指爽点与读者期待选最匹配的主流派包，勿机械套标签）`,
    `目标平台：${String(brief.platform || '番茄（默认按网文快节奏黄金三章处理，若创意明确指定其他平台则以创意为准）')}`,
    `体量：${String(brief.length_target || '（未定）')}`,
    `单章字数校验区间：${band.min}~${band.max} 汉字（storyctl 校验与提交请统一传 --min-chars ${band.min} --max-chars ${band.max}）`,
    ``,
    `## 创意`,
    ``,
    String(brief.idea || '（空）'),
    ``,
    `## 约束`,
    ``,
    String(brief.constraints || '无'),
    ``,
  ].join('\n')
}

function parseWorldPayload(raw: unknown): any {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  try { return JSON.parse(String(raw || '{}')) } catch { return {} }
}

export async function projectKernelSubject(input: ProjectKernelSubjectInput): Promise<{ vars: KernelPromptVars; files: string[] }> {
  const { workspace, projectId, chapterId, contract, projectDir } = input
  const mounts = contract.projection.mounts
  if (mounts.includes('canvas_node')) {
    throw Object.assign(new Error('canvas_node projection is not implemented'), { code: 'CONTRACT_NOT_IMPLEMENTED' })
  }
  const subjectType = input.subjectType || 'chapter'
  if (subjectType === 'project' && mounts.some(m => CHAPTER_LEVEL_MOUNTS.includes(m))) {
    throw Object.assign(new Error('project subject cannot mount chapter-level projections'), { code: 'CONTRACT_INVALID' })
  }
  if (subjectType === 'pack' && mounts.some(m => CHAPTER_LEVEL_MOUNTS.includes(m))) {
    throw Object.assign(new Error('pack subject cannot mount chapter-level projections'), { code: 'CONTRACT_INVALID' })
  }
  if (subjectType === 'pack' && mounts.includes('continue_window')) {
    throw Object.assign(new Error('pack subject cannot mount continue_window'), { code: 'CONTRACT_INVALID' })
  }
  const chapter = subjectType === 'chapter' ? await getNovelChapter(workspace, chapterId, projectId) : null
  if (subjectType === 'chapter' && !chapter) throw Object.assign(new Error('chapter not found'), { code: 'CHAPTER_NOT_FOUND' })

  const files: string[] = []
  const pad = chapter ? padChapterNo(Number(chapter.chapter_no)) : ''
  const currentRel = chapter ? chapterRelPath(Number(chapter.chapter_no), String(chapter.title || '')) : ''
  let previousRel = ''
  let previous: any
  if (chapter) {
    const chapters = await listNovelChapters(workspace, projectId)
    previous = chapters
      .filter((item: any) => Number(item.chapter_no) < Number(chapter.chapter_no))
      .sort((a: any, b: any) => Number(b.chapter_no) - Number(a.chapter_no))[0]
  }

  if (chapter && mounts.includes('current_chapter')) {
    writeProjected(projectDir, currentRel, String(chapter.chapter_text || ''), files)
  }
  if (chapter && mounts.includes('previous_chapter') && previous) {
    previousRel = chapterRelPath(Number(previous.chapter_no), String(previous.title || ''))
    writeProjected(projectDir, previousRel, String(previous.chapter_text || ''), files)
  }
  if (mounts.includes('history_chapters')) {
    const allChapters = await listNovelChapters(workspace, projectId)
    const excludedNos = new Set<number>()
    if (chapter) excludedNos.add(Number(chapter.chapter_no))
    if (previous) excludedNos.add(Number(previous.chapter_no))
    if (mounts.includes('continue_window')) {
      const from = Number(input.verbParams?.from_chapter_no || 0)
      const count = Number(input.verbParams?.count || 0)
      if (from >= 1 && count >= 1) {
        for (const no of writeContinueWindow(from, count)) excludedNos.add(no)
      }
    }
    const maxChapterNo = chapter
      ? Number(chapter.chapter_no)
      : mounts.includes('continue_window') && Number(input.verbParams?.from_chapter_no || 0) >= 1
        ? Number(input.verbParams?.from_chapter_no)
        : Number.POSITIVE_INFINITY
    const writtenHistory = allChapters
      .filter((row: any) => {
        const no = Number(row.chapter_no)
        return no < maxChapterNo && !excludedNos.has(no) && chapterTextHasProse(String(row.chapter_text || ''))
      })
      .sort((a: any, b: any) => Number(a.chapter_no) - Number(b.chapter_no))
    if (writtenHistory.length > 0) {
      const indexLines = [
        '# 已写历史正文只读索引',
        '',
        '本目录仅供按需查阅早期伏笔、人物口吻与细节，禁止修改 `参考/` 下任何文件。',
        '',
      ]
      for (const row of writtenHistory) {
        const no = Number(row.chapter_no)
        const title = String(row.title || '')
        const text = String(row.chapter_text || '')
        const rel = `参考/已写正文/第${padChapterNo(no)}章_${safeChapterTitle(title)}.md`
        writeProjected(projectDir, rel, text, files)
        const summary = String(row.chapter_summary || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        indexLines.push(`- 第${padChapterNo(no)}章《${title || '未命名'}》（${text.length}字） -> \`${rel}\`${summary ? `：${summary}` : ''}`)
      }
      writeProjected(projectDir, '参考/已写正文/INDEX.md', indexLines.join('\n') + '\n', files)
    }
  }
  if (mounts.includes('outline')) {
    const outlines = await listNovelOutlines(workspace, projectId)
    const legacyRows: any[] = []
    for (const row of outlines) {
      const payload = parseWorldPayload((row as any).raw_payload)
      const relPath = String(payload.kernel_rel_path || '')
      if (relPath && !relPath.includes('..')) {
        writeProjected(projectDir, relPath, String(payload.kernel_full_text || row.summary || ''), files)
      } else {
        legacyRows.push(row)
      }
    }
    const master = legacyRows.filter((o: any) => String(o.outline_type || 'master') === 'master')
    const detail = legacyRows.filter((o: any) => String(o.outline_type || 'master') !== 'master')
    const renderOutline = (rows: any[]) => rows.map(o => `# ${o.title}\n\n${String(o.summary || '')}`.trim()).join('\n\n---\n\n') || '（空）'
    if (legacyRows.length) {
      writeProjected(projectDir, '大纲/总纲.md', renderOutline(master), files)
      writeProjected(projectDir, '大纲/细纲.md', renderOutline(detail), files)
    }
    if (chapter) {
      const chapterCard = (row: any) => [
        `# 第${padChapterNo(Number(row.chapter_no))}章 ${String(row.title || '')}`,
        `目标：${String(row.chapter_goal || '')}`,
        `概要：${String(row.chapter_summary || '')}`,
        `冲突：${String(row.conflict || '')}`,
        `章末钩子：${String(row.ending_hook || '')}`,
      ].join('\n')
      const canonicalCur = `大纲/细纲_第${pad}章.md`
      if (!files.includes(canonicalCur)) {
        writeProjected(projectDir, `大纲/第${pad}章.md`, chapterCard(chapter), files)
      }
      if (previous) {
        const prevPad = padChapterNo(Number(previous.chapter_no))
        const canonicalPrev = `大纲/细纲_第${prevPad}章.md`
        if (!files.includes(canonicalPrev)) {
          writeProjected(projectDir, `大纲/第${prevPad}章.md`, chapterCard(previous), files)
        }
      }
    }
  }
  if (mounts.includes('characters')) {
    for (const character of await listNovelCharacters(workspace, projectId)) {
      const body = [
        `# ${character.name}`,
        `定位：${String(character.role || '')}`,
        `动机：${String(character.motivation || '')}`,
        `目标：${String(character.goal || '')}`,
        `背景：${String(character.backstory || '')}`,
      ].join('\n')
      writeProjected(projectDir, `设定/角色/${safeChapterTitle(String(character.name || ''))}.md`, body, files)
    }
  }
  if (mounts.includes('world')) {
    const worlds = await listNovelWorldbuilding(workspace, projectId)
    const legacy: string[] = []
    let replayedWorldFile = false
    for (const w of worlds) {
      const payload = parseWorldPayload((w as any).raw_payload)
      const relPath = String(payload.kernel_rel_path || '')
      if (relPath && !relPath.includes('..')) {
        writeProjected(projectDir, relPath, String(payload.kernel_full_text || w.world_summary || ''), files)
        replayedWorldFile = true
      } else if (String(w.world_summary || '').trim()) {
        legacy.push(String(w.world_summary))
      }
    }
    if (!files.some(f => f === '设定/世界观.md')) {
      const legacyBody = legacy.join('\n\n').trim()
      if (legacyBody) writeProjected(projectDir, '设定/世界观.md', legacyBody, files)
      else if (!replayedWorldFile) writeProjected(projectDir, '设定/世界观.md', '（空）', files)
    }
  }
  let userBriefFile = ''
  if (mounts.includes('user_brief')) {
    userBriefFile = 'brief.md'
    writeProjected(projectDir, userBriefFile, renderUserBriefMarkdown(String(input.briefJson || '')), files)
  }
  if (mounts.includes('tracking')) {
    const docs = listCommittedTrackingDocPaths(workspace, projectId)
    if (docs.length) {
      for (const doc of docs) {
        const target = join(projectDir, doc.rel_path)
        if (existsSync(doc.vault_path) && !existsSync(target)) {
          mkdirSync(dirname(target), { recursive: true })
          copyFileSync(doc.vault_path, target)
          files.push(doc.rel_path)
        }
      }
    }
    if (!files.some(f => f === '追踪/伏笔.md')) {
      writeProjected(projectDir, '追踪/伏笔.md', '# 伏笔\n\n开放项：无\n', files)
    }
  }

  let reviewPath = ''
  if (chapter && mounts.includes('review_report')) {
    const reviews = await listNovelReviewsByType(workspace, projectId, 'oh_story_review')
    const review = latestOhStoryReviewForChapter(reviews, chapterId)
    if (!review) throw Object.assign(new Error('先对本稿重新审稿'), { code: 'OH_STORY_APPLY_NO_REVIEW' })
    if (!ohStoryReviewMatchesChapterText(review, String(chapter.chapter_text || ''))) {
      throw Object.assign(new Error('先对本稿重新审稿'), { code: 'OH_STORY_APPLY_STALE_REVIEW' })
    }
    const reportText = String(parseOhStoryReviewPayload(review).report_text || '')
    reviewPath = `审稿/第${pad}章.md`
    writeProjected(projectDir, reviewPath, reportText, files)
    if (contract.capability === 'rewrite') {
      writeProjected(projectDir, '改稿/指令.md', SURGICAL_HEADER + reportText, files)
    }
  }

  let continueChapterNo = ''
  let continueTitle = ''
  let continueScope = ''
  let continuePrevious = ''
  if (mounts.includes('continue_window')) {
    const from = Number(input.verbParams?.from_chapter_no || 0)
    const count = Number(input.verbParams?.count || 0)
    if (from >= 1 && count >= 1) {
      const chapters = await listNovelChapters(workspace, projectId)
      const windowRows = writeContinueWindow(from, count)
        .map(no => chapters.find((row: any) => Number(row.chapter_no) === no))
        .filter(Boolean)
      const rels: string[] = []
      const titles: string[] = []
      const chapterCard = (row: any) => [
        `# 第${padChapterNo(Number(row.chapter_no))}章 ${String(row.title || '')}`,
        `目标：${String(row.chapter_goal || '')}`,
        `概要：${String(row.chapter_summary || '')}`,
        `冲突：${String(row.conflict || '')}`,
        `章末钩子：${String(row.ending_hook || '')}`,
      ].join('\n')
      for (const row of windowRows) {
        const rel = chapterRelPath(Number(row.chapter_no), String(row.title || ''))
        rels.push(rel)
        titles.push(String(row.title || ''))
        writeProjected(projectDir, rel, '', files)
        const canonicalWin = `大纲/细纲_第${padChapterNo(Number(row.chapter_no))}章.md`
        if (!files.includes(canonicalWin)) {
          writeProjected(projectDir, `大纲/第${padChapterNo(Number(row.chapter_no))}章.md`, chapterCard(row), files)
        }
      }
      continueChapterNo = `${from}-${from + count - 1}`
      continueTitle = titles.join('、')
      continueScope = rels.join(', ')
    }
  }
  if (mounts.includes('continue_previous')) {
    const from = Number(input.verbParams?.from_chapter_no || 0)
    const chapters = await listNovelChapters(workspace, projectId)
    const previousRow = chapters
      .filter((row: any) => Number(row.chapter_no) < from && chapterTextHasProse(String(row.chapter_text || '')))
      .sort((a: any, b: any) => Number(b.chapter_no) - Number(a.chapter_no))[0]
    if (previousRow) {
      writeProjected(projectDir, '参考/上一章.md', String(previousRow.chapter_text || ''), files)
      continuePrevious = '参考/上一章.md'
    }
  }

  if (mounts.includes('adapt_skill')) {
    const skillId = String(input.verbParams?.skill_id || '')
    const source = join(workspace, '.mangaforge', 'writing-skill-packs', skillId)
    const skillMd = join(source, 'SKILL.md')
    if (!existsSync(skillMd)) {
      throw Object.assign(new Error(`SKILL.md missing for ${skillId}`), { code: 'SKILL_NOT_FOUND' })
    }
    mkdirSync(join(projectDir, 'skill'), { recursive: true })
    copyFileSync(skillMd, join(projectDir, 'skill', 'SKILL.md'))
    files.push('skill/SKILL.md')
    const references = join(source, 'references')
    if (existsSync(references)) {
      cpSync(references, join(projectDir, 'skill', 'references'), { recursive: true })
      files.push('skill/references')
    }
  }
  if (mounts.includes('verb_templates')) {
    const templatesDir = join(import.meta.dir, '..', 'verbs', 'templates')
    mkdirSync(join(projectDir, 'templates'), { recursive: true })
    for (const name of readdirSync(templatesDir).filter(n => n.endsWith('.json'))) {
      copyFileSync(join(templatesDir, name), join(projectDir, 'templates', name))
      files.push(`templates/${name}`)
    }
  }

  const wordBand = resolveKernelWordBand(String(input.briefJson || ''))
  const vars: KernelPromptVars = {
    scope_files: continueChapterNo ? continueScope : (chapter ? currentRel : ''),
    chapter_no: continueChapterNo || (chapter ? String(chapter.chapter_no) : ''),
    chapter_pad: chapter ? pad : '',
    chapter_title: continueChapterNo ? continueTitle : (chapter ? String(chapter.title || '') : ''),
    previous_chapter_file: continuePrevious || previousRel,
    report_path: chapter ? `审稿/第${pad}章.md` : '',
    review_path: reviewPath,
    skill_name: contract.skill_name,
    user_brief_file: userBriefFile,
    word_target_min: String(wordBand.min),
    word_target_max: String(wordBand.max),
  }
  return { vars, files }
}
