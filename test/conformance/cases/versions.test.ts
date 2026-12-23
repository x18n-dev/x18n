import i18next from 'i18next'
import i18nextV26 from 'i18next-v26'
import { describe, expect, it } from 'vitest'
import { createI18n as createVueI18nV11 } from 'vue-i18n'
import { createI18n as createVueI18nV10 } from 'vue-i18n-v10'

describe('i18next version behavior', () => {
  it('v26 keeps an empty translation while v27 falls back by default', async () => {
    const options = {
      lng: 'en',
      fallbackLng: 'en',
      resources: {
        en: {
          translation: { greeting: 'Hello EN' },
        },
        fr: {
          translation: { greeting: '' },
        },
      },
    }
    const previous = i18nextV26.createInstance()
    await previous.init({
      ...options,
      initAsync: false,
      interpolation: { escapeValue: false },
    })
    const current = i18next.createInstance()
    await current.init({
      ...options,
      initAsync: false,
      interpolation: { escapeValue: false },
    })

    expect(previous.t('greeting', { lng: 'fr' })).toBe('')
    expect(current.t('greeting', { lng: 'fr' })).toBe('Hello EN')
  })

  it('v26 defaults fallbackLng to dev while v27 defaults to false', async () => {
    const options = {
      lng: 'fr',
      resources: {
        dev: {
          translation: { greeting: 'Dev' },
        },
        en: {
          translation: { greeting: 'Hello EN' },
        },
      },
    }
    const previous = i18nextV26.createInstance()
    await previous.init({
      ...options,
      initAsync: false,
      interpolation: { escapeValue: false },
    })
    const current = i18next.createInstance()
    await current.init({
      ...options,
      initAsync: false,
      interpolation: { escapeValue: false },
    })

    expect(previous.t('greeting')).toBe('Dev')
    expect(current.t('greeting')).toBe('greeting')
    expect(previous.options.fallbackLng).toEqual(['dev'])
    expect(current.options.fallbackLng).toBe(false)
  })

  it('v26 keeps uppercase language resources while v27 normalizes lookup by default', async () => {
    const options = {
      lng: 'EN',
      resources: {
        en: {
          translation: { greeting: 'Hello' },
        },
        EN: {
          translation: { greeting: 'Upper' },
        },
      },
    }
    const previous = i18nextV26.createInstance()
    await previous.init({
      ...options,
      initAsync: false,
      interpolation: { escapeValue: false },
    })
    const current = i18next.createInstance()
    await current.init({
      ...options,
      initAsync: false,
      interpolation: { escapeValue: false },
    })

    expect(previous.language).toBe('EN')
    expect(previous.t('greeting')).toBe('Upper')
    expect(current.language).toBe('EN')
    expect(current.t('greeting')).toBe('Hello')
  })
})

describe('vue-i18n version behavior', () => {
  it('v10 legacy mode exposes tc while v11 removed it', () => {
    const previous = createVueI18nV10({
      legacy: true,
      locale: 'en',
      messages: {
        en: { items: 'one | many' },
      },
    })
    const current = createVueI18nV11({
      legacy: true,
      locale: 'en',
      messages: {
        en: { items: 'one | many' },
      },
    })

    expect(Reflect.get(previous.global, 'tc')).toBeTypeOf('function')
    expect(Reflect.get(current.global, 'tc')).toBeUndefined()
    expect(previous.global.t('items')).toBe('one')
    expect(current.global.t('items')).toBe('one')
  })
})
