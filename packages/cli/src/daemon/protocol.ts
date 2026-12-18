import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { version as pkgVersion } from '../../package.json' with { type: 'json' }

const defaultIdleTimeoutMs = 10 * 60 * 1000

export const configFileNames: readonly string[] = [
  'x18n.config.ts',
  'x18n.config.mts',
  'x18n.config.js',
  'x18n.config.mjs',
  'x18n.config.yml',
  'x18n.config.yaml',
  'x18n.config.json',
]

const eligibleCommands: ReadonlySet<string> = new Set([
  '',
  'status',
  'check',
  'keys',
  'search',
  'get',
  'usages',
  'locales',
  'doctor',
])

const valueOptions: ReadonlySet<string> = new Set([
  '--root',
  '--config',
  '--project',
  '--missing',
  '--namespace',
  '--limit',
  '--cursor',
  '--file',
  '--locale',
  '--only',
  '--skip',
  '--max-warnings',
  '--reporter',
  '--output',
  '--baseline',
])

const disqualifyingGlobalFlags: ReadonlySet<string> = new Set([
  '--help',
  '-h',
  '--version',
  '-v',
  '--no-cache',
  '--no-daemon',
])

const disqualifyingCheckFlags: ReadonlySet<string> = new Set([
  '--watch',
  '--fix',
  '--update-baseline',
  '--dry-run',
])

export interface WorkspaceTarget {
  readonly root: string
  readonly configFile: string | undefined
  readonly socketDir: string
  readonly socketPath: string
  readonly hash: string
}

export interface FastPathMatch {
  readonly command: string
  readonly root: string | undefined
  readonly config: string | undefined
}

interface DaemonEnv {
  readonly NO_COLOR?: string | undefined
  readonly FORCE_COLOR?: string | undefined
  readonly DEBUG?: string | undefined
}

export type DaemonRequest
  = | { readonly type: 'status', readonly version: string }
    | { readonly type: 'stop', readonly version: string }
    | {
      readonly type: 'run'
      readonly version: string
      readonly argv: readonly string[]
      readonly cwd: string
      readonly isTTY: boolean
      readonly env: DaemonEnv
    }

export interface DaemonStatusPayload {
  readonly ok: true
  readonly type: 'status'
  readonly version: string
  readonly pid: number
  readonly root: string
  readonly configFile?: string | undefined
  readonly socketPath: string
  readonly projects: readonly string[]
  readonly startedAt: number
  readonly requests: number
  readonly idleTimeoutMs: number
}

export type DaemonResponse
  = | DaemonStatusPayload
    | { readonly ok: true, readonly type: 'stop', readonly pid: number }
    | { readonly ok: true, readonly type: 'run', readonly code: number, readonly stdoutBytes: number, readonly stderrBytes: number }
    | { readonly ok: false, readonly reason: 'version_mismatch', readonly serverVersion: string }
    | { readonly ok: false, readonly reason: 'error', readonly message: string }

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function waitUntilSocketGone(socketPath: string, attempts: number = 20, intervalMs: number = 50): Promise<void> {
  for (let i = 0; i < attempts && existsSync(socketPath); i++)
    await sleep(intervalMs)
}

export function daemonVersion(): string {
  return process.env.X18N_DAEMON_VERSION || pkgVersion
}

export function daemonIdleTimeoutMs(): number {
  const raw = process.env.X18N_DAEMON_IDLE_MS
  if (!raw)
    return defaultIdleTimeoutMs
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : defaultIdleTimeoutMs
}

function canonicalPath(path: string): string {
  const resolved = resolve(path)
  try {
    return realpathSync(resolved)
  }
  catch {
    return resolved
  }
}

function findConfigInDir(dir: string): string | undefined {
  for (const name of configFileNames) {
    const file = join(dir, name)
    if (existsSync(file))
      return file
  }
  return undefined
}

function findConfigUpwardSync(start: string): string | undefined {
  let dir = canonicalPath(start)
  while (true) {
    const found = findConfigInDir(dir)
    if (found)
      return found
    const parent = dirname(dir)
    if (parent === dir || existsSync(join(dir, '.git')))
      return undefined
    dir = parent
  }
}

function socketDirectory(): string {
  if (process.platform === 'win32')
    return ''
  if (process.env.XDG_RUNTIME_DIR)
    return join(process.env.XDG_RUNTIME_DIR, 'x18n')
  const uid = typeof process.getuid === 'function'
    ? String(process.getuid())
    : 'user'
  return join(tmpdir(), `x18n-${uid}`)
}

export function resolveWorkspaceTarget(cwd: string, options: { readonly root?: string | undefined, readonly config?: string | undefined } = {}): WorkspaceTarget {
  let configFile: string | undefined
  let root: string
  if (options.config) {
    configFile = canonicalPath(resolve(cwd, options.config))
    root = dirname(configFile)
  }
  else if (options.root) {
    root = canonicalPath(resolve(cwd, options.root))
    configFile = findConfigInDir(root)
  }
  else {
    configFile = findConfigUpwardSync(cwd)
    root = configFile
      ? dirname(configFile)
      : canonicalPath(cwd)
  }
  const hash = createHash('sha256')
    .update(JSON.stringify({ root, configFile: configFile ?? null }))
    .digest('hex')
    .slice(0, 16)
  const socketDir = socketDirectory()
  const socketPath = process.platform === 'win32'
    ? `\\\\.\\pipe\\x18n-${hash}`
    : join(socketDir, `${hash}.sock`)
  return {
    root,
    configFile,
    socketDir,
    socketPath,
    hash,
  }
}

function readNamedOption(argv: readonly string[], index: number, flag: string): { readonly value: string | undefined, readonly nextIndex: number } | undefined {
  const arg = argv[index]!
  const prefix = `${flag}=`
  if (arg.startsWith(prefix)) {
    return {
      value: arg.slice(prefix.length),
      nextIndex: index,
    }
  }
  if (arg === flag)
    return { value: argv[index + 1], nextIndex: index + 1 }
  return undefined
}

/**
 * Inspects raw CLI args with zero external dependencies to decide whether the invocation
 * can use the daemon fast path without loading `cli.mjs` / `@x18n/core` / `@x18n/node`.
 */
export function parseFastPathArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): FastPathMatch | undefined {
  let daemonEnabled = env.X18N_DAEMON === '1' || env.X18N_DAEMON === 'true'
  let root: string | undefined
  let config: string | undefined
  let command: string | undefined
  let checkDisqualified = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--')
      break
    if (arg === '--daemon') {
      daemonEnabled = true
      continue
    }
    if (disqualifyingGlobalFlags.has(arg))
      return undefined

    const rootOpt = readNamedOption(argv, i, '--root')
    if (rootOpt) {
      root = rootOpt.value
      i = rootOpt.nextIndex
      continue
    }
    const configOpt = readNamedOption(argv, i, '--config')
    if (configOpt) {
      config = configOpt.value
      i = configOpt.nextIndex
      continue
    }

    if (arg.startsWith('--fix=') || disqualifyingCheckFlags.has(arg)) {
      checkDisqualified = true
      continue
    }
    if (arg.startsWith('-')) {
      if (!arg.includes('=') && valueOptions.has(arg))
        i++
      continue
    }
    command ??= arg
  }

  const resolvedCommand = command ?? ''
  if (!daemonEnabled || !eligibleCommands.has(resolvedCommand))
    return undefined
  if (resolvedCommand === 'check' && checkDisqualified)
    return undefined
  return { command: resolvedCommand, root, config }
}
