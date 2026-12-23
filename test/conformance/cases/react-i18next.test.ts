import { createInstance } from 'i18next'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { I18nextProvider, Trans, useTranslation } from 'react-i18next'
import { describe, expect, it } from 'vitest'
import { reactI18nextAdapter } from '../adapters/react-i18next'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('react-i18next provider cases', () => {
  it('renders through I18nextProvider with hooks, Trans and keyPrefix', async () => {
    const translation = {
      greeting: 'Hello {{name}}',
      title: 'Title',
    }
    const common = {
      navigation: { home: 'Home' },
      label: 'Label',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: translation },
      namespaces: {
        en: { common },
      },
      config: {
        namespace: {
          separator: ':',
          default: 'translation',
        },
        resources: [
          { pattern: 'locales/{locale}/{namespace}.json' },
        ],
      },
      files: {
        'locales/en/translation.json': json(translation),
        'locales/en/common.json': json(common),
      },
    }
    const project = await fixtureProject(reactI18nextAdapter, fixture)

    const i18n = createInstance()
    await i18n.init({
      lng: 'en',
      fallbackLng: false,
      ns: ['translation', 'common'],
      defaultNS: 'translation',
      resources: {
        en: {
          translation,
          common,
        },
      },
      initAsync: false,
      interpolation: { escapeValue: false },
    })

    function Title() {
      const { t } = useTranslation()
      return createElement(Fragment, null, t('title'))
    }
    const title = renderToStaticMarkup(createElement(I18nextProvider, {
      i18n,
      children: createElement(Title),
    }))
    expectConformance({
      capability: 'lookup',
      runtime: reactI18nextAdapter.id,
      version: reactI18nextAdapter.version,
      caseId: 'lookup-react-i18next-provider-title',
      detail: 'useTranslation reads the provider instance default namespace',
      expected: 'Title',
      x18n: project.lookup('title', 'en')?.value,
      runtimeValue: title,
    })

    function Navigation() {
      const { t } = useTranslation('common', { keyPrefix: 'navigation' })
      return createElement(Fragment, null, t('home'))
    }
    const home = renderToStaticMarkup(createElement(I18nextProvider, {
      i18n,
      children: createElement(Navigation),
    }))
    expectConformance({
      capability: 'lookup',
      runtime: reactI18nextAdapter.id,
      version: reactI18nextAdapter.version,
      caseId: 'lookup-react-i18next-provider-key-prefix',
      detail: 'useTranslation binds namespace and keyPrefix from the provider',
      expected: 'Home',
      x18n: project.lookup('common:navigation.home', 'en')?.value,
      runtimeValue: home,
    })

    const trans = renderToStaticMarkup(createElement(I18nextProvider, {
      i18n,
      children: createElement(Trans, {
        i18nKey: 'greeting',
        values: { name: 'Ada' },
      }),
    }))
    expect(trans).toBe('Hello Ada')

    function DefaultNamespace() {
      const { t } = useTranslation()
      return createElement(Fragment, null, t('label'))
    }
    const nested = renderToStaticMarkup(createElement(I18nextProvider, {
      i18n,
      children: createElement(I18nextProvider, {
        i18n,
        defaultNS: 'common',
        children: createElement(DefaultNamespace),
      }),
    }))
    expect(nested).toBe('Label')
  })
})
