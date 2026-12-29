// ui/server/src/kernel/jobs/tracking-ledger.ts
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { getNovelProject } from '../../novel'
import { openKernelDb } from '../db'
import { kernelVaultDir } from '../paths'
import {
  insertKernelArtifact,
  insertKernelCandidate,
  insertKernelCommit,
  insertKernelJob,
} from './repo'

export type TrackingLedgerFile = {
  rel_path: string
  content: string
  byte_size: number
  sha256: string
  updated_at: string
  source_verb: string
  source_job_id: string
}

export type ProjectTrackingLedger = {
  project_id: number
  files: TrackingLedgerFile[]
  state_json: Record<string, unknown> | null
  state_summary: {
    has_state_json: boolean
    last_committed_chapter: number | null
    state_revision: number | null
    file_count: number
  }
  stale_after_apply_review: boolean
  latest_tracking_at: string | null
  latest_apply_review_at: string | null
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function normalizeTrackingRelPath(raw: string): { ok: true; relPath: string } | { ok: false; message: string } {
  const normalized = String(raw || '').trim().replaceAll('\\', '/')
  if (!normalized.startsWith('追踪/')) {
    return { ok: false, message: `追踪文件路径必须以 追踪/ 开头：${raw}` }
  }
  const rest = normalized.slice('追踪/'.length)
  if (!rest || rest.endsWith('/')) {
    return { ok: false, message: `追踪文件路径不能为空目录：${raw}` }
  }
  const parts = normalized.split('/')
  if (parts.some(part => !part || part === '.' || part === '..' || /[:*?"<>|]/.test(part))) {
    return { ok: false, message: `追踪文件路径包含非法片段：${raw}` }
  }
  return { ok: true, relPath: normalized }
}

export function readProjectTrackingLedger(ws: string, projectId: number): ProjectTrackingLedger {
  const db = openKernelDb(ws)
  try {
    const rows = db.query(`
      SELECT a.rel_path AS rel_path,
             a.vault_path AS vault_path,
             a.sha256 AS sha256,
             a.byte_size AS byte_size,
             c.created_at AS created_at,
             j.verb AS verb,
             j.id AS job_id
      FROM kernel_artifacts a
      JOIN kernel_commits c ON c.candidate_id = a.candidate_id
      JOIN kernel_jobs j ON j.id = c.job_id
      WHERE j.project_id = ? AND a.artifact_kind = 'tracking_doc'
      ORDER BY c.created_at DESC, a.rowid DESC
    `).all(projectId) as Array<{
      rel_path: string
      vault_path: string
      sha256: string
      byte_size: number
      created_at: string
      verb: string
      job_id: string
    }>

    const seen = new Set<string>()
    const files: TrackingLedgerFile[] = []
    for (const row of rows) {
      const rel = String(row.rel_path || '').replaceAll('\\', '/')
      if (!rel || seen.has(rel)) continue
      seen.add(rel)
      let content = ''
      if (row.vault_path && existsSync(row.vault_path)) {
        try { content = readFileSync(row.vault_path, 'utf8') } catch { content = '' }
      }
      files.push({
        rel_path: rel,
        content,
        byte_size: Buffer.byteLength(content, 'utf8'),
        sha256: row.sha256 || sha256Hex(content),
        updated_at: String(row.created_at || ''),
        source_verb: String(row.verb || ''),
        source_job_id: String(row.job_id || ''),
      })
    }

    files.sort((a, b) => {
      if (a.rel_path === '追踪/_tracking-state.json') return -1
      if (b.rel_path === '追踪/_tracking-state.json') return 1
      return a.rel_path.localeCompare(b.rel_path)
    })

    const stateFile = files.find(f => f.rel_path === '追踪/_tracking-state.json')
    let stateJson: Record<string, unknown> | null = null
    if (stateFile?.content.trim()) {
      try {
        const parsed = JSON.parse(stateFile.content)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          stateJson = parsed as Record<string, unknown>
        }
      } catch {
        stateJson = null
      }
    }

    const latestTrackingRow = db.query(`
      SELECT MAX(c.created_at) AS ts
      FROM kernel_artifacts a
      JOIN kernel_commits c ON c.candidate_id = a.candidate_id
      JOIN kernel_jobs j ON j.id = c.job_id
      WHERE j.project_id = ? AND a.artifact_kind = 'tracking_doc'
    `).get(projectId) as { ts: string | null } | null

    const latestApplyRow = db.query(`
      SELECT MAX(c.created_at) AS ts
      FROM kernel_commits c
      JOIN kernel_jobs j ON j.id = c.job_id
      WHERE j.project_id = ? AND j.verb = 'apply_review'
    `).get(projectId) as { ts: string | null } | null

    const latestTrackingAt = latestTrackingRow?.ts || null
    const latestApplyReviewAt = latestApplyRow?.ts || null
    const staleAfterApplyReview = Boolean(
      latestApplyReviewAt && (!latestTrackingAt || latestApplyReviewAt > latestTrackingAt),
    )

    const lastCh = stateJson?.last_committed_chapter ?? stateJson?.last_chapter
    const rev = stateJson?.state_revision
    return {
      project_id: projectId,
      files,
      state_json: stateJson,
      state_summary: {
        has_state_json: Boolean(stateJson),
        last_committed_chapter: typeof lastCh === 'number' && Number.isFinite(lastCh) ? lastCh : null,
        state_revision: typeof rev === 'number' && Number.isFinite(rev) ? rev : null,
        file_count: files.length,
      },
      stale_after_apply_review: staleAfterApplyReview,
      latest_tracking_at: latestTrackingAt,
      latest_apply_review_at: latestApplyReviewAt,
    }
  } finally {
    db.close()
  }
}

export async function saveManualTrackingFix(
  ws: string,
  projectId: number,
  input: {
    files: Array<{ rel_path: string; content: string }>
    note?: string
  },
): Promise<
  | { ok: true; job_id: string; saved_paths: string[]; ledger: ProjectTrackingLedger }
  | { ok: false; status: 400 | 404; code: string; message: string }
> {
  const project = await getNovelProject(ws, projectId)
  if (!project) {
    return { ok: false, status: 404, code: 'PROJECT_NOT_FOUND', message: `项目 ${projectId} 不存在` }
  }
  const rawFiles = Array.isArray(input?.files) ? input.files : []
  if (rawFiles.length === 0 || rawFiles.length > 50) {
    return { ok: false, status: 400, code: 'TRACKING_FIX_INVALID', message: '至少提交 1 份且不超过 50 份追踪文件' }
  }

  const normalizedFiles: Array<{ relPath: string; content: string }> = []
  const seen = new Set<string>()
  for (const item of rawFiles) {
    const checked = normalizeTrackingRelPath(String(item?.rel_path || ''))
    if (!checked.ok) {
      return { ok: false, status: 400, code: 'TRACKING_PATH_INVALID', message: checked.message }
    }
    if (seen.has(checked.relPath)) {
      return { ok: false, status: 400, code: 'TRACKING_FIX_INVALID', message: `重复的追踪文件路径：${checked.relPath}` }
    }
    seen.add(checked.relPath)
    const content = String(item?.content ?? '')
    if (!content.trim()) {
      return { ok: false, status: 400, code: 'TRACKING_CONTENT_EMPTY', message: `追踪文件内容不能为空：${checked.relPath}` }
    }
    if (checked.relPath === '追踪/_tracking-state.json') {
      try {
        const parsed = JSON.parse(content)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, status: 400, code: 'TRACKING_JSON_INVALID', message: '追踪/_tracking-state.json 必须是 JSON 对象' }
        }
      } catch (error: any) {
        return { ok: false, status: 400, code: 'TRACKING_JSON_INVALID', message: `追踪/_tracking-state.json 不是合法 JSON：${String(error?.message || error)}` }
      }
    }
    normalizedFiles.push({ relPath: checked.relPath, content })
  }

  const jobId = `job-trackfix-${crypto.randomUUID()}`
  const candidateId = `cand-trackfix-${crypto.randomUUID()}`
  const note = String(input?.note || '作者手动纠偏追踪账本').trim().slice(0, 200)
  const now = new Date().toISOString()

  insertKernelJob(ws, {
    id: jobId,
    project_id: projectId,
    workspace_scope: 'novel',
    title: note,
    status: 'committed',
    capability: 'attachment',
    subject_type: 'project',
    subject_id: projectId,
    model_provider_id: 'manual',
    model_id: null,
    error_code: '',
    error_message: '',
    verb: 'manual_tracking_fix',
    verb_params: JSON.stringify({ note }),
    subject_key: '',
    brief_json: '',
  })
  insertKernelCandidate(ws, {
    id: candidateId,
    job_id: jobId,
    contract_id: 'mangaforge.tracking.manual-fix',
    pack_id: 'mangaforge',
    pack_revision: 'manual',
    skill_name: 'manual-tracking-fix',
    status: 'committed',
  })

  for (const file of normalizedFiles) {
    const artifactId = `art-${crypto.randomUUID()}`
    const dir = join(kernelVaultDir(ws), artifactId)
    mkdirSync(dir, { recursive: true })
    const vaultPath = join(dir, basename(file.relPath))
    writeFileSync(vaultPath, file.content, 'utf8')
    insertKernelArtifact(ws, {
      id: artifactId,
      candidate_id: candidateId,
      artifact_kind: 'tracking_doc',
      rel_path: file.relPath,
      sha256: sha256Hex(file.content),
      byte_size: Buffer.byteLength(file.content, 'utf8'),
      vault_path: vaultPath,
      metadata: JSON.stringify({ manual_fix: true, note, saved_at: now }),
    })
  }

  insertKernelCommit(ws, {
    id: `commit-${crypto.randomUUID()}`,
    job_id: jobId,
    candidate_id: candidateId,
    domain_table: 'tracking_ledger',
    domain_row_id: projectId,
  })

  return {
    ok: true,
    job_id: jobId,
    saved_paths: normalizedFiles.map(f => f.relPath),
    ledger: readProjectTrackingLedger(ws, projectId),
  }
}
