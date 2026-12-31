import type { CompletionItem, MessageConnection } from 'vscode-languageserver/node'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { createLineIndex } from '@x18n/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createMessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node'
import { createConnection, InitializeRequest, InsertTextFormat } from 'vscode-languageserver/node'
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

describe('params completion', () => {
  it('offers the missing source-message params with their types', async () => {
    const text = [
      '<script setup lang="ts">',
      'import { useI18n } from \'vue-i18n\'',
      'const { t } = useI18n()',
      '</script>',
      '<template>',
      '  <p>{{ t(\'greet\', {}) }}</p>',
      '  <p>{{ t(\'greet\', { }) }}</p>',
      '  <p>{{ t(\'greet\', { name: \'Ada\' }) }}</p>',
      '</template>',
      '',
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'vue-i18n': '*' }),
      'src/locales/en.json': JSON.stringify({
        greet: 'Hello {name} and {count}',
      }),
      'src/App.vue': text,
    })
    const lines = createLineIndex(text)
    const emptyItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('{}') + 1),
    })
    expect(emptyItems.map(item => [
      item.label,
      item.detail,
      item.insertText,
      item.insertTextFormat,
      item.sortText,
    ])).toEqual([
      [
        'name',
        'string | number',
        ' name: $0 ',
        InsertTextFormat.Snippet,
        '0name',
      ],
      [
        'count',
        'string | number',
        ' count: $0 ',
        InsertTextFormat.Snippet,
        '0count',
      ],
    ])
    const spacedItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('{ }') + 1),
    })
    expect(spacedItems.map(item => item.insertText)).toEqual([' name: ', ' count: '])
    const beforeBraceItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('{ }') + 2),
    })
    expect(beforeBraceItems.map(item => [item.insertText, item.insertTextFormat])).toEqual([
      ['name: $0 ', InsertTextFormat.Snippet],
      ['count: $0 ', InsertTextFormat.Snippet],
    ])
    const partialItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('{ name: \'Ada\' })') + 1),
    })
    expect(partialItems.map(item => item.label)).toEqual(['count'])
  })

  it('completes params for constant keys and ignores nested or value positions', async () => {
    const text = [
      `import { useTranslations } from 'next-intl'`,
      `const t = useTranslations()`,
      `const KEY = 'greet'`,
      `t(KEY, { })`,
      `t('greet', { user: {} })`,
      `t('greet', { name: 'Ada' })`,
    ].join('\n')
    const { client, uri } = await open({
      'x18n.config.json': JSON.stringify({
        locales: ['en'],
        presets: ['next-intl'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        sourceLocale: 'en',
      }),
      'locales/en.json': JSON.stringify({
        greet: 'Hello {name} and {count}',
      }),
      'src/a.ts': text,
    })
    const lines = createLineIndex(text)
    const items: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: lines.position(text.indexOf('{ }') + 1),
    })
    expect(items.map(item => item.label)).toEqual(['name', 'count'])
    const signature = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: lines.position(text.indexOf('t(KEY') + 3),
    }) as { signatures: { label: string }[] } | null
    expect(signature?.signatures[0]?.label).toBe('t("greet", { name: string | number, count: string | number })')
    const nested: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: lines.position(text.indexOf('user: {}') + 'user: {'.length),
    })
    expect(nested).toEqual([])
    const value: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: lines.position(text.indexOf('name: ') + 'name: '.length),
    })
    expect(value).toEqual([])
  })

  it('reads the params of the message layer the call resolves to', async () => {
    const text = [
      '<script setup lang="ts">',
      'import { useI18n } from \'vue-i18n\'',
      'const { t } = useI18n({ useScope: \'local\' })',
      '</script>',
      '<template>',
      '  <p>{{ t(\'greet\', {}) }}</p>',
      '</template>',
      '<i18n lang="json">',
      '{ "en": { "greet": "Hello {who}" } }',
      '</i18n>',
      '',
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'vue-i18n': '*' }),
      'src/locales/en.json': JSON.stringify({
        greet: 'Hello {name}',
      }),
      'src/App.vue': text,
    })
    const lines = createLineIndex(text)
    const items: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('{}') + 1),
    })
    expect(items.map(item => item.label)).toEqual(['who'])
  })

  it('completes params of JSX values and formatMessage arguments', async () => {
    const text = [
      `const a = <FormattedMessage id="app.hello" values={{}} />`,
      `intl.formatMessage({ id: 'app.hello' }, { name })`,
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'react-intl': '*' }),
      'lang/en.json': JSON.stringify({
        'app.hello': 'Hello {name} {n, number}',
      }),
      'src/App.tsx': text,
    })
    const lines = createLineIndex(text)
    const jsxItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.tsx'),
      },
      position: lines.position(text.indexOf('values={{}}') + 9),
    })
    expect(jsxItems.map(item => item.label)).toEqual(['name', 'n'])
    const callItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.tsx'),
      },
      position: lines.position(text.indexOf('{ name })') + 1),
    })
    expect(callItems.map(item => [item.label, item.detail])).toEqual([
      ['n', 'number'],
    ])
  })

  it('keeps message placeholders that are also library options', async () => {
    const text = `t('greet', { })\n`
    const { client, uri } = await open({
      'x18n.config.json': JSON.stringify({
        locales: ['en'],
        presets: ['i18next'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        sourceLocale: 'en',
      }),
      'locales/en.json': JSON.stringify({
        greet: 'Hello {{name}} and {{count}}',
      }),
      'src/a.ts': text,
    })
    const items: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: createLineIndex(text).position(text.indexOf('{ }') + 1),
    })
    expect(items.map(item => item.label)).toEqual(['name', 'count'])
  })
})

describe('configured call params', () => {
  it('completes and signs params from usage.calls metadata', async () => {
    const text = `tr('greet', { values: {} })\ntr('greet', {})\n`
    const { client, uri } = await open({
      'x18n.config.json': JSON.stringify({
        locales: ['en'],
        presets: ['next-intl'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        sourceLocale: 'en',
        usage: {
          calls: [
            {
              callee: 'tr',
              params: [
                { arg: 1, property: 'values' },
                { arg: 1 },
              ],
            },
          ],
        },
      }),
      'locales/en.json': JSON.stringify({
        greet: 'Hello {name}',
      }),
      'src/a.ts': text,
    })
    const lines = createLineIndex(text)
    const first = lines.position(text.indexOf('values: {}') + 'values: {'.length)
    const valuesItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: first,
    })
    expect(valuesItems.map(item => [item.label, item.insertText, item.insertTextFormat])).toEqual([
      ['name', ' name: $0 ', InsertTextFormat.Snippet],
    ])
    const signature = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: first,
    }) as { signatures: { label: string, parameters?: { label: string }[] }[], activeParameter?: number } | null
    expect(signature?.signatures[0]?.label).toBe('tr("greet", { name: string | number })')
    expect(signature?.signatures[0]?.parameters?.map(p => p.label)).toEqual(['name: string | number'])
    expect(signature?.activeParameter).toBe(0)
    const second = lines.position(text.lastIndexOf('{}') + 1)
    const directItems: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position: second,
    })
    expect(directItems.map(item => item.label)).toEqual(['name'])
  })

  it('stops at an unreadable property candidate instead of falling back to the outer object', async () => {
    const text = `tr('greet', { values: opts })\n`
    const { client, uri } = await open({
      'x18n.config.json': JSON.stringify({
        locales: ['en'],
        presets: ['next-intl'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        sourceLocale: 'en',
        usage: {
          calls: [
            {
              callee: 'tr',
              params: [
                { arg: 1, property: 'values' },
                { arg: 1 },
              ],
            },
          ],
        },
      }),
      'locales/en.json': JSON.stringify({
        greet: 'Hello {name}',
      }),
      'src/a.ts': text,
    })
    const position = createLineIndex(text).position(text.indexOf('{') + 2)
    const items: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/a.ts'),
      },
      position,
    })
    expect(items.map(item => item.label)).toEqual([])
  })
})

describe('signature help', () => {
  it('shows the message params and the active one inside the params object', async () => {
    const text = [
      '<template>',
      '  <p>{{ $t(\'greet\', { name: \'Ada\', count: 2 }) }}</p>',
      '</template>',
      '',
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'vue-i18n': '*' }),
      'src/locales/en.json': JSON.stringify({
        greet: 'Hello {name} and {count}',
      }),
      'src/App.vue': text,
    })
    const lines = createLineIndex(text)
    const atName = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('name: ') + 'name: '.length),
    }) as { signatures: { label: string, parameters?: { label: string }[], activeParameter?: number }[], activeParameter?: number } | null
    expect(atName?.signatures[0]?.label).toBe('$t("greet", { name: string | number, count: string | number })')
    expect(atName?.signatures[0]?.parameters?.map(p => p.label)).toEqual(['name: string | number', 'count: string | number'])
    expect(atName?.signatures[0]?.activeParameter).toBe(0)
    expect(atName?.activeParameter).toBe(0)
    const atCount = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('count: ') + 'count: '.length),
    }) as { signatures: { activeParameter?: number }[], activeParameter?: number } | null
    expect(atCount?.signatures[0]?.activeParameter).toBe(1)
    expect(atCount?.activeParameter).toBe(1)
    const keyPosition = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('greet') + 1),
    }) as { signatures: { label: string }[], activeParameter?: number } | null
    expect(keyPosition?.signatures[0]?.label).toBe('$t("greet", { name: string | number, count: string | number })')
    expect(keyPosition?.activeParameter).toBeUndefined()
  })

  it('shows the params of a JSX element', async () => {
    const text = `const a = <FormattedMessage id="app.hello" values={{ name: 'Ada' }} />\n`
    const { client, uri } = await open({
      'package.json': packageJson({ 'react-intl': '*' }),
      'lang/en.json': JSON.stringify({
        'app.hello': 'Hello {name} {n, number}',
      }),
      'src/App.tsx': text,
    })
    const lines = createLineIndex(text)
    const result = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.tsx'),
      },
      position: lines.position(text.indexOf('name: ') + 'name: '.length),
    }) as { signatures: { label: string, parameters?: { label: string }[], activeParameter?: number }[] } | null
    expect(result?.signatures[0]?.label).toBe('FormattedMessage("app.hello", { name: string | number, n: number })')
    expect(result?.signatures[0]?.parameters?.map(p => p.label)).toEqual(['name: string | number', 'n: number'])
    expect(result?.signatures[0]?.activeParameter).toBe(0)
  })
})

describe('react-intl descriptor values', () => {
  it('completes and signs params inside the descriptor values object', async () => {
    const text = `intl.formatMessage({ id: 'app.hello', values: {} })\n`
    const { client, uri } = await open({
      'package.json': packageJson({ 'react-intl': '*' }),
      'lang/en.json': JSON.stringify({
        'app.hello': 'Hello {name}',
      }),
      'src/App.tsx': text,
    })
    const lines = createLineIndex(text)
    const position = lines.position(text.indexOf('values: {}') + 'values: {'.length)
    const items: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.tsx'),
      },
      position,
    })
    expect(items.map(item => [item.label, item.insertText, item.insertTextFormat])).toEqual([
      ['name', ' name: $0 ', InsertTextFormat.Snippet],
    ])
    const signature = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.tsx'),
      },
      position,
    }) as { signatures: { label: string, parameters?: { label: string }[] }[], activeParameter?: number } | null
    expect(signature?.signatures[0]?.label).toBe('intl.formatMessage("app.hello", { name: string | number })')
    expect(signature?.signatures[0]?.parameters?.map(p => p.label)).toEqual(['name: string | number'])
    expect(signature?.activeParameter).toBe(0)
  })

  it('keeps the callee when an earlier descriptor property contains a call', async () => {
    const text = `intl.formatMessage({ defaultMessage: build(), id: 'app.hello', values: {} })\n`
    const { client, uri } = await open({
      'package.json': packageJson({ 'react-intl': '*' }),
      'lang/en.json': JSON.stringify({
        'app.hello': 'Hello {name}',
      }),
      'src/App.tsx': text,
    })
    const lines = createLineIndex(text)
    const signature = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.tsx'),
      },
      position: lines.position(text.indexOf('values: {}') + 'values: {'.length),
    }) as { signatures: { label: string }[] } | null
    expect(signature?.signatures[0]?.label).toBe('intl.formatMessage("app.hello", { name: string | number })')
  })
})

describe('signature fallbacks', () => {
  it('shows a generic signature for a dynamic key and keeps params completion empty', async () => {
    const text = [
      '<script setup lang="ts">',
      'import { useI18n } from \'vue-i18n\'',
      'const { t } = useI18n()',
      'const key = new URLSearchParams(location.search).get(\'key\')',
      '</script>',
      '<template>',
      '  <p>{{ t(key, {}) }}</p>',
      '</template>',
      '',
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'vue-i18n': '*' }),
      'src/locales/en.json': JSON.stringify({
        greet: 'Hello {name}',
      }),
      'src/App.vue': text,
    })
    const lines = createLineIndex(text)
    const position = lines.position(text.indexOf('{}') + 1)
    const items: CompletionItem[] = await client.sendRequest('textDocument/completion', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position,
    })
    expect(items).toEqual([])
    const signature = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position,
    }) as { signatures: { label: string, parameters?: { label: string }[] }[], activeParameter?: number } | null
    expect(signature?.signatures[0]?.label).toBe('t(key: string, ...args: unknown[])')
    expect(signature?.signatures[0]?.parameters?.map(p => p.label)).toEqual(['key: string', '...args: unknown[]'])
    expect(signature?.activeParameter).toBe(1)
  })

  it('shows a generic signature for positional arguments', async () => {
    const text = [
      '<script setup lang="ts">',
      'import { useI18n } from \'vue-i18n\'',
      'const { t } = useI18n()',
      '</script>',
      '<template>',
      '  <p>{{ t(\'greet\', 2) }}</p>',
      '</template>',
      '',
    ].join('\n')
    const { client, uri } = await open({
      'package.json': packageJson({ 'vue-i18n': '*' }),
      'src/locales/en.json': JSON.stringify({
        greet: 'Hello {name}',
      }),
      'src/App.vue': text,
    })
    const lines = createLineIndex(text)
    const signature = await client.sendRequest('textDocument/signatureHelp', {
      textDocument: {
        uri: uri('src/App.vue'),
      },
      position: lines.position(text.indexOf('2)') + 1),
    }) as { signatures: { label: string, parameters?: { label: string }[] }[], activeParameter?: number } | null
    expect(signature?.signatures[0]?.label).toBe('t("greet", ...args: unknown[])')
    expect(signature?.signatures[0]?.parameters?.map(p => p.label)).toEqual(['"greet"', '...args: unknown[]'])
    expect(signature?.activeParameter).toBe(1)
  })
})
