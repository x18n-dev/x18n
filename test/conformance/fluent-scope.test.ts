import type { Project } from '@x18n/core'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import { createFluentVue } from 'fluent-vue'
import { describe, expect, it } from 'vitest'
import { fluentVueAdapter } from './adapters/fluent-vue'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'

const rootEn = 'shared = Shared EN\nboth = Root both EN\n'
const rootDe = 'shared = Shared DE\nboth = Root both DE\n'
const blockEn = 'local = Local EN\nboth = Block both EN\n'

function fluentReader(locale: string, roots: readonly string[], blocks: readonly string[] = []): (key: string) => string | undefined {
  const bundle = new FluentBundle(locale)
  for (const root of roots)
    bundle.addResource(new FluentResource(root))
  const root = createFluentVue({
    bundles: [bundle],
    warnMissing: false,
  })
  const context = blocks.length > 0
    ? root.mergedWith({
        [locale]: new FluentResource(blocks.at(-1)!),
      })
    : undefined
  return (key) => {
    const source = context
      ? context.getBundle(key)
      : bundle
    if (!source?.hasMessage(key))
      return undefined
    return (context ?? root).format(key)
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

function expectFluent(caseId: string, expected: unknown, x18nValueSent: unknown, runtimeValue: unknown): void {
  expectConformance({
    capability: 'scope',
    runtime: fluentVueAdapter.id,
    version: fluentVueAdapter.version,
    caseId,
    expected,
    x18n: x18nValueSent,
    runtimeValue,
  })
}

describe('fluent-vue component scopes', () => {
  it('reads a component block as a file layer and falls back to root bundles', async () => {
    const files = {
      'locales/en.ftl': rootEn,
      'locales/de.ftl': rootDe,
      'src/App.vue': `<template><p>{{ $t('shared') }}</p><p>{{ $t('local') }}</p><p>{{ $t('both') }}</p></template>\n<fluent locale="en">\n${blockEn}</fluent>\n`,
    }
    const project = await fixtureProject(fluentVueAdapter, {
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
    const expectedEn = {
      shared: 'Shared EN',
      local: 'Local EN',
      both: 'Block both EN',
    } as const
    for (const key of ['shared', 'local', 'both'] as const) {
      expectFluent(`fluent-${key}`, expectedEn[key], x18nValue(project, 'src/App.vue', key, 'en'), en(key))
    }

    const de = fluentReader('de', [rootDe])
    const expectedDe = {
      shared: 'Shared DE',
      local: undefined,
      both: 'Root both DE',
    } as const
    for (const key of ['shared', 'local', 'both'] as const) {
      expectFluent(`fluent-${key}`, expectedDe[key], x18nValue(project, 'src/App.vue', key, 'de'), de(key))
    }
  })

  it('reads root bundle locales from the fluent-vue configuration', async () => {
    // The root bundle declares en, so fluent-vue does not merge the fr component block into it.
    const files = {
      'locales/en.ftl': rootEn,
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'createFluentVue({ bundles: [new FluentBundle(\'en\')] })',
        '',
      ].join('\n'),
      'src/French.vue': `<template><p>{{ $t('onlyFr') }}</p></template>\n<fluent locale="fr">\nonlyFr = Seulement FR\n</fluent>\n`,
    }
    const project = await fixtureProject(fluentVueAdapter, {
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
    const root = new FluentBundle('en')
    root.addResource(new FluentResource(rootEn))
    const fluent = createFluentVue({
      bundles: [root],
      warnMissing: false,
    })
    const context = fluent.mergedWith({
      fr: new FluentResource('onlyFr = Seulement FR\n'),
    })
    const runtime = context.getBundle('onlyFr')?.hasMessage('onlyFr')
      ? context.format('onlyFr')
      : undefined
    expectFluent('scope-fluent-vue-root-bundle-locale', undefined, x18nValue(project, 'src/French.vue', 'onlyFr', 'fr'), runtime)
  })
})
