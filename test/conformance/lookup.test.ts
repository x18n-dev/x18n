import { describe, it } from 'vitest'
import { adapters } from './adapters'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'
import { createRuntime } from './support/runtime'

const directFixture = {
  sourceLocale: 'en',
  locales: ['en', 'fr'],
  fallbackLocale: false as const,
  messages: {
    en: {
      shared: 'Shared EN',
      onlyEn: 'Only EN',
      self: 'self',
      nested: { label: 'Nested EN' },
    },
    fr: {
      shared: 'Partagé FR',
      onlyFr: 'Seulement FR',
      self: 'self',
      nested: { label: 'Nested FR' },
    },
  },
}
const directKeys = [
  'shared',
  'onlyEn',
  'onlyFr',
  'self',
  'nested.label',
] as const
const directExpected: Readonly<Record<'en' | 'fr', Readonly<Record<typeof directKeys[number], boolean>>>> = {
  en: {
    'shared': true,
    'onlyEn': true,
    'onlyFr': false,
    'self': true,
    'nested.label': true,
  },
  fr: {
    'shared': true,
    'onlyEn': false,
    'onlyFr': true,
    'self': true,
    'nested.label': true,
  },
}

describe.each(adapters)('$id key lookup', (adapter) => {
  it('finds the keys of each locale where x18n and the runtime claim they exist', async () => {
    const project = await fixtureProject(adapter, directFixture)
    const runtime = await createRuntime(adapter, directFixture)
    for (const locale of ['en', 'fr'] as const) {
      for (const key of directKeys) {
        const x18nHas = project.message(key, locale) !== undefined
        const runtimeHas = await runtime.has(key, locale)
        expectConformance({
          capability: 'lookup',
          runtime: adapter.id,
          version: adapter.version,
          detail: `direct ${locale}/${key}`,
          expected: directExpected[locale][key],
          x18n: x18nHas,
          runtimeValue: runtimeHas,
        })
      }
    }
  })
})

const missingFixture = {
  sourceLocale: 'en',
  locales: ['en', 'fr'],
  fallbackLocale: false as const,
  messages: {
    en: {
      fallbackShared: 'Shared EN',
      fallbackOnlyEn: 'Only EN',
    },
    fr: {
      fallbackShared: 'Partagé FR',
    },
  },
}
const fallbackKeys = ['fallbackShared', 'fallbackOnlyEn'] as const
const missingExpected = {
  en: {
    fallbackShared: false,
    fallbackOnlyEn: false,
  },
  fr: {
    fallbackShared: false,
    fallbackOnlyEn: true,
  },
} as const

describe.each(adapters)('$id missing messages without locale fallback', (adapter) => {
  it('reports a missing key where x18n and the runtime expect it', async () => {
    const project = await fixtureProject(adapter, missingFixture)
    const runtime = await createRuntime(adapter, missingFixture)
    const coverage = new Map(project.analyze().coverage.map(item => [item.locale, item]))
    for (const locale of ['en', 'fr'] as const) {
      for (const key of fallbackKeys) {
        const x18nMissing = coverage.get(locale)?.missing.includes(key) ?? true
        const runtimeMissing = (await runtime.render({ key, locale })).missing
        expectConformance({
          capability: 'lookup',
          runtime: adapter.id,
          version: adapter.version,
          detail: `missing ${locale}/${key}`,
          expected: missingExpected[locale][key],
          x18n: x18nMissing,
          runtimeValue: runtimeMissing,
        })
      }
    }
  })
})

const fallbackFixture = {
  sourceLocale: 'en',
  locales: ['en', 'fr'],
  fallbackLocale: 'en' as const,
  messages: missingFixture.messages,
}
const fallbackExpected = {
  en: {
    fallbackShared: false,
    fallbackOnlyEn: false,
  },
  fr: {
    fallbackShared: false,
    fallbackOnlyEn: false,
  },
} as const

describe.each(adapters.filter(adapter => adapter.supportsLocaleFallback))('$id locale fallback', (adapter) => {
  it('resolves a key through the fallback locale where x18n and the runtime expect it', async () => {
    const project = await fixtureProject(adapter, fallbackFixture)
    const runtime = await createRuntime(adapter, fallbackFixture)
    const coverage = new Map(project.analyze().coverage.map(item => [item.locale, item]))
    for (const locale of ['en', 'fr'] as const) {
      for (const key of fallbackKeys) {
        const x18nMissing = coverage.get(locale)?.missing.includes(key) ?? true
        const runtimeMissing = (await runtime.render({ key, locale })).missing
        expectConformance({
          capability: 'lookup',
          runtime: adapter.id,
          version: adapter.version,
          detail: `fallback ${locale}/${key}`,
          expected: fallbackExpected[locale][key],
          x18n: x18nMissing,
          runtimeValue: runtimeMissing,
        })
      }
    }
  })
})
