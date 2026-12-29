// ui/server/src/novel-writing/oh-story-core/updater.test.ts
import { describe, expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { loadOhStoryCoreSuite, OH_STORY_DESLOP_REQUIRED_SCRIPTS } from './store'
import {
  applySkillUpdates,
  checkSkillUpdates,
  loadSkillUpdateSnapshot,
  saveSkillUpdatePolicy,
  startSkillAutoUpdater,
} from './updater'

const REV_V1 = '1111111111111111111111111111111111111111'
const REV_V2 = '2222222222222222222222222222222222222222'

async function makeOhStoryArchive(rev: string, agentsVersion: number): Promise<Uint8Array> {
  const zip = new JSZip()
  const root = `oh-story-claudecode-${rev}`
  for (const skill of ['story-review', 'story-deslop', 'story-long-write']) {
    zip.file(`${root}/skills/${skill}/SKILL.md`, `---\nname: ${skill}\n---\n# ${skill} ${rev}`)
  }
  for (const script of OH_STORY_DESLOP_REQUIRED_SCRIPTS) {
    zip.file(`${root}/skills/story-deslop/scripts/${script}`, `// ${script}`)
  }
  zip.file(`${root}/skills/story-setup/SKILL.md`, `# setup\nagents_version: ${agentsVersion}\n`)
  for (const agent of ['story-architect', 'character-designer', 'narrative-writer', 'consistency-checker']) {
    zip.file(`${root}/skills/story-setup/references/codex/agents/${agent}.toml`, `name = "${agent}"\ndescription = "d"\ndeveloper_instructions = "i"\n`)
    zip.file(`${root}/skills/story-setup/references/claude/agents/${agent}.md`, `---\nname: ${agent}\n---\nclaude ${rev}\n`)
  }
  zip.file(`${root}/skills/story-setup/references/agent-references/anti-ai-writing.md`, '# ref')
  return await zip.generateAsync({ type: 'uint8array' })
}

function makeMockFetch(getHead: () => { rev: string; archive: Uint8Array }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    const { rev, archive } = getHead()
    if (url.includes('/commits/HEAD')) {
      return new Response(JSON.stringify({ sha: rev }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(archive.buffer as ArrayBuffer, { status: 200 })
  }) as any
}

describe('oh-story & skill auto-updater', () => {
  test('detects missing install, auto-installs, detects upstream bump, defers when busy, and updates when idle', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'skill-updater-'))
    const archiveV1 = await makeOhStoryArchive(REV_V1, 25)
    const archiveV2 = await makeOhStoryArchive(REV_V2, 26)
    let head = { rev: REV_V1, archive: archiveV1 }
    const mockFetch = makeMockFetch(() => head)

    // 1. Check only (autoApply: false) on fresh workspace -> update_available without installing
    const check1 = await checkSkillUpdates(ws, { fetchImpl: mockFetch, autoApply: false, countBusyJobs: () => 0 })
    expect(check1.snapshot.oh_story_core.installed).toBe(false)
    expect(check1.snapshot.oh_story_core.update_available).toBe(true)
    expect(check1.snapshot.oh_story_core.latest_revision).toBe(REV_V1)
    expect(check1.updated_targets).toEqual([])
    expect(loadOhStoryCoreSuite(ws)).toBeNull()

    // 2. Check with autoApply: true -> installs v1 atomically
    const check2 = await checkSkillUpdates(ws, { fetchImpl: mockFetch, autoApply: true, countBusyJobs: () => 0 })
    expect(check2.updated_targets).toEqual(['oh-story-core'])
    expect(check2.snapshot.last_result).toBe('updated')
    expect(check2.snapshot.oh_story_core.installed).toBe(true)
    expect(check2.snapshot.oh_story_core.current_revision).toBe(REV_V1)
    expect(check2.snapshot.oh_story_core.update_available).toBe(false)
    expect(loadOhStoryCoreSuite(ws)?.revision).toBe(REV_V1)

    // 3. Re-check at same rev -> up_to_date, no reinstall
    const check3 = await checkSkillUpdates(ws, { fetchImpl: mockFetch, autoApply: true, countBusyJobs: () => 0 })
    expect(check3.updated_targets).toEqual([])
    expect(check3.snapshot.last_result).toBe('up_to_date')

    // 4. Upstream moves to REV_V2 while kernel job is busy -> deferred_busy & apply returns 409
    head = { rev: REV_V2, archive: archiveV2 }
    const checkBusy = await checkSkillUpdates(ws, { fetchImpl: mockFetch, autoApply: true, countBusyJobs: () => 1 })
    expect(checkBusy.deferred_busy).toBe(true)
    expect(checkBusy.snapshot.last_result).toBe('deferred_busy')
    expect(checkBusy.snapshot.oh_story_core.update_available).toBe(true)
    expect(loadOhStoryCoreSuite(ws)?.revision).toBe(REV_V1)

    const applyBusy = await applySkillUpdates(ws, { fetchImpl: mockFetch, countBusyJobs: () => 1 })
    expect(applyBusy.ok).toBe(false)
    if (!applyBusy.ok) expect(applyBusy.status).toBe(409)

    // 5. Kernel idle -> apply upgrades to REV_V2
    const applyIdle = await applySkillUpdates(ws, { fetchImpl: mockFetch, countBusyJobs: () => 0 })
    expect(applyIdle.ok).toBe(true)
    if (!applyIdle.ok) return
    expect(applyIdle.updated_targets).toEqual(['oh-story-core'])
    expect(applyIdle.snapshot.oh_story_core.current_revision).toBe(REV_V2)
    expect(applyIdle.snapshot.oh_story_core.agents_version).toBe(26)
    expect(applyIdle.snapshot.oh_story_core.update_available).toBe(false)
    expect(loadOhStoryCoreSuite(ws)?.revision).toBe(REV_V2)
  })

  test('persists update policy and runs background updater cleanly with stop()', async () => {
    const ws = mkdtempSync(join(tmpdir(), 'skill-updater-policy-'))
    const saved = await saveSkillUpdatePolicy(ws, { auto_check: true, auto_update: true, check_interval_ms: 60_000 })
    // Clamped to minimum 5 minutes
    expect(saved.policy.check_interval_ms).toBe(5 * 60 * 1000)

    const reloaded = await loadSkillUpdateSnapshot(ws)
    expect(reloaded.policy).toEqual({ auto_check: true, auto_update: true, check_interval_ms: 5 * 60 * 1000 })

    const archiveV1 = await makeOhStoryArchive(REV_V1, 25)
    const mockFetch = makeMockFetch(() => ({ rev: REV_V1, archive: archiveV1 }))
    const logs: string[] = []
    const handle = startSkillAutoUpdater(() => ws, {
      initialDelayMs: 60_000,
      pollTickMs: 60_000,
      fetchImpl: mockFetch,
      onLog: msg => logs.push(msg),
    })
    try {
      await handle.triggerNow()
      expect(loadOhStoryCoreSuite(ws)?.revision).toBe(REV_V1)
      expect(logs.some(line => line.includes('oh-story-core'))).toBe(true)
    } finally {
      handle.stop()
    }
  })
})
