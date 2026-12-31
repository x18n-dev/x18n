import type { Check, Diagnostic, MessageTree, Plugin, ResourceCandidate, UsageCandidate, UserConfig } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

interface BlockSpec {
  readonly locale: string
  readonly namespace?: string | undefined
  readonly content: string
  readonly range: { readonly start: number, readonly end: number }
}

/** Parses simple `<block locale="en" namespace="ns">{...}</block>` tags for core-only tests. */
function parseBlocks(text: string): BlockSpec[] {
  const blocks: BlockSpec[] = []
  const re = /<block\s+locale="([^"]+)"(?:\s+namespace="([^"]+)")?>([\s\S]*?)<\/block>/g
  for (const match of text.matchAll(re)) {
    const openEnd = match.index + match[0].indexOf('>') + 1
    const content = match[3]!
    blocks.push({
      locale: match[1]!,
      namespace: match[2],
      content,
      range: { start: openEnd, end: openEnd + content.length },
    })
  }
  return blocks
}

function createBlockPlugin(extraChecks: readonly Check[] = []): Plugin {
  return {
    name: 'test-blocks',
    localeFinders: [
      {
        id: 'json-and-blocks',
        holdsBlock: text => text.includes('<block '),
        async find({ host }) {
          const candidates: ResourceCandidate[] = []
          for (const path of (await host.glob(['locales/*.json'])).sort()) {
            const locale = path.slice('locales/'.length, -'.json'.length)
            candidates.push({
              path,
              locale,
              namespace: undefined,
              layer: 'global',
            })
          }
          for (const path of (await host.glob(['src/*.comp'])).sort()) {
            const text = await host.readFile(path)
            if (!text)
              continue
            parseBlocks(text).forEach((block, index) => {
              candidates.push({
                path,
                locale: block.locale,
                namespace: block.namespace,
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
        parse(text) {
          const tree: MessageTree = JSON.parse(text)
          const ranges = new Map<string, { key: { start: number, end: number }, value: { start: number, end: number } }>()
          for (const key of Object.keys(tree)) {
            const at = text.indexOf(`"${key}"`)
            if (at >= 0) {
              const range = { start: at, end: at + key.length + 2 }
              ranges.set(key, { key: range, value: range })
            }
          }
          return { tree, ranges }
        },
      },
    ],
    scanners: [
      {
        id: 'comp',
        extensions: ['comp'],
        scan(file) {
          const usages: UsageCandidate[] = []
          for (const match of file.text.matchAll(/t\('([^']*)'\)/g)) {
            usages.push({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'file',
            })
          }
          return { usages }
        },
      },
    ],
    checks: [
      {
        id: 'empty-value',
        incremental: true,
        defaultSeverity: 'warning',
        * run(ctx) {
          const filesByResource = new Map(ctx.resources.map(r => [r.id, r.file]))
          for (const message of ctx.messages()) {
            if (message.value === '') {
              const file = filesByResource.get(message.resource)
              yield {
                key: message.key,
                ...file === undefined
                  ? {}
                  : { file },
                locale: message.locale,
                message: `Empty value for "${message.key}" in ${message.locale}.`,
              }
            }
          }
        },
      },
      {
        id: 'key-prefix-check',
        incremental: true,
        defaultSeverity: 'warning',
        * run(ctx) {
          for (const key of ctx.keys()) {
            if (key.startsWith('bad')) {
              yield {
                key,
                message: `Bad key "${key}".`,
              }
            }
          }
          for (const file of ctx.layers()) {
            for (const key of ctx.keysOf(file)) {
              if (key.startsWith('bad')) {
                yield {
                  key,
                  file,
                  message: `Bad local key "${key}".`,
                }
              }
            }
          }
        },
      },
      ...extraChecks,
    ],
  }
}

function comp(usages: readonly string[], blocks: readonly { locale: string, namespace?: string, messages: Record<string, string> }[]): string {
  const calls = usages.map(key => `t('${key}')`).join('\n')
  const tags = blocks.map(({ locale, namespace, messages }) => {
    const nsAttr = namespace === undefined
      ? ''
      : ` namespace="${namespace}"`
    return `<block locale="${locale}"${nsAttr}>${JSON.stringify(messages)}</block>`
  }).join('\n')
  return `${calls}\n${tags}\n`
}

async function openProject(files: Record<string, string>, config: UserConfig = {}, extraChecks: readonly Check[] = []) {
  const host = createMemoryHost(files)
  const project = createProject({
    host,
    setup: await resolveConfig({
      host,
      config,
      builtins: {
        plugins: [
          createBlockPlugin(extraChecks),
        ],
        presets: {},
      },
    }),
  })
  await project.ready
  return { project, files: host.files }
}

function snapshot(project: Awaited<ReturnType<typeof openProject>>['project']) {
  const analysis = project.analyze()
  return {
    keys: project.keys(),
    locations: project.keys().flatMap(key => project.locations(key).map(node => `${key}@${node.path}:${node.locale}:${node.leaf}:${node.range.key.start}-${node.range.key.end}:${node.range.value.start}-${node.range.value.end}`)),
    coverage: analysis.coverage,
    unused: analysis.unused,
    unusedMessages: analysis.unusedMessages,
    undefinedUsages: analysis.undefinedUsages.map(u => `${u.path}:${u.key}`),
    diagnostics: analysis.diagnostics.map((d: Diagnostic) => ({
      code: d.code,
      key: d.key,
      locale: d.locale,
      message: d.message,
      path: d.location?.path,
      range: d.location?.range,
    })),
  }
}

async function expectParity(
  project: Awaited<ReturnType<typeof openProject>>['project'],
  files: Map<string, string>,
  config: UserConfig = {},
  extraChecks: readonly Check[] = [],
) {
  const fresh = await openProject(Object.fromEntries(files), config, extraChecks)
  expect(snapshot(project)).toEqual(snapshot(fresh.project))
}

describe('incremental block invalidation', () => {
  it('matches a fresh project across local block edits, additions, removals and deletes', async () => {
    const initial: Record<string, string> = {
      'locales/en.json': JSON.stringify({ shared: 'Global', badGlobal: '' }),
      'locales/fr.json': JSON.stringify({ shared: 'Mondial', badGlobal: 'ok' }),
      'src/One.comp': comp(['a1', 'shared'], [
        {
          locale: 'en',
          messages: { a1: 'One', shared: 'Local shared' },
        },
        {
          locale: 'fr',
          messages: { a1: 'Un', shared: 'Partage' },
        },
      ]),
      'src/Two.comp': comp(['b1'], [
        {
          locale: 'en',
          messages: { b1: 'Two', badLocal: '' },
        },
        {
          locale: 'fr',
          messages: { b1: 'Deux', badLocal: 'mal' },
        },
      ]),
    }
    const { project, files } = await openProject(initial)
    await expectParity(project, files)

    // 1. Edit a local block message to empty and add a new bad key.
    files.set('src/One.comp', comp(['a1', 'shared'], [
      {
        locale: 'en',
        messages: { a1: '', shared: 'Local shared', badOne: 'oops' },
      },
      {
        locale: 'fr',
        messages: { a1: 'Un', shared: 'Partage' },
      },
    ]))
    await project.update([
      { type: 'change', path: 'src/One.comp' },
    ])
    await expectParity(project, files)

    // 2. Remove `shared` and `a1` from One.comp's blocks so `shared` falls back to global and `a1` becomes undefined.
    files.set('src/One.comp', comp(['a1', 'shared'], [
      {
        locale: 'en',
        messages: { extra: 'Only en' },
      },
      { locale: 'fr', messages: {} },
    ]))
    await project.update([
      { type: 'change', path: 'src/One.comp' },
    ])
    await expectParity(project, files)

    // 3. Delete Two.comp completely.
    files.delete('src/Two.comp')
    await project.update([
      { type: 'delete', path: 'src/Two.comp' },
    ])
    await expectParity(project, files)

    // 4. Re-add Two.comp with a local block.
    files.set('src/Two.comp', comp(['b1'], [
      {
        locale: 'en',
        messages: { b1: 'Two again' },
      },
      {
        locale: 'fr',
        messages: { b1: 'Deux encore' },
      },
    ]))
    await project.update([
      { type: 'create', path: 'src/Two.comp' },
    ])
    await expectParity(project, files)
  })

  it('filters keys(), keysOf(), messages() and duplicates() to dirty keys for incremental checks', async () => {
    const seenKeys: string[][] = []
    const seenMessages: string[][] = []
    const spyCheck: Check = {
      id: 'spy-incremental',
      incremental: true,
      defaultSeverity: 'info',
      * run(ctx) {
        seenKeys.push([
          ...ctx.keys(),
          ...ctx.layers().flatMap(file => ctx.keysOf(file)),
        ])
        const visited: string[] = []
        for (const msg of ctx.messages()) {
          visited.push(`${msg.key}:${msg.locale}`)
          if (msg.value === 'flag') {
            yield {
              key: msg.key,
              locale: msg.locale,
              message: `Flagged ${msg.key}`,
            }
          }
        }
        seenMessages.push(visited)
      },
    }

    const { project, files } = await openProject({
      'locales/en.json': JSON.stringify({ globalKey: 'flag' }),
      'src/One.comp': comp(['a1'], [
        {
          locale: 'en',
          messages: { a1: 'ok' },
        },
      ]),
      'src/Two.comp': comp(['b1'], [
        {
          locale: 'en',
          messages: { b1: 'flag' },
        },
      ]),
    }, {}, [spyCheck])

    const first = project.analyze()
    expect(first.diagnostics.filter(d => d.code === 'spy-incremental').map(d => d.key).sort()).toEqual(['b1', 'globalKey'])
    expect(seenKeys).toHaveLength(1)

    // Edit One.comp's local block: spyCheck should only receive `a1` (and still preserve `globalKey` + `b1` diagnostics).
    files.set('src/One.comp', comp(['a1'], [
      {
        locale: 'en',
        messages: { a1: 'flag' },
      },
    ]))
    await project.update([
      { type: 'change', path: 'src/One.comp' },
    ])
    const second = project.analyze()
    expect(seenKeys[1]).toEqual(['a1'])
    expect(seenMessages[1]).toEqual(['a1:en'])
    expect(second.diagnostics.filter(d => d.code === 'spy-incremental').map(d => d.key).sort()).toEqual(['a1', 'b1', 'globalKey'])
  })

  it('runs a full check to recover after an incremental check threw on an earlier run', async () => {
    let shouldThrow = true
    const flakyCheck: Check = {
      id: 'flaky-incremental',
      incremental: true,
      defaultSeverity: 'warning',
      * run(ctx) {
        if (shouldThrow)
          throw new Error('boom')
        for (const msg of ctx.messages()) {
          if (msg.value === 'warn') {
            yield {
              key: msg.key,
              locale: msg.locale,
              message: `Warning on ${msg.key}`,
            }
          }
        }
      },
    }

    const { project, files } = await openProject({
      'locales/en.json': JSON.stringify({ globalWarn: 'warn' }),
      'src/One.comp': comp(['a1'], [
        {
          locale: 'en',
          messages: { a1: 'ok' },
        },
      ]),
      'src/Two.comp': comp(['b1'], [
        {
          locale: 'en',
          messages: { b1: 'warn' },
        },
      ]),
    }, {}, [flakyCheck])

    const first = project.analyze()
    expect(first.diagnostics.filter(d => d.code === 'flaky-incremental').map(d => d.message)).toEqual(['Check failed: boom'])

    // Recover and trigger an incremental local block edit on One.comp: untouched keys (`globalWarn`, `b1`) must still be checked.
    shouldThrow = false
    files.set('src/One.comp', comp(['a1'], [
      {
        locale: 'en',
        messages: { a1: 'still ok' },
      },
    ]))
    await project.update([
      { type: 'change', path: 'src/One.comp' },
    ])
    const second = project.analyze()
    expect(second.diagnostics.filter(d => d.code === 'flaky-incremental').map(d => d.key).sort()).toEqual(['b1', 'globalWarn'])
  })

  it('invalidates usageIndex when a local block edit flips the project namespaced mode', async () => {
    const config: UserConfig = {
      namespace: {
        separator: ':',
        default: 'common',
      },
    }
    const { project, files } = await openProject({
      'locales/en.json': JSON.stringify({ greet: 'Hello' }),
      'src/One.comp': comp(['a1'], [
        {
          locale: 'en',
          messages: { a1: 'One' },
        },
      ]),
      'src/Two.comp': comp(['greet'], [
        {
          locale: 'en',
          messages: { other: 'Two' },
        },
      ]),
    }, config)

    // Build both resourceIndex and usageIndex while `namespaced` is false.
    await expectParity(project, files, config)
    expect(project.usages().map(u => u.usage.key).sort()).toEqual(['a1', 'greet'])

    // Editing One.comp's block to carry a namespace flips `namespaced` from false -> true, changing the usage resolver.
    files.set('src/One.comp', comp(['a1'], [
      {
        locale: 'en',
        namespace: 'local',
        messages: { a1: 'One' },
      },
    ]))
    await project.update([
      { type: 'change', path: 'src/One.comp' },
    ])
    await expectParity(project, files, config)
    expect(project.usages().map(u => u.usage.key).sort()).toEqual(['common:a1', 'common:greet'])
  })
})

describe('incremental global locale invalidation', () => {
  it('patches global value-only edits incrementally, refreshes shifted diagnostic ranges, and filters incremental checks to dirty keys', async () => {
    const seenKeys: string[][] = []
    const makeFlagCheck = (record?: (keys: string[]) => void): Check => ({
      id: 'spy-global-incremental',
      incremental: true,
      defaultSeverity: 'info',
      * run(ctx) {
        record?.([
          ...ctx.keys(),
        ])
        for (const msg of ctx.messages()) {
          if (msg.value === 'flag') {
            yield {
              key: msg.key,
              locale: msg.locale,
              message: `Flagged ${msg.key}`,
            }
          }
        }
      },
    })
    const spyCheck = makeFlagCheck(keys => seenKeys.push(keys))
    const freshCheck = makeFlagCheck()

    const { project, files } = await openProject({
      'locales/en.json': JSON.stringify({ first: 'short', second: '', third: 'flag' }),
      'locales/fr.json': JSON.stringify({ first: 'court', second: 'deux', third: 'ok' }),
      'src/App.comp': comp(['first', 'second', 'third'], []),
    }, {}, [spyCheck])

    await expectParity(project, files, {}, [freshCheck])
    expect(seenKeys).toHaveLength(1)

    // Edit only `first` with a much longer string so `second` and `third` byte offsets shift in locales/en.json.
    files.set('locales/en.json', JSON.stringify({
      first: 'a significantly longer message value that shifts all later offsets',
      second: '',
      third: 'flag',
    }))
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    await expectParity(project, files, {}, [freshCheck])
    expect(seenKeys).toHaveLength(2)
    expect(seenKeys[1]).toEqual(['first'])

    // Toggle `second` from empty to non-empty and verify coverage + empty-value diagnostics match fresh project.
    files.set('locales/en.json', JSON.stringify({
      first: 'a significantly longer message value that shifts all later offsets',
      second: 'now filled',
      third: 'flag',
    }))
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    await expectParity(project, files, {}, [freshCheck])
    expect(seenKeys[2]).toEqual(['second'])
  })

  it('falls back cleanly to full invalidation when global key sets, structure, parse errors or locale files change', async () => {
    const { project, files } = await openProject({
      'locales/en.json': JSON.stringify({ keep: 'Keep', drop: 'Drop', leaf: 'Leaf' }),
      'locales/fr.json': JSON.stringify({ keep: 'Garder', drop: 'Supprimer', leaf: 'Feuille' }),
      'src/App.comp': comp(['keep', 'drop', 'added'], []),
    })
    await expectParity(project, files)

    // 1. Add a key (`added`) and delete a key (`drop`).
    files.set('locales/en.json', JSON.stringify({ keep: 'Keep', added: 'Added', leaf: 'Leaf' }))
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    await expectParity(project, files)

    // 2. Flip `leaf` from a leaf message to a nested object (parent set changes).
    files.set('locales/en.json', JSON.stringify({
      keep: 'Keep',
      added: 'Added',
      leaf: { nested: 'Nested' },
    }))
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    await expectParity(project, files)

    // 3. Introduce a JSON parse error and then recover.
    files.set('locales/en.json', '{ invalid json')
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    await expectParity(project, files)

    files.set('locales/en.json', JSON.stringify({
      keep: 'Recovered',
      added: 'Added',
      leaf: { nested: 'Nested' },
    }))
    await project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    await expectParity(project, files)

    // 4. Delete and recreate a target locale file.
    files.delete('locales/fr.json')
    await project.update([
      { type: 'delete', path: 'locales/fr.json' },
    ])
    await expectParity(project, files)

    files.set('locales/fr.json', JSON.stringify({ keep: 'Recupere', added: 'Ajoute' }))
    await project.update([
      { type: 'create', path: 'locales/fr.json' },
    ])
    await expectParity(project, files)
  })
})
