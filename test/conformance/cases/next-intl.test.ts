import { NextIntlClientProvider, useLocale, useTranslations } from 'next-intl'
import createMiddleware from 'next-intl/middleware'
import { createNavigation } from 'next-intl/navigation'
import { defineRouting } from 'next-intl/routing'
import { NextRequest } from 'next/server'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { nextIntlAdapter } from '../adapters/next-intl'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

type NamespaceKind = 'none' | 'common' | 'common.nested'
type ProbeKey = 'root' | 'greet' | 'label' | 'missing'

const namespaceValues = ['none', 'common', 'common.nested'] as const
const probeKeys: readonly ProbeKey[] = ['root', 'greet', 'label', 'missing']

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

const messages = {
  en: {
    root: 'Root',
    common: {
      greet: 'Hello',
      nested: { label: 'Nested label' },
    },
  },
}

function fixture() {
  return {
    sourceLocale: 'en',
    locales: ['en'],
    fallbackLocale: false as const,
    messages,
    config: {
      resources: [
        { pattern: 'messages/{locale}.json' },
      ],
    },
    files: {
      'messages/en.json': json(messages.en),
    },
  }
}

const expectedMessages: Readonly<Record<string, string>> = {
  'root': 'Root',
  'common.greet': 'Hello',
  'common.nested.label': 'Nested label',
}

function pathFor(namespace: NamespaceKind, key: ProbeKey): string {
  return namespace === 'none'
    ? key
    : `${namespace}.${key}`
}

function expectedFor(namespace: NamespaceKind, key: ProbeKey): string | undefined {
  return expectedMessages[pathFor(namespace, key)]
}

function textOfValue(value: unknown): string | undefined {
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('next-intl namespace cases', () => {
  for (const namespace of namespaceValues) {
    for (const key of probeKeys) {
      it(`${namespace} namespace reads ${key}`, async () => {
        const source = fixture()
        const project = await fixtureProject(nextIntlAdapter, source)
        const runtime = await createRuntime(nextIntlAdapter, source)
        const path = pathFor(namespace, key)
        const observed = await runtime.render({
          key,
          locale: 'en',
          ...(namespace === 'none'
            ? {}
            : { namespace }),
        })
        expectConformance({
          capability: 'namespaces',
          runtime: nextIntlAdapter.id,
          version: nextIntlAdapter.version,
          caseId: `next-intl-namespaces-${namespace}-${key}`,
          detail: `next-intl namespace=${namespace} key=${key} -> ${path}`,
          expected: expectedFor(namespace, key),
          x18n: textOfValue(project.lookup(path, 'en')?.value),
          runtimeValue: observed.missing ? undefined : observed.text,
        })
      })
    }
  }

  it('renders through NextIntlClientProvider and nested providers', async () => {
    const providerMessages = {
      en: { greeting: 'Hello' },
      fr: { greeting: 'Bonjour' },
    }
    const source = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages: providerMessages,
      config: {
        resources: [
          { pattern: 'messages/{locale}.json' },
        ],
      },
      files: {
        'messages/en.json': json(providerMessages.en),
        'messages/fr.json': json(providerMessages.fr),
      },
    }
    const project = await fixtureProject(nextIntlAdapter, source)
    function Greeting() {
      return createElement(Fragment, null, useTranslations()('greeting'))
    }
    function renderProvider(locale: 'en' | 'fr'): string {
      return renderToStaticMarkup(createElement(NextIntlClientProvider, {
        locale,
        messages: providerMessages[locale],
        timeZone: 'UTC',
        children: createElement(Greeting),
      }))
    }
    const en = renderProvider('en')
    expectConformance({
      capability: 'lookup',
      runtime: nextIntlAdapter.id,
      version: nextIntlAdapter.version,
      caseId: 'lookup-next-intl-provider-en',
      detail: 'NextIntlClientProvider renders en through useTranslations',
      expected: 'Hello',
      x18n: project.lookup('greeting', 'en')?.value,
      runtimeValue: en,
    })
    const fr = renderProvider('fr')
    expectConformance({
      capability: 'lookup',
      runtime: nextIntlAdapter.id,
      version: nextIntlAdapter.version,
      caseId: 'lookup-next-intl-provider-fr',
      detail: 'NextIntlClientProvider renders fr through useTranslations',
      expected: 'Bonjour',
      x18n: project.lookup('greeting', 'fr')?.value,
      runtimeValue: fr,
    })

    function Context() {
      return createElement(Fragment, null, `${useLocale()}:${useTranslations()('greeting')}`)
    }
    const nested = renderToStaticMarkup(createElement(NextIntlClientProvider, {
      locale: 'en',
      messages: providerMessages.en,
      timeZone: 'UTC',
      children: createElement(Fragment, null, createElement(Context), createElement(NextIntlClientProvider, {
        locale: 'fr',
        messages: providerMessages.fr,
        timeZone: 'UTC',
        children: createElement(Context),
      })),
    }))
    expect(nested).toBe('en:Hellofr:Bonjour')
  })

  it('computes localized paths and negotiates middleware locale', () => {
    const routing = defineRouting({
      locales: ['en', 'fr'],
      defaultLocale: 'en',
    })
    const { getPathname } = createNavigation(routing)
    expect(getPathname({ locale: 'fr', href: '/about' })).toBe('/fr/about')
    expect(getPathname({ locale: 'en', href: '/about' })).toBe('/en/about')

    const middleware = createMiddleware(routing)
    const accepted = middleware(new NextRequest('http://localhost/about', {
      headers: { 'Accept-Language': 'fr-FR,fr;q=0.9' },
    }))
    expect(accepted.status).toBe(307)
    expect(accepted.headers.get('location')).toBe('http://localhost/fr/about')

    const defaulted = middleware(new NextRequest('http://localhost/about'))
    expect(defaulted.status).toBe(307)
    expect(defaulted.headers.get('location')).toBe('http://localhost/en/about')
    expect(defaulted.headers.get('set-cookie')).toContain('NEXT_LOCALE=en')

    const prefixed = middleware(new NextRequest('http://localhost/fr/about'))
    expect(prefixed.status).toBe(200)
    expect(prefixed.headers.get('set-cookie')).toContain('NEXT_LOCALE=fr')
  })
})
