import type { MessageTree, Plugin, UsageCandidate } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createProject, resolveConfig } from '../src'

function json(value: object): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

const base: Plugin = {
  name: 'test-binding-base',
  localeFinders: [
    {
      id: 'locales',
      find: async ({ host }) => [
        ...(await host.glob(['locales/*.json'])).map(path => ({
          path,
          locale: path.slice('locales/'.length, -'.json'.length),
          namespace: undefined,
        })),
        ...(await host.glob(['blocks/*.json'])).map(path => ({
          path,
          locale: 'en',
          namespace: undefined,
          layer: 'file' as const,
          file: 'src/Parent.src',
        })),
      ],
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
}

describe('preset usage binding', () => {
  it('binds a call to another file layer and re-resolves it when project source changes', async () => {
    const plugin: Plugin = {
      name: 'test-binding',
      scanners: [
        {
          id: 'parent-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/parent\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'global',
              layerOption: 'parent',
            })),
          }),
        },
      ],
      bindUsage(candidate, ctx) {
        if (candidate.layerOption !== 'parent')
          return undefined
        return ctx.text('src/Parent.src')?.includes('useParent') === true
          ? {
              layer: 'file',
              file: 'src/Parent.src',
            }
          : { layer: 'global' }
      },
    }
    const host = createMemoryHost({
      'locales/en.json': json({ k: 'Global' }),
      'blocks/parent.json': json({ k: 'Parent' }),
      'src/Parent.src': 'useParent',
      'src/Child.src': 'parent(\'k\')',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: [plugin],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/Child.src')!.usage
    expect(usage().layer).toBe('file')
    expect(usage().file).toBe('src/Parent.src')
    expect(project.lookup('k', 'en', 'src/Parent.src')?.value).toBe('Parent')

    host.files.set('src/Parent.src', 'noParent')
    await project.update([
      { type: 'change', path: 'src/Parent.src' },
    ])
    expect(usage().layer).toBe('global')
    expect(usage().file).toBeUndefined()
    expect(usage().binding).toEqual({ layer: 'global' })

    host.files.set('src/Parent.src', 'useParent')
    await project.update([
      { type: 'change', path: 'src/Parent.src' },
    ])
    expect(usage().layer).toBe('file')
    expect(usage().file).toBe('src/Parent.src')
  })

  it('re-resolves dependent calls when the bound source file is deleted', async () => {
    const plugin: Plugin = {
      name: 'test-binding-delete',
      scanners: [
        {
          id: 'parent-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/parent\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'global',
              layerOption: 'parent',
            })),
          }),
        },
      ],
      bindUsage(candidate, ctx) {
        if (candidate.layerOption !== 'parent')
          return undefined
        return ctx.text('src/Parent.src')?.includes('useParent') === true
          ? { layer: 'file', file: 'src/Parent.src' }
          : { layer: 'global' }
      },
    }
    const host = createMemoryHost({
      'locales/en.json': json({ k: 'Global' }),
      'blocks/parent.json': json({ k: 'Parent' }),
      'src/Parent.src': 'useParent',
      'src/Child.src': 'parent(\'k\')',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: [plugin],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/Child.src')!.usage
    expect(usage().layer).toBe('file')

    host.files.delete('src/Parent.src')
    await project.update([
      { type: 'delete', path: 'src/Parent.src' },
    ])
    expect(usage().layer).toBe('global')
    expect(usage().file).toBeUndefined()
  })

  it('downgrades a file binding when its target loses file-layer resources', async () => {
    const plugin: Plugin = {
      name: 'test-binding-resource',
      scanners: [
        {
          id: 'parent-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/parent\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'global',
              layerOption: 'parent',
            })),
          }),
        },
      ],
      bindUsage(candidate) {
        return candidate.layerOption === 'parent'
          ? { layer: 'file', file: 'src/Parent.src' }
          : undefined
      },
    }
    const host = createMemoryHost({
      'locales/en.json': json({ k: 'Global' }),
      'blocks/parent.json': json({ k: 'Parent' }),
      'src/Parent.src': 'useParent',
      'src/Child.src': 'parent(\'k\')',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: [plugin],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/Child.src')!.usage
    expect(usage().layer).toBe('file')
    expect(usage().file).toBe('src/Parent.src')

    host.files.delete('blocks/parent.json')
    await project.update([
      { type: 'delete', path: 'blocks/parent.json' },
    ])
    expect(usage().layer).toBe('global')
    expect(usage().file).toBeUndefined()
  })

  it('gives each project its own usage binding cache', async () => {
    const seen: object[] = []
    const plugin: Plugin = {
      name: 'test-binding-cache',
      scanners: [
        {
          id: 'parent-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/parent\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'global',
              layerOption: 'parent',
            })),
          }),
        },
      ],
      bindUsage(candidate, ctx) {
        seen.push(ctx.cache)
        return undefined
      },
    }
    const host1 = createMemoryHost({ 'src/Child.src': 'parent(\'k\')' })
    const setup = await resolveConfig({
      host: host1,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [],
        plugins: [plugin],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const first = createProject({ host: host1, setup })
    await first.ready
    first.usages()
    const firstCache = seen[0]

    const host2 = createMemoryHost({ 'src/Child.src': 'parent(\'k\')' })
    const second = createProject({ host: host2, setup })
    await second.ready
    second.usages()

    expect(seen.length).toBeGreaterThan(1)
    expect(seen[seen.length - 1]).not.toBe(firstCache)
  })

  it('re-resolves only target dependents when usageRevision stays the same', async () => {
    let bindings = 0
    const plugin: Plugin = {
      name: 'test-binding-revision',
      scanners: [
        {
          id: 'parent-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/parent\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'global',
              layerOption: 'parent',
            })),
          }),
        },
      ],
      bindUsage(candidate) {
        bindings++
        return candidate.layerOption === 'parent'
          ? { layer: 'file', file: 'src/Parent.src' }
          : undefined
      },
      usageRevision(ctx) {
        return ctx.text('src/Graph.src') ?? ''
      },
    }
    const host = createMemoryHost({
      'locales/en.json': json({ k: 'Global' }),
      'blocks/parent.json': json({ k: 'Parent' }),
      'src/Parent.src': 'useParent',
      'src/Child.src': 'parent(\'k\')',
      'src/Other.src': 'other',
      'src/Graph.src': 'v1',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: [plugin],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/Child.src')!.usage
    expect(usage().file).toBe('src/Parent.src')
    expect(bindings).toBe(1)

    host.files.set('src/Other.src', 'other changed')
    await project.update([
      { type: 'change', path: 'src/Other.src' },
    ])
    expect(usage().file).toBe('src/Parent.src')
    expect(bindings).toBe(1)

    host.files.set('src/Graph.src', 'v2')
    await project.update([
      { type: 'change', path: 'src/Graph.src' },
    ])
    expect(usage().file).toBe('src/Parent.src')
    expect(bindings).toBe(2)
  })

  it('re-resolves an unversioned binder on project changes beside a versioned plugin', async () => {
    const plugin: Plugin = {
      name: 'test-binding-mixed-unversioned',
      scanners: [
        {
          id: 'parent-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/parent\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
              layer: 'global',
              layerOption: 'parent',
            })),
          }),
        },
      ],
      bindUsage(candidate, ctx) {
        if (candidate.layerOption !== 'parent')
          return undefined
        return ctx.text('src/Graph.src') === 'v1'
          ? { layer: 'file', file: 'src/Parent.src' }
          : { layer: 'global' }
      },
    }
    const versioned: Plugin = {
      name: 'test-binding-mixed-versioned',
      bindUsage: () => undefined,
      usageRevision: () => 'constant',
    }
    const host = createMemoryHost({
      'locales/en.json': json({ k: 'Global' }),
      'blocks/parent.json': json({ k: 'Parent' }),
      'src/Parent.src': 'useParent',
      'src/Child.src': 'parent(\'k\')',
      'src/Graph.src': 'v1',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: [plugin, versioned],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/Child.src')!.usage
    expect(usage().file).toBe('src/Parent.src')

    host.files.set('src/Graph.src', 'v2')
    await project.update([
      { type: 'change', path: 'src/Graph.src' },
    ])
    expect(usage().layer).toBe('global')
    expect(usage().file).toBeUndefined()
  })

  it('ignores a host file attached to a scanned candidate', async () => {
    const plugin: Plugin = {
      name: 'test-candidate-host',
      localeFinders: [
        {
          id: 'locals',
          find: async () => [
            {
              path: 'blocks/own.json',
              locale: 'en',
              namespace: undefined,
              layer: 'file' as const,
              file: 'src/Own.src',
            },
          ],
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
          id: 'own-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/t\('([^']+)'\)/g),
            ].map((match): UsageCandidate =>
              Object.assign<UsageCandidate, object>({
                raw: match[1]!,
                range: { start: match.index, end: match.index + match[0].length },
                kind: 'call',
                dynamic: false,
                layer: 'file',
              }, { file: 'src/Other.src' })),
          }),
        },
      ],
    }
    const host = createMemoryHost({
      'blocks/own.json': json({ k: 'Own' }),
      'src/Own.src': `t('k')`,
      'src/Other.src': '',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [],
        plugins: [plugin],
      },
      builtins: {
        plugins: [],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = project.usages().find(match => match.usage.path === 'src/Own.src')!.usage
    expect(usage.layer).toBe('file')
    expect(usage.file).toBe('src/Own.src')
    expect(project.lookup('k', 'en', 'src/Own.src')?.value).toBe('Own')
  })

  it('re-resolves key-dependent usages when a global resource changes its key set', async () => {
    const plugin: Plugin = {
      name: 'test-key-dependent-resource',
      localeFinders: [
        {
          id: 'locales',
          find: async ({ host }) => (await host.glob(['locales/*.json'])).map(path => ({
            path,
            locale: 'en',
            namespace: path.slice('locales/'.length, -'.json'.length),
          })),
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
          id: 'calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/t\('([^']+)'\)/g),
            ].map((match): UsageCandidate => ({
              raw: match[1]!,
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
            })),
          }),
        },
      ],
    }
    const host = createMemoryHost({
      'locales/main.json': json({}),
      'locales/shared.json': json({ k: 'Shared' }),
      'src/App.src': 't(\'k\')',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{namespace}.json' },
        ],
        namespace: {
          separator: ':',
          default: 'main',
          fallback: ['shared'],
        },
        plugins: [plugin],
      },
      builtins: {
        plugins: [],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/App.src')!.usage
    expect(usage().key).toBe('shared:k')

    host.files.set('locales/main.json', json({ k: 'Main' }))
    await project.update([
      { type: 'change', path: 'locales/main.json' },
    ])
    expect(usage().key).toBe('main:k')

    host.files.set('locales/main.json', json({}))
    await project.update([
      { type: 'change', path: 'locales/main.json' },
    ])
    expect(usage().key).toBe('shared:k')
  })

  it('tracks UsageBinding dependencies and drops stale dependencies after rebind', async () => {
    let bindings = 0
    const plugin: Plugin = {
      name: 'test-binding-dependencies',
      scanners: [
        {
          id: 'child-calls',
          extensions: ['src'],
          scan: file => ({
            usages: [
              ...file.text.matchAll(/child\(\)/g),
            ].map((match): UsageCandidate => ({
              raw: 'k',
              range: { start: match.index, end: match.index + match[0].length },
              kind: 'call',
              dynamic: false,
            })),
          }),
        },
      ],
      bindUsage(_candidate, ctx) {
        bindings++
        return {
          layer: 'file',
          file: 'src/Parent.src',
          dependencies: [
            ctx.text('src/Dep.src') === 'dep'
              ? 'src/Dep.src'
              : 'src/Other.src',
          ],
        }
      },
      usageRevision: () => 'constant',
    }
    const host = createMemoryHost({
      'locales/en.json': json({ k: 'Global' }),
      'blocks/parent.json': json({ k: 'Parent' }),
      'src/Parent.src': 'useParent',
      'src/Dep.src': 'dep',
      'src/Other.src': 'other',
      'src/Child.src': 'child()',
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        plugins: [plugin],
      },
      builtins: {
        plugins: [base],
        presets: {},
      },
    })
    const project = createProject({ host, setup })
    await project.ready

    const usage = () => project.usages().find(match => match.usage.path === 'src/Child.src')!.usage
    expect(usage().layer).toBe('file')
    expect(bindings).toBe(1)

    host.files.set('src/Dep.src', 'changed')
    await project.update([
      { type: 'change', path: 'src/Dep.src' },
    ])
    expect(usage().file).toBe('src/Parent.src')
    expect(bindings).toBe(2)

    host.files.delete('src/Dep.src')
    await project.update([
      { type: 'delete', path: 'src/Dep.src' },
    ])
    expect(bindings).toBe(2)

    host.files.set('src/Other.src', 'other2')
    await project.update([
      { type: 'change', path: 'src/Other.src' },
    ])
    expect(bindings).toBe(3)
  })
})
