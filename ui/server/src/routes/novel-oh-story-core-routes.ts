import type { Express } from 'express'
import { executeNovelAgent } from '../llm'
import { installOhStoryCoreSuite } from '../novel-writing/oh-story-core/install'
import { loadOhStoryCoreSuite } from '../novel-writing/oh-story-core/store'
import {
  applySkillUpdates,
  checkSkillUpdates,
  countActiveKernelJobs,
  loadSkillUpdateSnapshot,
  saveSkillUpdatePolicy,
} from '../novel-writing/oh-story-core/updater'

export type OhStoryCoreSuiteView = {
  revision: string
  skills?: Record<string, unknown> | string[]
}

export type OhStoryCoreRoutesDeps = {
  getWorkspace: () => string
  getProject: (workspace: string, id: number) => Promise<any>
  getChapter?: (workspace: string, chapterId: number, projectId: number) => Promise<any>
  loadSuite?: (workspace: string) => OhStoryCoreSuiteView | null
  installSuite?: (workspace: string) => Promise<{ revision?: string } | void | null>
  executeAgent?: (...args: any[]) => Promise<any>
}

export function readOhStoryCoreAgentResult(result: any): { content: string } {
  if (result?.error) {
    throw Object.assign(new Error(String(result.error)), { code: 'OH_STORY_CORE_EMPTY_OUTPUT' })
  }
  const content = String(result?.content ?? result?.text ?? '').trim()
  if (!content) {
    throw Object.assign(new Error('oh-story core returned empty output'), { code: 'OH_STORY_CORE_EMPTY_OUTPUT' })
  }
  return { content }
}

export async function executeOhStoryCoreAgent(
  _stage: string,
  _responseContract: string,
  agentId: string,
  project: any,
  context: Record<string, any>,
  options?: Record<string, any>,
) {
  const result = await executeNovelAgent(agentId, project, context, options)
  return readOhStoryCoreAgentResult(result)
}

function skillIds(skills: OhStoryCoreSuiteView['skills']): string[] {
  if (Array.isArray(skills)) return skills.map(String)
  return Object.keys(skills || {})
}

function resolveDeps(deps: OhStoryCoreRoutesDeps) {
  const getWorkspace = deps.getWorkspace
  const loadSuite = deps.loadSuite || loadOhStoryCoreSuite
  const installSuite = deps.installSuite || (async (workspace: string) => {
    await installOhStoryCoreSuite(workspace)
    return loadOhStoryCoreSuite(workspace)
  })
  return { getWorkspace, loadSuite, installSuite }
}

function goneOhStoryCoreAction(_req: any, res: any) {
  return res.status(410).json({
    ok: false,
    code: 'ROUTE_REMOVED',
    error: '请改用 POST /api/kernel/jobs',
  })
}

export function registerOhStoryCoreRoutes(app: Express, deps: OhStoryCoreRoutesDeps) {
  const resolved = resolveDeps(deps)

  app.get('/api/novel/oh-story/core', (_req, res) => {
    try {
      const suite = resolved.loadSuite(resolved.getWorkspace())
      if (!suite) return res.json({ ok: true, installed: false })
      res.json({
        ok: true,
        installed: true,
        revision: suite.revision,
        skills: skillIds(suite.skills),
      })
    } catch (error: any) {
      res.status(500).json({ error: String(error?.message || error) })
    }
  })

  app.post('/api/novel/oh-story/core/install', async (_req, res) => {
    try {
      const workspace = resolved.getWorkspace()
      const installed = await resolved.installSuite(workspace)
      const revision = (installed && typeof installed === 'object' && installed.revision)
        ? installed.revision
        : resolved.loadSuite(workspace)?.revision
      res.json({ ok: true, revision })
    } catch (error: any) {
      res.status(500).json({ error: String(error?.message || error) })
    }
  })

  app.get('/api/novel/oh-story/core/update-status', async (_req, res) => {
    try {
      const workspace = resolved.getWorkspace()
      const snapshot = await loadSkillUpdateSnapshot(workspace)
      res.json({
        ok: true,
        ...snapshot,
        busy_jobs: countActiveKernelJobs(workspace),
      })
    } catch (error: any) {
      res.status(500).json({ error: String(error?.message || error) })
    }
  })

  app.put('/api/novel/oh-story/core/update-policy', async (req, res) => {
    try {
      const workspace = resolved.getWorkspace()
      const snapshot = await saveSkillUpdatePolicy(workspace, {
        ...(typeof req.body?.auto_check === 'boolean' ? { auto_check: req.body.auto_check } : {}),
        ...(typeof req.body?.auto_update === 'boolean' ? { auto_update: req.body.auto_update } : {}),
        ...(req.body?.check_interval_ms !== undefined ? { check_interval_ms: Number(req.body.check_interval_ms) } : {}),
      })
      res.json({ ok: true, ...snapshot })
    } catch (error: any) {
      res.status(500).json({ error: String(error?.message || error) })
    }
  })

  app.post('/api/novel/oh-story/core/check-updates', async (req, res) => {
    try {
      const workspace = resolved.getWorkspace()
      const autoApply = typeof req.body?.auto_apply === 'boolean' ? req.body.auto_apply : false
      const result = await checkSkillUpdates(workspace, { autoApply })
      res.json({
        ok: true,
        ...result.snapshot,
        updated_targets: result.updated_targets,
        deferred_busy: result.deferred_busy,
        busy_jobs: countActiveKernelJobs(workspace),
      })
    } catch (error: any) {
      res.status(500).json({ error: String(error?.message || error) })
    }
  })

  app.post('/api/novel/oh-story/core/apply-updates', async (req, res) => {
    try {
      const workspace = resolved.getWorkspace()
      const rawTarget = String(req.body?.target || 'all')
      const target = (rawTarget === 'oh-story-core' || rawTarget === 'writing-skills' || rawTarget === 'all')
        ? rawTarget
        : 'all'
      const result = await applySkillUpdates(workspace, {
        target,
        skillId: typeof req.body?.skill_id === 'string' && req.body.skill_id.trim() ? req.body.skill_id.trim() : undefined,
        force: req.body?.force === true,
      })
      if (!result.ok) {
        return res.status(result.status).json({
          ok: false,
          code: result.code,
          error: result.message,
          snapshot: result.snapshot,
        })
      }
      res.json({
        ok: true,
        updated_targets: result.updated_targets,
        ...result.snapshot,
      })
    } catch (error: any) {
      res.status(500).json({ error: String(error?.message || error) })
    }
  })

  app.post('/api/novel/oh-story/core/review', goneOhStoryCoreAction)
  app.post('/api/novel/oh-story/core/deslop', goneOhStoryCoreAction)
  app.post('/api/novel/oh-story/core/apply', goneOhStoryCoreAction)
}
