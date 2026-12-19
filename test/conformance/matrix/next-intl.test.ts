import type { MatrixAxis, MatrixCase } from './model'
import { nextIntlAdapter } from '../adapters/next-intl'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { defineMatrixSuite } from './model'

type NamespaceKind = 'none' | 'common' | 'common.nested'
type ProbeKey = 'root' | 'greet' | 'label' | 'missing'

const namespaceValues = ['none', 'common', 'common.nested'] as const
const probeKeys: readonly ProbeKey[] = ['root', 'greet', 'label', 'missing']

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

const messages = {
  en: {
    root: 'Root',
    common: {
      greet: 'Hello',
      nested: { label: 'Nested label' },
    },
  },
}

function fixture() {
  return {
    sourceLocale: 'en',
    locales: ['en'],
    fallbackLocale: false as const,
    messages,
    config: {
      resources: [
        { pattern: 'messages/{locale}.json' },
      ],
    },
    files: {
      'messages/en.json': json(messages.en),
    },
  }
}

const expectedMessages: Readonly<Record<string, string>> = {
  'root': 'Root',
  'common.greet': 'Hello',
  'common.nested.label': 'Nested label',
}

function pathFor(namespace: NamespaceKind, key: ProbeKey): string {
  return namespace === 'none'
    ? key
    : `${namespace}.${key}`
}

function expectedFor(namespace: NamespaceKind, key: ProbeKey): string | undefined {
  return expectedMessages[pathFor(namespace, key)]
}

function textOfValue(value: unknown): string | undefined {
  return value === undefined || value === null
    ? undefined
    : String(value)
}

const axes: readonly MatrixAxis[] = [
  { id: 'namespace', values: namespaceValues },
  { id: 'key', values: probeKeys },
]

const cases: readonly MatrixCase[] = namespaceValues.flatMap(namespace => probeKeys.map(key => ({
  id: `next-intl/${namespace}/${key}`,
  at: { namespace, key },
  run: async () => {
    const source = fixture()
    const project = await fixtureProject(nextIntlAdapter, source)
    const runtime = await nextIntlAdapter.create(source)
    const path = pathFor(namespace, key)
    const observed = runtime.render({
      key,
      locale: 'en',
      ...(namespace === 'none'
        ? {}
        : { namespace }),
    })
    expectConformance({
      capability: 'namespaces',
      runtime: nextIntlAdapter.id,
      version: nextIntlAdapter.version,
      caseId: `next-intl-namespaces-${namespace}-${key}`,
      detail: `next-intl matrix namespace=${namespace} key=${key} -> ${path}`,
      expected: expectedFor(namespace, key),
      x18n: textOfValue(project.lookup(path, 'en')?.value),
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  },
})))

defineMatrixSuite({
  id: 'next-intl namespace matrix',
  axes,
  cases,
  coverage: 'complete',
})
