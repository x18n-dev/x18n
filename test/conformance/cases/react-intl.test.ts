import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FormattedMessage, IntlProvider, useIntl } from 'react-intl'
import { describe, expect, it } from 'vitest'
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

  it('renders messages through IntlProvider and nested context scopes', async () => {
    const messages = {
      en: { greeting: 'Hello' },
      fr: { greeting: 'Bonjour' },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages,
      config: {
        keySeparator: false as const,
        resources: [
          { pattern: 'lang/{locale}.json' },
        ],
      },
      files: {
        'lang/en.json': json(messages.en),
        'lang/fr.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(reactIntlAdapter, fixture)

    function Greeting() {
      const intl = useIntl()
      return createElement(Fragment, null, intl.formatMessage({ id: 'greeting' }))
    }
    function renderProvider(locale: 'en' | 'fr'): string {
      return renderToStaticMarkup(createElement(IntlProvider, {
        locale,
        messages: messages[locale],
        onError: () => {},
        children: createElement(Greeting),
      }))
    }
    const en = renderProvider('en')
    expectConformance({
      capability: 'lookup',
      runtime: reactIntlAdapter.id,
      version: reactIntlAdapter.version,
      caseId: 'lookup-react-intl-provider-en',
      detail: 'IntlProvider renders via useIntl for en',
      expected: 'Hello',
      x18n: project.lookup('greeting', 'en')?.value,
      runtimeValue: en,
    })
    const fr = renderProvider('fr')
    expectConformance({
      capability: 'lookup',
      runtime: reactIntlAdapter.id,
      version: reactIntlAdapter.version,
      caseId: 'lookup-react-intl-provider-fr',
      detail: 'IntlProvider renders via useIntl for fr',
      expected: 'Bonjour',
      x18n: project.lookup('greeting', 'fr')?.value,
      runtimeValue: fr,
    })

    const formatted = renderToStaticMarkup(createElement(IntlProvider, {
      locale: 'fr',
      messages: messages.fr,
      onError: () => {},
      children: createElement(FormattedMessage, { id: 'greeting' }),
    }))
    expect(formatted).toBe('Bonjour')

    const nested = renderToStaticMarkup(createElement(IntlProvider, {
      locale: 'en',
      messages: messages.en,
      onError: () => {},
      children: createElement(Fragment, null, createElement(Greeting), createElement(IntlProvider, {
        locale: 'fr',
        messages: messages.fr,
        onError: () => {},
        children: createElement(Greeting),
      })),
    }))
    expect(nested).toBe('HelloBonjour')
  })
})
