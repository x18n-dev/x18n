import type { CheckSetting, JsonValue, UserConfig } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { allChecks } from '../src/checks'
import { doubleBraces, icu, nesting, placeholders } from '../src/placeholders'
import { createTestProject, json } from './_utils'

describe('built-in check ids', () => {
  // Bare ids that shipped before the `x18n:` prefix convention. Do not add new ids here.
  const legacyIds = [
    'dynamic-key',
    'empty-translation',
    'glossary',
    'hard-string',
    'identical-to-source',
    'invalid-syntax',
    'key-conflict',
    'key-style',
    'locale-code-conflict',
    'missing-key',
    'missing-translation',
    'param-mismatch',
    'placeholder-mismatch',
    'redundant-translation',
    'review-changes-requested',
    'stale-translation',
    'unused-key',
  ]

  it('prefixes every built-in check except the legacy ids', () => {
    const bare = allChecks.map(check => check.id).filter(id => !id.startsWith('x18n:')).sort()
    expect(bare).toEqual(legacyIds)
  })
})

describe('x18n:required-locales', () => {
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
        'x18n:required-locales': requireLocales(['fr', 'fr']),
      },
    })
    const diagnostics = () => project.analyze().diagnostics.filter(d => d.code === 'x18n:required-locales')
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
        code: 'x18n:required-locales',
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
        'x18n:required-locales': requireLocales(['en', 'fr-CA', 'zh-CN', 'custom']),
      },
    })
    const { diagnostics } = project.analyze()
    expect(diagnostics.some(d => d.code === 'invalid-resource')).toBe(true)
    expect(diagnostics.filter(d => d.code === 'x18n:required-locales').map(d => d.locale)).toEqual(['en', 'fr-CA', 'zh-CN'])
  })

  it('reports filter conflicts as errors and checks the other locales', async () => {
    const { project } = await createTestProject({}, {
      sourceLocale: 'en',
      locales: ['en', 'fr', 'ja'],
      ignoreLocales: ['fr'],
      checks: {
        'x18n:required-locales': requireLocales(['fr', 'de', 'ja']),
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
        'x18n:required-locales': requireLocales(['fr']),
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

  it('names the layer of each ignored code, not of the last writer of the list', async () => {
    const config: UserConfig = {
      sourceLocale: 'en',
      locales: ['en', 'fr', 'ja'],
      checks: {
        'x18n:required-locales': requireLocales(['fr', 'ja', 'de']),
      },
    }
    // The project config writes the list after the root config, which hides where `fr` came from.
    const inProject = await createTestProject({}, {
      ...config,
      ignoreLocales: ['ja'],
    }, {
      ignoreLocales: ['fr'],
    })
    expect(inProject.project.analyze().diagnostics.map(d => d.message)).toEqual([
      'Required locale "fr" is excluded by "ignoreLocales" set in the root config.',
      'Required locale "ja" is excluded by "ignoreLocales".',
      'Required locale "de" is excluded by "locales".',
    ])

    // A plugin config hook adds `fr`, then the root config writes the list after it.
    const afterPlugin = await createTestProject({}, {
      ...config,
      plugins: [
        {
          name: 'acme',
          config(draft) {
            draft.ignoreLocales = [...draft.ignoreLocales, 'fr']
          },
        },
      ],
    }, {
      ignoreLocales: ['ja'],
    })
    expect(afterPlugin.project.analyze().diagnostics.map(d => d.message)).toEqual([
      'Required locale "fr" is excluded by "ignoreLocales" set by the plugin acme.',
      'Required locale "ja" is excluded by "ignoreLocales" set in the root config.',
      'Required locale "de" is excluded by "locales".',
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
        checks: { 'x18n:required-locales': setting },
      })
      expect(project.analyze().diagnostics).toEqual([
        {
          code: 'x18n:required-locales',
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

  it('reports a block message missing in a locale another component holds the same key in', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({}),
      'src/locales/de.json': json({}),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n({ useScope: 'local' })
</script>
<template><h2>{{ t('title') }}</h2></template>
<i18n locale="en">
{ "title": "Sale" }
</i18n>
`,
      'src/components/Footer.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n({ useScope: 'local' })
</script>
<template><h2>{{ t('title') }}</h2></template>
<i18n locale="en">
{ "title": "Contacts" }
</i18n>
<i18n locale="de">
{ "title": "Kontakt" }
</i18n>
`,
    })
    expect(p.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation').map(d => [d.key, d.file, d.message])).toEqual([
      ['title', 'src/components/Banner.vue', '"title" is missing in de.'],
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

  it('fixes a shared unused key without deleting the block message of the same name', async () => {
    const { project: p, files } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ shared: 'Shared', dead: 'Dead' }),
      'src/locales/de.json': json({ shared: 'Geteilt', dead: 'Tot' }),
      'src/Hello.vue': component(`const { t } = useI18n({ useScope: 'local' })`, `{\n  "hello": "Hi",\n  "dead": "Block dead"\n}`),
    })
    const unused = p.analyze().diagnostics.filter(d => d.code === 'unused-key' && d.file === undefined)
    expect(unused.map(d => d.key)).toEqual(['dead'])
    const fixes = p.planFixes(unused, { unsafe: true })
    expect(fixes.skipped).toEqual([])
    await p.apply(fixes.plan)
    expect(p.message('dead', 'en')).toBeUndefined()
    expect(p.message('dead', 'de')).toBeUndefined()
    expect(p.message('dead', 'en', 'src/Hello.vue')?.value).toBe('Block dead')
    expect(files.get('src/locales/en.json')).not.toContain('"dead"')
    expect(files.get('src/locales/de.json')).not.toContain('"dead"')
    expect(files.get('src/Hello.vue')).toContain('"dead": "Block dead"')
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

  it('fixes a missing key in the layer the call reads', async () => {
    const { project: p, files } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ title: 'App' }),
      'src/locales/de.json': json({ title: 'App de' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p><p>{{ $t(\'new-global\') }}</p></template>\n',
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p><p>{{ t('new-local') }}</p></template>
<i18n locale="en">
{ "title": "Hi" }
</i18n>
<i18n locale="de">
{ "title": "Hallo" }
</i18n>
`,
    })
    const missing = p.analyze().diagnostics.filter(d => d.code === 'missing-key')
    const local = missing.find(d => d.key === 'new-local')!
    const global = missing.find(d => d.key === 'new-global')!
    expect(local.fixes[0]!.ops).toMatchObject([
      {
        type: 'set',
        key: 'new-local',
        locale: 'en',
        value: '',
        file: 'src/Hello.vue',
      },
    ])
    expect(global.fixes[0]!.ops).toMatchObject([
      {
        type: 'set',
        key: 'new-global',
        locale: 'en',
        value: '',
      },
    ])
    expect((global.fixes[0]!.ops[0] as { file?: string }).file).toBeUndefined()

    const fixes = p.planFixes(missing)
    expect(fixes.skipped).toEqual([])
    await p.apply(fixes.plan)
    // The local call's key joins its own block; the shared file gains only the global call's key.
    expect(p.message('new-local', 'en', 'src/Hello.vue')?.value).toBe('')
    expect(p.message('new-local', 'en')).toBeUndefined()
    expect(p.message('new-global', 'en')?.value).toBe('')
    expect(p.message('new-global', 'en', 'src/Hello.vue')).toBeUndefined()
    expect(files.get('src/locales/en.json')).not.toContain('new-local')
    expect(files.get('src/Hello.vue')).toContain('new-local')
  })

  it('fixes a missing block locale in the component, not the shared files', async () => {
    const { project: p, files } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/locales/de.json': json({ shared: 'Geteilt' }),
      'src/Global.vue': '<template><p>{{ $t(\'shared\') }}</p></template>\n',
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('only-en') }}</p></template>
<i18n locale="en">
{ "only-en": "Only English" }
</i18n>
`,
    })
    const diagnostics = p.analyze().diagnostics.filter(d => d.code === 'missing-translation')
    expect(diagnostics.map(d => [d.key, d.file])).toEqual([
      ['only-en', 'src/Hello.vue'],
    ])
    const diagnostic = diagnostics[0]!
    expect(diagnostic.fixes.map(f => f.level)).toEqual(['safe', 'safe'])
    expect(diagnostic.fixes[0]!.ops).toMatchObject([
      {
        type: 'set',
        key: 'only-en',
        locale: 'de',
        value: '',
        file: 'src/Hello.vue',
      },
    ])
    const sharedEn = files.get('src/locales/en.json')
    const sharedDe = files.get('src/locales/de.json')
    const fixes = p.planFixes(diagnostics)
    expect(fixes.skipped).toEqual([])
    await p.apply(fixes.plan)
    expect(files.get('src/locales/en.json')).toBe(sharedEn)
    expect(files.get('src/locales/de.json')).toBe(sharedDe)
    expect(files.get('src/Hello.vue')).toContain('<i18n locale="de">')
    expect(p.message('only-en', 'de', 'src/Hello.vue')?.value).toBe('')
    expect(p.message('only-en', 'de')).toBeUndefined()
    expect(p.analyze().diagnostics.filter(d => d.code === 'missing-translation')).toEqual([])
  })

  it('treats a message as present in a locale when the shared layer holds it', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ title: 'App' }),
      'src/locales/de.json': json({ title: 'App de' }),
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p></template>
<i18n locale="en">
{ "title": "Hi" }
</i18n>
`,
    })
    const analysis = p.analyze()
    // The block holds en only; the shared layer holds de, so the message is present in de.
    expect(analysis.coverage.find(c => c.locale === 'de')!.missing).not.toContain('title')
    expect(analysis.diagnostics.filter(d => d.code === 'missing-translation')).toEqual([])
  })

  it('fixes a redundant shared translation without deleting the block message of the same name', async () => {
    const { project: p, files } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ title: 'App' }),
      'src/locales/de.json': json({ title: 'App' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n',
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p></template>
<i18n locale="en">
{ "title": "Block" }
</i18n>
<i18n locale="de">
{ "title": "Block DE" }
</i18n>
`,
    }, {
      localeFallbacks: { de: 'en' },
    })
    const redundant = p.analyze().diagnostics.filter(d => d.code === 'redundant-translation' && d.file === undefined)
    expect(redundant.map(d => [d.key, d.locale])).toEqual([
      ['title', 'de'],
    ])
    const fixes = p.planFixes(redundant, { unsafe: true })
    expect(fixes.skipped).toEqual([])
    await p.apply(fixes.plan)
    expect(p.message('title', 'de')).toBeUndefined()
    expect(p.message('title', 'en')?.value).toBe('App')
    expect(p.message('title', 'de', 'src/Hello.vue')?.value).toBe('Block DE')
    expect(files.get('src/locales/de.json')).not.toContain('"title"')
    expect(files.get('src/Hello.vue')).toContain('"title": "Block DE"')
  })

  it('reads redundant-translation and identical-to-source in the block layer', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ title: 'App', hi: 'Hello' }),
      'src/locales/de.json': json({ title: 'App de', hi: 'Hallo' }),
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p><p>{{ t('hi') }}</p></template>
<i18n locale="en">
{ "title": "Block", "hi": "Hi block" }
</i18n>
<i18n locale="de">
{ "title": "Block", "hi": "Hallo block" }
</i18n>
`,
    }, {
      localeFallbacks: { de: 'en' },
      checks: {
        'identical-to-source': 'warning',
        'redundant-translation': 'warning',
      },
    })
    const diagnostics = p.analyze().diagnostics
    expect(diagnostics.filter(d => d.code === 'redundant-translation').map(d => [d.key, d.locale, d.file])).toEqual([
      ['title', 'de', 'src/Hello.vue'],
    ])
    expect(diagnostics.filter(d => d.code === 'identical-to-source').map(d => [d.key, d.locale, d.file])).toEqual([
      ['title', 'de', 'src/Hello.vue'],
    ])
  })

  it('compares params of the shared and block messages of one key against their own placeholders', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ greet: 'Hello {user}' }),
      'src/Global.vue': '<template><p>{{ $t(\'greet\', { name: \'Ada\' }) }}</p><p>{{ $t(\'greet\', { user: \'Ada\' }) }}</p></template>\n',
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('greet', { user: 'Ada' }) }}</p><p>{{ t('greet', { name: 'Ada' }) }}</p></template>
<i18n locale="en">
{ "greet": "Hi {name}" }
</i18n>
`,
    })
    const problems = p.analyze().diagnostics.filter(d => d.code === 'param-mismatch')
    expect(problems.map(d => [d.location?.path, d.message]).sort()).toEqual([
      ['src/Global.vue', 'The params of "greet" differ from its placeholders in en: missing user; unused name.'],
      ['src/Hello.vue', 'The params of "greet" differ from its placeholders in en: missing name; unused user.'],
    ])
  })

  it('compares params against the placeholders of the block source', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ greet: 'Hello {user}' }),
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('greet', { name: 'Ada' }) }}</p><p>{{ t('greet', { user: 'Ada' }) }}</p></template>
<i18n locale="en">
{ "greet": "Hi {name}" }
</i18n>
`,
    })
    const problems = p.analyze().diagnostics.filter(d => d.code === 'param-mismatch')
    // The first call matches the block source; the second compares against the block's {name}, not the shared {user}.
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatchObject({
      key: 'greet',
      message: 'The params of "greet" differ from its placeholders in en: missing name; unused user.',
      location: { path: 'src/Hello.vue' },
    })
  })

  it('checks linked messages of a block against its own layer and the shared layer', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ shared: 'Shared', sharedBad: '@:local' }),
      'src/Banner.vue': `<template><p>{{ $t('local') }}</p></template>
<i18n locale="en">
{ "local": "Local", "good": "@:local", "goodShared": "@:shared", "badMissing": "@:missing", "cross": "@:other" }
</i18n>
`,
      'src/Footer.vue': '<template><p>{{ $t(\'other\') }}</p></template>\n<i18n locale="en">\n{ "other": "Other" }\n</i18n>\n',
    })
    expect(p.analyze().diagnostics.filter(d => d.code === 'invalid-syntax').map(d => [d.key, d.file]).sort()).toEqual([
      ['badMissing', 'src/Banner.vue'],
      ['cross', 'src/Banner.vue'],
      ['sharedBad', undefined],
    ])
  })

  it('checks key-style of a block key and names the file', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ goodKey: 'Good' }),
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('goodKey') }}</p><p>{{ t('Bad_Key') }}</p></template>
<i18n locale="en">
{ "goodKey": "Block good", "Bad_Key": "Bad" }
</i18n>
`,
    }, {
      checks: {
        'key-style': [
          'warning',
          { case: 'camel' },
        ],
      },
    })
    expect(p.analyze().diagnostics.filter(d => d.code === 'key-style').map(d => [d.key, d.file])).toEqual([
      ['Bad_Key', 'src/Hello.vue'],
    ])
  })

  it('checks glossary terms in the block layer', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ title: 'Acme App' }),
      'src/locales/de.json': json({ title: 'Acme GmbH App' }),
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p></template>
<i18n locale="en">
{ "title": "Acme Banner" }
</i18n>
<i18n locale="de">
{ "title": "Acme Banner DE" }
</i18n>
`,
    }, {
      glossary: [
        {
          term: 'Acme',
          translations: { de: 'Acme GmbH' },
        },
      ],
    })
    expect(p.analyze().diagnostics.filter(d => d.code === 'glossary').map(d => [d.key, d.locale, d.file])).toEqual([
      ['title', 'de', 'src/Hello.vue'],
    ])
  })

  it('omits file from the fix ops of a shared missing-translation', async () => {
    const { project: p } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ title: 'App' }),
      'src/locales/de.json': '{}\n',
    })
    const diagnostic = p.analyze().diagnostics.find(d => d.code === 'missing-translation')!
    expect(diagnostic.file).toBeUndefined()
    for (const fix of diagnostic.fixes) {
      for (const op of fix.ops)
        expect(Object.hasOwn(op, 'file')).toBe(false)
    }
  })

  it('does not misreport fallback-locale messages in checks', async () => {
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': json({
        greet: 'Hello {name}',
        brand: 'Acme App',
        onlyEn: 'Only EN',
      }),
      'locales/fr.json': json({
        greet: 'Bonjour {wrong}',
        brand: 'Acme App FR',
      }),
      'locales/fr-CA.json': '{}',
      'locales/de.json': '{}',
    }, {
      sourceLocale: 'en',
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      localeFallbacks: {
        'fr-CA': 'fr',
        'en': 'de',
        'de': 'en',
      },
      glossary: [
        {
          term: 'Acme',
          translations: { 'fr-CA': 'Acme CA' },
        },
      ],
      checks: {
        'identical-to-source': 'warning',
        'redundant-translation': 'warning',
      },
    })
    const { diagnostics } = project.analyze()
    expect(diagnostics.filter(d => d.code === 'placeholder-mismatch').map(d => [d.key, d.locale])).toEqual([
      ['greet', 'fr'],
    ])
    expect(diagnostics.filter(d => d.code === 'glossary')).toEqual([])
    expect(diagnostics.filter(d => d.code === 'redundant-translation')).toEqual([])
    expect(diagnostics.filter(d => d.code === 'identical-to-source')).toEqual([])
  })
})

describe('glossary Unicode boundary and case-folding edge cases', () => {
  it('enforces whole-word boundaries, unspaced scripts, forms, note-only entries, and Unicode simple case folding', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({
        whole: 'Go Home now',
        compound: 'Open Homepage',
        brand: 'Use x18n everywhere',
        longS: 'Pre\u017Fs enter',
        greek: 'Value \u03C3 here',
        micro: 'Unit \u00B5m',
        cjk: 'Use key',
        multi: 'Home with x18n',
      }),
      'locales/de.json': json({
        whole: 'Startseite jetzt',
        compound: 'Homepage oeffnen',
        brand: 'Nutze X18N ueberall',
        longS: 'Druecken',
        greek: 'Wert \u03C2 hier',
        micro: 'Einheit \u03BCm',
        cjk: 'Taste',
        multi: 'Startseite ohne Name',
      }),
      'locales/ko.json': json({
        whole: '홈으로',
        compound: '홈페이지',
        brand: 'x18n에 오신 것을 환영합니다',
        longS: '누르세요',
        greek: '\u03C3 값',
        micro: '\u03BCm 단위',
        cjk: '키를 누르세요',
        multi: '홈으로 x18n',
      }),
      'locales/nb.json': json({
        whole: 'Hjem',
        compound: 'Hjemmeside',
        brand: 'Bruk x18n',
        longS: 'Trykk datoene',
        greek: '\u03C3 verdi',
        micro: '\u03BCm',
        cjk: 'Tast',
        multi: 'Hjem x18n',
      }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      glossary: [
        { term: 'noteOnly', note: 'Informational entry without translations or doNotTranslate.' },
        {
          term: 'Home',
          translations: { de: 'Zuhause', ko: '홈', nb: 'Hjem' },
        },
        { term: 'x18n', doNotTranslate: true },
        {
          term: 'Press',
          translations: { de: 'Druecken', nb: 'datoen' },
          forms: {
            nb: ['datoen'],
          },
        },
        {
          term: '\u03C3',
          translations: { de: '\u03C3', ko: '\u03C3', nb: '\u03C3' },
        },
        {
          term: '\u00B5m',
          translations: { de: '\u00B5m', ko: '\u00B5m', nb: '\u00B5m' },
        },
        {
          term: 'key',
          translations: { ko: '키' },
        },
      ],
    })
    const diags = project.analyze().diagnostics.filter(d => d.code === 'glossary').map(d => `${d.locale}:${d.key}:${d.message}`)
    // Whole-word, unspaced-script, form-prefix, and Unicode `/iu` simple case-folding checks all pass except `whole` and `multi` in `de`.
    expect(diags).toEqual([
      'de:whole:"whole" in de should use "Zuhause" for "Home".',
      'de:multi:"multi" in de should use "Zuhause" for "Home".',
      'de:multi:"multi" in de should use "x18n" for "x18n".',
    ])
  })
})

describe('incremental param-mismatch and invalid-syntax parity', () => {
  it('updates param-mismatch incrementally across source edits, deletes, and global locale edits', async () => {
    const initial: Record<string, string> = {
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({
        greet: 'Hello {name}',
        farewell: 'Bye {user}',
      }),
      'src/a.ts': `const { t } = useI18n()\nt('greet', { wrong: 'a' })\n`,
      'src/b.ts': `const { t } = useI18n()\nt('farewell', { other: 'b' })\n`,
    }
    const { project, files } = await createTestProject(initial)
    const parity = async () => {
      const fresh = await createTestProject(Object.fromEntries(files))
      const projDiags = project.analyze().diagnostics.filter(d => d.code === 'param-mismatch')
      const freshDiags = fresh.project.analyze().diagnostics.filter(d => d.code === 'param-mismatch')
      expect(projDiags).toEqual(freshDiags)
    }

    await parity()
    expect(project.analyze().diagnostics.filter(d => d.code === 'param-mismatch')).toHaveLength(2)

    // 1. Plain `.ts` edit fixes `src/a.ts` while leaving `src/b.ts` untouched.
    files.set('src/a.ts', `const { t } = useI18n()\nt('greet', { name: 'a' })\n`)
    await project.update([
      { type: 'change', path: 'src/a.ts' },
    ])
    await parity()
    expect(project.analyze().diagnostics.filter(d => d.code === 'param-mismatch').map(d => d.location?.path)).toEqual(['src/b.ts'])

    // 2. Global `en.json` value-only edit changes placeholder of `greet`, introducing a mismatch in `src/a.ts`.
    files.set('src/locales/en.json', json({
      greet: 'Hello {name} ({target})',
      farewell: 'Bye {user}',
    }))
    await project.update([
      { type: 'change', path: 'src/locales/en.json' },
    ])
    await parity()
    expect(project.analyze().diagnostics.filter(d => d.code === 'param-mismatch')).toHaveLength(2)

    // 3. Delete `src/b.ts` removes only its diagnostics.
    files.delete('src/b.ts')
    await project.update([
      { type: 'delete', path: 'src/b.ts' },
    ])
    await parity()
    expect(project.analyze().diagnostics.filter(d => d.code === 'param-mismatch').map(d => d.location?.path)).toEqual(['src/a.ts'])
  })

  it('updates param-mismatch cleanly when fallbackNS aliases a source message', async () => {
    const initial: Record<string, string> = {
      'package.json': json({
        dependencies: { i18next: '*' },
      }),
      'locales/en/common.json': json({
        shared: 'Hello {{name}}',
      }),
      'locales/en/feature.json': json({
        own: 'Own',
      }),
      'src/app.ts': `const { t } = useTranslation('feature')\nt('shared', { name: 'Ada' })\n`,
    }
    const config: UserConfig = {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      namespace: {
        default: 'common',
        fallback: ['common'],
        separator: ':',
      },
    }
    const { project, files } = await createTestProject(initial, config)
    expect(project.analyze().diagnostics.filter(d => d.code === 'param-mismatch')).toEqual([])

    // Edit the fallback namespace message (`common:shared`) so `feature:shared` now misses `count`.
    files.set('locales/en/common.json', json({
      shared: 'Hello {{name}} {{count}}',
    }))
    await project.update([
      { type: 'change', path: 'locales/en/common.json' },
    ])
    const fresh = await createTestProject(Object.fromEntries(files), config)
    const diags = project.analyze().diagnostics.filter(d => d.code === 'param-mismatch')
    expect(diags).toEqual(fresh.project.analyze().diagnostics.filter(d => d.code === 'param-mismatch'))
    expect(diags).toHaveLength(1)
  })

  it('preserves exact invalid-syntax results across incremental linked-message and ICU edits', async () => {
    // 1. Linked messages (`@:key`) across global and local block edits.
    const { project, files } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({
        shared: 'Shared',
        ref: 'Plain text',
      }),
      'src/Comp.vue': `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('a') }}</p></template>\n<i18n locale="en">\n{ "a": "@:missing", "b": "ok" }\n</i18n>\n`,
    })
    const linkedIds = () => project.analyze().diagnostics.filter(d => d.code === 'invalid-syntax').map(d => [d.key, d.file])
    expect(linkedIds()).toEqual([
      ['a', 'src/Comp.vue'],
    ])

    // Value-only global edit referencing an untouched key `@:shared` must NOT produce a false positive.
    files.set('src/locales/en.json', json({
      shared: 'Shared',
      ref: 'Uses @:shared',
    }))
    await project.update([
      { type: 'change', path: 'src/locales/en.json' },
    ])
    expect(linkedIds()).toEqual([
      ['a', 'src/Comp.vue'],
    ])

    // Adding `missing` to global `en.json` must clear the error on untouched `a` in `Comp.vue`.
    files.set('src/locales/en.json', json({
      shared: 'Shared',
      ref: 'Uses @:shared',
      missing: 'Now defined',
    }))
    await project.update([
      { type: 'change', path: 'src/locales/en.json' },
    ])
    expect(linkedIds()).toEqual([])

    // 2. ICU syntax validator error introduced and cleared via incremental global value-only edits.
    const icuTest = await createTestProject({
      'locales/en.json': json({ msg: 'Hello {name}', other: 'Safe' }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      plugins: [
        placeholders(icu),
      ],
    })
    expect(icuTest.project.analyze().diagnostics.filter(d => d.code === 'invalid-syntax')).toEqual([])

    icuTest.files.set('locales/en.json', json({ msg: 'Hello {name', other: 'Safe' }))
    await icuTest.project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    expect(icuTest.project.analyze().diagnostics.filter(d => d.code === 'invalid-syntax')).toHaveLength(1)

    icuTest.files.set('locales/en.json', json({ msg: 'Hello {name}', other: 'Safe' }))
    await icuTest.project.update([
      { type: 'change', path: 'locales/en.json' },
    ])
    expect(icuTest.project.analyze().diagnostics.filter(d => d.code === 'invalid-syntax')).toEqual([])
  })
})

describe('x18n:missing-translation per message layer', () => {
  it('reports a target missing when its fallback locale holds only an empty message', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({ title: 'Hello' }),
      'locales/de.json': json({ title: '' }),
      'locales/fr.json': '{}\n',
    }, {
      sourceLocale: 'en',
      locales: ['en', 'de', 'fr'],
      localeFallbacks: { fr: 'de' },
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.analyze().coverage.find(c => c.locale === 'fr')!.missing).toEqual(['title'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation').map(d => [d.key, d.message])).toEqual([
      ['title', '"title" is missing in fr.'],
    ])
  })

  it('does not report a removed array tombstone as missing', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({
        list: ['A', ''],
        note: 'N',
      }),
      'locales/de.json': json({
        list: ['a'],
        note: 'N-de',
      }),
    }, {
      sourceLocale: 'en',
      locales: ['en', 'de'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation')).toEqual([])
  })

  it('reports a shared src layer missing a locale even when one host has it in another block', async () => {
    const component = (extra: string) => `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
useI18n({ useScope: 'local' })
</script>
<template><i18n-t keypath="k" /></template>
<i18n locale="en" src="./shared.json"></i18n>
${extra}`
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({}),
      'src/locales/de.json': json({}),
      'src/shared.json': json({ k: 'Shared' }),
      'src/A.vue': component('<i18n locale="de">\n{ "k": "A DE" }\n</i18n>\n'),
      'src/B.vue': component(''),
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation').map(d => [d.key, d.file, d.message])).toEqual([
      ['k', 'src/A.vue', '"k" is missing in de.'],
    ])
  })
})
