import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  OH_STORY_REVIEWER_AGENTS,
  ohStoryCoreAgentReferencesDir,
  ohStoryCoreAgentsDir,
  ohStoryCoreClaudeAgentsDir,
  ohStoryCoreRoot,
} from '../../novel-writing/oh-story-core/store'
import type { KernelDriverId } from '../runtime'

const FALLBACK_AGENTS_DIR = join(import.meta.dir, '..', 'agents-fallback')
const EXTRA_GENRE_STYLES_DIR = join(import.meta.dir, '..', '..', 'novel-writing', 'oh-story-core', 'extra-genre-styles')

function syncExtraGenreStyles(targetGenreDir: string) {
  if (!existsSync(EXTRA_GENRE_STYLES_DIR)) return
  mkdirSync(targetGenreDir, { recursive: true })
  for (const entry of readdirSync(EXTRA_GENRE_STYLES_DIR)) {
    if (!entry.endsWith('.md')) continue
    copyFileSync(join(EXTRA_GENRE_STYLES_DIR, entry), join(targetGenreDir, entry))
  }
}

export type DeployKernelPackMountsInput = {
  workspace: string
  projectDir: string
  skillName: string
  mounts: readonly string[]
  targetCli?: KernelDriverId
}

function packAgentsVersion(workspace: string): number {
  try {
    const pack = JSON.parse(readFileSync(join(ohStoryCoreRoot(workspace), 'pack.json'), 'utf8'))
    return Number(pack?.agents_version) || 0
  } catch {
    return 0
  }
}

function linkOrCopyDir(source: string, target: string, forceCopy = false) {
  mkdirSync(dirname(target), { recursive: true })
  if (existsSync(target)) return
  // On Windows, Claude Code's Glob/Grep tools often skip NTFS junctions pointing outside the sandbox root.
  // Copying the small skill/reference tree directly guarantees every tool sees SKILL.md, references/, and scripts/.
  if (forceCopy) {
    cpSync(source, target, { recursive: true })
    return
  }
  try {
    symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir')
  } catch {
    cpSync(source, target, { recursive: true })
  }
}

function extractTomlStringField(toml: string, field: string): string {
  const triple = toml.match(new RegExp(`^${field}\\s*=\\s*"""\\r?\\n?([\\s\\S]*?)"""`, 'm'))
  if (triple) return triple[1].trim()
  const single = toml.match(new RegExp(`^${field}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'm'))
  if (single) {
    try { return JSON.parse(`"${single[1]}"`) } catch { return single[1] }
  }
  return ''
}

/**
 * Strip hardcoded `model: opus|sonnet|haiku|...` from Claude agent YAML frontmatter
 * so subagents inherit the active session model (GPT, Gemini, Grok, Claude, etc.)
 * instead of forcing Claude-only aliases that fail on non-Claude providers.
 */
export function normalizeClaudeAgentMarkdown(mdText: string): string {
  const match = mdText.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/)
  if (!match) return mdText
  const [, open, frontmatter, close] = match
  const cleanedLines = frontmatter
    .split(/\r?\n/)
    .filter(line => !/^\s*model\s*:/i.test(line))
  const rest = mdText.slice(match[0].length)
  return `${open}${cleanedLines.join('\n')}${close}${rest}`
}

export function convertCodexAgentTomlToClaudeMarkdown(tomlText: string, fallbackName: string): string {
  const name = extractTomlStringField(tomlText, 'name') || fallbackName
  const rawDescription = extractTomlStringField(tomlText, 'description')
    .replace(/\s+/g, ' ')
    .trim()
  const sandboxMode = extractTomlStringField(tomlText, 'sandbox_mode') || 'read-only'
  const rawInstructions = extractTomlStringField(tomlText, 'developer_instructions') || tomlText
  const instructions = rawInstructions
    .replaceAll('.codex/skills/story-setup/references/agent-references', '.claude/skills/story-setup/references/agent-references')
    .replaceAll('Codex 部署的 canonical 路径', 'Claude Code 部署的 canonical 路径')
    .replace(/\n---\s*\nCodex adaptation notes:[\s\S]*$/m, '')
    .trim()
  const tools = sandboxMode === 'read-only'
    ? 'Read, Grep, Glob'
    : 'Read, Grep, Glob, Edit, Write, Bash'
  return [
    '---',
    `name: ${name}`,
    `description: ${JSON.stringify(rawDescription || `oh-story agent ${name}`)}`,
    `tools: ${tools}`,
    '---',
    '',
    instructions,
    '',
  ].join('\n')
}

export function deployKernelPackMounts(input: DeployKernelPackMountsInput): {
  skillPath: string | null
  missingReviewers: string[]
  deployedAgents: string[]
} {
  const { workspace, projectDir, skillName, mounts } = input
  const targetCli: KernelDriverId = input.targetCli || 'codex'
  let skillPath: string | null = null
  const missingReviewers: string[] = []
  const deployedAgents: string[] = []

  if (mounts.includes('skill_tree') && skillName) {
    const source = join(ohStoryCoreRoot(workspace), 'skills', skillName)
    if (existsSync(join(source, 'SKILL.md'))) {
      // Prevent Node from inheriting a parent repo's `"type": "module"` when running oh-story CJS scripts.
      const corePkg = join(ohStoryCoreRoot(workspace), 'package.json')
      if (!existsSync(corePkg)) {
        try { writeFileSync(corePkg, '{"type":"commonjs"}\n', 'utf8') } catch { /* ignore */ }
      }
      if (targetCli === 'claude-code') {
        const claudeSkillsRoot = join(projectDir, '.claude', 'skills')
        const claudeLink = join(claudeSkillsRoot, skillName)
        linkOrCopyDir(source, claudeLink, process.platform === 'win32')
        if (skillName === 'story-long-write') {
          syncExtraGenreStyles(join(claudeLink, 'references', 'genre-styles'))
        }
        try { writeFileSync(join(claudeSkillsRoot, 'package.json'), '{"type":"commonjs"}\n', 'utf8') } catch { /* ignore */ }
        skillPath = claudeLink
      } else {
        const agentsSkillsRoot = join(projectDir, '.agents', 'skills')
        const agentsLink = join(agentsSkillsRoot, skillName)
        linkOrCopyDir(source, agentsLink)
        if (skillName === 'story-long-write') {
          syncExtraGenreStyles(join(agentsLink, 'references', 'genre-styles'))
        }
        try { writeFileSync(join(agentsSkillsRoot, 'package.json'), '{"type":"commonjs"}\n', 'utf8') } catch { /* ignore */ }
        skillPath = agentsLink
      }
    }
  }

  if (mounts.includes('agents')) {
    const referencesSource = ohStoryCoreAgentReferencesDir(workspace)
    if (targetCli === 'claude-code') {
      const targetDir = join(projectDir, '.claude', 'agents')
      mkdirSync(targetDir, { recursive: true })
      for (const agent of OH_STORY_REVIEWER_AGENTS) {
        const fromClaudePack = join(ohStoryCoreClaudeAgentsDir(workspace), `${agent}.md`)
        if (existsSync(fromClaudePack)) {
          writeFileSync(join(targetDir, `${agent}.md`), normalizeClaudeAgentMarkdown(readFileSync(fromClaudePack, 'utf8')))
          deployedAgents.push(agent)
          continue
        }
        const fromCodexPack = join(ohStoryCoreAgentsDir(workspace), `${agent}.toml`)
        const fromFallback = join(FALLBACK_AGENTS_DIR, `${agent}.toml`)
        const source = existsSync(fromCodexPack) ? fromCodexPack : existsSync(fromFallback) ? fromFallback : null
        if (!source) { missingReviewers.push(agent); continue }
        const md = convertCodexAgentTomlToClaudeMarkdown(readFileSync(source, 'utf8'), agent)
        writeFileSync(join(targetDir, `${agent}.md`), md)
        deployedAgents.push(agent)
      }
      const claudePackDir = ohStoryCoreClaudeAgentsDir(workspace)
      if (existsSync(claudePackDir)) {
        for (const entry of readdirSync(claudePackDir)) {
          if (!entry.endsWith('.md')) continue
          const dest = join(targetDir, entry)
          if (!existsSync(dest)) {
            writeFileSync(dest, normalizeClaudeAgentMarkdown(readFileSync(join(claudePackDir, entry), 'utf8')))
          }
        }
      }
      if (existsSync(referencesSource)) {
        const agentRefTarget = join(projectDir, '.claude', 'skills', 'story-setup', 'references', 'agent-references')
        cpSync(referencesSource, agentRefTarget, { recursive: true })
        syncExtraGenreStyles(join(agentRefTarget, 'genre-styles'))
      }
      writeFileSync(join(projectDir, '.story-deployed'), [
        `agents_version: ${packAgentsVersion(workspace)}`,
        'target_cli: claude-code',
        'resolver_strategy: kernel-projection',
        'references_dir: .claude/skills/story-setup/references/agent-references',
        '',
      ].join('\n'))
    } else {
      const targetDir = join(projectDir, '.codex', 'agents')
      mkdirSync(targetDir, { recursive: true })
      for (const agent of OH_STORY_REVIEWER_AGENTS) {
        const fromPack = join(ohStoryCoreAgentsDir(workspace), `${agent}.toml`)
        const fromFallback = join(FALLBACK_AGENTS_DIR, `${agent}.toml`)
        const source = existsSync(fromPack) ? fromPack : existsSync(fromFallback) ? fromFallback : null
        if (!source) { missingReviewers.push(agent); continue }
        copyFileSync(source, join(targetDir, `${agent}.toml`))
        deployedAgents.push(agent)
      }
      const claudePackDir = ohStoryCoreClaudeAgentsDir(workspace)
      if (existsSync(claudePackDir)) {
        for (const entry of readdirSync(claudePackDir)) {
          if (!entry.endsWith('.md')) continue
          const dest = join(targetDir, entry)
          if (!existsSync(dest)) copyFileSync(join(claudePackDir, entry), dest)
        }
      }
      if (existsSync(referencesSource)) {
        cpSync(referencesSource, join(projectDir, '.codex', 'skills', 'story-setup', 'references', 'agent-references'), { recursive: true })
      }
      writeFileSync(join(projectDir, '.story-deployed'), [
        `agents_version: ${packAgentsVersion(workspace)}`,
        'target_cli: codex',
        'resolver_strategy: kernel-projection',
        'references_dir: .codex/skills/story-setup/references/agent-references',
        '',
      ].join('\n'))
    }
  }

  return { skillPath, missingReviewers, deployedAgents }
}
