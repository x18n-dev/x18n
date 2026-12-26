import type { CacheStore, HistoryProvider, Host, MessageHistory, MessageTree, Plugin, Translator } from '../src'
import { describe, expect, it } from 'vitest'
import { createMemoryHost, createOverlayHost, createProject, isX18nError, resolveConfig } from '../src'

function deferred<T = void>(): { promise: Promise<T>, resolve: (value: T) => void, reject: (error: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const plugin: Plugin = {
  name: 'test',
  localeFinders: [
    {
      id: 'json',
      find: async ({ host }) => (await host.glob(['locales/*.json'])).map(path => ({
        path,
        locale: path.slice('locales/'.length, -'.json'.length),
        namespace: undefined,
      })),
    },
  ],
  formats: [
    {
      id: 'json',
      extensions: ['json'],
      parse: (text) => {
        const tree: MessageTree = JSON.parse(text)
        return { tree }
      },
      serialize: tree => `${JSON.stringify(tree, null, 2)}\n`,
    },
  ],
  scanners: [
    {
      id: 'page',
      extensions: ['page'],
      scan: file => ({
        usages: [
          ...file.text.matchAll(/t\('([^']*)'\)/g),
        ].map(match => ({
          raw: match[1]!,
          range: { start: match.index, end: match.index + match[0].length },
          kind: 'call' as const,
          dynamic: false as const,
        })),
      }),
    },
  ],
}

// Counts reads in flight, the way open file handles add up on a real file system.
function countingHost(base: Host): { host: Host, peak: () => number } {
  let open = 0
  let peak = 0
  return {
    host: {
      ...base,
      readFile: async (path) => {
        open++
        peak = Math.max(peak, open)
        await new Promise(resolve => setTimeout(resolve, 0))
        try {
          return await base.readFile(path)
        }
        finally {
          open--
        }
      },
    },
    peak: () => peak,
  }
}

describe('file reads', () => {
  it('keeps reads in flight bounded on large projects', async () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 500; i++) {
      files[`src/f${i}.page`] = `t('k${i % 5}')`
      files[`locales/l${i}.json`] = JSON.stringify({ [`k${i % 5}`]: 'x' })
    }
    const { host, peak } = countingHost(createMemoryHost(files))
    const project = createProject({ host, setup: await resolveConfig({
      host,
      config: { sourceLocale: 'l0' },
      builtins: {
        plugins: [plugin],
        presets: {},
      },
    }) })
    await project.ready
    expect(project.usages()).toHaveLength(500)
    expect(peak()).toBeGreaterThan(1)
    expect(peak()).toBeLessThanOrEqual(64)
  })
})

describe('planner apply serialization', () => {
  it('rejects a second concurrent apply planned at the same revision', async () => {
    const base = createMemoryHost({
      'locales/en.json': '{\n  "a": "old",\n  "b": "old"\n}\n',
    })
    const gate = deferred()
    let readCount = 0
    const host: Host = {
      ...base,
      readFile: async (path) => {
        readCount++
        if (readCount >= 2 && path === 'locales/en.json')
          await gate.promise
        return base.readFile(path)
      },
    }
    const project = createProject({
      host,
      setup: await resolveConfig({
        host,
        config: { sourceLocale: 'en', history: false },
        builtins: {
          plugins: [plugin],
          presets: {},
        },
      }),
    })
    await project.ready

    const p1 = project.plan([
      {
        type: 'set',
        key: 'a',
        locale: 'en',
        value: 'first',
      },
    ])
    const p2 = project.plan([
      {
        type: 'set',
        key: 'b',
        locale: 'en',
        value: 'second',
      },
    ])

    const run1 = project.apply(p1)
    const run2 = project.apply(p2)
    gate.resolve()

    const [r1, r2] = await Promise.allSettled([run1, run2])
    expect(r1.status).toBe('fulfilled')
    expect(r2.status).toBe('rejected')
    expect(r2.status === 'rejected' && isX18nError(r2.reason) && r2.reason.code).toBe('X18N4004')
    expect(JSON.parse((await base.readFile('locales/en.json'))!)).toEqual({ a: 'first', b: 'old' })
  })
})

describe('scan error invalidation', () => {
  it('refreshes diagnostics when a file transitions from one scan error to another', async () => {
    const host = createMemoryHost({
      'locales/en.json': '{"a":"A"}',
      'src/a.page': 'FAIL:err1',
    })
    const failingPlugin: Plugin = {
      ...plugin,
      scanners: [
        {
          id: 'page',
          extensions: ['page'],
          scan: (file) => {
            if (file.text.startsWith('FAIL:'))
              throw new Error(file.text.slice('FAIL:'.length))
            return { usages: [] }
          },
        },
      ],
    }
    const project = createProject({
      host,
      setup: await resolveConfig({
        host,
        config: { sourceLocale: 'en', history: false },
        builtins: {
          plugins: [failingPlugin],
          presets: {},
        },
      }),
    })
    await project.ready

    expect(project.analyze().diagnostics.map(d => d.message)).toEqual([
      expect.stringContaining('err1'),
    ])

    await host.writeFile('src/a.page', 'FAIL:err2')
    await project.update([
      { type: 'change', path: 'src/a.page' },
    ])
    expect(project.analyze().diagnostics.map(d => d.message)).toEqual([
      expect.stringContaining('err2'),
    ])
  })
})

describe('translate concurrency and cancellation', () => {
  function memoryCache(): { store: CacheStore, entries: Map<string, string> } {
    const entries = new Map<string, string>()
    return {
      entries,
      store: {
        get: async key => entries.get(key),
        set: async (key, value) => {
          entries.set(key, value)
        },
      },
    }
  }

  it('enforces character budget across concurrent paid batches', async () => {
    const base = createMemoryHost({
      'locales/en.json': JSON.stringify({ a: '1234', b: '5678' }),
      'locales/de.json': '{}',
    })
    const started = deferred()
    const release = deferred()
    let calls = 0
    const translator: Translator = {
      id: 'paid-mock',
      features: {
        paid: true,
        context: false,
        glossary: 'none',
        placeholders: 'raw',
        feedback: false,
        update: false,
        concurrency: 2,
        batch: { maxItems: 1, maxChars: 100 },
      },
      translate: async (batch) => {
        calls++
        started.resolve()
        await release.promise
        return {
          items: batch.items.map(item => ({ id: item.id, text: `de:${item.text}` })),
        }
      },
    }
    const project = createProject({
      host: base,
      setup: await resolveConfig({
        host: base,
        config: { sourceLocale: 'en', history: false },
        builtins: {
          plugins: [
            {
              ...plugin,
              translators: [translator],
            },
          ],
          presets: {},
        },
      }),
    })
    await project.ready

    const job = await project.planTranslation({
      to: ['de'],
      translators: ['paid-mock'],
      budget: { characters: 4 },
      cache: false,
    })
    const run = project.translate(job)
    await started.promise
    release.resolve()
    const result = await run.result

    expect(calls).toBe(1)
    expect(result.candidates).toHaveLength(1)
    expect(result.skipped).toEqual([
      expect.objectContaining({ reason: 'budget' }),
    ])
  })

  it('marks an aborted in-flight batch as cancelled without caching a rejection', async () => {
    const { store, entries } = memoryCache()
    const host: Host = {
      ...createMemoryHost({
        'locales/en.json': JSON.stringify({ a: 'Hello' }),
        'locales/de.json': '{}',
      }),
      cache: store,
    }
    const inFlight = deferred()
    const translator: Translator = {
      id: 'abort-mock',
      features: {
        paid: false,
        context: false,
        glossary: 'none',
        placeholders: 'raw',
        feedback: false,
        update: false,
        concurrency: 1,
        batch: { maxItems: 10, maxChars: 1000 },
      },
      translate: async (batch) => {
        inFlight.resolve()
        return await new Promise((_, reject) => {
          batch.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      },
    }
    const project = createProject({
      host,
      setup: await resolveConfig({
        host,
        config: { sourceLocale: 'en', history: false },
        builtins: {
          plugins: [
            {
              ...plugin,
              translators: [translator],
            },
          ],
          presets: {},
        },
      }),
    })
    await project.ready

    const controller = new AbortController()
    const job = await project.planTranslation({
      to: ['de'],
      translators: ['abort-mock'],
      cache: true,
    })
    const run = project.translate(job, { signal: controller.signal })
    await inFlight.promise
    controller.abort()
    const result = await run.result

    expect(result.cancelled).toBe(true)
    expect(result.rejected).toEqual([])
    expect(result.skipped).toEqual([
      { key: 'a', locale: 'de', reason: 'cancelled' },
    ])
    expect([
      ...entries.values(),
    ]).toEqual([])
  })
})

describe('history reload ordering and disposal', () => {
  const historyOf = (updatedAt: number): MessageHistory => ({
    changes: new Map([
      [
        'a',
        new Map([
          [
            'en',
            { updatedAt, revision: `rev-${updatedAt}` },
          ],
        ]),
      ],
    ]),
  })

  it('ignores an older reload that finishes after a newer watcher reload', async () => {
    const first = deferred<MessageHistory>()
    const second = deferred<MessageHistory>()
    let loads = 0
    let fireWatch: (() => void) | undefined
    const provider: HistoryProvider = {
      id: 'mock-history',
      load: () => (++loads === 1
        ? first.promise
        : second.promise),
      watch: (_ctx, onChange) => {
        fireWatch = onChange
        return {
          dispose: () => {},
        }
      },
    }
    const host = createMemoryHost({ 'locales/en.json': '{"a":"A"}' })
    const project = createProject({
      host,
      setup: await resolveConfig({
        host,
        config: {
          sourceLocale: 'en',
          history: {
            providers: [provider],
          },
        },
        builtins: {
          plugins: [plugin],
          presets: {},
        },
      }),
    })
    await project.ready

    const initial = project.loadHistory({ watch: true })
    // Wait until `loadHistory` has awaited `ready` and registered the watcher.
    await new Promise(resolve => setTimeout(resolve, 0))
    const changed = deferred()
    project.onChange(() => changed.resolve())
    fireWatch!()

    // Newer reload settles first, older reload settles second.
    second.resolve(historyOf(200))
    await changed.promise
    expect(project.history('a', 'en')?.revision).toBe('rev-200')

    first.resolve(historyOf(100))
    await initial
    expect(project.history('a', 'en')?.revision).toBe('rev-200')
  })

  it('suppresses onChange from an in-flight reload after dispose', async () => {
    const pending = deferred<MessageHistory>()
    const provider: HistoryProvider = {
      id: 'mock-history',
      load: () => pending.promise,
    }
    const host = createMemoryHost({ 'locales/en.json': '{"a":"A"}' })
    const project = createProject({
      host,
      setup: await resolveConfig({
        host,
        config: {
          sourceLocale: 'en',
          history: {
            providers: [provider],
          },
        },
        builtins: {
          plugins: [plugin],
          presets: {},
        },
      }),
    })
    await project.ready

    let changes = 0
    project.onChange(() => changes++)

    const loading = project.loadHistory()
    await Promise.resolve()
    project.dispose()
    pending.resolve(historyOf(100))
    await loading

    expect(changes).toBe(0)
  })
})

describe('createOverlayHost writeFile', () => {
  it('serves the new content to concurrent reads while base.writeFile is in flight', async () => {
    const base = createMemoryHost({ 'a.json': 'v1' })
    const gate = deferred()
    const slowBase: Host = {
      ...base,
      writeFile: async (path, content) => {
        await gate.promise
        await base.writeFile(path, content)
      },
    }
    const overlay = createOverlayHost(slowBase)
    overlay.setOverlay('a.json', 'v2')

    const writing = overlay.writeFile('a.json', 'v2')
    expect(await overlay.readFile('a.json')).toBe('v2')

    gate.resolve()
    await writing
    expect(overlay.hasOverlay('a.json')).toBe(false)
    expect(await overlay.readFile('a.json')).toBe('v2')
  })

  it('restores the previous overlay when base.writeFile fails', async () => {
    const base = createMemoryHost({ 'a.json': 'v1' })
    const failingBase: Host = {
      ...base,
      writeFile: async () => {
        throw new Error('EACCES')
      },
    }
    const overlay = createOverlayHost(failingBase)
    overlay.setOverlay('a.json', 'v2')

    await expect(overlay.writeFile('a.json', 'v2')).rejects.toThrow('EACCES')
    expect(overlay.hasOverlay('a.json')).toBe(true)
    expect(await overlay.readFile('a.json')).toBe('v2')
  })
})
