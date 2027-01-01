import type { InitializeParams } from 'vscode-languageserver/node'
import type { DecorationsResult, ProjectInfo } from '../src'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { createConnection, InitializeRequest } from 'vscode-languageserver/node'
import { methods, setupServer } from '../src'

const fixtures = fileURLToPath(new URL('../../../test/fixtures/', import.meta.url))

function deferred<T = void>(): { promise: Promise<T>, resolve: (value: T) => void, reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('server initialization readiness', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    while (cleanups.length > 0)
      await cleanups.pop()!()
  })

  it('keeps ready pending while awaiting workDoneProgress so early requests and didOpen do not see empty projects', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'x18n-lsp-init-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    await cp(join(fixtures, 'vue-i18n'), dir, { recursive: true })

    const toServer = new PassThrough()
    const toClient = new PassThrough()
    const server = createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient))
    setupServer(server)
    server.listen()
    const client = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer))
    const progressGate = deferred()
    const progressRequested = deferred()
    client.onRequest('window/workDoneProgress/create', async () => {
      progressRequested.resolve()
      await progressGate.promise
      return null
    })
    client.listen()
    cleanups.push(() => client.dispose(), () => server.dispose())

    const params: InitializeParams = {
      processId: null,
      rootUri: pathToFileURL(dir).href,
      capabilities: {
        window: { workDoneProgress: true },
      },
    }
    await client.sendRequest(InitializeRequest.type, params)
    await client.sendNotification('initialized', {})
    await progressRequested.promise

    // Send x18n/projects and didOpen while initialized() is still awaiting window/workDoneProgress/create.
    const docUri = pathToFileURL(join(dir, 'src/App.vue')).href
    const projectsPromise = client.sendRequest<ProjectInfo[]>(methods.projects)
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: docUri,
        languageId: 'vue',
        version: 1,
        text: `<template>{{ t('app.title') }} {{ t('early.unsaved.key') }}</template>\n`,
      },
    })

    progressGate.resolve()

    const projects = await projectsPromise
    expect(projects.length).toBeGreaterThan(0)

    const decorations = await client.sendRequest<DecorationsResult>(methods.decorations, { uri: docUri })
    expect(decorations.decorations.map(d => d.key)).toContain('early.unsaved.key')
  })
})

describe('createUiServers', () => {
  it('evicts a failed startup and does not leak servers opened during close', async () => {
    const starts: { ready: ReturnType<typeof deferred<void>>, close: () => Promise<void> }[] = []
    const closed: string[] = []
    const closeGate = deferred()

    vi.resetModules()
    vi.doMock('devframe/initiate', () => ({
      initDevframe: () => {
        const ready = deferred()
        const start: { ready: ReturnType<typeof deferred<void>>, close: () => Promise<void> } = {
          ready,
          close: async () => {},
        }
        starts.push(start)
        return {
          ready: ready.promise,
          close: () => start.close(),
          nodeMiddleware: () => {},
        }
      },
    }))
    vi.doMock('devframe/node/auth', () => ({
      getTempAuthCodeInfo: () => ({ code: 'otp' }),
    }))
    vi.doMock('@x18n/ui', () => ({
      createX18nDevframe: () => ({}),
    }))

    const { createUiServers } = await import('../src/ui')
    const ui = createUiServers({} as never)
    const entry1 = { name: 'p1', root: '/p1' } as never
    const entry2 = { name: 'p2', root: '/p2' } as never

    // 1. First startup fails; second attempt must retry instead of hitting a poisoned promise.
    const firstOpen = ui.open(entry1)
    await vi.waitFor(() => expect(starts.length).toBe(1))
    starts[0]!.ready.reject(new Error('port failed'))
    await expect(firstOpen).rejects.toThrow('port failed')

    const retryOpen = ui.open(entry1)
    await vi.waitFor(() => expect(starts.length).toBe(2))
    starts[1]!.close = async () => {
      await closeGate.promise
      closed.push('p1')
    }
    starts[1]!.ready.resolve()
    const retried = await retryOpen
    expect(retried.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect(retried.token).toBe('otp')

    // 2. While close() awaits p1.close(), open(entry2) starts a new server that must NOT be leaked by close().
    const closing = ui.close()
    const open2 = ui.open(entry2)
    await vi.waitFor(() => expect(starts.length).toBe(3))
    starts[2]!.close = async () => {
      closed.push('p2')
    }
    starts[2]!.ready.resolve()
    const opened2 = await open2
    expect(opened2.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect(opened2.token).toBe('otp')

    closeGate.resolve()
    await closing
    expect(closed).toEqual(['p1'])

    // A subsequent close() still knows about p2 and closes it cleanly.
    await ui.close()
    expect(closed).toEqual(['p1', 'p2'])

    vi.doUnmock('devframe/initiate')
    vi.doUnmock('devframe/node/auth')
    vi.doUnmock('@x18n/ui')
  })
})
