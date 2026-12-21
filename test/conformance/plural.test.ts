import { describe, expect, it } from 'vitest'
import { adapters } from './adapters'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'
import { createRuntime } from './support/runtime'

const pluralLocales = [
  'en',
  'fr',
  'ja',
  'pl',
  'ru',
  'ar',
  'cy',
] as const
const pluralCounts = [
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  10,
  11,
  20,
  21,
  100,
  1000,
  1000000,
  0.5,
  1.5,
] as const
const categories = [
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
] as const
const expectedCategories = {
  en: ['one', 'other'],
  fr: ['many', 'one', 'other'],
  ja: ['other'],
  pl: ['few', 'many', 'one', 'other'],
  ru: ['few', 'many', 'one', 'other'],
  ar: [
    'few',
    'many',
    'one',
    'other',
    'two',
    'zero',
  ],
  cy: [
    'few',
    'many',
    'one',
    'other',
    'two',
    'zero',
  ],
} as const
const icuPluralMessage = (locale: string): string => `${locale}: {count, plural, ${categories.map(category => `${category} {${category}}`).join(' ')}}`

const pluralAdapters = adapters.filter(adapter => adapter.supportsPluralCategories)

describe.each(pluralAdapters)('$id plural categories', (adapter) => {
  it.each(pluralLocales)('selects the categories x18n needs for %s', async (locale) => {
    const project = await fixtureProject(adapter, {
      sourceLocale: locale,
      locales: [locale],
      fallbackLocale: false,
      messages: { [locale]: {} },
    })
    const x18nCategories = [
      ...project.localeInfo(locale).pluralCategories,
    ].sort()
    const observed = new Set<string>()

    if (adapter.family === 'i18next') {
      const base = `plural_${locale}_item`
      const messages = Object.fromEntries(categories.map(category => [`${base}_${category}`, category]))
      const runtime = await createRuntime(adapter, {
        sourceLocale: locale,
        locales: [locale],
        fallbackLocale: false,
        messages: { [locale]: messages },
      })
      for (const count of pluralCounts) {
        const result = await runtime.render({
          key: base,
          locale,
          params: { count },
        })
        expect(result.error, `runtime failed for ${locale} count ${count}`).toBeUndefined()
        observed.add(result.text)
      }
    }
    else {
      const key = `plural_${locale}_msg`
      const prefix = `${locale}: `
      const runtime = await createRuntime(adapter, {
        sourceLocale: locale,
        locales: [locale],
        fallbackLocale: false,
        messages: {
          [locale]: {
            [key]: icuPluralMessage(locale),
          },
        },
      })
      for (const count of pluralCounts) {
        const result = await runtime.render({
          key,
          locale,
          params: { count },
        })
        expect(result.error, `runtime failed for ${locale} count ${count}`).toBeUndefined()
        expect(result.text.startsWith(prefix), `unexpected prefix in "${result.text}"`).toBe(true)
        observed.add(result.text.slice(prefix.length))
      }
    }

    const runtimeCategories = [...observed].sort()
    expectConformance({
      capability: 'plural',
      runtime: adapter.id,
      version: adapter.version,
      caseId: `plural-${adapter.id}-${locale}`,
      detail: locale,
      expected: expectedCategories[locale],
      x18n: x18nCategories,
      runtimeValue: runtimeCategories,
    })
  })
})
