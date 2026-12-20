import { describe, it } from 'vitest'
import { reactIntlAdapter } from '../adapters/react-intl'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('react-intl lookup cases', () => {
  it('returns defaultMessage for a missing id', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: { 'app.title': 'Title' },
      },
      config: {
        keySeparator: false as const,
        resources: [
          { pattern: 'lang/{locale}.json' },
        ],
      },
      files: {
        'lang/en.json': json({ 'app.title': 'Title' }),
      },
    }
    const project = await fixtureProject(reactIntlAdapter, fixture)
    const runtime = await createRuntime(reactIntlAdapter, fixture)
    const observed = await runtime.render({
      key: 'app.missing',
      locale: 'en',
      defaultMessage: 'Fallback text',
    })
    expectConformance({
      capability: 'lookup',
      runtime: reactIntlAdapter.id,
      version: reactIntlAdapter.version,
      caseId: 'lookup-react-intl-default-message',
      detail: 'missing flat id uses defaultMessage',
      expected: 'Fallback text',
      x18n: project.lookup('app.missing', 'en')?.value === undefined
        ? undefined
        : String(project.lookup('app.missing', 'en')?.value),
      runtimeValue: observed.text,
    })
  })
})
