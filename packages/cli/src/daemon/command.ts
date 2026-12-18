import type { GlobalOptions } from '../context'
import type { DaemonStatusPayload, WorkspaceTarget } from './protocol'
import type { CliExecutor } from './server'
import { existsSync, rmSync } from 'node:fs'
import process from 'node:process'
import { cwd, out, printJson } from '../context'
import { sendDaemonRequest, spawnDaemonDetached } from '../daemon-client'
import { daemonVersion, resolveWorkspaceTarget, waitUntilSocketGone } from './protocol'
import { serveDaemon } from './server'

function cleanStaleSocket(target: WorkspaceTarget): boolean {
  if (process.platform === 'win32' || !existsSync(target.socketPath))
    return false
  rmSync(target.socketPath, { force: true })
  return true
}

async function queryStatus(target: WorkspaceTarget): Promise<{ readonly status?: DaemonStatusPayload | undefined, readonly versionMismatch?: string | undefined, readonly cleanedStale?: boolean | undefined }> {
  const version = daemonVersion()
  try {
    const response = await sendDaemonRequest(target.socketPath, { type: 'status', version }, 2_000)
    if (response.ok && response.type === 'status')
      return { status: response }
    if (!response.ok && response.reason === 'version_mismatch')
      return { versionMismatch: response.serverVersion }
    return {}
  }
  catch {
    return {
      cleanedStale: cleanStaleSocket(target),
    }
  }
}

async function start(target: WorkspaceTarget, options: GlobalOptions): Promise<void> {
  const existing = await queryStatus(target)
  if (existing.status) {
    if (options.json) {
      printJson('daemon start', {
        running: true,
        alreadyRunning: true,
        pid: existing.status.pid,
        version: existing.status.version,
        root: existing.status.root,
        socketPath: existing.status.socketPath,
        projects: existing.status.projects,
      })
    }
    else {
      out(`Daemon already running (pid ${existing.status.pid}) for ${existing.status.root}.`)
      out(`  socket: ${existing.status.socketPath}`)
    }
    return
  }

  if (existing.versionMismatch)
    await waitUntilSocketGone(target.socketPath)

  const ready = await spawnDaemonDetached(target)
  if (!ready)
    throw new Error(`Failed to start daemon for ${target.root}`)

  const started = await queryStatus(target)
  if (!started.status)
    throw new Error(`Daemon started for ${target.root} but did not respond to status`)

  if (options.json) {
    printJson('daemon start', {
      running: true,
      alreadyRunning: false,
      pid: started.status.pid,
      version: started.status.version,
      root: started.status.root,
      socketPath: started.status.socketPath,
      projects: started.status.projects,
    })
  }
  else {
    out(`Started daemon (pid ${started.status.pid}) for ${started.status.root}.`)
    out(`  socket: ${started.status.socketPath}`)
    if (started.status.projects.length > 0)
      out(`  projects: ${started.status.projects.join(', ')}`)
  }
}

async function status(target: WorkspaceTarget, options: GlobalOptions): Promise<void> {
  const result = await queryStatus(target)
  if (result.status) {
    const uptimeMs = Math.max(0, Date.now() - result.status.startedAt)
    if (options.json) {
      printJson('daemon status', {
        running: true,
        pid: result.status.pid,
        version: result.status.version,
        root: result.status.root,
        socketPath: result.status.socketPath,
        projects: result.status.projects,
        requests: result.status.requests,
        uptimeMs,
        idleTimeoutMs: result.status.idleTimeoutMs,
      })
    }
    else {
      out(`Daemon running (pid ${result.status.pid}, v${result.status.version})`)
      out(`  root: ${result.status.root}`)
      out(`  socket: ${result.status.socketPath}`)
      out(`  projects: ${result.status.projects.join(', ') || '(none)'}`)
      out(`  requests: ${result.status.requests}`)
    }
    return
  }

  if (options.json) {
    printJson('daemon status', {
      running: false,
      root: target.root,
      socketPath: target.socketPath,
      ...result.cleanedStale && { cleanedStale: true },
    })
  }
  else {
    out(result.cleanedStale
      ? 'Daemon is not running (cleaned stale socket).'
      : 'Daemon is not running.')
  }
}

async function stop(target: WorkspaceTarget, options: GlobalOptions): Promise<void> {
  const version = daemonVersion()
  try {
    const response = await sendDaemonRequest(target.socketPath, { type: 'stop', version }, 2_000)
    if (response.ok && response.type === 'stop') {
      await waitUntilSocketGone(target.socketPath, 20, 25)
      if (options.json) {
        printJson('daemon stop', {
          stopped: true,
          wasRunning: true,
          pid: response.pid,
          root: target.root,
          socketPath: target.socketPath,
        })
      }
      else {
        out(`Stopped daemon (pid ${response.pid}).`)
      }
      return
    }
    if (!response.ok && response.reason === 'version_mismatch') {
      await waitUntilSocketGone(target.socketPath, 20, 25)
      if (options.json) {
        printJson('daemon stop', {
          stopped: true,
          wasRunning: true,
          root: target.root,
          socketPath: target.socketPath,
        })
      }
      else {
        out('Stopped daemon (version mismatch).')
      }
    }
  }
  catch {
    const cleaned = cleanStaleSocket(target)
    if (options.json) {
      printJson('daemon stop', {
        stopped: false,
        wasRunning: false,
        root: target.root,
        socketPath: target.socketPath,
        ...cleaned && { cleanedStale: true },
      })
    }
    else {
      out(cleaned
        ? 'Daemon is not running (cleaned stale socket).'
        : 'Daemon is not running.')
    }
  }
}

export async function daemon(action: string, options: GlobalOptions, executeCli: CliExecutor): Promise<void> {
  const target = resolveWorkspaceTarget(cwd(), {
    root: options.root,
    config: options.config,
  })
  if (action === 'start')
    return start(target, options)
  if (action === 'status')
    return status(target, options)
  if (action === 'stop')
    return stop(target, options)
  if (action === '__serve')
    return serveDaemon(target, executeCli)
  throw new Error(`unknown daemon action "${action}" (expected start, stop or status)`)
}
