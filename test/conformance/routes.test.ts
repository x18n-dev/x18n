import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { nuxtI18nMicroAdapter } from './adapters/nuxt-i18n-micro'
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

function textOfLookup(value: unknown): string | undefined {
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('nuxt-i18n-micro route chunks', () => {
  it('reads page messages before root messages and keeps root fallback', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: {
          'title': 'Site',
          'link.back': 'Back',
        },
      },
      routes: {
        en: {
          about: {
            title: 'Page A',
          },
        },
      },
      config: {
        resources: [
          { pattern: 'locales/{locale}.json' },
          { pattern: 'locales/{namespaces}/{locale}.json' },
        ],
      },
      files: {
        'locales/en.json': json({
          'title': 'Site',
          'link.back': 'Back',
        }),
        'locales/pages/about/en.json': json({
          title: 'Page A',
        }),
        'pages/about.vue': `<template><a>{{ $t('link.back') }}</a><h2>{{ $t('title') }}</h2></template>`,
        'components/SiteHeader.vue': `<template><h1>{{ $t('title') }}</h1></template>`,
      },
    }
    const project = await fixtureProject(nuxtI18nMicroAdapter, fixture)
    const runtime = await createRuntime(nuxtI18nMicroAdapter, fixture)
    const usages = new Map(project.usages().map(match => [
      `${match.usage.path}:${match.usage.raw}`,
      match.usage.key,
    ]))
    expect(usages.get('pages/about.vue:title')).toBe('pages.about.title')
    expect(usages.get('pages/about.vue:link.back')).toBe('link.back')
    expect(usages.get('components/SiteHeader.vue:title')).toBe('title')

    const aboutTitle = await runtime.render({ key: 'title', locale: 'en', route: 'about' })
    expect(aboutTitle).toEqual({ text: 'Page A', missing: false })
    expectConformance({
      capability: 'routes',
      runtime: nuxtI18nMicroAdapter.id,
      version: nuxtI18nMicroAdapter.version,
      detail: 'pages/about.vue:title@about',
      expected: 'Page A',
      x18n: messageText(project, usages.get('pages/about.vue:title')!, 'en'),
      runtimeValue: aboutTitle.text,
    })

    const aboutBack = await runtime.render({ key: 'link.back', locale: 'en', route: 'about' })
    expect(aboutBack).toEqual({ text: 'Back', missing: false })
    expectConformance({
      capability: 'routes',
      runtime: nuxtI18nMicroAdapter.id,
      version: nuxtI18nMicroAdapter.version,
      detail: 'pages/about.vue:link.back@about',
      expected: 'Back',
      x18n: messageText(project, usages.get('pages/about.vue:link.back')!, 'en'),
      runtimeValue: aboutBack.text,
    })

    const rootTitle = await runtime.render({ key: 'title', locale: 'en' })
    expect(rootTitle).toEqual({ text: 'Site', missing: false })
    expectConformance({
      capability: 'routes',
      runtime: nuxtI18nMicroAdapter.id,
      version: nuxtI18nMicroAdapter.version,
      detail: 'components/SiteHeader.vue:title@root',
      expected: 'Site',
      x18n: messageText(project, usages.get('components/SiteHeader.vue:title')!, 'en'),
      runtimeValue: rootTitle.text,
    })
  })

  it('walks active route, active root, fallback route and fallback root chunks in order', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'de'],
      fallbackLocale: 'en' as const,
      messages: {
        en: {
          rootFallback: 'Root fallback EN',
        },
        de: {
          rootOnly: 'Root DE',
        },
      },
      routes: {
        en: {
          about: {
            pageOnly: 'Page EN',
            shared: 'Shared EN',
          },
        },
        de: {
          about: {
            shared: 'Shared DE',
          },
        },
      },
      config: {
        resources: [
          { pattern: 'locales/{locale}.json' },
          { pattern: 'locales/{namespaces}/{locale}.json' },
        ],
      },
      files: {
        'locales/en.json': json({
          rootFallback: 'Root fallback EN',
        }),
        'locales/de.json': json({
          rootOnly: 'Root DE',
        }),
        'locales/pages/about/en.json': json({
          pageOnly: 'Page EN',
          shared: 'Shared EN',
        }),
        'locales/pages/about/de.json': json({
          shared: 'Shared DE',
        }),
        'pages/about.vue': `<template><p>{{ $t('pageOnly') }}</p><p>{{ $t('shared') }}</p><p>{{ $t('rootOnly') }}</p><p>{{ $t('rootFallback') }}</p></template>`,
      },
    }
    const project = await fixtureProject(nuxtI18nMicroAdapter, fixture)
    const runtime = await createRuntime(nuxtI18nMicroAdapter, fixture)
    const usages = new Map(project.usages().map(match => [
      `${match.usage.path}:${match.usage.raw}`,
      match.usage.key,
    ]))

    const observed = {
      pageOnly: await runtime.render({ key: 'pageOnly', locale: 'de', route: 'about' }),
      shared: await runtime.render({ key: 'shared', locale: 'de', route: 'about' }),
      rootOnly: await runtime.render({ key: 'rootOnly', locale: 'de', route: 'about' }),
      rootFallback: await runtime.render({ key: 'rootFallback', locale: 'de', route: 'about' }),
    } as const
    const expected = {
      pageOnly: 'Page EN',
      shared: 'Shared DE',
      rootOnly: 'Root DE',
      rootFallback: 'Root fallback EN',
    } as const
    for (const key of [
      'pageOnly',
      'shared',
      'rootOnly',
      'rootFallback',
    ] as const) {
      expectConformance({
        capability: 'routes',
        runtime: nuxtI18nMicroAdapter.id,
        version: nuxtI18nMicroAdapter.version,
        detail: `pages/about.vue:${key}@de/about`,
        expected: expected[key],
        x18n: textOfLookup(project.lookup(usages.get(`pages/about.vue:${key}`)!, 'de')?.value),
        runtimeValue: observed[key].text,
      })
    }
  })
})
