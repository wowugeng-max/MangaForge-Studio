import { describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { kernelContractsDir, kernelJobDir, kernelRoot, kernelRuntimePath } from './paths'
import {
  checkClaudeCodeBinary,
  checkKernelBinary,
  loadKernelRuntime,
  resolveExecutableCommand,
  resolveKernelDriverForProvider,
} from './runtime'

function tempWs() { return mkdtempSync(join(tmpdir(), 'kernel-ws-')) }

describe('kernel paths', () => {
  test('paths derive from workspace', () => {
    expect(kernelRoot('/ws')).toBe(join('/ws', '.mangaforge', 'kernel'))
    expect(kernelContractsDir('/ws')).toBe(join('/ws', '.mangaforge', 'kernel', 'contracts'))
    expect(kernelJobDir('/ws', 'j1')).toBe(join('/ws', '.mangaforge', 'kernel', 'jobs', 'j1'))
  })
})

describe('kernel runtime', () => {
  test('missing runtime.json falls back to defaults', () => {
    const runtime = loadKernelRuntime(tempWs())
    expect(runtime).toEqual({
      engine: 'codex-app-server',
      codex_version: '',
      binary: 'codex',
      protocol: 'app-server-stdio',
      supports_chat_wire_api: false,
      claude_binary: 'claude',
      claude_version: '',
    })
  })

  test('runtime.json overrides defaults', () => {
    const ws = tempWs()
    mkdirSync(kernelRoot(ws), { recursive: true })
    writeFileSync(kernelRuntimePath(ws), JSON.stringify({ codex_version: '0.99.0', supports_chat_wire_api: true, claude_version: '2.1.346' }))
    const runtime = loadKernelRuntime(ws)
    expect(runtime.codex_version).toBe('0.99.0')
    expect(runtime.supports_chat_wire_api).toBe(true)
    expect(runtime.claude_version).toBe('2.1.346')
  })

  test('binary missing -> KERNEL_RUNTIME_UNAVAILABLE', async () => {
    const result = await checkKernelBinary(loadKernelRuntime(tempWs()), {
      runVersion: async () => { throw new Error('ENOENT') },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error_code).toBe('KERNEL_RUNTIME_UNAVAILABLE')
  })

  test('version mismatch -> KERNEL_RUNTIME_UNAVAILABLE, match -> ok', async () => {
    const runtime = { ...loadKernelRuntime(tempWs()), codex_version: '0.99.0' }
    const bad = await checkKernelBinary(runtime, { runVersion: async () => 'codex-cli 0.98.0' })
    expect(bad.ok).toBe(false)
    const good = await checkKernelBinary(runtime, { runVersion: async () => 'codex-cli 0.99.0' })
    expect(good.ok).toBe(true)
    if (good.ok) expect(good.version).toBe('0.99.0')
  })

  test('empty codex_version pins nothing, any binary version passes', async () => {
    const result = await checkKernelBinary(loadKernelRuntime(tempWs()), { runVersion: async () => 'codex-cli 1.2.3' })
    expect(result.ok).toBe(true)
  })

  test('checkClaudeCodeBinary parses version and enforces optional pin', async () => {
    const base = loadKernelRuntime(tempWs())
    const ok = await checkClaudeCodeBinary(base, { runVersion: async () => '2.1.346 (Claude Code)' })
    expect(ok).toEqual({ ok: true, version: '2.1.346' })
    const mismatch = await checkClaudeCodeBinary({ ...base, claude_version: '2.0.0' }, { runVersion: async () => '2.1.346 (Claude Code)' })
    expect(mismatch.ok).toBe(false)
  })

  test('resolveKernelDriverForProvider routes claude_code/anthropic, gemini_native, openai_compatible, and codex_responses', () => {
    expect(resolveKernelDriverForProvider({ id: 'c', api_format: 'claude_code' }, false)).toEqual({ ok: true, driver: 'claude-code' })
    expect(resolveKernelDriverForProvider({ id: 'a', api_format: 'anthropic' }, false)).toEqual({ ok: true, driver: 'claude-code' })
    expect(resolveKernelDriverForProvider({ id: 'g', api_format: 'gemini_native' }, false)).toEqual({ ok: true, driver: 'claude-code', bridged: true })
    expect(resolveKernelDriverForProvider({ id: 'g2', api_format: 'gemini' }, false)).toEqual({ ok: true, driver: 'claude-code', bridged: true })
    expect(resolveKernelDriverForProvider({ id: 'x', api_format: 'codex_responses' }, false)).toEqual({ ok: true, driver: 'codex' })
    expect(resolveKernelDriverForProvider({ id: 'o', api_format: 'openai_compatible' }, false)).toEqual({ ok: true, driver: 'claude-code', bridged: true })
    expect(resolveKernelDriverForProvider({ id: 'o', api_format: 'openai_compatible' }, true)).toEqual({ ok: true, driver: 'codex' })
    expect(resolveKernelDriverForProvider({ id: 'u', api_format: 'unknown_proto' }, false).ok).toBe(false)
  })

  test('resolveExecutableCommand wraps .ps1 and .cmd shims on win32', () => {
    const ps1 = resolveExecutableCommand('claude', ['--version'], {
      platform: 'win32',
      which: (cmd) => cmd === 'claude.ps1' ? 'C:\\bin\\claude.ps1' : null,
    })
    expect(ps1).toEqual(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\bin\\claude.ps1', '--version'])

    const cmd = resolveExecutableCommand('claude', ['-p'], {
      platform: 'win32',
      which: (name) => name === 'claude.cmd' ? 'C:\\bin\\claude.cmd' : null,
    })
    expect(cmd).toEqual(['cmd.exe', '/c', 'C:\\bin\\claude.cmd', '-p'])
  })
})
