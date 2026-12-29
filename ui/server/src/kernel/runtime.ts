import { readFileSync } from 'node:fs'
import { kernelRuntimePath } from './paths'

export type KernelDriverId = 'codex' | 'claude-code'

export type KernelRuntimeInfo = {
  engine: string
  codex_version: string
  binary: string
  protocol: string
  supports_chat_wire_api: boolean
  claude_binary: string
  claude_version: string
}

const RUNTIME_DEFAULTS: KernelRuntimeInfo = {
  engine: 'codex-app-server',
  codex_version: '',
  binary: 'codex',
  protocol: 'app-server-stdio',
  supports_chat_wire_api: false,
  claude_binary: 'claude',
  claude_version: '',
}

export function loadKernelRuntime(activeWorkspace: string): KernelRuntimeInfo {
  try {
    const raw = JSON.parse(readFileSync(kernelRuntimePath(activeWorkspace), 'utf8'))
    return {
      engine: String(raw?.engine || RUNTIME_DEFAULTS.engine),
      codex_version: String(raw?.codex_version || ''),
      binary: String(raw?.binary || RUNTIME_DEFAULTS.binary),
      protocol: String(raw?.protocol || RUNTIME_DEFAULTS.protocol),
      supports_chat_wire_api: raw?.supports_chat_wire_api === true,
      claude_binary: String(raw?.claude_binary || RUNTIME_DEFAULTS.claude_binary),
      claude_version: String(raw?.claude_version || ''),
    }
  } catch {
    return { ...RUNTIME_DEFAULTS }
  }
}

export function resolveExecutableCommand(
  binary: string,
  args: string[],
  opts: { platform?: NodeJS.Platform; which?: (cmd: string) => string | null } = {},
): string[] {
  const platform = opts.platform ?? process.platform
  const which = opts.which ?? ((cmd: string) => Bun.which(cmd))
  if (platform !== 'win32') return [binary, ...args]

  let resolved = binary
  const hasExt = /\.(exe|cmd|bat|ps1|com)$/i.test(binary)
  if (!hasExt) {
    // Prefer native executable / cmd shim over ps1 when available on Windows.
    resolved = which(`${binary}.exe`)
      || which(`${binary}.cmd`)
      || which(binary)
      || which(`${binary}.ps1`)
      || binary
  }

  if (/\.ps1$/i.test(resolved)) {
    return ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolved, ...args]
  }
  if (/\.(cmd|bat)$/i.test(resolved)) {
    return ['cmd.exe', '/c', resolved, ...args]
  }
  return [resolved, ...args]
}

async function defaultRunVersion(binary: string): Promise<string> {
  const argv = resolveExecutableCommand(binary, ['--version'])
  const proc = Bun.spawn(argv, { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const err = await new Response(proc.stderr).text()
  const code = await proc.exited
  if (code !== 0) throw new Error(`${binary} --version exited ${code}: ${(err || out).trim()}`)
  return (out || err).trim()
}

export type BinaryCheckResult =
  | { ok: true; version: string }
  | { ok: false; error_code: 'KERNEL_RUNTIME_UNAVAILABLE'; message: string }

export async function checkKernelBinary(
  runtime: KernelRuntimeInfo,
  opts: { runVersion?: (binary: string) => Promise<string> } = {},
): Promise<BinaryCheckResult> {
  const runVersion = opts.runVersion || defaultRunVersion
  let output = ''
  try {
    output = await runVersion(runtime.binary)
  } catch (error: any) {
    return { ok: false, error_code: 'KERNEL_RUNTIME_UNAVAILABLE', message: `codex binary not available: ${String(error?.message || error)}` }
  }
  const version = (output.match(/(\d+\.\d+\.\S+)/) || [])[1] || output.trim()
  if (runtime.codex_version && version !== runtime.codex_version) {
    return { ok: false, error_code: 'KERNEL_RUNTIME_UNAVAILABLE', message: `codex version ${version} != pinned ${runtime.codex_version}` }
  }
  return { ok: true, version }
}

export async function checkClaudeCodeBinary(
  runtime: KernelRuntimeInfo,
  opts: { runVersion?: (binary: string) => Promise<string> } = {},
): Promise<BinaryCheckResult> {
  const runVersion = opts.runVersion || defaultRunVersion
  const binary = runtime.claude_binary || 'claude'
  let output = ''
  try {
    output = await runVersion(binary)
  } catch (error: any) {
    return { ok: false, error_code: 'KERNEL_RUNTIME_UNAVAILABLE', message: `claude binary not available: ${String(error?.message || error)}` }
  }
  const version = (output.match(/(\d+\.\d+\.\S+)/) || [])[1] || output.trim()
  if (runtime.claude_version && version !== runtime.claude_version) {
    return { ok: false, error_code: 'KERNEL_RUNTIME_UNAVAILABLE', message: `claude version ${version} != pinned ${runtime.claude_version}` }
  }
  return { ok: true, version }
}

export async function checkDriverBinary(
  driver: KernelDriverId,
  runtime: KernelRuntimeInfo,
  opts: { runVersion?: (binary: string) => Promise<string> } = {},
): Promise<BinaryCheckResult> {
  return driver === 'claude-code'
    ? checkClaudeCodeBinary(runtime, opts)
    : checkKernelBinary(runtime, opts)
}

export function resolveKernelDriverForProvider(
  provider: { id?: string; api_format?: string },
  supportsChatWireApi = false,
): { ok: true; driver: KernelDriverId } | { ok: false; error_code: 'PROVIDER_TRANSLATE_FAILED'; message: string } {
  const format = String(provider?.api_format || '').trim().toLowerCase()
  if (format === 'claude_code' || format === 'anthropic') {
    return { ok: true, driver: 'claude-code' }
  }
  if (format === 'codex_responses') {
    return { ok: true, driver: 'codex' }
  }
  if (format === 'openai_compatible') {
    if (supportsChatWireApi) return { ok: true, driver: 'codex' }
    return {
      ok: false,
      error_code: 'PROVIDER_TRANSLATE_FAILED',
      message: `厂商「${provider?.id || ''}」当前接口格式为 openai_compatible，内核写作仅支持 Claude Code (claude_code / anthropic) 或 Codex (codex_responses)。请前往「厂商中枢」将该厂商的 API 格式修改为 claude_code 后重试。`,
    }
  }
  return {
    ok: false,
    error_code: 'PROVIDER_TRANSLATE_FAILED',
    message: `厂商「${provider?.id || ''}」的接口格式 (${provider?.api_format || '空'}) 暂不支持内核写作，请在「厂商中枢」设为 claude_code 或 codex_responses。`,
  }
}
