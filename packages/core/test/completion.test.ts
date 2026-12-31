import type { MessageTree, Plugin, ResourceCandidate, Scope, UsageCandidate, UserConfig } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

interface Block {
  readonly content: string
  readonly range: { readonly start: number, readonly end: number }
}

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = []
  const re = /<block locale="([^"]+)">([\s\S]*?)<\/block>/g
  for (const match of text.matchAll(re)) {
    const content = match[2]!
    const start = match.index + match[0].indexOf('>') + 1
    blocks.push({
      content,
      range: { start, end: start + content.length },
    })
  }
  return blocks
}

function completionPlugin(options: { readonly scopes?: readonly Scope[] | undefined, readonly unreadableNamespace?: boolean | undefined, readonly unreadableKeyPrefix?: boolean | undefined } = {}): Plugin {
  return {
    name: 'test-completion',
    localeFinders: [
      {
        id: 'json-and-blocks',
        holdsBlock: text => text.includes('<block '),
        async find({ host }) {
          const candidates: ResourceCandidate[] = []
          for (const path of (await host.glob(['locales/*.json', 'locales/*/*.json'])).sort()) {
            const base = path.slice('locales/'.length)
            const parts = base.split('/')
            const locale = parts.length > 1
              ? parts[0]!
              : parts[0]!.slice(0, -'.json'.length)
            const namespace = parts.length > 1
              ? parts[1]!.slice(0, -'.json'.length)
              : undefined
            candidates.push({
              path,
              locale,
              namespace,
              layer: 'global',
            })
          }
          for (const path of (await host.glob(['src/*.page'])).sort()) {
            const text = await host.readFile(path)
            if (!text)
              continue
            parseBlocks(text).forEach((block, index) => {
              candidates.push({
                path,
                locale: 'en',
                namespace: undefined,
                layer: 'file',
                file: path,
                format: 'json',
                block: { index, range: block.range, lang: undefined },
              })
            })
          }
          return candidates
        },
      },
    ],
    formats: [
      {
        id: 'json',
        extensions: ['json'],
        parse: text => ({
          tree: JSON.parse(text) as MessageTree,
        }),
      },
    ],
    scanners: [
      {
        id: 'page',
        extensions: ['page'],
        scan(file) {
          const usages: UsageCandidate[] = []
          const keySlots: { start: number, end: number }[] = []
          for (const match of file.text.matchAll(/([a-z])\(''\)/g)) {
            const kind = match[1]!
            const quote = match.index + match[0].indexOf('\'\'')
            const range = { start: quote + 1, end: quote + 1 }
            keySlots.push(range)
            usages.push({
              raw: '',
              range,
              kind: 'call',
              dynamic: false,
              ...kind === 'f'
                ? { layer: 'file' as const }
                : {},
              ...kind === 'u'
                ? { unreadableNamespace: true }
                : {},
              ...kind === 'p'
                ? {
                    unreadableKeyPrefix: options.unreadableKeyPrefix === false
                      ? undefined
                      : true,
                  }
                : {},
            })
          }
          return {
            usages,
            keySlots,
            scopes: options.scopes,
          }
        },
      },
    ],
  }
}

async function open(files: Record<string, string>, config: UserConfig = {}, plugin = completionPlugin()) {
  const host = createMemoryHost(files)
  const setup = await resolveConfig({
    host,
    config: {
      sourceLocale: 'en',
      locales: ['en'],
      ...config,
    },
    builtins: {
      plugins: [plugin],
      presets: {},
    },
  })
  const project = createProject({ host, setup })
  await project.ready
  return project
}

function offsetOf(text: string, marker: string): number {
  const at = text.indexOf(marker)
  return at + marker.indexOf('\'\'') + 1
}

describe('keyCompletions', () => {
  it('resolves optional key prefixes and other prefixes', async () => {
    const text = `t('')`
    const plugin = completionPlugin({
      scopes: [
        {
          range: { start: 0, end: text.length },
          keyPrefix: 'page',
          optionalPrefix: true,
          otherPrefixes: ['admin'],
        },
      ],
    })
    const project = await open({
      'locales/en.json': JSON.stringify({
        title: 'Site',
        back: 'Back',
        page: { title: 'Page' },
        admin: { title: 'Admin' },
      }),
      'src/a.page': text,
    }, {}, plugin)
    expect(project.keyCompletions('src/a.page', offsetOf(text, `t('')`)).map(c => [c.key, c.insert])).toEqual([
      ['admin.title', 'admin.title'],
      ['back', 'back'],
      ['page.title', 'title'],
    ])
  })

  it('uses an other prefix when the primary one defines no such key', async () => {
    const text = `t('')`
    const plugin = completionPlugin({
      scopes: [
        {
          range: { start: 0, end: text.length },
          keyPrefix: 'page',
          optionalPrefix: true,
          otherPrefixes: ['admin'],
        },
      ],
    })
    const project = await open({
      'locales/en.json': JSON.stringify({
        back: 'Back',
        admin: { title: 'Admin' },
      }),
      'src/a.page': text,
    }, {}, plugin)
    expect(project.keyCompletions('src/a.page', offsetOf(text, `t('')`)).map(c => [c.key, c.insert])).toEqual([
      ['admin.title', 'title'],
      ['back', 'back'],
    ])
  })

  it('offers only explicit namespace keys under an unreadable namespace or prefix', async () => {
    const text = `u('')\np('')`
    const project = await open({
      'locales/en/app.json': JSON.stringify({ save: 'Save' }),
      'locales/en/common.json': JSON.stringify({ save: 'Common' }),
      'src/a.page': text,
    }, {
      namespace: {
        default: 'app',
        separator: ':',
      },
    }, completionPlugin({ unreadableNamespace: true, unreadableKeyPrefix: false }))
    const completions = project.keyCompletions('src/a.page', offsetOf(text, `u('')`)).map(c => [c.key, c.insert])
    expect(completions).toEqual([
      ['app:save', 'app:save'],
      ['common:save', 'common:save'],
    ])
    const prefix = await open({
      'locales/en/app.json': JSON.stringify({ save: 'Save' }),
      'locales/en/common.json': JSON.stringify({ save: 'Common' }),
      'src/a.page': `p('')`,
    }, {
      namespace: {
        default: 'app',
        separator: ':',
      },
    }, completionPlugin({ unreadableKeyPrefix: true }))
    expect(prefix.keyCompletions('src/a.page', offsetOf(`p('')`, `p('')`)).map(c => [c.key, c.insert])).toEqual([
      ['app:save', 'app:save'],
      ['common:save', 'common:save'],
    ])
  })

  it('keeps file-layer keys out of a global call and offers them to a file-layer call', async () => {
    const text = `g('')\nf('')\n<block locale="en">{"local":"Local","app":"Block App"}</block>`
    const project = await open({
      'locales/en.json': JSON.stringify({
        app: 'Global App',
        shared: 'Shared',
      }),
      'src/a.page': text,
    })
    const globalCompletions = project.keyCompletions('src/a.page', offsetOf(text, `g('')`))
    expect(globalCompletions.map(c => [c.key, c.insert, c.file])).toEqual([
      ['app', 'app', undefined],
      ['shared', 'shared', undefined],
    ])
    const fileCompletions = project.keyCompletions('src/a.page', offsetOf(text, `f('')`))
    expect(fileCompletions.map(c => [c.key, c.insert, c.file])).toEqual([
      ['app', 'app', 'src/a.page'],
      ['shared', 'shared', undefined],
      ['local', 'local', 'src/a.page'],
    ])
  })

  it('resolves fallback namespaces and writes the custom separator only when needed', async () => {
    const text = `t('')`
    const project = await open({
      'locales/en/event.json': JSON.stringify({ name: 'Name', save: 'Save event' }),
      'locales/en/common.json': JSON.stringify({ save: 'Save', delete: 'Delete' }),
      'locales/en/other.json': JSON.stringify({ x: 'X' }),
      'src/a.page': text,
    }, {
      namespace: {
        separator: '|',
        default: 'event',
        fallback: ['common'],
      },
    })
    expect(project.keyCompletions('src/a.page', offsetOf(text, `t('')`)).map(c => [c.key, c.insert])).toEqual([
      ['common:delete', 'delete'],
      ['common:save', 'common|save'],
      ['event:name', 'name'],
      ['event:save', 'save'],
      ['other:x', 'other|x'],
    ])
  })
})
