import { describe, it } from 'vitest'
import { svelteI18nAdapter } from '../adapters/svelte-i18n'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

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
    const runtime = await createRuntime(svelteI18nAdapter, fixture)
    const observed = await runtime.render({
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

  it('tries active sub-locales before fallback locale sub-locales', async () => {
    const messages = {
      'fr-CA': {},
      'fr': {},
      'en-US': {},
      'en': { greet: 'Hello EN' },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['fr-CA', 'fr', 'en-US', 'en'],
      fallbackLocale: 'en-US' as const,
      messages,
      files: {
        'locales/fr-CA.json': json(messages['fr-CA']),
        'locales/fr.json': json(messages.fr),
        'locales/en-US.json': json(messages['en-US']),
        'locales/en.json': json(messages.en),
      },
    }
    const project = await fixtureProject(svelteI18nAdapter, fixture)
    const runtime = await createRuntime(svelteI18nAdapter, fixture)
    const observed = await runtime.render({
      key: 'greet',
      locale: 'fr-CA',
    })
    const value = project.lookup('greet', 'fr-CA')?.value
    expectConformance({
      capability: 'lookup',
      runtime: svelteI18nAdapter.id,
      version: svelteI18nAdapter.version,
      caseId: 'lookup-svelte-i18n-sub-locale-fallback-chain',
      detail: 'fr-CA tries fr, then fallback en-US and en',
      expected: 'Hello EN',
      x18n: value === undefined || value === null
        ? undefined
        : String(value),
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  })
})
