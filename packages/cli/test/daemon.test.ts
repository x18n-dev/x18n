import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseFastPathArgs, resolveWorkspaceTarget } from '../src/daemon/protocol'

// Git hooks set GIT_DIR and friends; they would point git calls here at the repo running the hook.
for (const name of Object.keys(process.env).filter(name => name.startsWith('GIT_')))
  delete process.env[name]

const bin = fileURLToPath(new URL('../bin.mjs', import.meta.url))
let work: string

interface Result {
  readonly stdout: string
  readonly stderr: string
  readonly code: number
}

function runBin(cwd: string, args: readonly string[], envOverrides: Record<string, string | undefined> = {}): Promise<Result> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NO_COLOR: '1',
      X18N_DAEMON: undefined,
      X18N_DAEMON_VERSION: undefined,
      X18N_DAEMON_IDLE_MS: undefined,
      ...envOverrides,
    }
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined)
        delete env[key]
    }
    execFile(process.execPath, [bin, ...args], { cwd, env }, (error, stdout, stderr) => {
      resolve({
        stdout,
        stderr,
        code: error
          ? Number(error.code ?? 1)
          : 0,
      })
    })
  })
}

async function createTempProject(files: Record<string, string>): Promise<{ readonly dir: string, readonly runtimeDir: string }> {
  const base = await mkdtemp(join(work, 'daemon-proj-'))
  const dir = join(base, 'repo')
  const runtimeDir = join(base, 'run')
  await mkdir(dir, { recursive: true })
  await mkdir(runtimeDir, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content)
  }
  return { dir, runtimeDir }
}

function parseJson<T = Record<string, unknown>>(result: Result): T {
  return JSON.parse(result.stdout) as T
}

function baseProjectFiles(): Record<string, string> {
  return {
    'package.json': JSON.stringify({
      dependencies: { 'vue-i18n': '*' },
    }),
    'x18n.config.json': JSON.stringify({
      sourceLocale: 'en',
      checks: { 'x18n:stale-translation': 'off' },
    }, null, 2),
    'locales/en.json': JSON.stringify({
      home: { title: 'Hello', subtitle: 'World' },
    }, null, 2),
    'locales/de.json': JSON.stringify({
      home: { title: 'Hallo' },
    }, null, 2),
    'src/App.vue': `<template><h1>{{ $t('home.title') }}</h1><p>{{ $t('home.subtitle') }}</p></template>\n`,
  }
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'x18n-daemon-test-'))
})

afterAll(async () => {
  await rm(work, { recursive: true, force: true, maxRetries: 5 })
})

describe('daemon protocol arg matching', () => {
  it('gates fast path behind --daemon or X18N_DAEMON=1 and honours --no-daemon', () => {
    expect(parseFastPathArgs(['check'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--daemon'], {})).toEqual({ command: 'check', root: undefined, config: undefined })
    expect(parseFastPathArgs(['check'], { X18N_DAEMON: '1' })).toEqual({ command: 'check', root: undefined, config: undefined })
    expect(parseFastPathArgs(['check'], { X18N_DAEMON: 'true' })).toEqual({ command: 'check', root: undefined, config: undefined })
    expect(parseFastPathArgs(['check', '--no-daemon'], { X18N_DAEMON: '1' })).toBeUndefined()
    expect(parseFastPathArgs(['--daemon'], {})).toEqual({ command: '', root: undefined, config: undefined })
  })

  it('allows only read-only commands and bypasses mutating/watch/cache-bypass flags', () => {
    for (const cmd of [
      'status',
      'check',
      'keys',
      'search',
      'get',
      'usages',
      'locales',
      'doctor',
    ])
      expect(parseFastPathArgs([cmd, '--daemon'], {})?.command).toBe(cmd)

    expect(parseFastPathArgs(['set', 'a.b', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['daemon', 'status', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--fix', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--fix=unsafe', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--watch', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--update-baseline', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--dry-run', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--no-cache', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['check', '--help', '--daemon'], {})).toBeUndefined()
    expect(parseFastPathArgs(['--version', '--daemon'], {})).toBeUndefined()
  })

  it('parses --root and --config before the command', () => {
    expect(parseFastPathArgs([
      '--root',
      './app',
      '--config=./custom.json',
      '--reporter',
      'json',
      'check',
      '--daemon',
    ], {}))
      .toEqual({ command: 'check', root: './app', config: './custom.json' })
  })

  it('resolves the same socket path from a workspace subdirectory', async () => {
    const { dir, runtimeDir } = await createTempProject(baseProjectFiles())
    const prev = process.env.XDG_RUNTIME_DIR
    process.env.XDG_RUNTIME_DIR = runtimeDir
    try {
      const fromRoot = resolveWorkspaceTarget(dir)
      const fromSub = resolveWorkspaceTarget(join(dir, 'src'))
      expect(fromSub.socketPath).toBe(fromRoot.socketPath)
      expect(fromSub.root).toBe(fromRoot.root)
      if (process.platform !== 'win32')
        expect(fromRoot.socketPath.startsWith(join(runtimeDir, 'x18n'))).toBe(true)
    }
    finally {
      if (prev === undefined)
        delete process.env.XDG_RUNTIME_DIR
      else
        process.env.XDG_RUNTIME_DIR = prev
    }
  })
})

describe('x18n daemon lifecycle and IPC', { timeout: 30_000 }, () => {
  it('supports start, status, stop, user-only Unix permissions, and stale socket recovery', async () => {
    const { dir, runtimeDir } = await createTempProject(baseProjectFiles())
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    try {
      const initial = parseJson<{ data: { running: boolean, socketPath: string } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(initial.data.running).toBe(false)

      // Simulate a stale socket file on Unix.
      if (process.platform !== 'win32') {
        await mkdir(dirname(initial.data.socketPath), { recursive: true })
        await writeFile(initial.data.socketPath, 'stale')
        const staleStatus = parseJson<{ data: { running: boolean, cleanedStale?: boolean } }>(
          await runBin(dir, ['daemon', 'status', '--json'], env),
        )
        expect(staleStatus.data.running).toBe(false)
        expect(staleStatus.data.cleanedStale).toBe(true)
        expect(existsSync(initial.data.socketPath)).toBe(false)

        // Write another stale socket and verify `daemon start` recovers automatically.
        await writeFile(initial.data.socketPath, 'stale-2')
      }

      const startedRes = await runBin(dir, ['daemon', 'start', '--json'], env)
      expect(startedRes.code).toBe(0)
      const started = parseJson<{ data: { running: boolean, alreadyRunning: boolean, pid: number, socketPath: string } }>(startedRes)
      expect(started.data.running).toBe(true)
      expect(started.data.alreadyRunning).toBe(false)
      expect(started.data.pid).toBeGreaterThan(0)

      if (process.platform !== 'win32') {
        const sockStat = await stat(started.data.socketPath)
        expect(sockStat.mode & 0o777).toBe(0o600)
        const dirStat = await stat(dirname(started.data.socketPath))
        expect(dirStat.mode & 0o777).toBe(0o700)
      }

      // Starting a second time reports alreadyRunning with the same pid.
      const again = parseJson<{ data: { alreadyRunning: boolean, pid: number } }>(
        await runBin(dir, ['daemon', 'start', '--json'], env),
      )
      expect(again.data.alreadyRunning).toBe(true)
      expect(again.data.pid).toBe(started.data.pid)

      const running = parseJson<{ data: { running: boolean, pid: number } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(running.data.running).toBe(true)
      expect(running.data.pid).toBe(started.data.pid)

      const stopped = parseJson<{ data: { stopped: boolean, wasRunning: boolean, pid: number } }>(
        await runBin(dir, ['daemon', 'stop', '--json'], env),
      )
      expect(stopped.data.stopped).toBe(true)
      expect(stopped.data.wasRunning).toBe(true)
      expect(stopped.data.pid).toBe(started.data.pid)

      const afterStop = parseJson<{ data: { running: boolean } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(afterStop.data.running).toBe(false)
    }
    finally {
      await runBin(dir, ['daemon', 'stop'], env)
    }
  })

  it('produces byte-identical output and exit codes vs one-shot CLI across read-only commands and subdirectories', async () => {
    const { dir, runtimeDir } = await createTempProject(baseProjectFiles())
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    try {
      await runBin(dir, ['daemon', 'start'], env)

      const cases: readonly { readonly cwd: string, readonly args: readonly string[] }[] = [
        {
          cwd: dir,
          args: ['check', '--json'],
        },
        {
          cwd: dir,
          args: ['check', '--strict', '--json'],
        },
        {
          cwd: dir,
          args: ['check'],
        },
        {
          cwd: join(dir, 'src'),
          args: ['check'],
        },
        {
          cwd: dir,
          args: ['status', '--json'],
        },
        {
          cwd: dir,
          args: ['keys', '--json'],
        },
        {
          cwd: dir,
          args: ['search', 'Hello', '--json'],
        },
        {
          cwd: dir,
          args: ['get', 'home.title', '--json'],
        },
        {
          cwd: dir,
          args: ['usages', '--json'],
        },
        {
          cwd: dir,
          args: ['locales', '--json'],
        },
        {
          cwd: dir,
          args: ['doctor', '--json'],
        },
      ]

      for (const testCase of cases) {
        const direct = await runBin(testCase.cwd, testCase.args, env)
        const viaDaemon = await runBin(testCase.cwd, [...testCase.args, '--daemon'], env)
        expect(viaDaemon.code, testCase.args.join(' ')).toBe(direct.code)
        expect(viaDaemon.stdout, testCase.args.join(' ')).toBe(direct.stdout)
        expect(viaDaemon.stderr, testCase.args.join(' ')).toBe(direct.stderr)
      }

      // Also verify X18N_DAEMON=1 env var routes through the daemon and updates request counter.
      const viaEnv = await runBin(dir, ['check', '--json'], { ...env, X18N_DAEMON: '1' })
      const direct = await runBin(dir, ['check', '--json'], env)
      expect(viaEnv.stdout).toBe(direct.stdout)
      expect(viaEnv.code).toBe(direct.code)

      const status = parseJson<{ data: { requests: number } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(status.data.requests).toBe(cases.length + 1)
    }
    finally {
      await runBin(dir, ['daemon', 'stop'], env)
    }
  })

  it('auto-spawns cleanly on first --daemon invocation and reflects immediate file edits, creates, and deletes', async () => {
    const { dir, runtimeDir } = await createTempProject(baseProjectFiles())
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    try {
      // Without `daemon start` beforehand, `--daemon` auto-spawns and answers cleanly.
      const first = await runBin(dir, ['check', '--json', '--daemon'], env)
      expect(first.code).toBe(0)
      const firstData = parseJson<{ diagnostics: Array<{ code: string, key?: string }> }>(first)
      expect(firstData.diagnostics.map(d => d.code)).toContain('x18n:missing-translation')

      // Immediately fix the missing translation in de.json (no sleep) -> diagnostics disappear.
      await writeFile(join(dir, 'locales/de.json'), JSON.stringify({
        home: { title: 'Hallo', subtitle: 'Welt' },
      }, null, 2))
      const afterLocaleEdit = await runBin(dir, ['check', '--json', '--daemon'], env)
      expect(afterLocaleEdit.code).toBe(0)
      expect(parseJson<{ diagnostics: unknown[] }>(afterLocaleEdit).diagnostics).toHaveLength(0)

      // Immediately add a missing key usage in a newly created source file -> sees missing-key error (exit 1).
      const extraFile = join(dir, 'src/Extra.vue')
      await writeFile(extraFile, `<template><span>{{ $t('home.missingKey') }}</span></template>\n`)
      const afterCreate = await runBin(dir, ['check', '--json', '--daemon'], env)
      expect(afterCreate.code).toBe(1)
      expect(parseJson<{ diagnostics: Array<{ code: string }> }>(afterCreate).diagnostics.map(d => d.code)).toContain('x18n:missing-key')

      // Immediately delete the new file -> back to clean (exit 0).
      await unlink(extraFile)
      const afterDelete = await runBin(dir, ['check', '--json', '--daemon'], env)
      expect(afterDelete.code).toBe(0)
      expect(parseJson<{ diagnostics: unknown[] }>(afterDelete).diagnostics).toHaveLength(0)
    }
    finally {
      await runBin(dir, ['daemon', 'stop'], env)
    }
  })

  it('bypasses daemon safely for --fix, --update-baseline, and --no-cache', async () => {
    const { dir, runtimeDir } = await createTempProject({
      ...baseProjectFiles(),
      'src/App.vue': `<template><h1>{{ $t('home.title') }}</h1><p>{{ $t('home.subtitle') }}</p><span>{{ $t('home.added') }}</span></template>\n`,
    })
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    try {
      await runBin(dir, ['daemon', 'start'], env)

      const before = parseJson<{ data: { requests: number } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(before.data.requests).toBe(0)

      const noCache = await runBin(dir, [
        'check',
        '--no-cache',
        '--json',
        '--daemon',
      ], env)
      expect(noCache.code).toBe(1)

      const baseline = await runBin(dir, [
        'check',
        '--update-baseline',
        '--json',
        '--daemon',
      ], env)
      expect(baseline.code).toBe(0)
      expect(existsSync(join(dir, '.x18n/check-baseline.json'))).toBe(true)

      const fix = await runBin(dir, [
        'check',
        '--fix',
        '--only',
        'x18n:missing-key',
        '--json',
        '--daemon',
      ], env)
      expect(fix.code).toBe(0)

      // None of the bypassed invocations should have hit the daemon request counter.
      const after = parseJson<{ data: { requests: number } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(after.data.requests).toBe(0)
    }
    finally {
      await runBin(dir, ['daemon', 'stop'], env)
    }
  })

  it('reloads automatically on config changes and recycles cleanly on version mismatch', async () => {
    const { dir, runtimeDir } = await createTempProject(baseProjectFiles())
    const env = { XDG_RUNTIME_DIR: runtimeDir }

    try {
      await runBin(dir, ['daemon', 'start'], { ...env, X18N_DAEMON_VERSION: '0.0.1-old' })

      // 1. Config change reload: enable strict mode in x18n.config.json -> warning becomes error (exit 1).
      const beforeConfig = await runBin(dir, ['check', '--json', '--daemon'], { ...env, X18N_DAEMON_VERSION: '0.0.1-old' })
      expect(beforeConfig.code).toBe(0)

      await writeFile(join(dir, 'x18n.config.json'), JSON.stringify({
        sourceLocale: 'en',
        strict: true,
        checks: { 'x18n:stale-translation': 'off' },
      }, null, 2))
      const afterConfig = await runBin(dir, ['check', '--json', '--daemon'], { ...env, X18N_DAEMON_VERSION: '0.0.1-old' })
      expect(afterConfig.code).toBe(1)

      // 2. Version mismatch: newer CLI recycles the old daemon and finishes the query cleanly.
      const upgraded = await runBin(dir, ['check', '--json', '--daemon'], { ...env, X18N_DAEMON_VERSION: '0.0.2-new' })
      expect(upgraded.code).toBe(1)
      const status = parseJson<{ data: { running: boolean, version: string } }>(
        await runBin(dir, ['daemon', 'status', '--json'], { ...env, X18N_DAEMON_VERSION: '0.0.2-new' }),
      )
      expect(status.data.running).toBe(true)
      expect(status.data.version).toBe('0.0.2-new')
    }
    finally {
      await runBin(dir, ['daemon', 'stop'], { ...env, X18N_DAEMON_VERSION: '0.0.2-new' })
      await runBin(dir, ['daemon', 'stop'], { ...env, X18N_DAEMON_VERSION: '0.0.1-old' })
    }
  })

  it('auto-shuts down after the configured idle timeout', async () => {
    const { dir, runtimeDir } = await createTempProject(baseProjectFiles())
    const env = { XDG_RUNTIME_DIR: runtimeDir, X18N_DAEMON_IDLE_MS: '300' }

    try {
      const startRes = parseJson<{ data: { running: boolean } }>(
        await runBin(dir, ['daemon', 'start', '--json'], env),
      )
      expect(startRes.data.running).toBe(true)

      await new Promise(resolve => setTimeout(resolve, 650))

      const statusAfterIdle = parseJson<{ data: { running: boolean } }>(
        await runBin(dir, ['daemon', 'status', '--json'], env),
      )
      expect(statusAfterIdle.data.running).toBe(false)
    }
    finally {
      await runBin(dir, ['daemon', 'stop'], env)
    }
  })
})
