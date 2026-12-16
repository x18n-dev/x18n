import { expect, it } from 'vitest'
import { svelteI18nAdapter } from './adapters/svelte-i18n'

it('gives each svelte-i18n fixture a fresh module state', async () => {
  const first = await svelteI18nAdapter.create({
    sourceLocale: 'en',
    locales: ['en', 'fr'],
    fallbackLocale: 'en',
    messages: {
      en: { old: 'Old', fallbackOnly: 'Fallback only' },
      fr: {},
    },
  })
  expect(first.has('old', 'en')).toBe(true)
  expect(first.render({ key: 'fallbackOnly', locale: 'fr' }).missing).toBe(false)

  const second = await svelteI18nAdapter.create({
    sourceLocale: 'en',
    locales: ['en', 'fr'],
    fallbackLocale: false,
    messages: {
      en: { fresh: 'Fresh', fallbackOnly: 'Present' },
      fr: {},
    },
  })
  expect(second.has('fresh', 'en')).toBe(true)
  expect(second.has('old', 'en')).toBe(false)
  expect(second.has('fallbackOnly', 'fr')).toBe(false)
  expect(second.render({ key: 'fallbackOnly', locale: 'fr' }).missing).toBe(true)
})
