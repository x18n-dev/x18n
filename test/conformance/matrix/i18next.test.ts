import type { MatrixAxis, MatrixCase } from './model'
import { i18nextAdapter } from '../adapters/i18next'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { defineMatrixSuite } from './model'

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

const axes: readonly MatrixAxis[] = [
  { id: 'namespace', values: namespaceValues },
  { id: 'fallbackNS', values: fallbackValues },
  { id: 'keyPrefix', values: prefixValues },
]

const cases: readonly MatrixCase[] = namespaceValues.flatMap(namespace => fallbackValues.flatMap(fallbackNS => prefixValues.map(keyPrefix => ({
  id: `i18next/${namespace}/${fallbackNS}/${keyPrefix}`,
  at: { namespace, fallbackNS, keyPrefix },
  run: async () => {
    const fixture = fixtureFor(fallbackNS)
    const project = await fixtureProject(i18nextAdapter, fixture)
    const runtime = await i18nextAdapter.create(fixture)
    for (const key of probeKeys) {
      const canonical = canonicalKeyFor(namespace, keyPrefix, key)
      const observed = runtime.render({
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
        detail: `i18next matrix namespace=${namespace} fallbackNS=${fallbackNS} keyPrefix=${keyPrefix} key=${key} -> ${canonical}`,
        expected: expectedFor(namespace, fallbackNS, keyPrefix, key),
        x18n: textOfValue(project.lookup(canonical, 'en')?.value),
        runtimeValue: observed.missing ? undefined : observed.text,
      })
    }
  },
}))))

defineMatrixSuite({
  id: 'i18next namespace matrix',
  axes,
  cases,
  coverage: 'complete',
})
