import type { DevframeDefinition } from 'devframe'
import type { DevframeInstance } from 'devframe/initiate'
import type { Connection } from 'vscode-languageserver'
import type { OpenUiResult } from './protocol'
import type { ServerProject } from './server'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createX18nDevframe } from '@x18n/ui'
import { initDevframe } from 'devframe/initiate'
import { getTempAuthCodeInfo } from 'devframe/node/auth'

export interface UiServers {
  readonly open: (entry: ServerProject) => Promise<OpenUiResult>
  readonly close: () => Promise<void>
}

interface UiServer {
  readonly origin: string
  readonly close: () => Promise<void>
}

/**
 * Temporary patch until devframe's `createDevServer` forwards `getStorageDir` and `register`
 * to `initDevframe` (upstream PR pending). Starting the instance directly keeps the embedded
 * UI's auth storage in the project cache instead of `~/.x18n`, and keeps the server out of
 * `~/.devframe/instances/`. Remove this helper once the upstream options are available.
 */
async function startUiServer(definition: DevframeDefinition, root: string): Promise<UiServer> {
  const host = '127.0.0.1'
  let instance: DevframeInstance | undefined
  const server = createServer((req, res) => {
    if (instance) {
      instance.nodeMiddleware(req, res)
      return
    }
    res.statusCode = 503
    res.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, host, () => resolve())
  })
  const address = server.address()
  if (typeof address !== 'object' || address === null) {
    server.close()
    throw new Error('x18n UI server did not bind a port')
  }
  const origin = `http://${host}:${address.port}`
  const storageDir = join(root, 'node_modules/.cache/x18n/devframe')
  const devframe = initDevframe(definition, {
    base: '/',
    server,
    host,
    origin,
    auth: true,
    register: false,
    destroyUnmatchedUpgrades: true,
    getStorageDir: scope => join(storageDir, scope),
  })
  instance = devframe
  try {
    await devframe.ready
  }
  catch (error) {
    await devframe.close().catch(() => {})
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    throw error
  }
  return {
    origin,
    async close() {
      await devframe.close()
      await new Promise<void>(resolveClose => server.close(() => resolveClose()))
    },
  }
}

/**
 * One devframe dev server per project, on loopback, sharing the server's `Project`.
 * The token is devframe's one-time code: the webview passes it as the magic link
 * fragment (`#devframe_otp=<token>`), which the UI exchanges for a session.
 */
export function createUiServers(connection: Connection): UiServers {
  const servers = new Map<ServerProject, Promise<UiServer>>()
  return {
    async open(entry) {
      let server = servers.get(entry)
      if (!server) {
        server = startUiServer(createX18nDevframe([entry], {
          openInEditor: async ({ path, line, column }) => {
            const position = { line: line - 1, character: column - 1 }
            await connection.window.showDocument({
              uri: pathToFileURL(join(entry.root, path)).href,
              takeFocus: true,
              selection: { start: position, end: position },
            })
          },
        }), entry.root)
        servers.set(entry, server)
        void server.catch(() => {
          if (servers.get(entry) === server)
            servers.delete(entry)
        })
      }
      const started = await server
      if (servers.get(entry) !== server)
        throw new Error('UI server was closed while starting')
      return { url: `${started.origin}/`, token: getTempAuthCodeInfo().code }
    },
    async close() {
      const current = [
        ...servers.values(),
      ]
      servers.clear()
      await Promise.allSettled(current.map(async server => (await server).close()))
    },
  }
}
