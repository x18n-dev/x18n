import { VERSION } from '@angular/compiler'
import { I18NextPipe, I18NextService, NativeErrorHandlingStrategy } from 'angular-i18next'
import i18next from 'i18next'
import { describe, expect, it } from 'vitest'
import { angularI18nextAdapter } from '../adapters/angular-i18next'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

void VERSION

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('angular-i18next binding cases', () => {
  it('renders through the real I18NextService and I18NextPipe adapter', async () => {
    const translation = {
      own: 'Own EN',
    }
    const common = {
      title: 'Common EN',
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
    const project = await fixtureProject(angularI18nextAdapter, fixture)
    const runtime = await createRuntime(angularI18nextAdapter, fixture)
    const own = await runtime.render({ key: 'own', locale: 'en' })
    expectConformance({
      capability: 'lookup',
      runtime: angularI18nextAdapter.id,
      version: angularI18nextAdapter.version,
      caseId: 'lookup-angular-i18next-pipe-default-namespace',
      detail: 'I18NextPipe reads the default translation namespace',
      expected: 'Own EN',
      x18n: project.lookup('translation:own', 'en')?.value,
      runtimeValue: own.missing ? undefined : own.text,
    })
    const title = await runtime.render({
      key: 'title',
      locale: 'en',
      namespace: 'common',
    })
    expectConformance({
      capability: 'lookup',
      runtime: angularI18nextAdapter.id,
      version: angularI18nextAdapter.version,
      caseId: 'lookup-angular-i18next-pipe-common-namespace',
      detail: 'I18NextPipe prefixes the selected namespace',
      expected: 'Common EN',
      x18n: project.lookup('common:title', 'en')?.value,
      runtimeValue: title.missing ? undefined : title.text,
    })
  })

  it('prefixes scope and namespace and updates after changeLanguage', async () => {
    const service = new I18NextService(new NativeErrorHandlingStrategy(), i18next.createInstance())
    await service.init({
      lng: 'en',
      fallbackLng: false,
      defaultNS: 'translation',
      resources: {
        en: {
          translation: { plain: 'Plain EN' },
          common: {
            greeting: 'Hello {{name}}',
            nested: { greet: 'Nested EN' },
          },
        },
        de: {
          translation: { plain: 'Plain DE' },
          common: {
            greeting: 'Hallo {{name}}',
            nested: { greet: 'Nested DE' },
          },
        },
      },
      initAsync: false,
      interpolation: { escapeValue: false },
    })
    expect(service.t('plain')).toBe('Plain EN')
    const namespaced = new I18NextPipe(service as never, 'common', '')
    expect(namespaced.transform('greeting', { name: 'Ada' })).toBe('Hello Ada')
    const scoped = new I18NextPipe(service as never, 'common', 'nested')
    expect(scoped.transform('greet')).toBe('Nested EN')

    await service.changeLanguage('de')
    expect(namespaced.transform('greeting', { name: 'Ada' })).toBe('Hallo Ada')
    expect(scoped.transform('greet')).toBe('Nested DE')
  })
})
