import { describe, it } from 'vitest'
import { polyglotAdapter } from '../adapters/polyglot'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('polyglot lookup cases', () => {
  it('returns the options._ default text for a missing key', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: { hi: 'Hello' },
      },
      files: {
        'locales/en.json': json({ hi: 'Hello' }),
      },
    }
    const project = await fixtureProject(polyglotAdapter, fixture)
    const runtime = await createRuntime(polyglotAdapter, fixture)
    const observed = await runtime.render({
      key: 'missing',
      locale: 'en',
      params: { _: 'Default text' },
    })
    expectConformance({
      capability: 'lookup',
      runtime: polyglotAdapter.id,
      version: polyglotAdapter.version,
      caseId: 'lookup-polyglot-default-option',
      detail: 'missing key uses options._ default text',
      expected: 'Default text',
      x18n: project.lookup('missing', 'en')?.value === undefined
        ? undefined
        : String(project.lookup('missing', 'en')?.value),
      runtimeValue: observed.text,
    })
  })

  it('selects singular and plural forms from a polyglot plural phrase', async () => {
    const message = '%{smart_count} item |||| %{smart_count} items'
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: { items: message },
      },
      files: {
        'locales/en.json': json({ items: message }),
      },
    }
    const project = await fixtureProject(polyglotAdapter, fixture)
    const runtime = await createRuntime(polyglotAdapter, fixture)
    const singular = await runtime.render({
      key: 'items',
      locale: 'en',
      params: { smart_count: 1 },
    })
    const plural = await runtime.render({
      key: 'items',
      locale: 'en',
      params: { smart_count: 2 },
    })
    expectConformance({
      capability: 'plural',
      runtime: polyglotAdapter.id,
      version: polyglotAdapter.version,
      caseId: 'plural-polyglot-forms',
      detail: 'singular and plural polyglot forms',
      expected: ['1 item', '2 items'],
      x18n: project.message('items', 'en')?.value,
      runtimeValue: [singular.text, plural.text],
    })
  })
})
