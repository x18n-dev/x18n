import { describe, it } from 'vitest'
import { polyglotAdapter } from '../adapters/polyglot'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'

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
    const runtime = await polyglotAdapter.create(fixture)
    const observed = runtime.render({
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
})
