import type { MessageConnection } from 'vscode-jsonrpc/node'
import type { CodeAction, Diagnostic, InitializeParams, PublishDiagnosticsParams } from 'vscode-languageserver/node'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { createLineIndex } from '@x18n/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { createConnection, FileChangeType, InitializeRequest } from 'vscode-languageserver/node'
import { methods, setupServer } from '../src'

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

async function open(files: Record<string, string>, capabilities: InitializeParams['capabilities'] = {}): Promise<{
  root: string
  client: MessageConnection
  published: Map<string, Diagnostic[]>
  uri: (path: string) => string
}> {
  const root = await mkdtemp(join(tmpdir(), 'x18n-extract-watch-'))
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
  const published = new Map<string, Diagnostic[]>()
  client.onNotification('textDocument/publishDiagnostics', (params: PublishDiagnosticsParams) => {
    published.set(params.uri, params.diagnostics)
  })
  client.listen()
  cleanups.push(() => client.dispose(), () => server.dispose())
  await client.sendRequest(InitializeRequest.type, {
    processId: null,
    rootUri: pathToFileURL(root).href,
    capabilities,
  })
  await client.sendNotification('initialized', {})
  await client.sendRequest(methods.projects)
  return {
    root,
    client,
    published,
    uri: path => pathToFileURL(join(root, path)).href,
  }
}

const vueFiles = {
  'package.json': JSON.stringify({
    dependencies: { 'vue-i18n': '*' },
  }),
  'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
  'src/App.vue': `<template>\n  <p>Save changes now</p>\n  <p>{{ $t('hello') }}</p>\n</template>\n`,
}

async function extractActions(client: MessageConnection, uri: string, text: string): Promise<CodeAction[]> {
  const index = createLineIndex(text)
  const start = text.indexOf('Save changes now')
  const found: CodeAction[] = await client.sendRequest('textDocument/codeAction', {
    textDocument: { uri },
    range: {
      start: index.position(start),
      end: index.position(start + 'Save changes now'.length),
    },
    context: {
      diagnostics: [],
      only: ['refactor.extract'],
    },
  })
  return found
}

describe('extract code actions', () => {
  it('includes the edit when the client cannot resolve code actions', async () => {
    const { client, uri } = await open(vueFiles)
    const actions = await extractActions(client, uri('src/App.vue'), vueFiles['src/App.vue'])
    expect(actions.length).toBeGreaterThan(0)
    expect(actions.every(action => action.edit !== undefined)).toBe(true)
  })

  it('defers the edit until resolve when the client supports it', async () => {
    const { client, uri } = await open(vueFiles, {
      textDocument: {
        codeAction: {
          resolveSupport: {
            properties: ['edit'],
          },
        },
      },
    })
    const actions = await extractActions(client, uri('src/App.vue'), vueFiles['src/App.vue'])
    expect(actions.length).toBeGreaterThan(0)
    expect(actions.every(action => action.edit === undefined && action.data !== undefined)).toBe(true)
    const resolved: CodeAction = await client.sendRequest('codeAction/resolve', actions[0])
    expect(resolved.edit).toBeDefined()
  })

  it('extracts from a source path that contains glob characters', async () => {
    const text = `<template>\n  <p>Save changes now</p>\n  <p>{{ $t('hello') }}</p>\n</template>\n`
    const { client, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
      'pages/[id].vue': text,
      'pages/i.vue': `<template>\n  <p>Wrong sibling string</p>\n</template>\n`,
    })
    const actions = await extractActions(client, uri('pages/[id].vue'), text)
    expect(actions.map(action => action.title)).toEqual([
      'Extract "Save changes now" to saveChangesNow',
    ])
    expect(JSON.stringify(actions[0]?.edit)).toContain('pages/%5Bid%5D.vue')
    expect(JSON.stringify(actions[0]?.edit)).not.toContain('pages/i.vue')
  })

  it('does not extract a sibling when the bracket path is gitignored', async () => {
    const { client, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      '.gitignore': 'pages/\\[id\\].vue\n',
      'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
      'pages/[id].vue': `<template>\n  <p>Save changes now</p>\n</template>\n`,
      'pages/i.vue': `<template>\n  <p>Wrong sibling string</p>\n</template>\n`,
    })
    const applied: unknown[] = []
    client.onRequest('workspace/applyEdit', (params) => {
      applied.push(params)
      return { applied: true }
    })
    const edit = await client.sendRequest('workspace/executeCommand', {
      command: 'x18n.extract',
      arguments: [
        {
          uri: uri('pages/[id].vue'),
        },
      ],
    })
    expect(edit).toBeNull()
    expect(applied).toEqual([])
  })

  it('does not offer extract when the plan cannot write the locale file', async () => {
    const text = `<template>\n  <p>Save changes now</p>\n  <p>{{ $t('hello') }}</p>\n</template>\n`
    const { client, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'x18n.config.json': JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.json', execute: true },
        ],
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
      'src/App.vue': text,
    }, {
      textDocument: {
        codeAction: {
          resolveSupport: {
            properties: ['edit'],
          },
        },
      },
    })
    const actions = await extractActions(client, uri('src/App.vue'), text)
    expect(actions).toEqual([])
  })

  it('refuses resolve after the hard string range moved', async () => {
    const { client, uri } = await open(vueFiles, {
      textDocument: {
        codeAction: {
          resolveSupport: {
            properties: ['edit'],
          },
        },
      },
    })
    const file = uri('src/App.vue')
    const actions = await extractActions(client, file, vueFiles['src/App.vue'])
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: file,
        languageId: 'vue',
        version: 1,
        text: vueFiles['src/App.vue'],
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: { uri: file, version: 2 },
      contentChanges: [
        { text: `<!-- moved -->\n${vueFiles['src/App.vue']}` },
      ],
    })
    const resolved: CodeAction = await client.sendRequest('codeAction/resolve', actions[0])
    expect(resolved.edit).toBeUndefined()
  })

  it('refuses resolve after the hard string changed', async () => {
    const { client, uri } = await open(vueFiles, {
      textDocument: {
        codeAction: {
          resolveSupport: {
            properties: ['edit'],
          },
        },
      },
    })
    const file = uri('src/App.vue')
    const actions = await extractActions(client, file, vueFiles['src/App.vue'])
    const next = vueFiles['src/App.vue'].replace('Save changes now', 'Save changes later')
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: file,
        languageId: 'vue',
        version: 1,
        text: vueFiles['src/App.vue'],
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: { uri: file, version: 2 },
      contentChanges: [
        { text: next },
      ],
    })
    const resolved: CodeAction = await client.sendRequest('codeAction/resolve', actions[0])
    expect(resolved.edit).toBeUndefined()
  })
})

describe('watched files', () => {
  it('loads a first locale file whose extension was not present yet', async () => {
    const source = `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('fromPo')\n`
    const { root, client, published, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'x18n.config.json': JSON.stringify({
        resources: [
          { pattern: 'locales/{locale}.{ext}' },
        ],
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
      'src/app.ts': source,
    })
    const file = uri('src/app.ts')
    await expect.poll(() => published.get(file)?.some(diagnostic => diagnostic.code === 'x18n:missing-key')).toBe(true)
    await writeFile(join(root, 'locales/en.po'), 'msgid "fromPo"\nmsgstr "From PO"\n')
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: uri('locales/en.po'),
          type: FileChangeType.Created,
        },
      ],
    })
    await expect.poll(() => published.get(file)?.some(diagnostic => diagnostic.code === 'x18n:missing-key') ?? true, { timeout: 4000 }).toBe(false)
    const projects: { keys: number }[] = await client.sendRequest(methods.projects)
    expect(projects[0]?.keys).toBeGreaterThan(1)
  })

  it('rescans after .gitignore changes and ignores unrelated text files', async () => {
    const { root, client, published, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello', secret: 'Secret' }, null, 2)}\n`,
      'src/app.ts': `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('hello')\n`,
      'src/hidden.ts': `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('secret')\n`,
    })
    const locale = uri('locales/en.json')
    await expect.poll(() => published.get(locale)?.some(diagnostic => diagnostic.code === 'x18n:unused-key') ?? false).toBe(false)
    const before: { keys: number }[] = await client.sendRequest(methods.projects)
    await writeFile(join(root, 'notes.txt'), 'ignore me\n')
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: uri('notes.txt'),
          type: FileChangeType.Created,
        },
      ],
    })
    await new Promise(resolve => setTimeout(resolve, 120))
    const afterTxt: { keys: number }[] = await client.sendRequest(methods.projects)
    expect(afterTxt[0]?.keys).toBe(before[0]?.keys)
    expect(published.get(locale)?.some(diagnostic => diagnostic.code === 'x18n:unused-key') ?? false).toBe(false)

    await writeFile(join(root, '.gitignore'), 'src/hidden.ts\n')
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: uri('.gitignore'),
          type: FileChangeType.Created,
        },
      ],
    })
    await expect.poll(() => published.get(locale)?.some(diagnostic => diagnostic.code === 'x18n:unused-key' && diagnostic.data?.key === 'secret') ?? false, { timeout: 4000 }).toBe(true)

    await writeFile(join(root, 'src/hidden.ts'), `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('secret')\n// still hidden\n`)
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: uri('src/hidden.ts'),
          type: FileChangeType.Changed,
        },
      ],
    })
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(published.get(locale)?.some(diagnostic => diagnostic.code === 'x18n:unused-key' && diagnostic.data?.key === 'secret') ?? false).toBe(true)
  })

  it('rediscover guessed locale files after an existing .gitignore changes', async () => {
    const { root, client, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      '.gitignore': 'locales/\n',
      'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
      'src/app.ts': `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('hello')\n`,
    })
    const before: { keys: number }[] = await client.sendRequest(methods.projects)
    expect(before[0]?.keys).toBe(0)
    await writeFile(join(root, '.gitignore'), '# locales are visible\n')
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: uri('.gitignore'),
          type: FileChangeType.Changed,
        },
      ],
    })
    await expect.poll(async () => {
      const projects: { keys: number }[] = await client.sendRequest(methods.projects)
      return projects[0]?.keys ?? 0
    }, { timeout: 4000 }).toBeGreaterThan(0)
  })
})

describe('document sync', () => {
  it('keeps usages when a source path contains glob characters', async () => {
    const text = `<template>{{ $t('hello') }} {{ $t('onlyHere') }}</template>\n`
    const { client, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello', onlyHere: 'Only' }, null, 2)}\n`,
      'pages/[id].vue': text,
    })
    const file = uri('pages/[id].vue')
    const before: { keys: { key: string, usages?: number }[] } = await client.sendRequest(methods.fileKeys, { uri: file })
    expect(before.keys.map(key => key.key).sort()).toEqual(['hello', 'onlyHere'])
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: file,
        languageId: 'vue',
        version: 1,
        text,
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: { uri: file, version: 2 },
      contentChanges: [
        { text: `<template>{{ $t('hello') }} {{ $t('onlyHere') }} {{ $t('hello') }}</template>\n` },
      ],
    })
    await expect.poll(async () => {
      const after: { keys: { key: string, usages?: number }[] } = await client.sendRequest(methods.fileKeys, { uri: file })
      return after.keys.find(key => key.key === 'hello')?.usages
    }, { timeout: 4000 }).toBe(2)
  })

  it('skips a no-op didChange that repeats the current text', async () => {
    const source = `import { useI18n } from 'vue-i18n'\nconst { t } = useI18n()\nt('hello')\n`
    const { client, uri } = await open({
      'package.json': JSON.stringify({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify({ hello: 'Hello' }, null, 2)}\n`,
      'src/app.ts': source,
    })
    const file = uri('src/app.ts')
    const revisions: number[] = []
    client.onNotification(methods.changed, (params: { revision: number }) => {
      revisions.push(params.revision)
    })
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: file,
        languageId: 'typescript',
        version: 1,
        text: source,
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: { uri: file, version: 2 },
      contentChanges: [
        { text: source },
      ],
    })
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(revisions).toEqual([])
  })
})
