import { describe, it } from 'vitest'
import { gravityUiAdapter } from '../adapters/gravity-ui'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('gravity-ui-i18n keyset cases', () => {
  it('resolves cross-keyset nesting references at format time', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: {} },
      keysets: {
        en: {
          global: { app: 'App' },
          service: { title: '$t{global::app} service' },
        },
      },
      config: {
        resources: [
          { pattern: 'src/i18n-keysets/{namespaces}/{locale}.json' },
        ],
      },
      files: {
        'src/i18n-keysets/global/en.json': json({ app: 'App' }),
        'src/i18n-keysets/service/en.json': json({ title: '$t{global::app} service' }),
      },
    }
    const project = await fixtureProject(gravityUiAdapter, fixture)
    const runtime = await createRuntime(gravityUiAdapter, fixture)
    const observed = await runtime.render({
      key: 'title',
      locale: 'en',
      keyset: 'service',
    })
    expectConformance({
      capability: 'keysets',
      runtime: gravityUiAdapter.id,
      version: gravityUiAdapter.version,
      caseId: 'keysets-gravity-ui-i18n-nesting-reference',
      detail: 'service.title references global::app',
      expected: 'App service',
      x18n: project.message('service.title', 'en')?.value,
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  })

  it('selects the zero plural form for count 0', async () => {
    const messages = {
      en: {
        items: {
          one: 'one',
          other: 'other',
          zero: 'zero',
        },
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
    const project = await fixtureProject(gravityUiAdapter, fixture)
    const runtime = await createRuntime(gravityUiAdapter, fixture)
    const observed = new Set<string>()
    for (const count of [0, 1, 2]) {
      const result = await runtime.render({
        key: 'items',
        locale: 'en',
        params: { count },
      })
      if (!result.missing)
        observed.add(result.text)
    }
    expectConformance({
      capability: 'plural',
      runtime: gravityUiAdapter.id,
      version: gravityUiAdapter.version,
      caseId: 'plural-gravity-ui-i18n-zero-en',
      detail: 'en items with count 0, 1 and 2',
      expected: ['one', 'other'],
      x18n: [
        ...project.localeInfo('en').pluralCategories,
      ].sort(),
      runtimeValue: [...observed].sort(),
    })
  })
})
