import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { gravityUiAdapter } from './adapters/gravity-ui'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'
import { createRuntime } from './support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function messageText(project: Project, key: string, locale: string): string | undefined {
  const value = project.message(key, locale)?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('gravity-ui keysets', () => {
  it('matches keyset lookup and fallback language', async () => {
    const appEn = {
      title: 'Title EN',
      fallback: 'Fallback EN',
    }
    const otherEn = {
      title: 'Other EN',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: 'en' as const,
      messages: {
        en: {},
        fr: {},
      },
      keysets: {
        en: {
          app: appEn,
          other: otherEn,
        },
        fr: {
          app: {},
          other: {},
        },
      },
      config: {
        resources: [
          { pattern: 'src/i18n-keysets/{namespaces}/{locale}.json' },
        ],
      },
      files: {
        'src/i18n-keysets/app/en.json': json(appEn),
        'src/i18n-keysets/app/fr.json': json({}),
        'src/i18n-keysets/other/en.json': json(otherEn),
        'src/i18n-keysets/other/fr.json': json({}),
      },
    }
    const project = await fixtureProject(gravityUiAdapter, fixture)
    const runtime = await createRuntime(gravityUiAdapter, fixture)
    expect(project.keys().sort()).toEqual([
      'app.fallback',
      'app.title',
      'other.title',
    ])

    const expectSame = async (key: string, keyset: string, locale: string, expected: string | undefined): Promise<void> => {
      const x18n = messageText(project, key, locale)
      const result = await runtime.render({
        key: key.slice(keyset.length + 1),
        locale,
        keyset,
      })
      expect(result.missing, `${keyset}:${key} missing state`).toBe(x18n === undefined)
      expectConformance({
        capability: 'keysets',
        runtime: gravityUiAdapter.id,
        version: gravityUiAdapter.version,
        detail: `${keyset}:${key}@${locale}`,
        expected,
        x18n,
        runtimeValue: result.text,
      })
    }

    await expectSame('app.title', 'app', 'en', 'Title EN')
    await expectSame('app.fallback', 'app', 'en', 'Fallback EN')
    await expectSame('other.title', 'other', 'en', 'Other EN')
    expect(project.message('app.other.title', 'en')).toBeUndefined()
    expect((await runtime.render({ key: 'other.title', locale: 'en', keyset: 'app' })).missing).toBe(true)

    const missingInFrench = new Map(project.analyze().coverage.map(item => [item.locale, item]))
    for (const [key, keyset] of [
      ['app.title', 'app'],
      ['app.fallback', 'app'],
      ['other.title', 'other'],
    ] as const) {
      const runtimeMissing = (await runtime.render({
        key: key.slice(keyset.length + 1),
        locale: 'fr',
        keyset,
      })).missing
      const x18nMissing = missingInFrench.get('fr')?.missing.includes(key) ?? true
      expectConformance({
        capability: 'lookup',
        runtime: gravityUiAdapter.id,
        version: gravityUiAdapter.version,
        detail: `${key}@fr fallback coverage`,
        expected: false,
        x18n: x18nMissing,
        runtimeValue: runtimeMissing,
      })
    }
  })
})
