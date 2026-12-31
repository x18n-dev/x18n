import type { DevframeRpcClientFunctions, DevframeRpcServerFunctions } from 'devframe/types'
import type { MessageConnection } from 'vscode-jsonrpc/node'
import type { InitializeParams, Location, PublishDiagnosticsParams, WorkspaceEdit } from 'vscode-languageserver/node'
import type { ReviewsResult, UnusedDeletionResult } from '../src'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { applyTextEdits, createLineIndex } from '@x18n/core'
import { createRpcClient } from 'devframe/rpc/client'
import { createWsRpcChannel } from 'devframe/rpc/transports/ws-client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { createConnection, InitializeRequest, TextDocumentSyncKind } from 'vscode-languageserver/node'
import { version } from '../package.json' with { type: 'json' }
import { methods, setupServer } from '../src'

const fixtures = fileURLToPath(new URL('../../../test/fixtures/', import.meta.url))
let root: string
let client: MessageConnection
const diagnostics = new Map<string, PublishDiagnosticsParams['diagnostics']>()
const disposers: (() => void)[] = []

const posixRelative = (file: string): string => relative(root, file).replace(/\\/g, '/')
const uri = (path: string): string => pathToFileURL(join(root, path)).href

async function text(path: string): Promise<string> {
  return readFile(join(root, path), 'utf8')
}

async function position(path: string, needle: string, delta = 1): Promise<{ line: number, character: number }> {
  const content = await text(path)
  return createLineIndex(content).position(content.indexOf(needle) + delta)
}

function relativeOf(location: Location): string {
  return posixRelative(fileURLToPath(location.uri))
}

async function changedBy(edit: WorkspaceEdit): Promise<Map<string, string>> {
  const changed = new Map<string, string>()
  for (const change of edit.documentChanges ?? []) {
    if (!('textDocument' in change))
      continue
    const path = posixRelative(fileURLToPath(change.textDocument.uri))
    const content = await text(path)
    const index = createLineIndex(content)
    changed.set(path, applyTextEdits(content, change.edits.map(e => ({
      range: {
        start: index.offset(e.range.start),
        end: index.offset(e.range.end),
      },
      text: 'newText' in e
        ? e.newText
        : '',
    }))))
  }
  return changed
}

async function connect(dir: string, initializationOptions?: InitializeParams['initializationOptions']): Promise<MessageConnection> {
  const toServer = new PassThrough()
  const toClient = new PassThrough()
  const server = createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient))
  setupServer(server)
  server.listen()
  const connection = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer))
  connection.onNotification('textDocument/publishDiagnostics', (params: PublishDiagnosticsParams) => {
    diagnostics.set(params.uri, params.diagnostics)
  })
  connection.listen()
  disposers.push(() => connection.dispose(), () => server.dispose())
  const params: InitializeParams = {
    processId: null,
    rootUri: pathToFileURL(dir).href,
    capabilities: {},
    initializationOptions,
  }
  const result = await connection.sendRequest(InitializeRequest.type, params)
  expect(result.serverInfo).toEqual({ name: 'x18n', version })
  expect(result.capabilities.textDocumentSync).toBe(TextDocumentSyncKind.Incremental)
  expect(result.capabilities.completionProvider?.triggerCharacters).toEqual(['.', '\'', '"', '`', ':', '{', ','])
  expect(result.capabilities.signatureHelpProvider?.triggerCharacters).toEqual(['(', '\'', '"', '`', ',', '{'])
  await connection.sendNotification('initialized', {})
  await connection.sendRequest(methods.projects)
  return connection
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'x18n-lsp-'))
  await cp(join(fixtures, 'vue-i18n'), root, { recursive: true })
  await writeFile(join(root, 'src/DualBlock.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('local.hint') }}</p>
  <p>{{ t('nav.about') }}</p>
  <p>{{ t('app.title') }}</p>
  <p>{{ t('app.title') }}</p>
</template>

<i18n lang="json">
{
  "en": { "local": { "hint": "Tasks are kept in memory", "unused": "Unused block" }, "app": { "title": "Block title" } },
  "de": { "local": { "hint": "Aufgaben bleiben im Speicher", "unused": "Ungenutzter Block" }, "app": { "title": "Block-Titel" } }
}
</i18n>
`)
  await writeFile(join(root, 'src/OtherBlock.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('local.other') }}</p>
</template>

<i18n lang="json">
{
  "en": { "local": { "other": "Other block" } },
  "de": { "local": { "other": "Anderer Block" } }
}
</i18n>
`)
  await writeFile(join(root, 'src/Edit.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('edit.key') }}</p>
</template>

<i18n lang="json">
{
  "en": { "edit": { "key": "Edit block" } },
  "de": { "edit": { "key": "Block bearbeiten" } }
}
</i18n>
`)
  await writeFile(join(root, 'src/Rename.vue'), `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('rename.only') }}</p>
</template>

<i18n lang="json">
{
  "en": { "rename": { "only": "Rename block" } },
  "de": { "rename": { "only": "Umbenennen" } }
}
</i18n>
`)
  client = await connect(root)
})

afterAll(async () => {
  disposers.splice(0).forEach(dispose => dispose())
  await rm(root, { recursive: true, force: true })
})

describe('language server', () => {
  it('lists projects through x18n/projects', async () => {
    const projects: { name: string, locales: { code: string }[] }[] = await client.sendRequest(methods.projects)
    expect(projects[0]!.locales.map(l => l.code)).toEqual(['en', 'de'])
  })

  it('lists missing keys in the key tree', async () => {
    const children: { key: string, label: string, leaf: boolean, missingKey?: boolean }[] = await client.sendRequest(methods.tree, { parent: 'app' })
    expect(children.find(child => child.key === 'app.titel')).toMatchObject({
      key: 'app.titel',
      label: 'titel',
      leaf: true,
      missingKey: true,
    })
  })

  it('goes to the source-locale entry from a usage', async () => {
    const result: Location[] = await client.sendRequest('textDocument/definition', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'nav.home'),
    })
    expect(result.map(relativeOf)).toEqual(['src/locales/en.json'])
    expect(result[0]!.range.start).toEqual(await position('src/locales/en.json', '"home": "Home"'))
  })

  it('lists every locale entry as implementations', async () => {
    const result: Location[] = await client.sendRequest('textDocument/implementation', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'nav.home'),
    })
    expect(result.map(relativeOf)).toEqual(['src/locales/en.json', 'src/locales/de.json'])
  })

  it('finds references from a resource entry, including prefix usages', async () => {
    const result: Location[] = await client.sendRequest('textDocument/references', {
      textDocument: {
        uri: uri('src/locales/en.json'),
      },
      position: await position('src/locales/en.json', '"home": {', 2),
      context: { includeDeclaration: true },
    })
    expect(result.map(relativeOf)).toContain('src/App.vue')
    expect(result.map(relativeOf).filter(path => path.includes('locales/'))).toEqual([])
  })

  it('returns null from prepareRename outside keys', async () => {
    const result = await client.sendRequest('textDocument/prepareRename', {
      textDocument: {
        uri: uri('src/main.ts'),
      },
      position: { line: 0, character: 3 },
    })
    expect(result).toBeNull()
  })

  it('renames from a usage across locales and code', async () => {
    const pos = await position('src/App.vue', 'nav.home')
    const prepared: { placeholder: string } = await client.sendRequest('textDocument/prepareRename', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: pos,
    })
    expect(prepared.placeholder).toBe('nav.home')
    const edit: WorkspaceEdit = await client.sendRequest('textDocument/rename', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: pos,
      newName: 'nav.start',
    })
    const changed = new Map<string, string>()
    for (const change of edit.documentChanges ?? []) {
      if (!('textDocument' in change))
        continue
      const path = posixRelative(fileURLToPath(change.textDocument.uri))
      const content = await text(path)
      const index = createLineIndex(content)
      changed.set(path, applyTextEdits(content, change.edits.map(e => ({
        range: {
          start: index.offset(e.range.start),
          end: index.offset(e.range.end),
        },
        text: 'newText' in e
          ? e.newText
          : '',
      }))))
    }
    expect([
      ...changed.keys(),
    ].sort()).toEqual(['src/App.vue', 'src/locales/de.json', 'src/locales/en.json'])
    expect(changed.get('src/App.vue')).toContain('t(\'nav.start\')')
    expect(changed.get('src/locales/de.json')).toContain('"start": "Start"')
  })

  it('refuses a rename onto an existing key', async () => {
    const pos = await position('src/App.vue', 'nav.home')
    await expect(client.sendRequest('textDocument/rename', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: pos,
      newName: 'nav.about',
    })).rejects.toThrow(/already exists/)
  })

  it('reports the blocking message when a rename would replace it with a group', async () => {
    await expect(client.sendRequest('textDocument/rename', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'nav.home'),
      newName: 'nav.about.label',
    })).rejects.toMatchObject({
      data: {
        name: 'X18N4002',
        why: expect.stringContaining('"nav.about"'),
      },
    })
  })

  it('publishes the diagnostics of x18n check', async () => {
    await expect.poll(() => diagnostics.get(uri('src/App.vue'))?.map(d => d.code)).toEqual(['x18n:missing-key'])
    expect(diagnostics.get(uri('src/locales/de.json'))?.map(d => d.code)).toEqual(['x18n:placeholder-mismatch', 'x18n:empty-translation'])
  })

  it('hovers with values per locale and no command links by default', async () => {
    const hover: { contents: { value: string } } = await client.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'app.greeting'),
    })
    expect(hover.contents.value).toContain('| 🇺🇸 en | Hello {name} |')
    expect(hover.contents.value).toMatch(/\d+ usages?$/)
    expect(hover.contents.value).not.toContain('command:')
  })

  it('links only the hover commands the client lists', async () => {
    const editor = await connect(root, {
      hoverCommands: [
        'x18n.openKey',
        'x18n.translateWithAgent',
        'other.command',
        1,
      ],
    })
    const hover: { contents: { value: string } } = await editor.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'app.greeting'),
    })
    expect(hover.contents.value).toContain('| 🇺🇸 en | Hello {name} |')
    expect(hover.contents.value).toContain('[Open in UI](command:x18n.openKey?')
    expect(hover.contents.value).toContain('[Translate with agent](command:x18n.translateWithAgent?')
    expect(hover.contents.value).not.toContain('copyTranslatePrompt')
    expect(hover.contents.value).not.toContain('other.command')
  })

  it('completes keys in key slots', async () => {
    const items: { label: string }[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'nav.home'),
    })
    expect(items.map(i => i.label)).toContain('pages.home.title')
  })

  it('resolves completion items with all-locale documentation', async () => {
    const items: { label: string, data?: { project?: string, root?: string, key?: string } }[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'nav.home'),
    })
    const item = items.find(i => i.label === 'pages.home.title')!
    expect(item.data?.key).toBe('pages.home.title')
    const resolved: { documentation?: { kind: string, value: string } } = await client.sendRequest('completionItem/resolve', item)
    expect(resolved.documentation?.kind).toBe('markdown')
    expect(resolved.documentation?.value).toContain('pages.home.title')
    expect(resolved.documentation?.value).toContain('Welcome')
    expect(resolved.documentation?.value).toContain('Willkommen')

    const plain: { documentation?: unknown } = await client.sendRequest('completionItem/resolve', { label: 'plain' })
    expect(plain.documentation).toBeUndefined()

    const gone: { documentation?: { value: string } } = await client.sendRequest('completionItem/resolve', {
      label: 'gone',
      data: { project: item.data?.project, key: 'no.such.key' },
    })
    expect(gone.documentation?.value).toContain('key no longer exists')
  })

  it('completes a component block\'s own keys and documents their block values', async () => {
    const items: { label: string, detail?: string, data?: { project?: string, root?: string, key?: string, file?: string } }[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/DualBlock.vue'),
      },
      position: await position('src/DualBlock.vue', 'local.hint'),
    })
    const labels = items.map(i => i.label)
    expect(labels).toContain('local.hint')
    expect(labels).toContain('app.title')
    expect(labels).toContain('local.unused')
    expect(labels).toContain('pages.home.title')
    expect(labels).not.toContain('local.other')
    const item = items.find(i => i.label === 'local.hint')!
    expect(item.detail).toBe('Tasks are kept in memory')
    const resolved: { documentation?: { kind: string, value: string } } = await client.sendRequest('completionItem/resolve', item)
    expect(resolved.documentation?.kind).toBe('markdown')
    expect(resolved.documentation?.value).toContain('Tasks are kept in memory')
    expect(resolved.documentation?.value).toContain('Aufgaben bleiben im Speicher')
  })

  it('lists the key tree of a resource as document symbols', async () => {
    const symbols: { name: string, children: { name: string }[] }[] = await client.sendRequest('textDocument/documentSymbol', {
      textDocument: {
        uri: uri('src/locales/en.json'),
      },
    })
    expect(symbols.map(s => s.name)).toEqual([
      'app',
      'nav',
      'pages',
      'unused',
      'linked',
    ])
    expect(symbols[0]!.children.map(c => c.name)).toEqual(['title', 'greeting'])
  })

  it('answers x18n/keyAt and x18n/decorations', async () => {
    const keyAt: { key: string, type: string } = await client.sendRequest(methods.keyAt, {
      uri: uri('src/locales/en.json'),
      position: await position('src/locales/en.json', '"pages"', 2),
    })
    expect(keyAt).toMatchObject({ key: 'pages', type: 'subtree' })
    const result: { decorations: { key: string, state: string, value?: string, expression?: { start: unknown, end: unknown } }[] } = await client.sendRequest(methods.decorations, {
      uri: uri('src/App.vue'),
    })
    expect(result.decorations.map(d => `${d.key}:${d.state}`)).toContain('app.titel:missing')
    expect(result.decorations.find(d => d.key === 'app.greeting')?.value).toBe('Hello x')
    expect(result.decorations.find(d => d.key === 'app.greeting')?.expression).toEqual({ start: await position('src/App.vue', '$t(\'app.greeting', 0), end: await position('src/App.vue', ') }}</h1>') })
    expect(result.decorations.find(d => d.key === 'nav.about')?.expression).toBeUndefined()
  })

  it('decorates code in a component with an embedded resource block', async () => {
    const dual: { locale: string, decorations: { key: string, value?: string }[] } = await client.sendRequest(methods.decorations, {
      uri: uri('src/DualBlock.vue'),
    })
    expect(dual.locale).toBe('en')
    expect(dual.decorations.find(d => d.key === 'local.hint')?.value).toBe('Tasks are kept in memory')
    // The block does not hold the shared key, so the call reads the shared layer.
    expect(dual.decorations.find(d => d.key === 'nav.about')?.value).toBe('About')
    const at: { key: string, file?: string } = await client.sendRequest(methods.keyAt, {
      uri: uri('src/DualBlock.vue'),
      position: await position('src/DualBlock.vue', 'local.hint'),
    })
    expect(at).toMatchObject({
      key: 'local.hint',
      file: 'src/DualBlock.vue',
    })
    const info: { key: string, file?: string, usages: number } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/DualBlock.vue'),
      position: await position('src/DualBlock.vue', 'local.hint'),
    })
    expect(info).toMatchObject({
      key: 'local.hint',
      file: 'src/DualBlock.vue',
      usages: 1,
    })
    // A call of the file layer whose block lacks the key resolves to the shared message.
    const fallback: { key: string, file?: string, usages: number } = await client.sendRequest(methods.keyAt, {
      uri: uri('src/DualBlock.vue'),
      position: await position('src/DualBlock.vue', 'nav.about'),
    })
    expect(fallback).toMatchObject({ key: 'nav.about' })
    expect(fallback.file).toBeUndefined()
    const shared: { usages: number } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/DualBlock.vue'),
      position: await position('src/DualBlock.vue', 'nav.about'),
    })
    // The shared key counts its global call in App.vue and the fallback call here.
    expect(shared.usages).toBe(2)
    // The same spelling in two layers: the message's calls and the key's total.
    const layered: { key: string, file?: string, usages: number, totalUsages: number } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/DualBlock.vue'),
      position: await position('src/DualBlock.vue', 'app.title'),
    })
    expect(layered).toMatchObject({
      key: 'app.title',
      file: 'src/DualBlock.vue',
      usages: 2,
      totalUsages: 3,
    })
    const layeredHover: { contents: { value: string } } = await client.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/DualBlock.vue'),
      },
      position: await position('src/DualBlock.vue', 'app.title'),
    })
    expect(layeredHover.contents.value).toContain('3 usages (2 in this layer)')

    const locale: { locale: string, decorations: unknown[] } = await client.sendRequest(methods.decorations, {
      uri: uri('src/locales/en.json'),
    })
    expect(locale.locale).toBe('en')
    expect(locale.decorations).toEqual([])
  })

  it('hovers and describes a block message at its definition', async () => {
    const definition = await position('src/DualBlock.vue', '"title": "Block title"', 3)
    const hover: { contents: { value: string } } = await client.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/DualBlock.vue'),
      },
      position: definition,
    })
    expect(hover.contents.value).toContain('Block title')
    expect(hover.contents.value).toContain('Block-Titel')
    const info: { key: string, file?: string, usages: number, totalUsages: number } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/DualBlock.vue'),
      position: definition,
    })
    expect(info).toMatchObject({
      key: 'app.title',
      file: 'src/DualBlock.vue',
      usages: 2,
      totalUsages: 3,
    })
  })

  it('reports usage counts in x18n/fileKeys', async () => {
    const result: { keys: { key: string, usages?: number }[] } = await client.sendRequest(methods.fileKeys, {
      uri: uri('src/locales/en.json'),
    })
    const usages = new Map(result.keys.map(key => [key.key, key.usages]))
    expect(usages.get('app.title')).toBe(1)
    expect(usages.get('unused')).toBe(0)
  })

  it('reports usage counts for code usages, including missing keys', async () => {
    const result: { keys: { key: string, dynamic: boolean, usages?: number }[] } = await client.sendRequest(methods.fileKeys, {
      uri: uri('src/App.vue'),
    })
    const keys = new Map(result.keys.map(key => [key.key, key]))
    expect(keys.get('app.title')).toMatchObject({ dynamic: false, usages: 1 })
    expect(keys.get('app.titel')).toMatchObject({ dynamic: false, usages: 1 })
    expect(keys.get('pages.')).toMatchObject({ dynamic: true })
    expect(keys.get('pages.')?.usages).toBeUndefined()
  })

  it('reports fileKeys of a block resource with its own usage counts', async () => {
    const result: { keys: { key: string, usages?: number, value?: string }[] } = await client.sendRequest(methods.fileKeys, {
      uri: uri('src/DualBlock.vue'),
    })
    const keys = new Map(result.keys.map(key => [key.key, key]))
    expect(keys.get('app.title')).toMatchObject({ usages: 2, value: 'Block title' })
    expect(keys.get('local.hint')).toMatchObject({ usages: 1, value: 'Tasks are kept in memory' })
    expect(keys.get('local.unused')).toMatchObject({ usages: 0, value: 'Unused block' })
    expect(keys.get('local.other')).toBeUndefined()
  })

  it('reports x18n/keyInfo for keys, calls, line ends and subtrees', async () => {
    const info: { key: string, type: string, usages: number, range: { start: unknown }, locales: { code: string, present: boolean, source: boolean, value?: string }[] } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/App.vue'),
      position: await position('src/App.vue', 'app.greeting'),
    })
    expect(info.key).toBe('app.greeting')
    expect(info.type).toBe('key')
    expect(info.usages).toBeGreaterThan(0)
    expect(info.range.start).toEqual(await position('src/App.vue', 'app.greeting', 0))
    expect(info.locales.map(l => [l.code, l.present, l.source])).toEqual([
      ['en', true, true],
      ['de', true, false],
    ])
    expect(info.locales.find(l => l.code === 'en')?.value).toBe('Hello {name}')

    const inside: { key: string } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/App.vue'),
      position: await position('src/App.vue', '{ name:'),
    })
    expect(inside.key).toBe('app.greeting')

    const lineEnd: { key: string } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/App.vue'),
      position: await position('src/App.vue', ') }}</h1>', ') }}</h1>'.length),
    })
    expect(lineEnd.key).toBe('app.greeting')

    const plain = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/App.vue'),
      position: await position('src/App.vue', 'const page'),
    })
    expect(plain).toBeNull()

    const resource: { key: string, file?: string, locales: { present: boolean }[] } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/locales/en.json'),
      position: await position('src/locales/en.json', '"greeting": "Hello {name}"', '"greeting": "Hello {name}"'.length),
    })
    expect(resource.key).toBe('app.greeting')
    expect(resource.file).toBeUndefined()
    expect(resource.locales.filter(l => l.present)).toHaveLength(2)

    const subtree: { key: string, type: string, locales: unknown[] } = await client.sendRequest(methods.keyInfo, {
      uri: uri('src/locales/en.json'),
      position: await position('src/locales/en.json', '"pages"', 2),
    })
    expect(subtree).toMatchObject({ key: 'pages', type: 'subtree', locales: [] })
  })

  it('searches a block message in its own layer and the shared message separately', async () => {
    const block: { key: string, file?: string, locale: string, value: string, definition: Location, usages: Location[] }[] = await client.sendRequest(methods.search, {
      query: 'Block title',
      exact: true,
    })
    expect(block).toHaveLength(1)
    expect(block[0]).toMatchObject({
      key: 'app.title',
      file: 'src/DualBlock.vue',
      locale: 'en',
      value: 'Block title',
    })
    expect(relativeOf(block[0]!.definition)).toBe('src/DualBlock.vue')
    expect(block[0]!.usages.map(relativeOf)).toEqual(['src/DualBlock.vue', 'src/DualBlock.vue'])

    const shared: { key: string, file?: string, value: string, definition: Location, usages: Location[] }[] = await client.sendRequest(methods.search, {
      query: 'My App',
      exact: true,
    })
    expect(shared).toHaveLength(1)
    expect(shared[0]!.key).toBe('app.title')
    expect(shared[0]!.file).toBeUndefined()
    expect(relativeOf(shared[0]!.definition)).toBe('src/locales/en.json')
    expect(shared[0]!.usages.map(relativeOf)).toEqual(['src/App.vue'])
  })

  it('finds keys by value with their usages through x18n/search', async () => {
    const matches: { key: string, locale: string, value: string, definition: Location, usages: Location[] }[] = await client.sendRequest(methods.search, { query: 'WILLKOMMEN', exact: true })
    expect(matches.map(m => [m.key, m.locale, m.value])).toEqual([
      ['pages.home.title', 'de', 'Willkommen'],
    ])
    expect(relativeOf(matches[0]!.definition)).toBe('src/locales/de.json')
    expect(matches[0]!.definition.range.start).toEqual(await position('src/locales/de.json', '"title": "Willkommen"'))
    const [app]: typeof matches = await client.sendRequest(methods.search, { query: 'mapp' })
    expect(app).toMatchObject({ key: 'app.title', locale: 'en' })
    expect(app!.usages.map(relativeOf)).toEqual(['src/App.vue'])
    expect(await client.sendRequest(methods.search, { query: '' })).toEqual([])
  })

  it('plans the bulk delete of unused keys and applies it as one workspace edit', async () => {
    const plan: UnusedDeletionResult = await client.sendRequest(methods.unusedDeletion, {})
    const [project] = plan.projects
    expect(project!.keys.map(k => [k.key, k.file])).toEqual([
      ['linked', undefined],
      ['local.unused', 'src/DualBlock.vue'],
      ['unused', undefined],
    ])
    const localUnused = project!.keys.find(k => k.key === 'local.unused')!
    expect(localUnused.locations.map(relativeOf)).toEqual(['src/DualBlock.vue', 'src/DualBlock.vue'])
    const unused = project!.keys.find(k => k.key === 'unused')!
    expect(unused.locations.map(relativeOf)).toEqual(['src/locales/en.json', 'src/locales/de.json'])
    expect(project!.kept).toEqual([])
    const applied: WorkspaceEdit[] = []
    const handler = client.onRequest('workspace/applyEdit', (params: { edit: WorkspaceEdit }) => {
      applied.push(params.edit)
      return { applied: true }
    })
    try {
      const edit: WorkspaceEdit = await client.sendRequest('workspace/executeCommand', { command: 'x18n.deleteUnused', arguments: [] })
      expect(applied).toEqual([edit])
      const paths = (edit.documentChanges ?? []).flatMap(change => 'textDocument' in change
        ? [
            posixRelative(fileURLToPath(change.textDocument.uri)),
          ]
        : [])
      expect(paths.sort()).toEqual(['src/DualBlock.vue', 'src/locales/de.json', 'src/locales/en.json'])
    }
    finally {
      handler.dispose()
    }
    // The client applied nothing to disk.
    expect(await text('src/locales/en.json')).toContain('"unused"')
  })

  it('edits nothing when a command names an unknown project', async () => {
    const applied: WorkspaceEdit[] = []
    const handler = client.onRequest('workspace/applyEdit', (params: { edit: WorkspaceEdit }) => {
      applied.push(params.edit)
      return { applied: true }
    })
    try {
      const result = await client.sendRequest('workspace/executeCommand', {
        command: 'x18n.set',
        arguments: [
          { project: 'nope', key: 'app.greeting', value: 'x' },
        ],
      })
      expect(result).toBeNull()
      expect(applied).toEqual([])
    }
    finally {
      handler.dispose()
    }
  })

  it('sorts the usage report', async () => {
    const report: { unused: { key: string }[], missing: { key: string }[] } = await client.sendRequest(methods.usageReport)
    const keys = report.unused.map(u => u.key)
    expect(keys).toEqual([...keys].sort())
  })

  it('re-scans an open document on change', async () => {
    const content = await text('src/main.ts')
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: uri('src/main.ts'),
        languageId: 'typescript',
        version: 1,
        text: content,
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: {
        uri: uri('src/main.ts'),
        version: 2,
      },
      contentChanges: [
        { text: `${content}\ni18n.global.t('brand.new')\n` },
      ],
    })
    await expect.poll(() => diagnostics.get(uri('src/main.ts'))?.map(d => d.message), { timeout: 3000 }).toEqual(['"brand.new" is not defined in en.'])
  })

  it('flushes an open document before hover', async () => {
    const content = await text('src/App.vue')
    const edited = content.replace('</template>', '<p>{{ $t(\'app.title\') }}</p>\n</template>')
    expect(edited).not.toBe(content)
    const index = createLineIndex(edited)
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: uri('src/App.vue'),
        languageId: 'vue',
        version: 1,
        text: content,
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: {
        uri: uri('src/App.vue'),
        version: 2,
      },
      contentChanges: [
        { text: edited },
      ],
    })
    const hover: { contents: { value: string } } = await client.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: index.position(edited.lastIndexOf('app.title')),
    })
    expect(hover.contents.value).toContain('app.title')
    await client.sendNotification('textDocument/didClose', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
    })
    await client.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: { line: 0, character: 0 },
    })
  })

  it('keeps the message and fix for unrelated planning errors', async () => {
    await expect(client.sendRequest('workspace/executeCommand', {
      command: 'x18n.resolveReview',
      arguments: [
        { id: 'absent' },
      ],
    })).rejects.toMatchObject({
      message: expect.stringMatching(/^Review not found: absent\. List review ids/),
      data: undefined,
    })
  })

  // Last: `shutdown` stops the UI server.
  it('adds, lists and resolves reviews, with their diagnostic and hover', async () => {
    await client.sendRequest('workspace/executeCommand', {
      command: 'x18n.review',
      arguments: [
        {
          key: 'app.greeting',
          locale: 'de',
          review: 'request-change',
          text: 'Use "Servus"',
        },
      ],
    })
    const { threads } = await client.sendRequest(methods.reviews, { open: true }) as ReviewsResult
    expect(threads).toMatchObject([
      {
        key: 'app.greeting',
        locale: 'de',
        state: 'changes-requested',
        comments: [
          { type: 'request-change', text: 'Use "Servus"' },
        ],
      },
    ])
    expect(relativeOf(threads[0]!.location!)).toBe('src/locales/de.json')
    await expect.poll(() => diagnostics.get(uri('src/locales/de.json'))?.map(d => d.code)).toContain('x18n:review-changes-requested')
    const hover: { contents: { value: string } } = await client.sendRequest('textDocument/hover', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: await position('src/App.vue', 'app.greeting'),
    })
    expect(hover.contents.value).toContain('**Reviews** de: changes requested')
    // A thread of a component block carries its file, and the filter keeps one layer.
    await client.sendRequest('workspace/executeCommand', {
      command: 'x18n.review',
      arguments: [
        {
          key: 'local.hint',
          file: 'src/DualBlock.vue',
          locale: 'en',
          review: 'comment',
          text: 'Block note',
        },
      ],
    })
    const block = await client.sendRequest(methods.reviews, { key: 'local.hint' }) as ReviewsResult
    expect(block.threads).toMatchObject([
      {
        key: 'local.hint',
        file: 'src/DualBlock.vue',
        locale: 'en',
      },
    ])
    expect(relativeOf(block.threads[0]!.location!)).toBe('src/DualBlock.vue')
    expect((await client.sendRequest(methods.reviews, {
      key: 'local.hint',
      file: 'src/App.vue',
    }) as ReviewsResult).threads).toEqual([])
    await client.sendRequest('workspace/executeCommand', {
      command: 'x18n.resolveReview',
      arguments: [
        { id: block.threads[0]!.comments[0]!.id },
      ],
    })
    await client.sendRequest('workspace/executeCommand', {
      command: 'x18n.resolveReview',
      arguments: [
        { id: threads[0]!.comments[0]!.id },
      ],
    })
    expect((await client.sendRequest(methods.reviews, { open: true }) as ReviewsResult).threads).toEqual([])
    expect(await text('.x18n/reviews.yml')).toContain('resolved: true')
    await expect.poll(() => diagnostics.get(uri('src/locales/de.json'))?.map(d => d.code)).toEqual(['x18n:placeholder-mismatch', 'x18n:empty-translation'])
  })

  it('edits a component block through x18n.set and x18n.delete with a file', async () => {
    const handler = client.onRequest('workspace/applyEdit', () => ({ applied: true }))
    try {
      const setBlock: WorkspaceEdit = await client.sendRequest('workspace/executeCommand', {
        command: 'x18n.set',
        arguments: [
          {
            key: 'edit.key',
            file: 'src/Edit.vue',
            locale: 'en',
            value: 'Edited block',
          },
        ],
      })
      const afterSetBlock = await changedBy(setBlock)
      expect([
        ...afterSetBlock.keys(),
      ]).toEqual(['src/Edit.vue'])
      expect(afterSetBlock.get('src/Edit.vue')).toContain('Edited block')

      const setShared: WorkspaceEdit = await client.sendRequest('workspace/executeCommand', {
        command: 'x18n.set',
        arguments: [
          {
            key: 'edit.key',
            locale: 'en',
            value: 'Shared edit',
          },
        ],
      })
      const afterSetShared = await changedBy(setShared)
      expect(afterSetShared.get('src/locales/en.json')).toContain('Shared edit')
      expect(afterSetShared.get('src/Edit.vue')).toBeUndefined()

      const deleteBlock: WorkspaceEdit = await client.sendRequest('workspace/executeCommand', {
        command: 'x18n.delete',
        arguments: [
          {
            key: 'edit.key',
            file: 'src/Edit.vue',
          },
        ],
      })
      const afterDeleteBlock = await changedBy(deleteBlock)
      expect(afterDeleteBlock.get('src/Edit.vue')).not.toContain('Edit block')
      expect(afterDeleteBlock.get('src/locales/en.json')).toBeUndefined()
    }
    finally {
      handler.dispose()
    }
  })

  it('renames a key that only a component block holds in that block', async () => {
    const edit: WorkspaceEdit = await client.sendRequest('textDocument/rename', {
      textDocument: {
        uri: uri('src/Rename.vue'),
      },
      position: await position('src/Rename.vue', 'rename.only'),
      newName: 'rename.changed',
    })
    const changed = new Map<string, string>()
    for (const change of edit.documentChanges ?? []) {
      if (!('textDocument' in change))
        continue
      const path = posixRelative(fileURLToPath(change.textDocument.uri))
      const content = await text(path)
      const index = createLineIndex(content)
      changed.set(path, applyTextEdits(content, change.edits.map(e => ({
        range: {
          start: index.offset(e.range.start),
          end: index.offset(e.range.end),
        },
        text: 'newText' in e
          ? e.newText
          : '',
      }))))
    }
    expect([
      ...changed.keys(),
    ]).toEqual(['src/Rename.vue'])
    expect(changed.get('src/Rename.vue')).toContain('rename.changed')
    expect(changed.get('src/Rename.vue')).toContain('Rename block')
  })

  it('starts the UI on loopback with a one-time code, reuses it, and keeps its storage project-local', async () => {
    const registryDir = await mkdtemp(join(tmpdir(), 'x18n-lsp-registry-'))
    vi.stubEnv('DEVFRAME_INSTANCES_DIR', registryDir)
    vi.stubEnv('DEVFRAME_DISABLE_INSTANCE_REGISTRY', '0')
    try {
      const opened: { url: string, token: string } = await client.sendRequest(methods.openUi, {})
      expect(opened.url).toMatch(/^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/$/)
      expect(opened.token).toMatch(/^\d{6}$/)
      expect((await client.sendRequest<{ url: string }>(methods.openUi, {})).url).toBe(opened.url)
      expect(await (await fetch(`${opened.url}__connection.json`)).json()).toMatchObject({ backend: 'websocket' })

      const rpc = createRpcClient<DevframeRpcServerFunctions, DevframeRpcClientFunctions>(
        {} as DevframeRpcClientFunctions,
        {
          channel: createWsRpcChannel({ url: `${opened.url}__ws` }),
        },
      )
      try {
        await rpc.$call('anonymous:devframe:auth' as any, { authToken: '', ua: 'test', origin: 'http://localhost' })
        const exchange = await rpc.$call('anonymous:devframe:auth:exchange' as any, { code: opened.token, ua: 'test', origin: 'http://localhost' }) as { authToken: string | null }
        expect(exchange.authToken).toBeTruthy()
      }
      finally {
        rpc.$close()
      }

      // Temporary patch: devframe storage and the instance registry stay project-local while upstream PR is pending.
      const authFile = join(root, 'node_modules/.cache/x18n/devframe/global/auth.json')
      await vi.waitFor(() => expect(existsSync(authFile)).toBe(true), { timeout: 2000 })
      expect(await readdir(registryDir)).toEqual([])

      await client.sendRequest('shutdown')
      await expect(fetch(`${opened.url}__connection.json`)).rejects.toThrow()
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('completion with namespaces', () => {
  it('writes the configured separator and leaves out fallback namespaces', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'x18n-lsp-ns-'))
    const files: Record<string, object | string> = {
      'x18n.config.json': {
        resources: [
          { pattern: 'locales/{locale}/{namespace}.json' },
        ],
        namespace: {
          separator: '|',
          fallback: ['common'],
        },
        usage: {
          calls: [
            {
              callee: 'useTranslation',
              factory: true,
              namespace: { arg: 0 },
            },
          ],
        },
      },
      'locales/en/event.json': { name: 'Name', save: 'Save event' },
      'locales/en/common.json': { save: 'Save', delete: 'Delete' },
      'locales/en/other.json': { x: 'X' },
      'src/a.ts': `const { t } = useTranslation('event')\nt('')\n`,
    }
    try {
      for (const [path, content] of Object.entries(files)) {
        await mkdir(join(dir, path, '..'), { recursive: true })
        await writeFile(join(dir, path), typeof content === 'string'
          ? content
          : JSON.stringify(content))
      }
      const connection = await connect(dir)
      const content = await readFile(join(dir, 'src/a.ts'), 'utf8')
      const items: { label: string }[] = await connection.sendRequest('textDocument/completion', {
        textDocument: { uri: pathToFileURL(join(dir, 'src/a.ts')).href },
        position: createLineIndex(content).position(content.indexOf(`t('')`) + 3),
      })
      expect(items.map(i => i.label).sort()).toEqual([
        'common|save',
        'delete',
        'name',
        'other|x',
        'save',
      ])
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('x18n-lsp binary', () => {
  it('answers initialize over stdio', async () => {
    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, [
      fileURLToPath(new URL('../bin.mjs', import.meta.url)),
      '--stdio',
    ], { stdio: 'pipe' })
    const connection = createMessageConnection(new StreamMessageReader(child.stdout), new StreamMessageWriter(child.stdin))
    connection.listen()
    const result = await connection.sendRequest(InitializeRequest.type, { processId: null, rootUri: null, capabilities: {} })
    expect(result.serverInfo?.name).toBe('x18n')
    connection.dispose()
    child.kill()
  })
})
