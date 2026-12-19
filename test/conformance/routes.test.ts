import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { nuxtI18nMicroAdapter } from './adapters/nuxt-i18n-micro'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function messageText(project: Project, key: string, locale: string): string | undefined {
  const value = project.message(key, locale)?.value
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
    const runtime = await nuxtI18nMicroAdapter.create(fixture)
    const usages = new Map(project.usages().map(match => [
      `${match.usage.path}:${match.usage.raw}`,
      match.usage.key,
    ]))
    expect(usages.get('pages/about.vue:title')).toBe('pages.about.title')
    expect(usages.get('pages/about.vue:link.back')).toBe('link.back')
    expect(usages.get('components/SiteHeader.vue:title')).toBe('title')

    const aboutTitle = runtime.render({ key: 'title', locale: 'en', route: 'about' })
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

    const aboutBack = runtime.render({ key: 'link.back', locale: 'en', route: 'about' })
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

    const rootTitle = runtime.render({ key: 'title', locale: 'en' })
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
})
