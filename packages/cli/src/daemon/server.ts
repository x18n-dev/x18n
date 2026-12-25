import type { Disposable, FileEvent } from '@x18n/core'
import type { LoadedProject, Workspace } from '@x18n/node'
import type { Socket } from 'node:net'
import type { GlobalOptions } from '../context'
import type { DaemonRequest, DaemonResponse, WorkspaceTarget } from './protocol'
import { Buffer } from 'node:buffer'
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'
import { errors } from '@x18n/core'
import { loadWorkspace, stderrLogger } from '@x18n/node'
import { setWorkspaceProvider } from '../context'
import { sendDaemonRequest } from '../daemon-client'
import { configFileNames, daemonIdleTimeoutMs, daemonVersion, waitUntilSocketGone } from './protocol'

export type CliExecutor = (argv: readonly string[]) => Promise<number>

interface FileStamp {
  readonly mtimeNs: bigint
  readonly ctimeNs: bigint
  readonly size: bigint
  readonly ino: bigint
}

interface TrackedFile {
  readonly absPath: string
  stamp: FileStamp
}

interface TrackedDir {
  readonly absPath: string
  mtimeNs: bigint
}

interface TrackedProject {
  readonly loaded: LoadedProject
  readonly dirs: Map<string, TrackedDir>
  readonly files: Map<string, TrackedFile>
  readonly watcher: Disposable | undefined
}

function statBigInt(file: string): FileStamp | undefined {
  try {
    const s = statSync(file, { bigint: true })
    return {
      mtimeNs: s.mtimeNs,
      ctimeNs: s.ctimeNs,
      size: s.size,
      ino: s.ino,
    }
  }
  catch {
    return undefined
  }
}

function statDirMtime(dir: string): bigint | undefined {
  try {
    return statSync(dir, { bigint: true }).mtimeNs
  }
  catch {
    return undefined
  }
}

function stampChanged(a: FileStamp, b: FileStamp): boolean {
  return a.mtimeNs !== b.mtimeNs || a.ctimeNs !== b.ctimeNs || a.size !== b.size || a.ino !== b.ino
}

function shouldSkipEntry(name: string): boolean {
  if (name === 'node_modules' || name === '.git')
    return true
  if (name === '.x18n')
    return false
  return name.charCodeAt(0) === 46 /* '.' */
}

function walkAndRecord(root: string, relDir: string, dirs: Map<string, TrackedDir>, files: Map<string, TrackedFile>, created?: FileEvent[]): void {
  const absDir = relDir
    ? join(root, relDir)
    : root
  const dirMtime = statDirMtime(absDir)
  if (dirMtime === undefined)
    return
  dirs.set(relDir, { absPath: absDir, mtimeNs: dirMtime })
  let entries
  try {
    entries = readdirSync(absDir, { withFileTypes: true })
  }
  catch {
    return
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const name = entry.name
    if (shouldSkipEntry(name))
      continue
    const relPath = relDir
      ? `${relDir}/${name}`
      : name
    if (entry.isDirectory()) {
      walkAndRecord(root, relPath, dirs, files, created)
    }
    else if (entry.isFile()) {
      const absFile = join(absDir, name)
      const stamp = statBigInt(absFile)
      if (stamp) {
        files.set(relPath, { absPath: absFile, stamp })
        created?.push({ type: 'create', path: relPath })
      }
    }
  }
}

function createProjectTracker(loaded: LoadedProject, onWatchEvent: () => void): TrackedProject {
  const dirs = new Map<string, TrackedDir>()
  const files = new Map<string, TrackedFile>()
  walkAndRecord(loaded.root, '', dirs, files)
  // Also track any resource file outside the non-dot walk (e.g. dot-prefixed folders).
  for (const resource of loaded.project.resources) {
    if (!files.has(resource.path)) {
      const absFile = join(loaded.root, resource.path)
      const stamp = statBigInt(absFile)
      if (stamp)
        files.set(resource.path, { absPath: absFile, stamp })
    }
  }
  const watcher = loaded.host.watch?.(['**/*'], onWatchEvent)
  return { loaded, dirs, files, watcher }
}

function reconcileDir(
  tracker: TrackedProject,
  relDir: string,
  trackedDir: TrackedDir,
  newlyCreated: Set<string>,
  events: FileEvent[],
): void {
  const { loaded, dirs, files } = tracker
  const currentMtime = statDirMtime(trackedDir.absPath)
  if (currentMtime === undefined) {
    dirs.delete(relDir)
    return
  }
  if (currentMtime === trackedDir.mtimeNs)
    return
  trackedDir.mtimeNs = currentMtime

  let entries
  try {
    entries = readdirSync(trackedDir.absPath, { withFileTypes: true })
  }
  catch {
    return
  }
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const name = entry.name
    if (shouldSkipEntry(name))
      continue
    const relPath = relDir
      ? `${relDir}/${name}`
      : name
    if (entry.isDirectory() && !dirs.has(relPath)) {
      const added: FileEvent[] = []
      walkAndRecord(loaded.root, relPath, dirs, files, added)
      for (const ev of added) {
        newlyCreated.add(ev.path)
        events.push(ev)
      }
    }
    else if (entry.isFile() && !files.has(relPath)) {
      const absFile = join(trackedDir.absPath, name)
      const stamp = statBigInt(absFile)
      if (stamp) {
        files.set(relPath, { absPath: absFile, stamp })
        newlyCreated.add(relPath)
        events.push({ type: 'create', path: relPath })
      }
    }
  }
}

/**
 * Reconciles tracked directory and file nanosecond stamps against disk.
 * Updates recorded stamps BEFORE `project.update` reads files so concurrent edits are never missed.
 */
function reconcileTracker(tracker: TrackedProject): FileEvent[] {
  const events: FileEvent[] = []
  const newlyCreated = new Set<string>()

  const existingDirs = [
    ...tracker.dirs.keys(),
  ]
  for (let d = 0; d < existingDirs.length; d++) {
    const relDir = existingDirs[d]!
    reconcileDir(tracker, relDir, tracker.dirs.get(relDir)!, newlyCreated, events)
  }

  for (const [relPath, tracked] of tracker.files) {
    if (newlyCreated.has(relPath))
      continue
    const currentStamp = statBigInt(tracked.absPath)
    if (currentStamp === undefined) {
      tracker.files.delete(relPath)
      events.push({ type: 'delete', path: relPath })
    }
    else if (stampChanged(tracked.stamp, currentStamp)) {
      tracked.stamp = currentStamp
      events.push({ type: 'change', path: relPath })
    }
  }

  return events
}

function configWatchPaths(target: WorkspaceTarget, workspace: Workspace): string[] {
  const paths = new Set<string>()
  const addDirFiles = (dir: string): void => {
    for (const name of configFileNames)
      paths.add(join(dir, name))
    paths.add(join(dir, 'package.json'))
    paths.add(join(dir, 'pnpm-workspace.yaml'))
    paths.add(join(dir, '.vscode', 'settings.json'))
    paths.add(join(dir, '.gitignore'))
  }
  if (target.configFile)
    paths.add(target.configFile)
  if (workspace.configFile)
    paths.add(workspace.configFile)
  addDirFiles(target.root)
  addDirFiles(workspace.root)
  for (const loaded of workspace.projects) {
    if (loaded.configFile)
      paths.add(loaded.configFile)
    addDirFiles(loaded.root)
  }
  return [...paths].sort()
}

function computeConfigFingerprint(paths: readonly string[]): string {
  const parts: string[] = []
  for (const file of paths) {
    const s = statBigInt(file)
    parts.push(s
      ? `${file}:${s.mtimeNs}:${s.ctimeNs}:${s.size}:${s.ino}`
      : `${file}:-`)
  }
  return parts.join('\n')
}

function filterWorkspaceForOptions(workspace: Workspace, options: GlobalOptions): Workspace {
  if (options.project === undefined)
    return workspace
  const matched = workspace.projects.filter(p => p.name === options.project)
  if (matched.length === 0) {
    throw errors.X18N0003({
      name: options.project,
      available: workspace.projects.map(p => p.name),
    })
  }
  return {
    root: workspace.root,
    configFile: workspace.configFile,
    projects: matched,
  }
}

/** Ensures the Unix socket path is free; returns `true` when an identical live daemon is already running. */
async function prepareSocketPath(target: WorkspaceTarget, currentVersion: string): Promise<boolean> {
  if (process.platform === 'win32')
    return false
  mkdirSync(target.socketDir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(target.socketDir, 0o700)
  }
  catch {
    // Ignore on filesystems that do not support chmod.
  }
  if (!existsSync(target.socketPath))
    return false

  try {
    const response = await sendDaemonRequest(target.socketPath, { type: 'status', version: currentVersion }, 1_000)
    if (response.ok && response.type === 'status' && response.version === currentVersion)
      return true
    if (!response.ok && response.reason === 'version_mismatch')
      await waitUntilSocketGone(target.socketPath)
  }
  catch {
    // Dead socket (e.g. ECONNREFUSED); unlink below.
  }
  rmSync(target.socketPath, { force: true })
  return false
}

function writeResponse(socket: Socket, response: DaemonResponse): void {
  if (!socket.destroyed)
    socket.end(`${JSON.stringify(response)}\n`)
}

function writeRunResponse(socket: Socket, code: number, stdout: string, stderr: string): void {
  if (socket.destroyed)
    return
  const stdoutBuf = stdout
    ? Buffer.from(stdout, 'utf8')
    : undefined
  const stderrBuf = stderr
    ? Buffer.from(stderr, 'utf8')
    : undefined
  const header: DaemonResponse = {
    ok: true,
    type: 'run',
    code,
    stdoutBytes: stdoutBuf?.length ?? 0,
    stderrBytes: stderrBuf?.length ?? 0,
  }
  socket.write(`${JSON.stringify(header)}\n`)
  if (stdoutBuf)
    socket.write(stdoutBuf)
  if (stderrBuf)
    socket.write(stderrBuf)
  socket.end()
}

async function runCaptured(
  req: Extract<DaemonRequest, { readonly type: 'run' }>,
  workspace: Workspace,
  executeCli: CliExecutor,
): Promise<{ readonly code: number, readonly stdout: string, readonly stderr: string }> {
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  const origStdoutWrite = process.stdout.write.bind(process.stdout)
  const origStderrWrite = process.stderr.write.bind(process.stderr)
  const origIsTTY = process.stdout.isTTY
  const origCwd = process.cwd()
  const origNoColor = process.env.NO_COLOR
  const origForceColor = process.env.FORCE_COLOR
  const origDebug = process.env.DEBUG
  const origExitCode = process.exitCode

  const capture = (chunks: string[]) => (chunk: string | Uint8Array, encoding?: BufferEncoding | ((err?: Error | null) => void), cb?: (err?: Error | null) => void): boolean => {
    const text = typeof chunk === 'string'
      ? chunk
      : Buffer.from(chunk).toString(typeof encoding === 'string'
          ? encoding
          : 'utf8')
    chunks.push(text)
    const done = typeof encoding === 'function'
      ? encoding
      : cb
    done?.(null)
    return true
  }

  const applyEnv = (key: string, value: string | undefined): void => {
    if (value === undefined)
      delete process.env[key]
    else
      process.env[key] = value
  }

  try {
    if (req.cwd && existsSync(req.cwd))
      process.chdir(req.cwd)
    applyEnv('NO_COLOR', req.env.NO_COLOR)
    applyEnv('FORCE_COLOR', req.env.FORCE_COLOR)
    applyEnv('DEBUG', req.env.DEBUG)
    // Temporarily match the caller's TTY state so `useColor()` matches one-shot CLI.
    Object.defineProperty(process.stdout, 'isTTY', {
      value: req.isTTY,
      configurable: true,
      writable: true,
    })
    process.stdout.write = capture(stdoutChunks) as typeof process.stdout.write // capture buffer mimics WriteStream.write signature
    process.stderr.write = capture(stderrChunks) as typeof process.stderr.write // capture buffer mimics WriteStream.write signature
    setWorkspaceProvider(options => filterWorkspaceForOptions(workspace, options))
    process.exitCode = 0
    const code = await executeCli(['node', 'x18n', ...req.argv])
    return {
      code,
      stdout: stdoutChunks.join(''),
      stderr: stderrChunks.join(''),
    }
  }
  finally {
    setWorkspaceProvider(undefined)
    process.stdout.write = origStdoutWrite
    process.stderr.write = origStderrWrite
    Object.defineProperty(process.stdout, 'isTTY', {
      value: origIsTTY,
      configurable: true,
      writable: true,
    })
    applyEnv('NO_COLOR', origNoColor)
    applyEnv('FORCE_COLOR', origForceColor)
    applyEnv('DEBUG', origDebug)
    process.exitCode = origExitCode
    try {
      process.chdir(origCwd)
    }
    catch {
      // Original directory may have been removed in tests.
    }
  }
}

export async function serveDaemon(target: WorkspaceTarget, executeCli: CliExecutor): Promise<void> {
  const currentVersion = daemonVersion()
  const idleTimeoutMs = daemonIdleTimeoutMs()

  if (await prepareSocketPath(target, currentVersion))
    return

  let workspace: Workspace
  let trackers: TrackedProject[] = []
  let configPaths: string[] = []
  let configHash = ''
  let configWarnings: string[] = []
  let syncChain: Promise<void> = Promise.resolve()
  let requestChain: Promise<void> = Promise.resolve()
  let requests = 0
  let shuttingDown = false
  let ownsSocket = false
  const startedAt = Date.now()

  const disposeState = (): void => {
    for (const tracker of trackers) {
      tracker.watcher?.dispose()
      tracker.loaded.project.dispose()
    }
    trackers = []
  }

  const queueSync = (): Promise<void> => {
    const next = syncChain.then(async () => {
      if (shuttingDown)
        return
      for (const tracker of trackers) {
        const events = reconcileTracker(tracker)
        await tracker.loaded.project.update(events)
      }
    })
    syncChain = next.catch(() => {})
    return next
  }

  const loadState = async (): Promise<void> => {
    disposeState()
    configHash = ''
    const warnings: string[] = []
    workspace = await loadWorkspace({
      cwd: target.root,
      configFile: target.configFile,
      upward: false,
      cache: true,
      logger: {
        ...stderrLogger,
        warn: (message) => {
          warnings.push(`warning: ${message}\n`)
        },
      },
    })
    configWarnings = warnings
    configPaths = configWatchPaths(target, workspace)
    configHash = computeConfigFingerprint(configPaths)
    trackers = workspace.projects.map(loaded => createProjectTracker(loaded, () => {
      void queueSync()
    }))
  }

  await loadState()

  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let server: ReturnType<typeof createServer>

  const shutdown = (): void => {
    if (shuttingDown)
      return
    shuttingDown = true
    clearTimeout(idleTimer)
    disposeState()
    server.close(() => {
      if (ownsSocket && process.platform !== 'win32')
        rmSync(target.socketPath, { force: true })
    })
    if (ownsSocket && process.platform !== 'win32')
      rmSync(target.socketPath, { force: true })
    // Ensure chokidar or lingering handles do not keep the daemon alive past shutdown.
    const forceExit = setTimeout(() => {
      process.exit(0)
    }, 200)
    forceExit.unref()
  }

  const resetIdleTimer = (): void => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(shutdown, idleTimeoutMs)
    idleTimer.unref()
  }

  const handleRequest = async (socket: Socket, req: DaemonRequest): Promise<void> => {
    resetIdleTimer()
    if (req.version !== currentVersion) {
      writeResponse(socket, {
        ok: false,
        reason: 'version_mismatch',
        serverVersion: currentVersion,
      })
      setTimeout(shutdown, 10)
      return
    }
    if (req.type === 'status') {
      writeResponse(socket, {
        ok: true,
        type: 'status',
        version: currentVersion,
        pid: process.pid,
        root: target.root,
        ...target.configFile !== undefined && { configFile: target.configFile },
        socketPath: target.socketPath,
        projects: workspace.projects.map(p => p.name),
        startedAt,
        requests,
        idleTimeoutMs,
      })
      return
    }
    if (req.type === 'stop') {
      writeResponse(socket, {
        ok: true,
        type: 'stop',
        pid: process.pid,
      })
      setTimeout(shutdown, 10)
      return
    }
    if (req.type === 'run') {
      requests++
      const latestConfigHash = computeConfigFingerprint(configPaths)
      if (latestConfigHash !== configHash)
        await loadState()
      else
        await queueSync()
      const result = await runCaptured(req, workspace, executeCli)
      writeRunResponse(socket, result.code, result.stdout, `${configWarnings.join('')}${result.stderr}`)
    }
  }

  const enqueueRequest = (socket: Socket, req: DaemonRequest): Promise<void> => {
    const run = requestChain.then(async () => {
      if (shuttingDown) {
        writeResponse(socket, { ok: false, reason: 'error', message: 'Daemon is shutting down' })
        return
      }
      try {
        await handleRequest(socket, req)
      }
      catch (error) {
        writeResponse(socket, {
          ok: false,
          reason: 'error',
          message: error instanceof Error
            ? error.message
            : String(error),
        })
      }
    })
    requestChain = run.catch(() => {})
    return run
  }

  server = createServer((socket) => {
    let buffer = ''
    let handled = false
    socket.setEncoding('utf8')
    socket.on('error', () => {
      socket.destroy()
    })
    socket.on('data', (chunk: string) => {
      if (handled)
        return
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline === -1)
        return
      handled = true
      let req: DaemonRequest
      try {
        req = JSON.parse(buffer.slice(0, newline)) as DaemonRequest
      }
      catch {
        writeResponse(socket, { ok: false, reason: 'error', message: 'Malformed JSON request' })
        return
      }
      void enqueueRequest(socket, req)
    })
  })

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(target.socketPath, () => {
      ownsSocket = true
      if (process.platform !== 'win32') {
        try {
          chmodSync(target.socketPath, 0o600)
        }
        catch {
          // Ignore on filesystems that do not support chmod.
        }
      }
      resetIdleTimer()
      resolve()
    })
  })

  await new Promise<void>((resolve) => {
    server.once('close', resolve)
  })
}
