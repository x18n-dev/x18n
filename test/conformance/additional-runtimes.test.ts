import type { Project } from '@x18n/core'
import { ɵcomputeMsgId as computeMsgId, ɵparseMetadata as parseMetadata } from '@angular/localize'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import { LocalizationProvider, Localized, ReactLocalization, useLocalization } from '@fluent/react'
import { createI18nClient } from 'next-international/client'
import { createI18nMiddleware } from 'next-international/middleware'
import { NextRequest } from 'next/server'
import { createElement, Fragment } from 'react'
import { renderToReadableStream, renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { angularLocalizeAdapter } from './adapters/angular-localize'
import { fluentReactAdapter } from './adapters/fluent-react'
import { laravelVueI18nAdapter } from './adapters/laravel-vue-i18n'
import { nextInternationalAdapter } from './adapters/next-international'
import { typesafeI18nAdapter } from './adapters/typesafe-i18n'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'
import { createRuntime } from './support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function messageText(project: Project, key: string, locale: string): string | undefined {
  const value = project.message(key, locale)?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('additional runtimes', () => {
  it('matches next-international scope prefixes and root keys', async () => {
    const messages = {
      auth: {
        login: 'Login',
        title: 'Title',
      },
      title: 'Root',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      files: {
        'locales/en.json': json(messages),
      },
    }
    const project = await fixtureProject(nextInternationalAdapter, fixture)
    const runtime = await createRuntime(nextInternationalAdapter, fixture)
    expect(messageText(project, 'auth.login', 'en')).toBe('Login')
    expect(await runtime.render({ key: 'login', locale: 'en', scope: 'auth' })).toEqual({
      text: 'Login',
      missing: false,
    })
    expect(await runtime.render({ key: 'title', locale: 'en', scope: 'auth' })).toEqual({
      text: 'Title',
      missing: false,
    })
    expect(project.message('auth.root', 'en')).toBeUndefined()
    expect((await runtime.render({ key: 'root', locale: 'en', scope: 'auth' })).missing).toBe(true)
    expect(messageText(project, 'title', 'en')).toBe('Root')
    expect(await runtime.render({ key: 'title', locale: 'en' })).toEqual({
      text: 'Root',
      missing: false,
    })
  })

  it('records next-international plural divergences', async () => {
    const pluralFixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: {
          'items#zero': 'Zero',
          'items#one': 'One',
          'items#other': 'Other',
        },
      },
    }
    const pluralRuntime = await createRuntime(nextInternationalAdapter, pluralFixture)
    expect(await pluralRuntime.render({
      key: 'items',
      locale: 'en',
      params: { count: 0 },
    })).toEqual({
      text: 'Zero',
      missing: false,
    })
    expect(await pluralRuntime.render({
      key: 'items',
      locale: 'en',
      params: { count: 2 },
    })).toEqual({
      text: 'Other',
      missing: false,
    })
    const pluralProject = await fixtureProject(nextInternationalAdapter, pluralFixture)
    const x18nCategories = [
      ...pluralProject.localeInfo('en').pluralCategories,
    ].sort()
    const observed = new Set<string>()
    for (const [count, text] of [
      [0, 'Zero'],
      [1, 'One'],
      [2, 'Other'],
    ] as const) {
      const result = await pluralRuntime.render({
        key: 'items',
        locale: 'en',
        params: { count },
      })
      expect(result).toEqual({ text, missing: false })
      observed.add(text.toLowerCase())
    }
    expectConformance({
      capability: 'plural',
      runtime: nextInternationalAdapter.id,
      version: nextInternationalAdapter.version,
      caseId: 'plural-next-international-zero',
      expected: ['one', 'other'],
      x18n: x18nCategories,
      runtimeValue: [...observed].sort(),
    })

    const bugFixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: {
          'auth.items#one': 'Scoped one',
          'items#other': 'Unscoped other',
        },
      },
      files: {
        'locales/en.json': json({
          'auth.items#one': 'Scoped one',
          'items#other': 'Unscoped other',
        }),
      },
    }
    const bugProject = await fixtureProject(nextInternationalAdapter, bugFixture)
    const bugRuntime = await createRuntime(nextInternationalAdapter, bugFixture)
    const runtimeText = await bugRuntime.render({
      key: 'items',
      locale: 'en',
      scope: 'auth',
      params: { count: 2 },
    })
    expect(runtimeText).toEqual({
      text: 'Unscoped other',
      missing: false,
    })
    expectConformance({
      capability: 'plural',
      runtime: nextInternationalAdapter.id,
      version: nextInternationalAdapter.version,
      caseId: 'plural-next-international-scoped-other-fallback',
      detail: 'auth.items#other@en',
      expected: undefined,
      x18n: messageText(bugProject, 'auth.items#other', 'en'),
      runtimeValue: runtimeText.text,
    })
  })

  it('matches next-international React provider and request locale', async () => {
    const messages = {
      en: { hello: 'Hello' },
      fr: { hello: 'Bonjour' },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/fr.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(nextInternationalAdapter, fixture)
    const i18n = createI18nClient({
      en: async () => ({ default: messages.en }),
      fr: async () => ({ default: messages.fr }),
    })
    function Hello() {
      const t = i18n.useI18n()
      return createElement(Fragment, null, t('hello'))
    }
    async function renderProvider(locale: string): Promise<string> {
      const stream = await renderToReadableStream(createElement(i18n.I18nProviderClient, {
        locale,
        children: createElement(Hello),
      }))
      const reader = stream.getReader()
      const decoder = new TextDecoder()
      let html = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done)
          break
        html += decoder.decode(value, { stream: true })
      }
      return (html + decoder.decode()).replace(/<!--[\s\S]*?-->/g, '')
    }
    const en = await renderProvider('en')
    expectConformance({
      capability: 'lookup',
      runtime: nextInternationalAdapter.id,
      version: nextInternationalAdapter.version,
      caseId: 'lookup-next-international-provider-en',
      detail: 'I18nProviderClient renders the en locale',
      expected: 'Hello',
      x18n: project.lookup('hello', 'en')?.value,
      runtimeValue: en,
    })
    const fr = await renderProvider('fr')
    expectConformance({
      capability: 'lookup',
      runtime: nextInternationalAdapter.id,
      version: nextInternationalAdapter.version,
      caseId: 'lookup-next-international-provider-fr',
      detail: 'I18nProviderClient renders the fr locale',
      expected: 'Bonjour',
      x18n: project.lookup('hello', 'fr')?.value,
      runtimeValue: fr,
    })

    const middleware = createI18nMiddleware({
      locales: ['en', 'fr'],
      defaultLocale: 'en',
    })
    const acceptLanguage = middleware(new NextRequest('http://localhost/hello', {
      headers: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
    }))
    expect(acceptLanguage.status).toBe(307)
    expect(acceptLanguage.headers.get('X-Next-Locale')).toBe('fr')
    expect(acceptLanguage.headers.get('location')).toBe('http://localhost/fr/hello')

    const cookie = middleware(new NextRequest('http://localhost/hello', {
      headers: { 'Accept-Language': 'fr-FR', 'cookie': 'Next-Locale=en' },
    }))
    expect(cookie.status).toBe(307)
    expect(cookie.headers.get('X-Next-Locale')).toBe('en')
    expect(cookie.headers.get('location')).toBe('http://localhost/en/hello')

    const pathLocale = middleware(new NextRequest('http://localhost/fr/hello'))
    expect(pathLocale.status).toBe(200)
    expect(pathLocale.headers.get('X-Next-Locale')).toBe('fr')
  })

  it('matches typesafe-i18n namespaces and typed interpolation', async () => {
    const messages = {
      dashboard: {
        title: 'Dashboard',
      },
      hello: 'Hello {name}',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      files: {
        'locales/en.json': json(messages),
      },
    }
    const project = await fixtureProject(typesafeI18nAdapter, fixture)
    const runtime = await createRuntime(typesafeI18nAdapter, fixture)
    expect(messageText(project, 'dashboard.title', 'en')).toBe('Dashboard')
    expect(await runtime.render({ key: 'dashboard.title', locale: 'en' })).toEqual({
      text: 'Dashboard',
      missing: false,
    })
    expect(await runtime.render({
      key: 'hello',
      locale: 'en',
      params: { name: 'Ada' },
    })).toEqual({
      text: 'Hello Ada',
      missing: false,
    })
  })

  it('selects typesafe-i18n plural forms', async () => {
    const messages = {
      en: {
        apples: '{count:number} {{apple|apples}}',
        categories: '{count:number} {{zero|one|two|few|many|other}}',
      },
      ru: {
        categories: '{count:number} {{zero|one|two|few|many|other}}',
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'ru'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/ru.json': json(messages.ru),
      },
    }
    const project = await fixtureProject(typesafeI18nAdapter, fixture)
    const runtime = await createRuntime(typesafeI18nAdapter, fixture)
    const singular = await runtime.render({
      key: 'apples',
      locale: 'en',
      params: { count: 1 },
    })
    const plural = await runtime.render({
      key: 'apples',
      locale: 'en',
      params: { count: 2 },
    })
    expectConformance({
      capability: 'plural',
      runtime: typesafeI18nAdapter.id,
      version: typesafeI18nAdapter.version,
      caseId: 'plural-typesafe-i18n-two-forms',
      detail: 'typesafe-i18n selects one and other plural forms',
      expected: ['1 apple', '2 apples'],
      x18n: project.lookup('apples', 'en')?.value,
      runtimeValue: [singular.text, plural.text],
    })

    const observed = []
    for (const count of [1, 2, 5, 1.5]) {
      const result = await runtime.render({
        key: 'categories',
        locale: 'ru',
        params: { count },
      })
      observed.push(result.text)
    }
    expectConformance({
      capability: 'plural',
      runtime: typesafeI18nAdapter.id,
      version: typesafeI18nAdapter.version,
      caseId: 'plural-typesafe-i18n-cldr-forms',
      detail: 'typesafe-i18n selects CLDR forms for ru counts',
      expected: [
        '1 one',
        '2 few',
        '5 many',
        '1.5 other',
      ],
      x18n: project.lookup('categories', 'ru')?.value,
      runtimeValue: observed,
    })
  })

  it('matches typesafe-i18n generated locale layout', async () => {
    const messages = {
      en: {
        nav: { home: 'Home' },
        dashboard: { title: 'Dashboard' },
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages,
      config: {
        resources: [
          { pattern: 'src/i18n/{locale}/index.{ext}' },
          { pattern: 'src/i18n/{locale}/{namespace}/index.{ext}' },
        ],
      },
      files: {
        'src/i18n/en/index.ts': 'const en = { nav: { home: \'Home\' } }\nexport default en\n',
        'src/i18n/en/dashboard/index.ts': 'const en_dashboard = { title: \'Dashboard\' }\nexport default en_dashboard\n',
      },
    }
    const project = await fixtureProject(typesafeI18nAdapter, fixture)
    const runtime = await createRuntime(typesafeI18nAdapter, fixture)
    expect(messageText(project, 'nav.home', 'en')).toBe('Home')
    expect(await runtime.render({ key: 'nav.home', locale: 'en' })).toEqual({
      text: 'Home',
      missing: false,
    })
    expect(messageText(project, 'dashboard.title', 'en')).toBe('Dashboard')
    expect(await runtime.render({ key: 'dashboard.title', locale: 'en' })).toEqual({
      text: 'Dashboard',
      missing: false,
    })
  })

  it('reads laravel slash paths and fallback maps', async () => {
    const messages = {
      en: {
        auth: { failed: 'Failed' },
        fallback: { only: 'Fallback only' },
      },
      fr: {
        auth: { failed: 'Échec' },
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: 'en' as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/fr.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(laravelVueI18nAdapter, fixture)
    const runtime = await createRuntime(laravelVueI18nAdapter, fixture)
    expect(messageText(project, 'auth.failed', 'en')).toBe('Failed')
    expect(await runtime.render({ key: 'auth/failed', locale: 'en' })).toEqual({
      text: 'Failed',
      missing: false,
    })
    const missingInFrench = new Map(project.analyze().coverage.map(item => [item.locale, item]))
    const runtimeMissing = (await runtime.render({ key: 'fallback.only', locale: 'fr' })).missing
    expectConformance({
      capability: 'lookup',
      runtime: laravelVueI18nAdapter.id,
      version: laravelVueI18nAdapter.version,
      detail: 'fallback.only@fr',
      expected: false,
      x18n: missingInFrench.get('fr')?.missing.includes('fallback.only') ?? true,
      runtimeValue: runtimeMissing,
    })
  })

  it('matches angular localize message keys through the runtime', async () => {
    const messages = {
      title: 'Title',
      nested: { label: 'Nested' },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      files: {
        'locales/en.json': json(messages),
      },
    }
    const project = await fixtureProject(angularLocalizeAdapter, fixture)
    const runtime = await createRuntime(angularLocalizeAdapter, fixture)
    expect(messageText(project, 'nested.label', 'en')).toBe('Nested')
    expect(await runtime.render({ key: 'nested.label', locale: 'en' })).toEqual({
      text: 'Nested',
      missing: false,
    })
    expect(project.message('missing', 'en')).toBeUndefined()
    expect((await runtime.render({ key: 'missing', locale: 'en' })).missing).toBe(true)
  })

  it('matches angular localize custom and metadata message ids', async () => {
    const greetingId = computeMsgId('Hello world', 'greeting')
    const messages = {
      en: {
        'custom.id': 'Hello',
        [greetingId]: 'Hello world',
      },
      fr: {
        'custom.id': 'Bonjour',
        [greetingId]: 'Bonjour le monde',
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/fr.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(angularLocalizeAdapter, fixture)
    const runtime = await createRuntime(angularLocalizeAdapter, fixture)
    const custom = await runtime.render({
      key: 'custom.id',
      locale: 'fr',
      template: ':greeting|Shown on the home page@@custom.id:Hello',
    })
    expectConformance({
      capability: 'lookup',
      runtime: angularLocalizeAdapter.id,
      version: angularLocalizeAdapter.version,
      caseId: 'lookup-angular-localize-custom-message-id',
      detail: 'custom id with metadata resolves the translation',
      expected: 'Bonjour',
      x18n: project.lookup('custom.id', 'fr')?.value,
      runtimeValue: custom.missing ? undefined : custom.text,
    })

    const meta = await runtime.render({
      key: greetingId,
      locale: 'fr',
      template: ':greeting|Shown on the home page:Hello world',
    })
    expectConformance({
      capability: 'lookup',
      runtime: angularLocalizeAdapter.id,
      version: angularLocalizeAdapter.version,
      caseId: 'lookup-angular-localize-metadata-message-id',
      detail: 'meaning and description metadata resolve the computed message id',
      expected: 'Bonjour le monde',
      x18n: project.lookup(greetingId, 'fr')?.value,
      runtimeValue: meta.missing ? undefined : meta.text,
    })
  })

  it('records angular localize legacy message id fallback', async () => {
    const greetingId = computeMsgId('Hello world', 'greeting')
    const messages = {
      en: {
        'custom.id': 'Hello',
        [greetingId]: 'Hello world',
      },
      fr: {
        'legacy.greeting': 'Bonjour hérité',
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/fr.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(angularLocalizeAdapter, fixture)
    const runtime = await createRuntime(angularLocalizeAdapter, fixture)
    const legacyTemplate = ':greeting|Shown on the home page@@custom.id\u241Flegacy.greeting:Hello world'
    const legacyMeta = parseMetadata(legacyTemplate, legacyTemplate)
    expect(legacyMeta.legacyIds).toEqual(['legacy.greeting'])
    expect(computeMsgId(legacyMeta.text, legacyMeta.meaning ?? '')).toBe(greetingId)
    const legacy = await runtime.render({
      key: 'custom.id',
      locale: 'fr',
      template: legacyTemplate,
    })
    expectConformance({
      capability: 'lookup',
      runtime: angularLocalizeAdapter.id,
      version: angularLocalizeAdapter.version,
      caseId: 'lookup-angular-localize-legacy-message-id',
      detail: 'legacy id resolves when the primary message id is absent',
      expected: 'Bonjour hérité',
      x18n: project.lookup('custom.id', 'fr')?.value,
      runtimeValue: legacy.missing ? undefined : legacy.text,
    })
  })

  it('matches fluent-react runtime, provider and Localized rendering', async () => {
    const messages = {
      en: {
        hello: 'Hello',
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages,
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files: {
        'locales/en.ftl': 'hello = Hello\n    .title = Greeting\n',
      },
    }
    const project = await fixtureProject(fluentReactAdapter, fixture)
    const runtime = await createRuntime(fluentReactAdapter, fixture)
    const observed = await runtime.render({ key: 'hello', locale: 'en' })
    expectConformance({
      capability: 'lookup',
      runtime: fluentReactAdapter.id,
      version: fluentReactAdapter.version,
      caseId: 'lookup-fluent-react-real-runtime',
      detail: 'root message through ReactLocalization',
      expected: 'Hello',
      x18n: project.lookup('hello', 'en')?.value,
      runtimeValue: observed.missing ? undefined : observed.text,
    })

    const bundle = new FluentBundle('en')
    bundle.addResource(new FluentResource('hello = Hello\n    .title = Greeting\n'))
    const l10n = new ReactLocalization([bundle], null, () => {})
    function Hello() {
      const { l10n } = useLocalization()
      return createElement(Fragment, null, l10n.getString('hello'))
    }
    const provider = renderToStaticMarkup(createElement(LocalizationProvider, {
      l10n,
      children: createElement(Hello),
    }))
    expectConformance({
      capability: 'lookup',
      runtime: fluentReactAdapter.id,
      version: fluentReactAdapter.version,
      caseId: 'lookup-fluent-react-provider',
      detail: 'LocalizationProvider exposes ReactLocalization through useLocalization',
      expected: 'Hello',
      x18n: project.lookup('hello', 'en')?.value,
      runtimeValue: provider,
    })

    const localized = renderToStaticMarkup(createElement(LocalizationProvider, {
      l10n,
      children: createElement(Localized, {
        id: 'hello',
        attrs: { title: true },
        children: createElement('span', { title: 'Fallback' }, 'Fallback'),
      }),
    }))
    expect(localized).toBe('<span title="Greeting">Hello</span>')
  })
})
