import type { CheckSetting, JsonValue, UserConfig } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { doubleBraces, nesting, placeholders } from '../src/placeholders'
import { createTestProject, json } from './_utils'

describe('required-locales', () => {
  function requireLocales(locales: JsonValue): CheckSetting {
    return [
      'warning',
      { locales },
    ]
  }

  it('leaves the locale filter alone by default, even in strict mode', async () => {
    const { project } = await createTestProject({}, {
      locales: ['fr'],
      strict: true,
    })
    expect(project.analyze().diagnostics).toEqual([])
  })

  it('reports a locale only while its last resource is gone', async () => {
    const { project, files } = await createTestProject({
      'locales/en/common.json': json({ save: 'Save' }),
      'locales/fr/common.json': json({ save: 'Enregistrer' }),
      'locales/fr/shop.json': '{}',
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      checks: {
        'required-locales': requireLocales(['fr', 'fr']),
      },
    })
    const diagnostics = () => project.analyze().diagnostics.filter(d => d.code === 'required-locales')
    expect(diagnostics()).toEqual([])

    files.delete('locales/fr/common.json')
    await project.update([
      { type: 'delete', path: 'locales/fr/common.json' },
    ])
    expect(diagnostics()).toEqual([])
    expect(project.analyze().diagnostics.some(d => d.code === 'missing-translation')).toBe(true)

    files.delete('locales/fr/shop.json')
    await project.update([
      { type: 'delete', path: 'locales/fr/shop.json' },
    ])
    expect(diagnostics()).toEqual([
      {
        code: 'required-locales',
        locale: 'fr',
        severity: 'warning',
        message: 'No resource found for required locale "fr".',
        fixes: [],
      },
    ])
    expect(project.locales).toEqual(['en'])
    expect(project.analyze().coverage.map(c => c.locale)).toEqual(['en'])

    files.set('locales/fr/common.json', '{}')
    await project.update([
      { type: 'create', path: 'locales/fr/common.json' },
    ])
    expect(diagnostics()).toEqual([])
  })

  it('matches exact resource codes even for the source locale and locales with fallbacks', async () => {
    const { project } = await createTestProject({
      'locales/fr.json': '{}',
      'locales/zh_CN.json': '{}',
      'locales/custom.json': '{',
    }, {
      sourceLocale: 'en',
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      localeFallbacks: { 'fr-CA': 'fr' },
      checks: {
        'required-locales': requireLocales(['en', 'fr-CA', 'zh-CN', 'custom']),
      },
    })
    const { diagnostics } = project.analyze()
    expect(diagnostics.some(d => d.code === 'invalid-resource')).toBe(true)
    expect(diagnostics.filter(d => d.code === 'required-locales').map(d => d.locale)).toEqual(['en', 'fr-CA', 'zh-CN'])
  })

  it('reports filter conflicts as errors and checks the other locales', async () => {
    const { project } = await createTestProject({}, {
      sourceLocale: 'en',
      locales: ['en', 'fr', 'ja'],
      ignoreLocales: ['fr'],
      checks: {
        'required-locales': requireLocales(['fr', 'de', 'ja']),
      },
    })
    expect(project.analyze().diagnostics.map(d => [d.locale, d.severity, d.message])).toEqual([
      ['fr', 'error', 'Required locale "fr" is excluded by "ignoreLocales".'],
      ['de', 'error', 'Required locale "de" is excluded by "locales".'],
      ['ja', 'warning', 'No resource found for required locale "ja".'],
    ])
  })

  it('names the root config or plugin that sets the filter', async () => {
    const config: UserConfig = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      checks: {
        'required-locales': requireLocales(['fr']),
      },
    }
    const inRoot = await createTestProject({}, config, {
      ignoreLocales: ['fr'],
    })
    expect(inRoot.project.analyze().diagnostics.map(d => d.message)).toEqual([
      'Required locale "fr" is excluded by "ignoreLocales" set in the root config.',
    ])

    const inPlugin = await createTestProject({
      'locales/fr.json': '{}',
    }, {
      ...config,
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      plugins: [
        {
          name: 'acme',
          config(draft) {
            draft.ignoreLocales = [...draft.ignoreLocales, 'fr']
          },
        },
      ],
    })
    expect(inPlugin.project.analyze().diagnostics.map(d => d.message)).toEqual([
      'Required locale "fr" is excluded by "ignoreLocales" set by the plugin acme.',
    ])
  })

  it('rejects an invalid list once without reporting partial results', async () => {
    const settings: CheckSetting[] = [
      'warning',
      requireLocales([]),
      requireLocales('fr'),
      requireLocales(['fr', '']),
      requireLocales(['fr', 123]),
    ]
    for (const setting of settings) {
      const { project } = await createTestProject({}, {
        checks: { 'required-locales': setting },
      })
      expect(project.analyze().diagnostics).toEqual([
        {
          code: 'required-locales',
          severity: 'error',
          message: 'Expected "locales" to be a non-empty array of non-empty strings.',
          fixes: [],
        },
      ])
    }
  })
})

async function identical(source: Record<string, string>, target: Record<string, string>, config: UserConfig = {}, locale = 'de'): Promise<string[]> {
  const { project } = await createTestProject({
    'locales/en.json': json(source),
    [`locales/${locale}.json`]: json(target),
  }, {
    resources: [
      { pattern: 'locales/{locale}.json' },
    ],
    plugins: [
      placeholders(doubleBraces, nesting),
    ],
    checks: { 'identical-to-source': 'warning' },
    ...config,
  })
  return project.analyze().diagnostics.filter(d => d.code === 'identical-to-source').map(d => `${d.locale}:${d.key}`)
}

describe('identical-to-source', () => {
  it('reports at info by default', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({ save: 'Save' }),
      'locales/de.json': json({ save: 'Save' }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'identical-to-source').map(d => [d.key, d.severity])).toEqual([
      ['save', 'info'],
    ])
  })

  it('reports a value copied from the source locale', async () => {
    const values = {
      save: 'Save',
      count: '{{count}} items',
      html: '<0>Read more</0>',
      plural: '{count, plural, one {# item} other {# items}}',
    }
    expect(await identical(values, values)).toEqual([
      'de:save',
      'de:count',
      'de:html',
      'de:plural',
    ])
    expect(await identical({ save: 'Save' }, { save: 'Speichern' })).toEqual([])
  })

  it('skips locales of the source language', async () => {
    expect(await identical({ color: 'Color' }, { color: 'Color' }, {}, 'en-GB')).toEqual([])
    expect(await identical({ color: 'Color' }, { color: 'Color' }, {}, 'en_US')).toEqual([])
  })

  it('skips values without letters once placeholders, references and tags are removed', async () => {
    const values = {
      count: '{{count}}',
      percent: '100 %',
      tag: '<0/>',
      ref: '$t(common.save)',
      mix: '{{a}} / {{b}}',
      time: '12:30',
    }
    expect(await identical(values, values)).toEqual([])
  })

  it('skips URLs and e-mail addresses', async () => {
    const values = {
      site: 'https://x18n.dev/docs',
      www: 'www.example.com',
      mail: 'hello@x18n.dev',
      mailto: 'mailto:hello@x18n.dev',
    }
    expect(await identical(values, values)).toEqual([])
  })

  it('skips short all-caps words', async () => {
    const values = {
      ok: 'OK',
      faq: 'FAQ',
      pdf: 'PDF {{size}}',
      long: 'UNSAVED',
    }
    expect(await identical(values, values)).toEqual(['de:long'])
  })

  it('skips do-not-translate glossary terms', async () => {
    const values = { name: 'x18n', other: 'Acme' }
    expect(await identical(values, values, {
      glossary: [
        { term: 'x18n', doNotTranslate: true },
        {
          term: 'Acme',
          translations: { de: 'Acme GmbH' },
        },
      ],
    })).toEqual(['de:other'])
  })
})

describe('a message of a component block', () => {
  function component(script: string, block: string): string {
    return `<script setup lang="ts">\n${script}\n</script>\n<template><p>{{ t('hello') }}</p><p>{{ t('shared') }}</p></template>\n<i18n locale="en">\n${block}\n</i18n>\n`
  }

  async function project(): Promise<ReturnType<typeof createTestProject> extends Promise<infer T> ? T : never> {
    return createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ shared: 'Shared', dead: 'Dead' }),
      'src/locales/de.json': json({ shared: 'Geteilt', dead: 'Tot' }),
      'src/Hello.vue': component(`const { t } = useI18n({ useScope: 'local' })`, `{\n  "hello": "Hi",\n  "dead": "Block dead"\n}`),
    })
  }

  it('is present, not missing, in the locale its block holds', async () => {
    const { project: p } = await project()
    const analysis = p.analyze()
    const en = analysis.coverage.find(c => c.locale === 'en')!
    const de = analysis.coverage.find(c => c.locale === 'de')!
    expect(en.missing).not.toContain('hello')
    // The block holds `en` only, so a target locale still needs the message.
    expect(de.missing).toContain('hello')
    expect(analysis.diagnostics.filter(d => d.code === 'missing-translation').map(d => [d.key, d.file])).toEqual([
      ['hello', 'src/Hello.vue'],
    ])
  })

  it('is unused in the layer nothing reads, not only in the spelling', async () => {
    const { project: p } = await project()
    const analysis = p.analyze()
    // Both layers hold `dead` and no call reads either; only the block is listed as unused for `hello`.
    expect(analysis.unused).toEqual(['dead'])
    expect(analysis.unusedMessages).toEqual([
      { key: 'dead', file: undefined },
      { key: 'dead', file: 'src/Hello.vue' },
    ])
    expect(analysis.diagnostics.filter(d => d.code === 'unused-key').map(d => [d.key, d.file, d.message])).toEqual([
      ['dead', 'src/Hello.vue', '"dead" in src/Hello.vue is not used.'],
      ['dead', undefined, '"dead" is not used.'],
    ])
  })

  it('reports the shared message a block shadows, when nothing reads it', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/Hello.vue': component(`const { t } = useI18n({ useScope: 'local' })`, `{\n  "hello": "Hi",\n  "shared": "Block shared"\n}`),
    })
    const analysis = p.analyze()
    // The call reads the block, so the shared message of the same spelling is not read anywhere.
    expect(analysis.unused).toEqual([])
    expect(analysis.unusedMessages).toEqual([
      { key: 'shared', file: undefined },
    ])
  })

  it('locates a message diagnostic in the block that holds it', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ hello: 'Hi' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('hello') }}</p></template>\n<i18n locale="en">\n{\n  "hello": ""\n}\n</i18n>\n`,
    })
    // The shared `hello` is a different message, so the diagnostic names the block and points at it.
    expect(p.analyze().diagnostics.filter(d => d.code === 'empty-translation').map(d => [d.key, d.file, d.location?.path])).toEqual([
      ['hello', 'src/Hello.vue', 'src/Hello.vue'],
    ])
  })

  it('checks the placeholders and duplicates of a block in its own layer', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ hi: 'Hello {name}' }),
      'src/locales/de.json': json({ hi: 'Hallo {name}' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('hi') }}</p></template>\n<i18n locale="en">\n{ "hi": "Hello {name}", "a": "A one" }\n</i18n>\n<i18n locale="en">\n{ "a": "A two" }\n</i18n>\n<i18n locale="de">\n{ "hi": "Hallo" }\n</i18n>\n`,
    })
    const diagnostics = p.analyze().diagnostics
    // The block's own de message lacks the placeholder of the block's en message.
    expect(diagnostics.filter(d => d.code === 'placeholder-mismatch').map(d => [d.key, d.file])).toEqual([
      ['hi', 'src/Hello.vue'],
    ])
    // A duplicate inside the component names the file that owns it.
    expect(diagnostics.filter(d => d.code === 'key-conflict').map(d => [d.key, d.file])).toEqual([
      ['a', 'src/Hello.vue'],
    ])
  })
})
