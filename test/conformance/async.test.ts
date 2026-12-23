import type { Fixture, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './adapters/types'
import { describe, expect, it } from 'vitest'
import { i18nextAdapter } from './adapters/i18next'
import { typesafeI18nAdapter } from './adapters/typesafe-i18n'
import { expectConformance } from './support/expectations'
import { fixtureProject, resolveFixture } from './support/project'
import { createRuntime } from './support/runtime'

function deferred(): { readonly promise: Promise<void>, readonly resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function nextTask(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe('async fixture resources', () => {
  it('resolves message, namespace, keyset and route loaders', async () => {
    const gates = {
      messages: deferred(),
      namespaces: deferred(),
      keysets: deferred(),
      routes: deferred(),
    }
    const fixture: Fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      messages: async () => {
        await gates.messages.promise
        return {
          en: { greet: 'Hello' },
        }
      },
      namespaces: async () => {
        await gates.namespaces.promise
        return {
          en: {
            common: { greet: 'Common' },
          },
        }
      },
      keysets: async () => {
        await gates.keysets.promise
        return {
          en: {
            app: { title: 'Title' },
          },
        }
      },
      routes: async () => {
        await gates.routes.promise
        return {
          en: {
            about: { title: 'About' },
          },
        }
      },
    }
    let resolved = false
    const pending = resolveFixture(fixture).then((value) => {
      resolved = true
      return value
    })
    await nextTask()
    expect(resolved).toBe(false)

    gates.messages.resolve()
    gates.namespaces.resolve()
    gates.keysets.resolve()
    gates.routes.resolve()
    const value = await pending
    expect(resolved).toBe(true)
    expect(value.messages).toEqual({
      en: { greet: 'Hello' },
    })
    expect(value.namespaces).toEqual({
      en: {
        common: { greet: 'Common' },
      },
    })
    expect(value.keysets).toEqual({
      en: {
        app: { title: 'Title' },
      },
    })
    expect(value.routes).toEqual({
      en: {
        about: { title: 'About' },
      },
    })
  })

  it('waits for async fixture loaders before building the x18n project', async () => {
    const gate = deferred()
    let resolved = false
    const pending = fixtureProject(i18nextAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: async () => {
        await gate.promise
        return {
          en: { greet: 'Hello' },
        }
      },
    }).then((project) => {
      resolved = true
      return project
    })
    await nextTask()
    expect(resolved).toBe(false)

    gate.resolve()
    const project = await pending
    expect(resolved).toBe(true)
    expect(project.message('greet', 'en')?.value).toBe('Hello')
  })
})

describe('typesafe-i18n async loading', () => {
  it('waits for async message loading before rendering', async () => {
    const gate = deferred()
    let resolved = false
    const pending = createRuntime(typesafeI18nAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: async () => {
        await gate.promise
        return {
          en: { greet: 'Hello' },
        }
      },
    }).then((runtime) => {
      resolved = true
      return runtime
    })
    await nextTask()
    expect(resolved).toBe(false)

    gate.resolve()
    const runtime = await pending
    expect(resolved).toBe(true)
    expect(await runtime.render({ key: 'greet', locale: 'en' })).toEqual({
      text: 'Hello',
      missing: false,
    })
  })
})

describe('async runtime support', () => {
  it('waits for fixture loaders, async creation and runtime readiness before comparing', async () => {
    const ready = deferred()
    let created = false
    let loaded = false
    let received: ResolvedFixture | undefined
    const adapter: RuntimeAdapter = {
      id: 'async-demo',
      family: 'braces',
      packageName: 'async-demo',
      preset: 'general',
      version: '1.0.0',
      placeholderSyntaxIds: [],
      supportsLocaleFallback: false,
      supportsSyntaxValidation: false,
      supportsPluralCategories: false,
      parseMessage: () => ({}),
      async create(fixture): Promise<RuntimeInstance> {
        created = true
        received = fixture
        return {
          ready: ready.promise.then(() => {
            loaded = true
          }),
          has: async (key, locale) => {
            await ready.promise
            return loaded && locale === 'en' && Object.hasOwn(fixture.messages.en ?? {}, key)
          },
          render: async (query): Promise<RenderResult> => {
            await ready.promise
            const value = fixture.messages[query.locale]?.[query.key]
            return typeof value === 'string'
              ? { text: value, missing: false }
              : { text: '', missing: true }
          },
        }
      },
    }
    let resolved = false
    const pending = createRuntime(adapter, {
      sourceLocale: 'en',
      locales: ['en'],
      messages: async () => ({
        en: { greet: 'Hello' },
      }),
    }).then((runtime) => {
      resolved = true
      return runtime
    })
    await nextTask()
    expect(created).toBe(true)
    expect(received?.messages).toEqual({
      en: { greet: 'Hello' },
    })
    expect(resolved).toBe(false)
    expect(loaded).toBe(false)

    ready.resolve()
    const runtime = await pending
    expect(resolved).toBe(true)
    expect(loaded).toBe(true)
    expect(await runtime.has('greet', 'en')).toBe(true)
    const observation = await runtime.render({ key: 'greet', locale: 'en' })
    expect(observation).toEqual({ text: 'Hello', missing: false })
    expectConformance({
      capability: 'async',
      runtime: adapter.id,
      version: adapter.version,
      expected: 'Hello',
      x18n: 'Hello',
      runtimeValue: observation.missing
        ? undefined
        : observation.text,
    })
  })
})
