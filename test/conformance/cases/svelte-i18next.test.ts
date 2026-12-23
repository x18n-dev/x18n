import { createInstance } from 'i18next'
import { createI18nStore } from 'svelte-i18next'
import { get } from 'svelte/store'
import { describe, expect, it } from 'vitest'
import { svelteI18nextAdapter } from '../adapters/svelte-i18next'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('svelte-i18next store cases', () => {
  it('updates the Svelte store on language changes', async () => {
    const messages = {
      en: { greeting: 'Hello' },
      fr: { greeting: 'Bonjour' },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages,
      files: {
        'locales/en.json': json(messages.en),
        'locales/fr.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(svelteI18nextAdapter, fixture)

    const i18n = createInstance()
    await i18n.init({
      lng: 'en',
      fallbackLng: false,
      resources: {
        en: { translation: messages.en },
        fr: { translation: messages.fr },
      },
      initAsync: false,
      interpolation: { escapeValue: false },
    })
    const store = createI18nStore(i18n)
    expect(get(store)).toBe(i18n)
    expectConformance({
      capability: 'lookup',
      runtime: svelteI18nextAdapter.id,
      version: svelteI18nextAdapter.version,
      caseId: 'lookup-svelte-i18next-store-en',
      detail: 'createI18nStore exposes the en i18next instance',
      expected: 'Hello',
      x18n: project.lookup('greeting', 'en')?.value,
      runtimeValue: get(store).t('greeting'),
    })

    await i18n.changeLanguage('fr')
    expect(get(store).language).toBe('fr')
    expectConformance({
      capability: 'lookup',
      runtime: svelteI18nextAdapter.id,
      version: svelteI18nextAdapter.version,
      caseId: 'lookup-svelte-i18next-store-fr',
      detail: 'createI18nStore updates after changeLanguage',
      expected: 'Bonjour',
      x18n: project.lookup('greeting', 'fr')?.value,
      runtimeValue: get(store).t('greeting'),
    })
  })
})
