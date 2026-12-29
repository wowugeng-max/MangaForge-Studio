// ui/server/src/novel-writing/oh-story-core/updater.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { listKernelJobsByStatuses } from '../../kernel/jobs/repo'
import {
  installWritingSkillPackFromGitHub,
  parseWritingSkillGitHubUrl,
  resolveWritingSkillHeadRevision,
} from '../writing-skills/install-github'
import { listInstalledWritingSkillPacks } from '../writing-skills/installed-store'
import { installOhStoryCoreSuite } from './install'
import {
  hasOhStoryReviewerAgents,
  hasStoryDeslopScripts,
  loadOhStoryCoreSuite,
} from './store'
import { OH_STORY_CORE_SOURCE_URL } from './types'

export const DEFAULT_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000 // 6 hours
export const MIN_UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes
export const MAX_UPDATE_CHECK_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days

export type SkillUpdatePolicy = {
  auto_check: boolean
  auto_update: boolean
  check_interval_ms: number
}

export type OhStoryCoreUpdateStatus = {
  installed: boolean
  source_url: string
  current_revision: string
  latest_revision: string
  update_available: boolean
  incomplete_install: boolean
  agents_version: number | null
  installed_at: string
  error?: string
}

export type WritingSkillUpdateItem = {
  id: string
  label: string
  source_url: string
  current_revision: string
  latest_revision: string
  update_available: boolean
  error?: string
}

export type SkillUpdateSnapshot = {
  policy: SkillUpdatePolicy
  last_checked_at: string | null
  last_updated_at: string | null
  last_result: 'idle' | 'up_to_date' | 'update_available' | 'updated' | 'deferred_busy' | 'error'
  last_error: string
  oh_story_core: OhStoryCoreUpdateStatus
  writing_skills: WritingSkillUpdateItem[]
}

const DEFAULT_POLICY: SkillUpdatePolicy = {
  auto_check: true,
  auto_update: true,
  check_interval_ms: DEFAULT_UPDATE_CHECK_INTERVAL_MS,
}

export function skillUpdateStatePath(workspace: string): string {
  return join(resolve(String(workspace || '')), '.mangaforge', 'skill-update-state.json')
}

export function normalizeSkillUpdatePolicy(raw: Partial<SkillUpdatePolicy> | null | undefined): SkillUpdatePolicy {
  const intervalRaw = Number(raw?.check_interval_ms)
  const checkInterval = Number.isFinite(intervalRaw)
    ? Math.min(MAX_UPDATE_CHECK_INTERVAL_MS, Math.max(MIN_UPDATE_CHECK_INTERVAL_MS, Math.trunc(intervalRaw)))
    : DEFAULT_POLICY.check_interval_ms
  return {
    auto_check: typeof raw?.auto_check === 'boolean' ? raw.auto_check : DEFAULT_POLICY.auto_check,
    auto_update: typeof raw?.auto_update === 'boolean' ? raw.auto_update : DEFAULT_POLICY.auto_update,
    check_interval_ms: checkInterval,
  }
}

function readStoredState(workspace: string): Partial<SkillUpdateSnapshot> {
  const path = skillUpdateStatePath(workspace)
  if (!existsSync(path)) return {}
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeStoredState(workspace: string, snapshot: SkillUpdateSnapshot): void {
  const path = skillUpdateStatePath(workspace)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
}

function buildLocalOhStoryStatus(workspace: string, previous?: Partial<OhStoryCoreUpdateStatus>): OhStoryCoreUpdateStatus {
  const suite = loadOhStoryCoreSuite(workspace)
  const installed = Boolean(suite)
  const currentRevision = suite?.revision || ''
  const incomplete = installed && (!hasStoryDeslopScripts(workspace) || !hasOhStoryReviewerAgents(workspace))
  const latestRevision = previous?.latest_revision || ''
  const updateAvailable = !installed
    || incomplete
    || Boolean(latestRevision && currentRevision && latestRevision !== currentRevision)
  return {
    installed,
    source_url: suite?.source_url || OH_STORY_CORE_SOURCE_URL,
    current_revision: currentRevision,
    latest_revision: latestRevision,
    update_available: updateAvailable,
    incomplete_install: incomplete,
    agents_version: typeof suite?.agents_version === 'number' ? suite.agents_version : null,
    installed_at: suite?.installed_at || '',
    ...(previous?.error ? { error: previous.error } : {}),
  }
}

export async function loadSkillUpdateSnapshot(workspace: string): Promise<SkillUpdateSnapshot> {
  const stored = readStoredState(workspace)
  const policy = normalizeSkillUpdatePolicy(stored.policy)
  const installedSkills = await listInstalledWritingSkillPacks(workspace).catch(() => [])
  const prevById = new Map<string, WritingSkillUpdateItem>()
  for (const item of Array.isArray(stored.writing_skills) ? stored.writing_skills : []) {
    if (item?.id) prevById.set(item.id, item)
  }
  const writingSkills: WritingSkillUpdateItem[] = installedSkills.map(pack => {
    const prev = prevById.get(pack.id)
    const latest = prev?.latest_revision || ''
    return {
      id: pack.id,
      label: pack.label,
      source_url: pack.source_url,
      current_revision: pack.revision,
      latest_revision: latest,
      update_available: Boolean(latest && latest !== pack.revision),
      ...(prev?.error ? { error: prev.error } : {}),
    }
  })

  return {
    policy,
    last_checked_at: typeof stored.last_checked_at === 'string' ? stored.last_checked_at : null,
    last_updated_at: typeof stored.last_updated_at === 'string' ? stored.last_updated_at : null,
    last_result: stored.last_result || 'idle',
    last_error: typeof stored.last_error === 'string' ? stored.last_error : '',
    oh_story_core: buildLocalOhStoryStatus(workspace, stored.oh_story_core),
    writing_skills: writingSkills,
  }
}

export async function saveSkillUpdatePolicy(
  workspace: string,
  patch: Partial<SkillUpdatePolicy>,
): Promise<SkillUpdateSnapshot> {
  const current = await loadSkillUpdateSnapshot(workspace)
  const next: SkillUpdateSnapshot = {
    ...current,
    policy: normalizeSkillUpdatePolicy({ ...current.policy, ...patch }),
  }
  writeStoredState(workspace, next)
  return next
}

export function countActiveKernelJobs(workspace: string): number {
  try {
    return listKernelJobsByStatuses(workspace, ['queued', 'running']).length
  } catch {
    return 0
  }
}

const inFlightByWorkspace = new Map<string, Promise<any>>()

async function withWorkspaceUpdateLock<T>(workspace: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(String(workspace || ''))
  const existing = inFlightByWorkspace.get(key)
  if (existing) {
    await existing.catch(() => {})
  }
  const task = fn()
  inFlightByWorkspace.set(key, task)
  try {
    return await task
  } finally {
    if (inFlightByWorkspace.get(key) === task) {
      inFlightByWorkspace.delete(key)
    }
  }
}

export type CheckSkillUpdatesOptions = {
  fetchImpl?: typeof fetch
  now?: () => string
  autoApply?: boolean
  countBusyJobs?: (workspace: string) => number
}

export async function checkSkillUpdates(
  workspace: string,
  opts: CheckSkillUpdatesOptions = {},
): Promise<{
  snapshot: SkillUpdateSnapshot
  updated_targets: string[]
  deferred_busy: boolean
}> {
  return withWorkspaceUpdateLock(workspace, async () => {
    const fetchImpl = opts.fetchImpl ?? fetch
    const now = (opts.now || (() => new Date().toISOString()))()
    const current = await loadSkillUpdateSnapshot(workspace)

    // 1. Check oh-story-core upstream HEAD
    let ohStoryStatus = buildLocalOhStoryStatus(workspace)
    const errors: string[] = []
    try {
      const source = parseWritingSkillGitHubUrl(ohStoryStatus.source_url || OH_STORY_CORE_SOURCE_URL)
      const latestRev = await resolveWritingSkillHeadRevision(source, fetchImpl)
      ohStoryStatus = {
        ...ohStoryStatus,
        latest_revision: latestRev,
        update_available: !ohStoryStatus.installed
          || ohStoryStatus.incomplete_install
          || ohStoryStatus.current_revision !== latestRev,
        error: undefined,
      }
    } catch (error: any) {
      const msg = String(error?.message || error)
      ohStoryStatus = { ...ohStoryStatus, error: msg }
      errors.push(`oh-story-core: ${msg}`)
    }

    // 2. Check installed third-party writing skills
    const installedSkills = await listInstalledWritingSkillPacks(workspace).catch(() => [])
    const writingSkills: WritingSkillUpdateItem[] = []
    for (const pack of installedSkills) {
      try {
        const source = parseWritingSkillGitHubUrl(pack.source_url)
        const latestRev = await resolveWritingSkillHeadRevision(source, fetchImpl)
        writingSkills.push({
          id: pack.id,
          label: pack.label,
          source_url: pack.source_url,
          current_revision: pack.revision,
          latest_revision: latestRev,
          update_available: latestRev !== pack.revision,
        })
      } catch (error: any) {
        const msg = String(error?.message || error)
        writingSkills.push({
          id: pack.id,
          label: pack.label,
          source_url: pack.source_url,
          current_revision: pack.revision,
          latest_revision: '',
          update_available: false,
          error: msg,
        })
        errors.push(`${pack.id}: ${msg}`)
      }
    }

    const anyUpdate = ohStoryStatus.update_available || writingSkills.some(item => item.update_available)
    const shouldAutoApply = opts.autoApply ?? current.policy.auto_update
    let updatedTargets: string[] = []
    let deferredBusy = false
    let lastUpdatedAt = current.last_updated_at
    let lastResult: SkillUpdateSnapshot['last_result'] = errors.length && !anyUpdate
      ? 'error'
      : anyUpdate
        ? 'update_available'
        : 'up_to_date'

    if (anyUpdate && shouldAutoApply) {
      const busy = (opts.countBusyJobs || countActiveKernelJobs)(workspace)
      if (busy > 0) {
        deferredBusy = true
        lastResult = 'deferred_busy'
      } else {
        const applied = await applyUpdatesUnlocked(workspace, {
          target: 'all',
          fetchImpl,
          now,
          ohStoryStatus,
          writingSkills,
        })
        updatedTargets = applied.updatedTargets
        ohStoryStatus = applied.ohStoryStatus
        writingSkills.splice(0, writingSkills.length, ...applied.writingSkills)
        if (applied.errors.length) errors.push(...applied.errors)
        if (updatedTargets.length > 0) {
          lastUpdatedAt = now
          lastResult = 'updated'
        } else if (applied.errors.length > 0) {
          lastResult = 'error'
        }
      }
    }

    const snapshot: SkillUpdateSnapshot = {
      policy: current.policy,
      last_checked_at: now,
      last_updated_at: lastUpdatedAt,
      last_result: lastResult,
      last_error: errors.join('；'),
      oh_story_core: ohStoryStatus,
      writing_skills: writingSkills,
    }
    writeStoredState(workspace, snapshot)
    return { snapshot, updated_targets: updatedTargets, deferred_busy: deferredBusy }
  })
}

async function applyUpdatesUnlocked(
  workspace: string,
  input: {
    target: 'all' | 'oh-story-core' | 'writing-skills'
    skillId?: string
    fetchImpl: typeof fetch
    now: string
    ohStoryStatus: OhStoryCoreUpdateStatus
    writingSkills: WritingSkillUpdateItem[]
  },
): Promise<{
  updatedTargets: string[]
  ohStoryStatus: OhStoryCoreUpdateStatus
  writingSkills: WritingSkillUpdateItem[]
  errors: string[]
}> {
  const updatedTargets: string[] = []
  const errors: string[] = []
  let ohStoryStatus = { ...input.ohStoryStatus }
  const writingSkills = input.writingSkills.map(item => ({ ...item }))

  if (input.target === 'all' || input.target === 'oh-story-core') {
    if (ohStoryStatus.update_available || input.target === 'oh-story-core') {
      try {
        await installOhStoryCoreSuite(workspace, { fetchImpl: input.fetchImpl, now: input.now })
        const fresh = buildLocalOhStoryStatus(workspace)
        ohStoryStatus = {
          ...fresh,
          latest_revision: fresh.current_revision || ohStoryStatus.latest_revision,
          update_available: false,
          error: undefined,
        }
        updatedTargets.push('oh-story-core')
      } catch (error: any) {
        const msg = String(error?.message || error)
        ohStoryStatus = { ...ohStoryStatus, error: msg }
        errors.push(`oh-story-core: ${msg}`)
      }
    }
  }

  if (input.target === 'all' || input.target === 'writing-skills') {
    for (let i = 0; i < writingSkills.length; i += 1) {
      const item = writingSkills[i]
      if (input.skillId && item.id !== input.skillId) continue
      if (!input.skillId && !item.update_available) continue
      try {
        const installed = await installWritingSkillPackFromGitHub({
          url: item.source_url,
          workspace,
          fetchImpl: input.fetchImpl,
        })
        writingSkills[i] = {
          ...item,
          current_revision: installed.revision,
          latest_revision: installed.revision,
          update_available: false,
          error: undefined,
        }
        updatedTargets.push(item.id)
      } catch (error: any) {
        const msg = String(error?.message || error)
        writingSkills[i] = { ...item, error: msg }
        errors.push(`${item.id}: ${msg}`)
      }
    }
  }

  return { updatedTargets, ohStoryStatus, writingSkills, errors }
}

export async function applySkillUpdates(
  workspace: string,
  opts: {
    target?: 'all' | 'oh-story-core' | 'writing-skills'
    skillId?: string
    force?: boolean
    fetchImpl?: typeof fetch
    now?: () => string
    countBusyJobs?: (workspace: string) => number
  } = {},
): Promise<
  | { ok: true; updated_targets: string[]; snapshot: SkillUpdateSnapshot }
  | { ok: false; status: 409 | 500; code: string; message: string; snapshot: SkillUpdateSnapshot }
> {
  return withWorkspaceUpdateLock(workspace, async () => {
    const fetchImpl = opts.fetchImpl ?? fetch
    const now = (opts.now || (() => new Date().toISOString()))()
    const current = await loadSkillUpdateSnapshot(workspace)

    const busy = (opts.countBusyJobs || countActiveKernelJobs)(workspace)
    if (busy > 0 && !opts.force) {
      const deferred: SkillUpdateSnapshot = {
        ...current,
        last_result: 'deferred_busy',
        last_error: `当前有 ${busy} 个内核任务正在运行，请等待结束后更新或勾选强制更新`,
      }
      writeStoredState(workspace, deferred)
      return {
        ok: false,
        status: 409,
        code: 'KERNEL_JOBS_RUNNING',
        message: deferred.last_error,
        snapshot: deferred,
      }
    }

    const applied = await applyUpdatesUnlocked(workspace, {
      target: opts.target || 'all',
      skillId: opts.skillId,
      fetchImpl,
      now,
      ohStoryStatus: current.oh_story_core,
      writingSkills: current.writing_skills,
    })

    const nextSnapshot: SkillUpdateSnapshot = {
      policy: current.policy,
      last_checked_at: current.last_checked_at || now,
      last_updated_at: applied.updatedTargets.length > 0 ? now : current.last_updated_at,
      last_result: applied.errors.length > 0 && applied.updatedTargets.length === 0
        ? 'error'
        : applied.updatedTargets.length > 0
          ? 'updated'
          : 'up_to_date',
      last_error: applied.errors.join('；'),
      oh_story_core: applied.ohStoryStatus,
      writing_skills: applied.writingSkills,
    }
    writeStoredState(workspace, nextSnapshot)

    if (applied.errors.length > 0 && applied.updatedTargets.length === 0) {
      return {
        ok: false,
        status: 500,
        code: 'SKILL_UPDATE_FAILED',
        message: applied.errors.join('；'),
        snapshot: nextSnapshot,
      }
    }
    return {
      ok: true,
      updated_targets: applied.updatedTargets,
      snapshot: nextSnapshot,
    }
  })
}

export type SkillAutoUpdaterHandle = {
  started: boolean
  stop: () => void
  triggerNow: () => Promise<void>
}

export function startSkillAutoUpdater(
  getWorkspace: () => string,
  opts: {
    initialDelayMs?: number
    pollTickMs?: number
    fetchImpl?: typeof fetch
    onLog?: (msg: string) => void
    onError?: (err: unknown) => void
  } = {},
): SkillAutoUpdaterHandle {
  const initialDelayMs = Math.max(0, Number(opts.initialDelayMs ?? 5_000))
  const pollTickMs = Math.max(1_000, Number(opts.pollTickMs ?? 5 * 60 * 1000))
  let stopped = false
  let initialTimer: ReturnType<typeof setTimeout> | null = null
  let intervalTimer: ReturnType<typeof setInterval> | null = null

  const runTick = async (force = false) => {
    if (stopped) return
    try {
      const ws = getWorkspace()
      if (!ws) return
      const snapshot = await loadSkillUpdateSnapshot(ws)
      if (!force && !snapshot.policy.auto_check) return
      const lastCheckedMs = snapshot.last_checked_at ? Date.parse(snapshot.last_checked_at) : 0
      const due = force || !lastCheckedMs || (Date.now() - lastCheckedMs >= snapshot.policy.check_interval_ms)
      const retryDeferred = snapshot.last_result === 'deferred_busy' && snapshot.policy.auto_update
      if (!due && !retryDeferred) return
      const res = await checkSkillUpdates(ws, {
        fetchImpl: opts.fetchImpl,
        autoApply: snapshot.policy.auto_update,
      })
      if (res.updated_targets.length > 0) {
        opts.onLog?.(`🔄 [SkillUpdater] 自动更新完成：${res.updated_targets.join(', ')}`)
      } else if (res.deferred_busy) {
        opts.onLog?.('⏳ [SkillUpdater] 检测到新版本，因内核任务运行中已推迟更新')
      }
    } catch (error) {
      opts.onError?.(error)
    }
  }

  initialTimer = setTimeout(() => {
    initialTimer = null
    void runTick(false)
  }, initialDelayMs)
  intervalTimer = setInterval(() => {
    void runTick(false)
  }, pollTickMs)

  return {
    started: true,
    stop() {
      stopped = true
      if (initialTimer) { clearTimeout(initialTimer); initialTimer = null }
      if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null }
    },
    triggerNow: () => runTick(true),
  }
}
