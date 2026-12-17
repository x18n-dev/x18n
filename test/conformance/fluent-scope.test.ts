import type { Project } from '@x18n/core'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import { describe, expect, it } from 'vitest'
import { fluentAdapter } from './adapters/fluent'
import { divergenceFor } from './support/divergences'
import { fixtureProject } from './support/project'

const rootEn = 'shared = Shared EN\nboth = Root both EN\n'
const rootDe = 'shared = Shared DE\nboth = Root both DE\n'
const blockEn = 'local = Local EN\nboth = Block both EN\n'

function fluentReader(locale: string, roots: readonly string[], blocks: readonly string[] = []): (key: string) => string | undefined {
  const bundle = new FluentBundle(locale)
  for (const root of roots)
    bundle.addResource(new FluentResource(root))
  for (const block of blocks)
    bundle.addResource(new FluentResource(block), { allowOverrides: true })
  return (key) => {
    const message = bundle.getMessage(key)
    if (!message?.value)
      return undefined
    return bundle.formatPattern(message.value)
  }
}

function x18nValue(project: Project, path: string, key: string, locale: string): string | undefined {
  const usage = project.usages().find(match => match.usage.path === path && match.usage.raw === key)?.usage
  if (!usage)
    throw new Error(`No usage of "${key}" in ${path}`)
  const usageKey = usage.key
  if (usageKey === undefined)
    throw new Error(`Usage of "${key}" in ${path} has no resolved key`)
  const message = usage.layer === 'file'
    ? project.lookup(usageKey, locale, usage.file)
    : project.message(usageKey, locale)
  const value = message?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

function expectFluent(caseId: string, x18nValueSent: unknown, runtimeValue: unknown): void {
  const divergence = divergenceFor('scope', 'fluent-vue', caseId)
  const describeFailure = (message: string): string => [
    message,
    `  runtime: @fluent/bundle`,
    `  case: ${caseId}`,
  ].join('\n')
  if (divergence) {
    expect(x18nValueSent, describeFailure(`known divergence no longer differs (${divergence.reason}); remove it from knownDivergences`)).not.toEqual(runtimeValue)
    return
  }
  expect(x18nValueSent, describeFailure('x18n and the runtime disagree')).toEqual(runtimeValue)
}

describe('fluent-vue component scopes', () => {
  it('reads a component block as a file layer and falls back to root bundles', async () => {
    const files = {
      'locales/en.ftl': rootEn,
      'locales/de.ftl': rootDe,
      'src/App.vue': `<template><p>{{ $t('shared') }}</p><p>{{ $t('local') }}</p><p>{{ $t('both') }}</p></template>\n<fluent locale="en">\n${blockEn}</fluent>\n`,
    }
    const project = await fixtureProject(fluentAdapter, {
      sourceLocale: 'en',
      locales: ['en', 'de'],
      fallbackLocale: false,
      messages: { en: {}, de: {} },
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files,
    })
    const usages = new Map(project.usages().map(match => [match.usage.raw, match.usage]))
    expect(usages.get('local')?.layer).toBe('file')

    const en = fluentReader('en', [rootEn], [blockEn])
    for (const key of ['shared', 'local', 'both']) {
      expectFluent(`fluent-${key}`, x18nValue(project, 'src/App.vue', key, 'en'), en(key))
    }

    const de = fluentReader('de', [rootDe])
    for (const key of ['shared', 'local', 'both']) {
      expectFluent(`fluent-${key}`, x18nValue(project, 'src/App.vue', key, 'de'), de(key))
    }
  })

  it('records that x18n does not depend on root bundle locales', async () => {
    const files = {
      'locales/en.ftl': rootEn,
      'src/French.vue': `<template><p>{{ $t('onlyFr') }}</p></template>\n<fluent locale="fr">\nonlyFr = Seulement FR\n</fluent>\n`,
    }
    const project = await fixtureProject(fluentAdapter, {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false,
      messages: { en: {}, fr: {} },
      config: {
        resources: [
          { pattern: 'locales/{locale}.ftl' },
        ],
      },
      files,
    })
    const runtime = fluentReader('fr', [rootEn], [])
    expectFluent('scope-fluent-vue-root-bundle-locale', x18nValue(project, 'src/French.vue', 'onlyFr', 'fr'), runtime('onlyFr'))
  })
})
