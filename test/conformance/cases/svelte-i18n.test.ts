import { describe, it } from 'vitest'
import { svelteI18nAdapter } from '../adapters/svelte-i18n'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('svelte-i18n locale lookup cases', () => {
  it('falls back from a sub-locale to its base locale', async () => {
    const messages = {
      'en': { greet: 'Hello EN' },
      'en-US': {},
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'en-US'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/en-US.json': json(messages['en-US']),
      },
    }
    const project = await fixtureProject(svelteI18nAdapter, fixture)
    const runtime = await svelteI18nAdapter.create(fixture)
    const observed = runtime.render({
      key: 'greet',
      locale: 'en-US',
    })
    const value = project.lookup('greet', 'en-US')?.value
    expectConformance({
      capability: 'lookup',
      runtime: svelteI18nAdapter.id,
      version: svelteI18nAdapter.version,
      caseId: 'lookup-svelte-i18n-sub-locale-base',
      detail: 'en-US lookup falls back to en',
      expected: 'Hello EN',
      x18n: value === undefined || value === null
        ? undefined
        : String(value),
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  })
})
