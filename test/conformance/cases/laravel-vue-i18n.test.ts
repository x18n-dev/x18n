import { describe, it } from 'vitest'
import { laravelVueI18nAdapter } from '../adapters/laravel-vue-i18n'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('laravel-vue-i18n fallback cases', () => {
  it('keeps a missing key missing when fallbackMissingTranslations is off', async () => {
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages: {
        en: { only: 'Only EN' },
        fr: {},
      },
      files: {
        'locales/en.json': json({ only: 'Only EN' }),
        'locales/fr.json': json({}),
      },
    }
    const project = await fixtureProject(laravelVueI18nAdapter, fixture)
    const runtime = await createRuntime(laravelVueI18nAdapter, fixture)
    const observed = await runtime.render({
      key: 'only',
      locale: 'fr',
    })
    expectConformance({
      capability: 'lookup',
      runtime: laravelVueI18nAdapter.id,
      version: laravelVueI18nAdapter.version,
      caseId: 'lookup-laravel-vue-i18n-fallback-off',
      detail: 'only@fr without fallback locale',
      expected: undefined,
      x18n: project.lookup('only', 'fr')?.value === undefined
        ? undefined
        : String(project.lookup('only', 'fr')?.value),
      runtimeValue: observed.missing ? undefined : observed.text,
    })
  })

  it('selects plural forms through transChoice', async () => {
    const messages = {
      items: 'one item|many items',
      choice: '{0} None|[1,*] :count items',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      files: {
        'locales/en.json': json(messages),
      },
    }
    const project = await fixtureProject(laravelVueI18nAdapter, fixture)
    const runtime = await createRuntime(laravelVueI18nAdapter, fixture)
    const singular = await runtime.render({
      key: 'items',
      locale: 'en',
      params: { count: 1 },
      choice: true,
    })
    const plural = await runtime.render({
      key: 'items',
      locale: 'en',
      params: { count: 2 },
      choice: true,
    })
    expectConformance({
      capability: 'plural',
      runtime: laravelVueI18nAdapter.id,
      version: laravelVueI18nAdapter.version,
      caseId: 'plural-laravel-vue-i18n-pipe-forms',
      detail: 'transChoice selects one item and many items',
      expected: ['one item', 'many items'],
      x18n: project.lookup('items', 'en')?.value,
      runtimeValue: [singular.text, plural.text],
    })

    const none = await runtime.render({
      key: 'choice',
      locale: 'en',
      params: { count: 0 },
      choice: true,
    })
    const matched = await runtime.render({
      key: 'choice',
      locale: 'en',
      params: { count: 2 },
      choice: true,
    })
    expectConformance({
      capability: 'plural',
      runtime: laravelVueI18nAdapter.id,
      version: laravelVueI18nAdapter.version,
      caseId: 'plural-laravel-vue-i18n-inline-choice',
      detail: 'transChoice selects inline conditions by count',
      expected: ['None', '2 items'],
      x18n: project.lookup('choice', 'en')?.value,
      runtimeValue: [none.text, matched.text],
    })
  })
})
