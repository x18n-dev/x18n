import type { CompletionItem, MessageConnection } from 'vscode-languageserver/node'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { createLineIndex } from '@x18n/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { createConnection, InitializeRequest } from 'vscode-languageserver/node'
import { methods, setupServer } from '../src'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

async function open(files: Record<string, string>): Promise<{ client: MessageConnection, uri: (path: string) => string }> {
  const root = await mkdtemp(join(tmpdir(), 'x18n-completion-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  const toServer = new PassThrough()
  const toClient = new PassThrough()
  const server = createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient))
  setupServer(server)
  server.listen()
  const client = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer))
  client.listen()
  cleanups.push(() => client.dispose(), () => server.dispose())
  await client.sendRequest(InitializeRequest.type, { processId: null, rootUri: pathToFileURL(root).href, capabilities: {} })
  await client.sendNotification('initialized', {})
  await client.sendRequest(methods.projects)
  return {
    client,
    uri: path => pathToFileURL(join(root, path)).href,
  }
}

function positionIn(text: string, needle: string, delta = 1): { line: number, character: number } {
  return createLineIndex(text).position(text.indexOf(needle) + delta)
}

function emptySlot(text: string, call: string): { line: number, character: number } {
  return positionIn(text, call, call.indexOf('\'\'') + 1)
}

function packageJson(dependencies: Record<string, string>): string {
  return JSON.stringify({
    dependencies,
  })
}

describe('key completion', () => {
  it('offers file-layer keys only to file-layer calls', async () => {
    const text = [
      '<script setup lang="ts">',
      'import { useI18n } from \'vue-i18n\'',
      'const { t: globalT } = useI18n({ useScope: \'global\' })',
      'const { t: localT } = useI18n({ useScope: \'local\' })',
      '</script>',
      '<template>',
      '  <p>{{ globalT(\'\') }}</p>',
      '  <p>{{ localT(\'\') }}</p>',
      '</template>',
      '<i18n lang="json">',
      '{ "en": { "local": { "hint": "Local hint" } }, "de": { "local": { "hint": "Lokaler Hinweis" } } }',
      '</i18n>',
      '',
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'vue-i18n': '*' }),
      'src/locales/en.json': JSON.stringify({
        app: { title: 'Global title' },
        shared: 'Shared',
      }),
      'src/Mixed.vue': text,
    })

    const globalItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/Mixed.vue'),
      },
      position: emptySlot(text, 'globalT(\'\')'),
    })
    expect(globalItems.map(item => item.label)).toEqual(['app.title', 'shared'])
    expect(globalItems.find(item => item.label === 'app.title')?.detail).toBe('Global title')

    const localItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/Mixed.vue'),
      },
      position: emptySlot(text, 'localT(\'\')'),
    })
    expect(localItems.map(item => item.label)).toEqual(['app.title', 'shared', 'local.hint'])
    expect(localItems.find(item => item.label === 'local.hint')?.detail).toBe('Local hint')
    const resolved: CompletionItem = await client.sendRequest('completionItem/resolve', localItems.find(item => item.label === 'local.hint'))
    expect(resolved.documentation).toMatchObject({
      kind: 'markdown',
      value: expect.stringContaining('Lokaler Hinweis'),
    })
  })
})
