import { describe, expect, it } from 'vitest'
import { adapters } from './adapters'
import { fixtureProject } from './support/project'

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

describe.each(adapters)('$id key lookup', (adapter) => {
  it('finds the keys of each locale exactly where x18n finds them', async () => {
    const project = await fixtureProject(adapter, directFixture)
    const runtime = await adapter.create(directFixture)
    for (const locale of directFixture.locales) {
      for (const key of directKeys) {
        const x18nHas = project.message(key, locale) !== undefined
        const runtimeHas = runtime.has(key, locale)
        expect(runtimeHas, `runtime: ${adapter.id}@${adapter.version}, ${locale}/${key}`).toEqual(x18nHas)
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

describe.each(adapters)('$id missing messages without locale fallback', (adapter) => {
  it('reports a missing key exactly where the runtime does', async () => {
    const project = await fixtureProject(adapter, missingFixture)
    const runtime = await adapter.create(missingFixture)
    const coverage = new Map(project.analyze().coverage.map(item => [item.locale, item]))
    for (const locale of missingFixture.locales) {
      for (const key of fallbackKeys) {
        const x18nMissing = coverage.get(locale)?.missing.includes(key) ?? true
        const runtimeMissing = runtime.render({ key, locale }).missing
        expect(runtimeMissing, `runtime: ${adapter.id}@${adapter.version}, ${locale}/${key}`).toEqual(x18nMissing)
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

describe.each(adapters.filter(adapter => adapter.supportsLocaleFallback))('$id locale fallback', (adapter) => {
  it('resolves a key through the fallback locale exactly where x18n expects it', async () => {
    const project = await fixtureProject(adapter, fallbackFixture)
    const runtime = await adapter.create(fallbackFixture)
    const coverage = new Map(project.analyze().coverage.map(item => [item.locale, item]))
    for (const locale of fallbackFixture.locales) {
      for (const key of fallbackKeys) {
        const x18nMissing = coverage.get(locale)?.missing.includes(key) ?? true
        const runtimeMissing = runtime.render({ key, locale }).missing
        expect(runtimeMissing, `runtime: ${adapter.id}@${adapter.version}, ${locale}/${key}`).toEqual(x18nMissing)
      }
    }
  })
})
