import type { Database } from 'bun:sqlite'
import type { NovelProjectRecord } from '../types'
import { openDb, ensureSqliteSchema } from '../db'
import { nowIso } from '../json'
import { ensureLegacyNovelStoreImportedForRead } from '../legacy-import'
import { normalizeProjectRecord, dedupById } from '../normalize'
import { projectFromRow } from '../row-mappers'
import { withNovelDbWrite, nextTableId, insertProjectRow, updateProjectRow } from '../sql-rows'
import { revisionTextHash } from '../revision-hash'

type ReferenceConfigMutation<T> = {
  projectId: number
  operation: string
  signal?: AbortSignal
  assertCurrentProject?: (current: NovelProjectRecord) => void
  assertMutationCanCommit?: (next: NovelProjectRecord) => void
  mutate: (currentConfig: Record<string, any>) => { referenceConfig: Record<string, any>; result: T }
}

type GenerationSourceMutation<T> = {
  projectId: number
  operation: string
  signal?: AbortSignal
  chapterGenerationSource: Record<string, any>
  proseGenerationSource: Record<string, any>
  assertCurrentProject?: (current: NovelProjectRecord) => void
  assertMutationCanCommit?: (next: NovelProjectRecord) => void
  result: T
}

const GENERATION_SOURCE_FIELDS = [
  'prose_generation_source',
  'chapter_generation_source',
] as const

function preserveGenerationSourceFields(
  current: Record<string, any>,
  candidate: Record<string, any>,
) {
  const next = { ...candidate }
  for (const field of GENERATION_SOURCE_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(current, field)) next[field] = current[field]
    else delete next[field]
  }
  return next
}

function throwIfMutationAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason || new Error('project reference-config mutation aborted')
}

function mutateProjectReferenceConfigRow<T>(db: Database, options: ReferenceConfigMutation<T>) {
  const row = db.query('SELECT * FROM projects WHERE id = ? LIMIT 1').get(options.projectId) as any
  if (!row) return null
  const current = projectFromRow(row)
  throwIfMutationAborted(options.signal)
  options.assertCurrentProject?.(current)
  throwIfMutationAborted(options.signal)
  const mutation = options.mutate({ ...(current.reference_config || {}) })
  throwIfMutationAborted(options.signal)
  const next = {
    ...current,
    reference_config: preserveGenerationSourceFields(
      current.reference_config || {},
      mutation.referenceConfig || {},
    ),
    updated_at: nowIso(),
  }
  updateProjectRow(db, next)
  throwIfMutationAborted(options.signal)
  options.assertMutationCanCommit?.(next)
  throwIfMutationAborted(options.signal)
  return { project: next, result: mutation.result }
}


export async function listNovelProjects(activeWorkspace: string) {
  await ensureLegacyNovelStoreImportedForRead(activeWorkspace)
  const db = openDb(activeWorkspace)
  try {
    ensureSqliteSchema(db)
    return dedupById((db.query('SELECT * FROM projects ORDER BY updated_at DESC').all() as any[]).map(projectFromRow))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  } finally {
    db.close()
  }
}

export async function createNovelProject(activeWorkspace: string, data: Partial<NovelProjectRecord>) {
  return withNovelDbWrite(activeWorkspace, db => {
    const project = normalizeProjectRecord(data, { id: nextTableId(db, 'projects') })
    insertProjectRow(db, project)
    return project
  })
}

export async function getNovelProject(activeWorkspace: string, id: number) {
  await ensureLegacyNovelStoreImportedForRead(activeWorkspace)
  const db = openDb(activeWorkspace)
  try {
    ensureSqliteSchema(db)
    const row = db.query('SELECT * FROM projects WHERE id = ? LIMIT 1').get(id) as any
    return row ? projectFromRow(row) : null
  } finally {
    db.close()
  }
}

export async function updateNovelProject(activeWorkspace: string, id: number, data: Partial<NovelProjectRecord>) {
  return withNovelDbWrite(activeWorkspace, db => {
    const row = db.query('SELECT * FROM projects WHERE id = ? LIMIT 1').get(id) as any
    if (!row) return null
    const current = projectFromRow(row)
    const normalized = normalizeProjectRecord(data, { ...current, id, updated_at: nowIso() })
    const next = {
      ...current,
      ...normalized,
      reference_config: preserveGenerationSourceFields(
        current.reference_config || {},
        normalized.reference_config || {},
      ),
      updated_at: nowIso(),
    }
    updateProjectRow(db, next)
    return next
  })
}

export async function mutateNovelProjectReferenceConfig<T>(
  activeWorkspace: string,
  options: ReferenceConfigMutation<T>,
): Promise<{ project: NovelProjectRecord; result: T } | null> {
  return withNovelDbWrite(activeWorkspace, db => {
    throwIfMutationAborted(options.signal)
    return mutateProjectReferenceConfigRow(db, options)
  }, options.operation)
}

export async function mutateNovelProjectGenerationSource<T>(
  activeWorkspace: string,
  options: GenerationSourceMutation<T>,
): Promise<{ project: NovelProjectRecord; result: T } | null> {
  return withNovelDbWrite(activeWorkspace, db => {
    const row = db.query('SELECT * FROM projects WHERE id = ? LIMIT 1').get(options.projectId) as any
    if (!row) return null
    const current = projectFromRow(row)
    throwIfMutationAborted(options.signal)
    options.assertCurrentProject?.(current)
    throwIfMutationAborted(options.signal)
    const next = {
      ...current,
      reference_config: {
        ...(current.reference_config || {}),
        chapter_generation_source: options.chapterGenerationSource,
        prose_generation_source: options.proseGenerationSource,
      },
      updated_at: nowIso(),
    }
    throwIfMutationAborted(options.signal)
    updateProjectRow(db, next)
    throwIfMutationAborted(options.signal)
    options.assertMutationCanCommit?.(next)
    throwIfMutationAborted(options.signal)
    return { project: next, result: options.result }
  }, options.operation)
}

export async function mutateNovelProjectReferenceConfigForChapterCandidate<T>(
  activeWorkspace: string,
  options: {
    projectId: number
    chapterId: number
    candidateHash: string
    operation: string
    signal?: AbortSignal
    mutate: (currentConfig: Record<string, any>) => { referenceConfig: Record<string, any>; result: T }
  },
): Promise<{ project: NovelProjectRecord; result: T } | null> {
  return withNovelDbWrite(activeWorkspace, db => {
    if (options.signal?.aborted) throw options.signal.reason || new Error('Story State update aborted')
    const chapter = db.query(`
      SELECT chapter_text FROM chapters
      WHERE id = ? AND project_id = ?
      LIMIT 1
    `).get(options.chapterId, options.projectId) as any
    if (!chapter || revisionTextHash(String(chapter.chapter_text || '')) !== options.candidateHash) {
      throw Object.assign(new Error('chapter text no longer matches Story State receipt'), {
        code: 'STORY_STATE_CANDIDATE_STALE',
      })
    }
    return mutateProjectReferenceConfigRow(db, options)
  }, options.operation)
}

export async function deleteNovelProject(activeWorkspace: string, projectId: number) {
  return withNovelDbWrite(activeWorkspace, db => {
    const project = db.query('SELECT id FROM projects WHERE id = ? LIMIT 1').get(projectId) as any
    if (!project) return false
    const hasKernelJobs = Boolean(
      db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kernel_jobs' LIMIT 1").get(),
    )
    if (hasKernelJobs) {
      db.query('DELETE FROM kernel_commits WHERE job_id IN (SELECT id FROM kernel_jobs WHERE project_id = ?)').run(projectId)
      db.query('DELETE FROM kernel_artifacts WHERE candidate_id IN (SELECT id FROM kernel_candidates WHERE job_id IN (SELECT id FROM kernel_jobs WHERE project_id = ?))').run(projectId)
      db.query('DELETE FROM kernel_candidates WHERE job_id IN (SELECT id FROM kernel_jobs WHERE project_id = ?)').run(projectId)
      db.query('DELETE FROM kernel_jobs WHERE project_id = ?').run(projectId)
    }
    db.query('DELETE FROM chapter_setting_usage WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM setting_entities WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM reviews WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM runs WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM chapter_versions WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM chapters WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM outlines WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM characters WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM worldbuilding WHERE project_id = ?').run(projectId)
    db.query('DELETE FROM projects WHERE id = ?').run(projectId)
    return true
  })
}
