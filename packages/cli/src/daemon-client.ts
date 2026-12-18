import type { DaemonRequest, DaemonResponse, WorkspaceTarget } from './daemon/protocol'
import { Buffer } from 'node:buffer'
import { connect } from 'node:net'
import process from 'node:process'
import { daemonVersion, parseFastPathArgs, resolveWorkspaceTarget, sleep } from './daemon/protocol'

const defaultRequestTimeoutMs = 30_000
const startupTimeoutMs = 15_000

export function sendDaemonRequest(socketPath: string, request: DaemonRequest, timeoutMs: number = defaultRequestTimeoutMs): Promise<DaemonResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    let settled = false
    let buffer = ''
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (error: Error | undefined, response?: DaemonResponse): void => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error)
        reject(error)
      else
        resolve(response!)
    }

    timer = setTimeout(() => {
      finish(new Error(`Daemon request timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    socket.setEncoding('utf8')
    socket.on('error', error => finish(error))
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(request)}\n`)
    })
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const newline = buffer.indexOf('\n')
      if (newline === -1)
        return
      try {
        finish(undefined, JSON.parse(buffer.slice(0, newline)) as DaemonResponse)
      }
      catch (error) {
        finish(error instanceof Error
          ? error
          : new Error(String(error)))
      }
    })
    socket.on('end', () => {
      if (settled)
        return
      if (buffer.trim()) {
        try {
          finish(undefined, JSON.parse(buffer.trim()) as DaemonResponse)
          return
        }
        catch {
          // Fall through to unexpected EOF error.
        }
      }
      finish(new Error('Daemon closed the connection before responding'))
    })
  })
}

type StreamRunOutcome
  = | { readonly kind: 'done', readonly code: number }
    | { readonly kind: 'version_mismatch' }
    | { readonly kind: 'fallback' }

/**
 * Streams a `run` request directly to `process.stdout` / `process.stderr` using the
 * header + raw byte framing (`<json>\n<stdoutBytes><stderrBytes>`) without JSON-escaping large outputs.
 */
function streamDaemonRun(socketPath: string, request: DaemonRequest, timeoutMs: number = defaultRequestTimeoutMs): Promise<StreamRunOutcome> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath)
    let settled = false
    let headerParsed = false
    let headerChunks: Buffer[] = []
    let stdoutRemaining = 0
    let stderrRemaining = 0
    let exitCode = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (error: Error | undefined, outcome?: StreamRunOutcome): void => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error)
        reject(error)
      else
        resolve(outcome!)
    }

    timer = setTimeout(() => {
      finish(new Error(`Daemon request timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    const consumePayload = (data: Buffer): void => {
      let offset = 0
      if (stdoutRemaining > 0 && offset < data.length) {
        const take = Math.min(stdoutRemaining, data.length - offset)
        process.stdout.write(data.subarray(offset, offset + take))
        offset += take
        stdoutRemaining -= take
      }
      if (stderrRemaining > 0 && offset < data.length) {
        const take = Math.min(stderrRemaining, data.length - offset)
        process.stderr.write(data.subarray(offset, offset + take))
        stderrRemaining -= take
      }
      if (stdoutRemaining === 0 && stderrRemaining === 0)
        finish(undefined, { kind: 'done', code: exitCode })
    }

    socket.on('error', error => finish(error))
    socket.on('connect', () => {
      socket.write(`${JSON.stringify(request)}\n`)
    })
    socket.on('data', (chunk: Buffer) => {
      if (headerParsed) {
        consumePayload(chunk)
        return
      }
      const newline = chunk.indexOf(10 /* '\n' */)
      if (newline === -1) {
        headerChunks.push(chunk)
        return
      }
      headerChunks.push(chunk.subarray(0, newline))
      const headerText = Buffer.concat(headerChunks).toString('utf8')
      headerChunks = []
      let header: DaemonResponse
      try {
        header = JSON.parse(headerText) as DaemonResponse
      }
      catch {
        finish(undefined, { kind: 'fallback' })
        return
      }
      if (!header.ok) {
        finish(undefined, header.reason === 'version_mismatch'
          ? { kind: 'version_mismatch' }
          : { kind: 'fallback' })
        return
      }
      if (header.type !== 'run') {
        finish(undefined, { kind: 'fallback' })
        return
      }
      headerParsed = true
      exitCode = header.code
      stdoutRemaining = header.stdoutBytes
      stderrRemaining = header.stderrBytes
      process.stdout.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EPIPE')
          process.exit(0)
        throw error
      })
      const rest = chunk.subarray(newline + 1)
      if (rest.length > 0 || (stdoutRemaining === 0 && stderrRemaining === 0))
        consumePayload(rest)
    })
    socket.on('end', () => {
      if (settled)
        return
      if (headerParsed && stdoutRemaining === 0 && stderrRemaining === 0)
        finish(undefined, { kind: 'done', code: exitCode })
      else
        finish(new Error('Daemon closed the connection before completing response'))
    })
  })
}

async function waitForDaemonReady(socketPath: string, expectedVersion: string, exited: () => boolean): Promise<boolean> {
  const deadline = Date.now() + startupTimeoutMs
  let delay = 20
  while (Date.now() < deadline) {
    if (exited())
      return false
    try {
      const response = await sendDaemonRequest(socketPath, { type: 'status', version: expectedVersion }, 1_000)
      if (response.ok && response.type === 'status' && response.version === expectedVersion)
        return true
    }
    catch {
      // Daemon is still starting up.
    }
    await sleep(delay)
    delay = Math.min(delay + 15, 100)
  }
  return false
}

export async function spawnDaemonDetached(target: WorkspaceTarget): Promise<boolean> {
  const [{ spawn }, { dirname, join }, { fileURLToPath }] = await Promise.all([
    import('node:child_process'),
    import('node:path'),
    import('node:url'),
  ])
  // Built layout: `dist/daemon-client.mjs` -> `../bin.mjs`; source layout: `src/daemon-client.ts` -> `../bin.mjs`.
  const binPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin.mjs')
  const args = [
    binPath,
    'daemon',
    '__serve',
    '--root',
    target.root,
    ...target.configFile
      ? ['--config', target.configFile]
      : [],
  ]
  let childExited = false
  const child = spawn(process.execPath, args, {
    cwd: target.root,
    detached: true,
    stdio: 'ignore',
    env: process.env,
    windowsHide: true,
  })
  child.once('exit', () => {
    childExited = true
  })
  child.once('error', () => {
    childExited = true
  })
  child.unref()
  return waitForDaemonReady(target.socketPath, daemonVersion(), () => childExited)
}

function buildRunRequest(argv: readonly string[]): DaemonRequest {
  return {
    type: 'run',
    version: daemonVersion(),
    argv,
    cwd: process.cwd(),
    isTTY: process.stdout.isTTY === true,
    env: {
      ...process.env.NO_COLOR !== undefined && { NO_COLOR: process.env.NO_COLOR },
      ...process.env.FORCE_COLOR !== undefined && { FORCE_COLOR: process.env.FORCE_COLOR },
      ...process.env.DEBUG !== undefined && { DEBUG: process.env.DEBUG },
    },
  }
}

async function spawnAndStream(target: WorkspaceTarget, request: DaemonRequest): Promise<boolean> {
  if (!(await spawnDaemonDetached(target)))
    return false
  const outcome = await streamDaemonRun(target.socketPath, request)
  if (outcome.kind !== 'done')
    return false
  process.exitCode = outcome.code
  return true
}

/**
 * Zero-dep fast path invoked from `bin.mjs` before loading `dist/cli.mjs`.
 * Returns `true` when the daemon handled the command, or `false` to fall back to one-shot CLI.
 */
export async function tryDaemonFastPath(): Promise<boolean> {
  const argv = process.argv.slice(2)
  const match = parseFastPathArgs(argv, process.env)
  if (!match)
    return false

  const target = resolveWorkspaceTarget(process.cwd(), {
    root: match.root,
    config: match.config,
  })
  const request = buildRunRequest(argv)

  try {
    const outcome = await streamDaemonRun(target.socketPath, request)
    if (outcome.kind === 'done') {
      process.exitCode = outcome.code
      return true
    }
    if (outcome.kind === 'version_mismatch') {
      await sleep(80)
      return await spawnAndStream(target, request)
    }
    return false
  }
  catch {
    try {
      return await spawnAndStream(target, request)
    }
    catch {
      return false
    }
  }
}
