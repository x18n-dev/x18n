import { expect, it } from 'vitest'
import { svelteI18nAdapter } from './adapters/svelte-i18n'
import { createRuntime } from './support/runtime'

it('gives each svelte-i18n fixture a fresh module state', async () => {
  const first = await createRuntime(svelteI18nAdapter, {
    sourceLocale: 'en',
    locales: ['en', 'fr'],
    fallbackLocale: 'en',
    messages: {
      en: { old: 'Old', fallbackOnly: 'Fallback only' },
      fr: {},
    },
  })
  expect(await first.has('old', 'en')).toBe(true)
  expect((await first.render({ key: 'fallbackOnly', locale: 'fr' })).missing).toBe(false)

  const second = await createRuntime(svelteI18nAdapter, {
    sourceLocale: 'en',
    locales: ['en', 'fr'],
    fallbackLocale: false,
    messages: {
      en: { fresh: 'Fresh', fallbackOnly: 'Present' },
      fr: {},
    },
  })
  expect(await second.has('fresh', 'en')).toBe(true)
  expect(await second.has('old', 'en')).toBe(false)
  expect(await second.has('fallbackOnly', 'fr')).toBe(false)
  expect((await second.render({ key: 'fallbackOnly', locale: 'fr' })).missing).toBe(true)
})
