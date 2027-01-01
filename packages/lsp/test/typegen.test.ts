import type { InitializeParams, WorkspaceEdit } from 'vscode-languageserver/node'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { applyTextEdits, createLineIndex } from '@x18n/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { createConnection, FileChangeType, InitializeRequest } from 'vscode-languageserver/node'
import { setupServer } from '../src'

let root: string
let initialTypegen: string
const disposers: (() => void)[] = []

function uri(path: string): string {
  return pathToFileURL(join(root, path)).href
}

async function position(path: string, needle: string, delta = 1): Promise<{ line: number, character: number }> {
  const content = await readFile(join(root, path), 'utf8')
  return createLineIndex(content).position(content.indexOf(needle) + delta)
}

async function connect(dir: string) {
  const toServer = new PassThrough()
  const toClient = new PassThrough()
  const server = createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient))
  setupServer(server)
  server.listen()
  const connection = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer))
  connection.listen()
  disposers.push(() => connection.dispose(), () => server.dispose())
  const params: InitializeParams = {
    processId: null,
    rootUri: pathToFileURL(dir).href,
    capabilities: {},
  }
  await connection.sendRequest(InitializeRequest.type, params)
  await connection.sendNotification('initialized', {})
  await connection.sendRequest('x18n/projects')
  return connection
}

async function applyEdit(edit: WorkspaceEdit): Promise<Map<string, string>> {
  const changed = new Map<string, string>()
  for (const change of edit.documentChanges ?? []) {
    if (!('textDocument' in change))
      continue
    const path = fileURLToPath(change.textDocument.uri).slice(root.length + 1).replaceAll('\\', '/')
    const content = await readFile(join(root, path), 'utf8')
    const index = createLineIndex(content)
    changed.set(path, applyTextEdits(content, change.edits.map(edit => ({
      range: {
        start: index.offset(edit.range.start),
        end: index.offset(edit.range.end),
      },
      text: 'newText' in edit
        ? edit.newText
        : '',
    }))))
  }
  return changed
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'x18n-lsp-typegen-'))
  const files: Record<string, string> = {
    'tsconfig.json': '{}',
    'locales/en.json': JSON.stringify({
      app: {
        title: 'Hello',
      },
    }, null, 2),
    'locales/de.json': JSON.stringify({
      app: {
        title: 'Hallo',
      },
    }, null, 2),
    'types/i18n.d.ts': '// old\n',
    'x18n.config.json': JSON.stringify({
      sourceLocale: 'en',
      locales: ['en', 'de'],
      presets: ['vue-i18n'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      typegen: { output: 'types/i18n.d.ts' },
    }),
  }
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  initialTypegen = '// old\n'
})

afterAll(async () => {
  disposers.splice(0).forEach(dispose => dispose())
  await rm(root, { recursive: true, force: true })
})

describe('typegen in the language server', () => {
  it('includes the generated file update in a rename edit', async () => {
    const client = await connect(root)
    const edit: WorkspaceEdit = await client.sendRequest('textDocument/rename', {
      textDocument: {
        uri: uri('locales/en.json'),
      },
      position: await position('locales/en.json', 'title'),
      newName: 'app.heading',
    })
    const changes = await applyEdit(edit)
    expect(changes.get('types/i18n.d.ts')).toContain('heading: string')
    expect(changes.get('locales/en.json')).toContain('"heading": "Hello"')
  })

  it('regenerates after a source-locale resource change', async () => {
    const client = await connect(root)
    const content = await readFile(join(root, 'locales/en.json'), 'utf8')
    const edited = content.replace('"title": "Hello"', '"title": "Hello",\n    "subtitle": "Welcome"')
    await client.sendNotification('textDocument/didOpen', {
      textDocument: {
        uri: uri('locales/en.json'),
        languageId: 'json',
        version: 1,
        text: content,
      },
    })
    await client.sendNotification('textDocument/didChange', {
      textDocument: {
        uri: uri('locales/en.json'),
        version: 2,
      },
      contentChanges: [
        { text: edited },
      ],
    })
    await expect.poll(async () => {
      try {
        return await readFile(join(root, 'types/i18n.d.ts'), 'utf8')
      }
      catch {
        return undefined
      }
    }, { timeout: 3000 }).toContain('subtitle: string')
    const generated = await readFile(join(root, 'types/i18n.d.ts'), 'utf8')
    expect(generated).not.toBe(initialTypegen)
  })

  it('regenerates after a source-locale resource is deleted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'x18n-lsp-typegen-delete-'))
    const files: Record<string, string> = {
      'tsconfig.json': '{}',
      'locales/en.json': JSON.stringify({
        app: {
          title: 'Hello',
        },
      }, null, 2),
      'x18n.config.json': JSON.stringify({
        sourceLocale: 'en',
        locales: ['en'],
        presets: ['vue-i18n'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        typegen: { output: 'types/i18n.d.ts' },
      }),
    }
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, path)), { recursive: true })
      await writeFile(join(dir, path), content)
    }
    const client = await connect(dir)
    await writeFile(join(dir, 'locales/en.json'), JSON.stringify({
      app: {
        title: 'Hello',
        subtitle: 'Welcome',
      },
    }, null, 2))
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: pathToFileURL(join(dir, 'locales/en.json')).href,
          type: FileChangeType.Changed,
        },
      ],
    })
    await expect.poll(async () => {
      try {
        return await readFile(join(dir, 'types/i18n.d.ts'), 'utf8')
      }
      catch {
        return undefined
      }
    }, { timeout: 3000 }).toContain('subtitle: string')

    await rm(join(dir, 'locales/en.json'))
    await client.sendNotification('workspace/didChangeWatchedFiles', {
      changes: [
        {
          uri: pathToFileURL(join(dir, 'locales/en.json')).href,
          type: FileChangeType.Deleted,
        },
      ],
    })
    await expect.poll(async () => {
      try {
        return await readFile(join(dir, 'types/i18n.d.ts'), 'utf8')
      }
      catch {
        return undefined
      }
    }, { timeout: 3000 }).not.toContain('title: string')
    await rm(dir, { recursive: true, force: true })
  })
})
