import { describe, expect, it } from 'vitest'
import { gravityUiAdapter } from './adapters/gravity-ui'
import { i18nextAdapter } from './adapters/i18next'
import { nextIntlAdapter } from './adapters/next-intl'
import { nuxtI18nMicroAdapter } from './adapters/nuxt-i18n-micro'
import { fixtureProject } from './support/project'
import { createRuntime } from './support/runtime'

describe('fixture inputs', () => {
  it('applies fixture files and config to the x18n project', async () => {
    const project = await fixtureProject(i18nextAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: { en: {} },
      files: {
        'locales/en.json': '{"a.b":"Flat value"}\n',
      },
      config: {
        keySeparator: false,
      },
    })
    expect(project.message('a.b', 'en')?.value).toBe('Flat value')
  })

  it('resolves i18next namespaces, fallbackNS and keyPrefix', async () => {
    const runtime = await createRuntime(i18nextAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: { en: {} },
      namespaces: {
        en: {
          translation: { own: 'Own' },
          common: {
            greet: 'Hello',
            nested: { greet: 'Prefixed' },
          },
        },
      },
      config: {
        namespace: {
          default: 'translation',
          fallback: ['common'],
        },
      },
    })
    expect(await runtime.has('greet', 'en', { namespace: 'common' })).toBe(true)
    expect(await runtime.has('greet', 'en', { namespace: 'common', keyPrefix: 'nested' })).toBe(true)
    expect(await runtime.has('own', 'en')).toBe(true)
    expect(await runtime.render({ key: 'greet', locale: 'en', namespace: 'common' })).toEqual({
      text: 'Hello',
      missing: false,
    })
    expect(await runtime.render({ key: 'greet', locale: 'en' })).toEqual({
      text: 'Hello',
      missing: false,
    })
    expect(await runtime.render({
      key: 'greet',
      locale: 'en',
      namespace: 'common',
      keyPrefix: 'nested',
    })).toEqual({
      text: 'Prefixed',
      missing: false,
    })
  })

  it('keeps next-intl lookups inside the selected namespace', async () => {
    const runtime = await createRuntime(nextIntlAdapter, {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false,
      messages: {
        en: {
          common: { greet: 'Hello' },
          root: 'Root',
        },
      },
    })
    expect(await runtime.has('greet', 'en', { namespace: 'common' })).toBe(true)
    expect(await runtime.has('root', 'en', { namespace: 'common' })).toBe(false)
    expect(await runtime.render({ key: 'greet', locale: 'en', namespace: 'common' })).toEqual({
      text: 'Hello',
      missing: false,
    })
    expect((await runtime.render({ key: 'root', locale: 'en', namespace: 'common' })).missing).toBe(true)
  })

  it('resolves gravity-ui keysets and their fallback language', async () => {
    const runtime = await createRuntime(gravityUiAdapter, {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: 'en',
      messages: { en: {}, fr: {} },
      keysets: {
        en: {
          app: {
            title: 'Title',
            nested: { label: 'Nested' },
          },
          other: { title: 'Other' },
        },
        fr: {
          app: {},
        },
      },
    })
    expect(await runtime.has('title', 'en', { keyset: 'app' })).toBe(true)
    expect(await runtime.has('title', 'en', { keyset: 'other' })).toBe(true)
    expect(await runtime.render({
      key: 'nested.label',
      locale: 'en',
      keyset: 'app',
    })).toEqual({
      text: 'Nested',
      missing: false,
    })
    expect(await runtime.render({
      key: 'title',
      locale: 'fr',
      keyset: 'app',
    })).toEqual({
      text: 'Title',
      missing: false,
    })
  })

  it('resolves nuxt-i18n-micro route chunks before root chunks and falls back by locale', async () => {
    const runtime = await createRuntime(nuxtI18nMicroAdapter, {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: 'en',
      messages: {
        en: {
          rootOnly: 'Root EN',
          shared: 'Root EN',
        },
        fr: {
          shared: 'Root FR',
        },
      },
      routes: {
        en: {
          about: {
            routeOnly: 'Route EN',
            shared: 'Route EN',
          },
        },
      },
    })
    expect(await runtime.render({
      key: 'routeOnly',
      locale: 'en',
      route: 'about',
    })).toEqual({
      text: 'Route EN',
      missing: false,
    })
    expect(await runtime.render({
      key: 'routeOnly',
      locale: 'fr',
      route: 'about',
    })).toEqual({
      text: 'Route EN',
      missing: false,
    })
    expect(await runtime.render({
      key: 'rootOnly',
      locale: 'fr',
      route: 'about',
    })).toEqual({
      text: 'Root EN',
      missing: false,
    })
    expect(await runtime.render({
      key: 'shared',
      locale: 'fr',
      route: 'about',
    })).toEqual({
      text: 'Root FR',
      missing: false,
    })
    expect(await runtime.has('routeOnly', 'fr', { route: 'about' })).toBe(false)
    expect(await runtime.has('shared', 'fr', { route: 'about' })).toBe(true)
  })
})
