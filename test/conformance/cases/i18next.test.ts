import { describe, it } from 'vitest'
import { i18nextAdapter } from '../adapters/i18next'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

type NamespaceKind = 'default' | 'common'
type FallbackKind = 'off' | 'common'
type PrefixKind = 'none' | 'nested'
type ProbeKey = 'own' | 'greet' | 'missing'

const namespaceValues = ['default', 'common'] as const
const fallbackValues = ['off', 'common'] as const
const prefixValues = ['none', 'nested'] as const
const probeKeys: readonly ProbeKey[] = ['own', 'greet', 'missing']

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

const translationMessages = { own: 'Own EN' }
const commonMessages = {
  greet: 'Hello EN',
  nested: { greet: 'Nested EN' },
}

function fixtureFor(fallbackNS: FallbackKind) {
  return {
    sourceLocale: 'en',
    locales: ['en'],
    fallbackLocale: false as const,
    messages: { en: translationMessages },
    namespaces: {
      en: { common: commonMessages },
    },
    config: {
      namespace: {
        separator: ':',
        default: 'translation',
        ...(fallbackNS === 'common'
          ? {
              fallback: ['common'],
            }
          : {}),
      },
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    },
    files: {
      'locales/en/translation.json': json(translationMessages),
      'locales/en/common.json': json(commonMessages),
    },
  }
}

function messageIn(namespace: 'translation' | 'common', key: string): string | undefined {
  if (namespace === 'translation') {
    return key === 'own'
      ? 'Own EN'
      : undefined
  }
  if (key === 'greet')
    return 'Hello EN'
  if (key === 'nested.greet')
    return 'Nested EN'
  return undefined
}

function expectedFor(namespace: NamespaceKind, fallbackNS: FallbackKind, prefix: PrefixKind, key: ProbeKey): string | undefined {
  const requested = namespace === 'default'
    ? 'translation'
    : 'common'
  const fullKey = prefix === 'nested'
    ? `nested.${key}`
    : key
  const chain: Array<'translation' | 'common'> = [requested]
  if (namespace === 'default' && fallbackNS === 'common')
    chain.push('common')
  for (const candidate of chain) {
    const found = messageIn(candidate, fullKey)
    if (found !== undefined)
      return found
  }
  return undefined
}

function canonicalKeyFor(namespace: NamespaceKind, prefix: PrefixKind, key: ProbeKey): string {
  const namespaceName = namespace === 'default'
    ? 'translation'
    : 'common'
  const fullKey = prefix === 'nested'
    ? `nested.${key}`
    : key
  return `${namespaceName}:${fullKey}`
}

function textOfValue(value: unknown): string | undefined {
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('i18next namespace and fallback cases', () => {
  for (const namespace of namespaceValues) {
    for (const fallbackNS of fallbackValues) {
      for (const keyPrefix of prefixValues) {
        it(`${namespace} namespace with fallbackNS ${fallbackNS} and keyPrefix ${keyPrefix}`, async () => {
          const fixture = fixtureFor(fallbackNS)
          const project = await fixtureProject(i18nextAdapter, fixture)
          const runtime = await createRuntime(i18nextAdapter, fixture)
          for (const key of probeKeys) {
            const canonical = canonicalKeyFor(namespace, keyPrefix, key)
            const observed = await runtime.render({
              key,
              locale: 'en',
              ...(namespace === 'common'
                ? { namespace: 'common' }
                : {}),
              ...(keyPrefix === 'nested'
                ? { keyPrefix: 'nested' }
                : {}),
            })
            expectConformance({
              capability: 'namespaces',
              runtime: i18nextAdapter.id,
              version: i18nextAdapter.version,
              caseId: `i18next-namespaces-${namespace}-${fallbackNS}-${keyPrefix}-${key}`,
              detail: `i18next namespace=${namespace} fallbackNS=${fallbackNS} keyPrefix=${keyPrefix} key=${key} -> ${canonical}`,
              expected: expectedFor(namespace, fallbackNS, keyPrefix, key),
              x18n: textOfValue(project.lookup(canonical, 'en')?.value),
              runtimeValue: observed.missing ? undefined : observed.text,
            })
          }
        })
      }
    }
  }
})

describe('i18next custom separators', () => {
  it('reads namespace and nested keys with configured separators', async () => {
    const translation = { own: 'Own EN' }
    const common = {
      nested: { greet: 'Nested EN' },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: translation },
      namespaces: {
        en: { common },
      },
      config: {
        namespace: {
          separator: '|',
          default: 'translation',
          fallback: ['common'],
        },
        keySeparator: '::',
        resources: [
          { pattern: 'locales/{locale}/{namespace}.json' },
        ],
      },
      files: {
        'locales/en/translation.json': json(translation),
        'locales/en/common.json': json(common),
      },
    }
    const project = await fixtureProject(i18nextAdapter, fixture)
    const runtime = await createRuntime(i18nextAdapter, fixture)
    const observed = await runtime.render({
      key: 'greet',
      locale: 'en',
      namespace: 'common',
      keyPrefix: 'nested',
    })
    expectConformance({
      capability: 'namespaces',
      runtime: i18nextAdapter.id,
      version: i18nextAdapter.version,
      caseId: 'i18next-namespaces-custom-separators',
      detail: 'namespace separator | and key separator ::; canonical key common:nested::greet',
      expected: 'Nested EN',
      x18n: textOfValue(project.lookup('common:nested::greet', 'en')?.value),
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  })
})

describe('i18next namespace and locale fallback order', () => {
  it('tries the requested namespace in the fallback locale before fallbackNS in the active locale', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: 'en' as const,
      messages: {
        en: { greet: 'Translation EN' },
        fr: {},
      },
      namespaces: {
        en: {
          common: { greet: 'Common EN' },
        },
        fr: {
          common: { greet: 'Common FR' },
        },
      },
      config: {
        namespace: {
          separator: ':',
          default: 'translation',
          fallback: ['common'],
        },
        resources: [
          { pattern: 'locales/{locale}/{namespace}.json' },
        ],
      },
      files: {
        'locales/en/translation.json': json({ greet: 'Translation EN' }),
        'locales/fr/translation.json': json({}),
        'locales/en/common.json': json({ greet: 'Common EN' }),
        'locales/fr/common.json': json({ greet: 'Common FR' }),
      },
    }
    const project = await fixtureProject(i18nextAdapter, fixture)
    const runtime = await createRuntime(i18nextAdapter, fixture)
    const observed = await runtime.render({
      key: 'greet',
      locale: 'fr',
    })
    expectConformance({
      capability: 'namespaces',
      runtime: i18nextAdapter.id,
      version: i18nextAdapter.version,
      caseId: 'i18next-namespaces-locale-and-fallback-order',
      detail: 'fr fallback locale is tried in the requested namespace before fallbackNS in fr',
      expected: 'Translation EN',
      x18n: textOfValue(project.lookup('translation:greet', 'fr')?.value),
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  })
})

describe('i18next derived message suffixes', () => {
  it('resolves plural and context suffixes from the base key', async () => {
    const messages = {
      en: {
        item_one: 'One',
        item_other: 'Other',
        rank_ordinal_one: 'First',
        rank_ordinal_other: 'Nth',
        role_male: 'Male',
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
      },
    }
    const project = await fixtureProject(i18nextAdapter, fixture)
    const runtime = await createRuntime(i18nextAdapter, fixture)
    const plural = await runtime.render({
      key: 'item',
      locale: 'en',
      params: { count: 2 },
    })
    const context = await runtime.render({
      key: 'role',
      locale: 'en',
      params: { context: 'male' },
    })
    const ordinal = await runtime.render({
      key: 'rank',
      locale: 'en',
      params: { count: 2 },
      ordinal: true,
    })
    expectConformance({
      capability: 'lookup',
      runtime: i18nextAdapter.id,
      version: i18nextAdapter.version,
      caseId: 'i18next-derived-plural-suffix',
      detail: 'item_other selected for count 2',
      expected: 'Other',
      x18n: textOfValue(project.lookup('item', 'en')?.value),
      runtimeValue: plural.text,
    })
    expectConformance({
      capability: 'lookup',
      runtime: i18nextAdapter.id,
      version: i18nextAdapter.version,
      caseId: 'i18next-derived-context-suffix',
      detail: 'role_male selected for context male',
      expected: 'Male',
      x18n: textOfValue(project.lookup('role', 'en')?.value),
      runtimeValue: context.text,
    })
    expectConformance({
      capability: 'lookup',
      runtime: i18nextAdapter.id,
      version: i18nextAdapter.version,
      caseId: 'i18next-derived-ordinal-suffix',
      detail: 'rank_ordinal_other selected for ordinal count 2',
      expected: 'Nth',
      x18n: textOfValue(project.lookup('rank', 'en')?.value),
      runtimeValue: ordinal.text,
    })
  })
})
