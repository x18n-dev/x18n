import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { fluentVue } from '../src/presets/fluent-vue'
import { phpGettext } from '../src/presets/php-gettext'
import { vueI18n } from '../src/presets/vue-i18n'
import { createTestProject, json } from './_utils'

function pkg(...deps: string[]): string {
  return json({
    dependencies: Object.fromEntries(deps.map(dep => [dep, '*'])),
  })
}

function detected(project: Project): string[] {
  return project.explain().presets.filter(p => p.reason === 'detected').map(p => p.name).filter(name => name !== 'general')
}

function usedKeys(project: Project): (string | undefined)[] {
  return project.usages().map(m => m.usage.key)
}

describe('every i18n-ally framework is detected and understood', () => {
  it('ngx-translate', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        home: { title: 'Home', sub: 'Sub', save: 'Save' },
      }),
      'src/app/app.component.html': '<h1>{{ \'home.title\' | translate }}</h1>\n<p [translate]="\'home.sub\'"></p>',
      'src/app/app.component.ts': 'this.translate.instant(\'home.save\')',
    })
    expect(detected(project)).toEqual(['ngx-translate'])
    expect(usedKeys(project).sort()).toEqual(['home.save', 'home.sub', 'home.title'])
  })

  it('transloco, with read scopes', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@jsverse/transloco'),
      'src/assets/i18n/en.json': json({
        title: 'T',
        admin: { users: 'U' },
      }),
      'src/app/a.html': '<h1>{{ \'title\' | transloco }}</h1>\n<div *transloco="let t; read: \'admin\'"><p>{{ t(\'users\') }}</p></div>',
    })
    expect(detected(project)).toEqual(['transloco'])
    expect(usedKeys(project)).toEqual(['title', 'admin.users'])
    expect(project.analyze().unused).toEqual([])
  })

  it('transloco attribute directive, plain and bound', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@jsverse/transloco'),
      'src/assets/i18n/en.json': json({ intro: 'I', outro: 'O' }),
      'src/app/a.html': '<p transloco="intro"></p>\n<p [transloco]="\'outro\'"></p>',
    })
    expect(usedKeys(project)).toEqual(['intro', 'outro'])
  })

  it('next-international with scoped factories and TS locale files', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-international'),
      'locales/en.ts': 'export default {\n  hello: \'Hello {name}\',\n  settings: { title: \'Settings\' },\n} as const\n',
      'app/page.tsx': 'const t = useI18n()\nconst scopedT = useScopedI18n(\'settings\')\nt(\'hello\', { name }); scopedT(\'title\')',
    })
    expect(detected(project)).toEqual(['next-international'])
    expect(project.keys()).toEqual(['hello', 'settings.title'])
    expect(usedKeys(project)).toEqual(['hello', 'settings.title'])
  })

  it('next-translate namespaces', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-translate'),
      'locales/en/common.json': json({ title: 'T' }),
      'locales/en/home.json': json({ intro: 'I' }),
      'pages/index.tsx': 'const { t } = useTranslation(\'home\')\nt(\'intro\'); t(\'common:title\')',
    })
    expect(usedKeys(project)).toEqual(['home:intro', 'common:title'])
    expect(project.analyze().unused).toEqual([])
  })

  it('i18next-shopify nested plural forms', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@shopify/i18next-shopify', 'react-i18next'),
      'locales/en.json': json({
        cart: {
          items: { one: '{count} item', other: '{count} items' },
        },
      }),
      'src/a.tsx': 'const { t } = useTranslation()\nt(\'cart.items\', { count })',
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(detected(project)).toContain('i18next-shopify')
    expect(project.analyze().unused).toEqual([])
  })

  it('i18next-shopify: each locale needs its own plural categories', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@shopify/i18next-shopify', 'react-i18next'),
      'locales/en.json': json({
        cart: {
          items: { one: '{count} item', other: '{count} items' },
        },
      }),
      'locales/ja.json': json({
        cart: {
          items: { other: '{count} 個' },
        },
      }),
      'locales/pl.json': json({
        cart: {
          items: { one: '{count} produkt', other: '{count} produktu' },
        },
      }),
      'src/a.tsx': 'const { t } = useTranslation()\nt(\'cart.items\', { count })',
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    const missing = Object.fromEntries(project.analyze().coverage.map(c => [c.locale, c.missing]))
    expect(missing).toEqual({
      en: [],
      ja: [],
      pl: ['cart.items.few', 'cart.items.many'],
    })
  })

  it('i18n-tag tagged templates', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('es2015-i18n-tag'),
      'locales/en.json': json({ Hello: 'Hello' }),
      'src/a.js': 'const x = i18n`Hello`',
    })
    expect(usedKeys(project)).toEqual(['Hello'])
  })

  it('fluent-vue with ftl files and <fluent> blocks', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': 'hello = Hello { $name }\nbye = Bye\n',
      'locales/de.ftl': 'hello = Hallo\n',
      'src/App.vue': '<template><p>{{ $t(\'hello\', { name }) }}</p></template>\n<fluent locale="en">\nlocal = Local\n</fluent>\n',
    })
    expect(detected(project)).toEqual(['fluent-vue'])
    expect(project.keys()).toEqual(['bye', 'hello'])
    // The `<fluent>` block is the component's own bundle, so nothing else lists its keys.
    expect(project.keys({ file: 'src/App.vue' })).toEqual(['local'])
    expect(project.analyze().diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:hello')
  })

  it('reads a <fluent src> block from the referenced file for each referencing component', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'shared/en.ftl': 'shared = Shared EN\n',
      'src/A.vue': '<template><p>{{ $t(\'shared\') }}</p></template>\n<fluent locale="en" src="../shared/en.ftl"></fluent>\n',
      'src/B.vue': '<template><p>{{ $t(\'shared\') }}</p></template>\n<fluent locale="en" src="../shared/en.ftl"></fluent>\n',
      'src/C.vue': '<template><p>{{ $t(\'shared\') }}</p></template>\n',
    })
    expect(detected(project)).toEqual(['fluent-vue'])
    expect(project.message('shared', 'en', 'src/A.vue')?.value).toBe('Shared EN')
    expect(project.message('shared', 'en', 'src/B.vue')?.value).toBe('Shared EN')
    expect(project.message('shared', 'en', 'src/C.vue')).toBeUndefined()
  })

  it('keeps a <fluent> block out of the shared ftl messages', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': 'hello = Hello\n',
      'src/App.vue': '<template><p>{{ $t(\'hello\') }}</p></template>\n<fluent locale="en">\nhello = Local hello\n</fluent>\n',
    })
    // The same key in two layers is two messages, so this is not a conflict.
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    expect(project.message('hello', 'en')?.value).toBe('Hello')
    expect(project.message('hello', 'en', 'src/App.vue')?.value).toBe('Local hello')
  })

  it('keeps the last same-locale <fluent> block', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': 'shared = Root EN\n',
      'src/App.vue': [
        '<template><p>{{ $t(\'shared\') }}</p></template>',
        '<fluent locale="en">',
        'shared = First EN',
        'firstOnly = First only',
        '</fluent>',
        '<fluent locale="en">',
        'shared = Second EN',
        '</fluent>',
        '',
      ].join('\n'),
    })
    expect(detected(project)).toEqual(['fluent-vue'])
    expect(project.message('shared', 'en', 'src/App.vue')?.value).toBe('Second EN')
    expect(project.message('firstOnly', 'en', 'src/App.vue')).toBeUndefined()
  })

  it('keeps fluent-vue blocks whose locale a root bundle has', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'locales/fr.ftl': '',
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'const en = new FluentBundle(\'en\')',
        'const fr = new FluentBundle([\'fr\', \'fr-CA\'])',
        'createFluentVue({ bundles: [en, fr] })',
        '',
      ].join('\n'),
      'src/App.vue': [
        '<template><p>{{ $t(\'enLocal\') }}</p></template>',
        '<fluent locale="en">',
        'enLocal = English local',
        '</fluent>',
        '',
      ].join('\n'),
      'src/French.vue': [
        '<template><p>{{ $t(\'frLocal\') }}</p></template>',
        '<fluent locale="fr">',
        'frLocal = French local',
        '</fluent>',
        '',
      ].join('\n'),
      'shared/fr.ftl': 'frShared = Shared FR\n',
      'src/Src.vue': '<template><p>{{ $t(\'frShared\') }}</p></template>\n<fluent locale="fr" src="../shared/fr.ftl"></fluent>\n',
    })
    expect(project.message('enLocal', 'en', 'src/App.vue')?.value).toBe('English local')
    expect(project.message('frLocal', 'fr', 'src/French.vue')?.value).toBe('French local')
    expect(project.message('frShared', 'fr', 'src/Src.vue')?.value).toBe('Shared FR')
  })

  it('skips fluent-vue blocks whose locale no root bundle has', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'locales/de.ftl': '',
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'createFluentVue({ bundles: [new FluentBundle(\'en\')] })',
        '',
      ].join('\n'),
      'src/App.vue': [
        '<template><p>{{ $t(\'deLocal\') }}</p></template>',
        '<fluent locale="de">',
        'deLocal = German local',
        '</fluent>',
        '',
      ].join('\n'),
      'shared/de.ftl': 'deShared = Shared DE\n',
      'src/Src.vue': '<template><p>{{ $t(\'deShared\') }}</p></template>\n<fluent locale="de" src="../shared/de.ftl"></fluent>\n',
    })
    expect(project.message('deLocal', 'de', 'src/App.vue')).toBeUndefined()
    expect(project.message('deShared', 'de', 'src/Src.vue')).toBeUndefined()
    expect(project.message('deShared', 'de')).toBeUndefined()
    expect(project.keys()).not.toContain('deLocal')
    expect(project.keys()).not.toContain('deShared')
  })

  it('keeps fluent-vue blocks when root bundle configuration is unreadable', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'src/main.ts': [
        'import { createFluentVue } from \'fluent-vue\'',
        'createFluentVue({ bundles: getBundles() })',
        '',
      ].join('\n'),
      'src/French.vue': [
        '<template><p>{{ $t(\'frLocal\') }}</p></template>',
        '<fluent locale="fr">',
        'frLocal = French local',
        '</fluent>',
        '',
      ].join('\n'),
    })
    expect(project.message('frLocal', 'fr', 'src/French.vue')?.value).toBe('French local')
  })

  it.each([
    [
      'push on an empty array',
      [
        'const bundles = []',
        'bundles.push(new FluentBundle(\'fr\'))',
        'createFluentVue({ bundles })',
      ],
    ],
    [
      'push on a populated array',
      [
        'const bundles = [new FluentBundle(\'en\')]',
        'bundles.push(new FluentBundle(\'fr\'))',
        'createFluentVue({ bundles })',
      ],
    ],
    [
      'reassignment of a let binding',
      [
        'let bundles = [new FluentBundle(\'en\')]',
        'bundles = [new FluentBundle(\'fr\')]',
        'createFluentVue({ bundles })',
      ],
    ],
    [
      'property assignment on the array',
      [
        'const bundles = [new FluentBundle(\'en\')]',
        'bundles[0] = new FluentBundle(\'fr\')',
        'createFluentVue({ bundles })',
      ],
    ],
    [
      'mutation through an alias',
      [
        'const bundles = [new FluentBundle(\'en\')]',
        'const copy = bundles',
        'copy.push(new FluentBundle(\'fr\'))',
        'createFluentVue({ bundles })',
      ],
    ],
  ])('keeps fluent-vue blocks when root bundle bindings change: %s', async (_name, body) => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        ...body,
        '',
      ].join('\n'),
      'src/French.vue': [
        '<template><p>{{ $t(\'frLocal\') }}</p></template>',
        '<fluent locale="fr">',
        'frLocal = French local',
        '</fluent>',
        '',
      ].join('\n'),
    })
    expect(project.message('frLocal', 'fr', 'src/French.vue')?.value).toBe('French local')
  })

  it('keeps fluent-vue blocks when a nested declaration shadows a root bundle binding', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'const bundles = [new FluentBundle(\'en\')]',
        'function setup(bundles) { createFluentVue({ bundles }) }',
        '',
      ].join('\n'),
      'src/French.vue': [
        '<template><p>{{ $t(\'frLocal\') }}</p></template>',
        '<fluent locale="fr">',
        'frLocal = French local',
        '</fluent>',
        '',
      ].join('\n'),
    })
    expect(project.message('frLocal', 'fr', 'src/French.vue')?.value).toBe('French local')
  })

  it('does not let a nested bundle declaration shadow an imported binding', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'locales/fr.ftl': '',
      'src/config.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'export const bundles = [new FluentBundle(\'en\'), new FluentBundle(\'fr\')]',
        '',
      ].join('\n'),
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'import { bundles } from \'./config\'',
        'function helper() { const bundles = [new FluentBundle(\'en\')]; return bundles }',
        'helper()',
        'createFluentVue({ bundles })',
        '',
      ].join('\n'),
      'src/French.vue': [
        '<template><p>{{ $t(\'frLocal\') }}</p></template>',
        '<fluent locale="fr">',
        'frLocal = French local',
        '</fluent>',
        '',
      ].join('\n'),
    })
    expect(project.message('frLocal', 'fr', 'src/French.vue')?.value).toBe('French local')
  })

  it('does not read fluent-vue root bundles from excluded usage files', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': '',
      'locales/de.ftl': '',
      'src/main.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'createFluentVue({ bundles: [new FluentBundle(\'en\')] })',
        '',
      ].join('\n'),
      'test/setup.ts': [
        'import { FluentBundle } from \'@fluent/bundle\'',
        'import { createFluentVue } from \'fluent-vue\'',
        'createFluentVue({ bundles: [new FluentBundle(\'de\')] })',
        '',
      ].join('\n'),
      'src/German.vue': [
        '<template><p>{{ $t(\'deLocal\') }}</p></template>',
        '<fluent locale="de">',
        'deLocal = German local',
        '</fluent>',
        '',
      ].join('\n'),
    }, {
      usage: {
        exclude: ['test/**'],
      },
    })
    expect(project.message('deLocal', 'de', 'src/German.vue')).toBeUndefined()
    expect(project.keys()).not.toContain('deLocal')
  })

  it('inserts a <fluent> block through the finder hook', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': 'hello = Hello\n',
      'src/App.vue': '<template><p>{{ $t(\'hello\') }}</p></template>\n<fluent locale="en">\nlocal = Local\n</fluent>\n',
    })
    await project.apply(project.plan([
      {
        type: 'set',
        key: 'new',
        locale: 'de',
        value: 'Neu',
        file: 'src/App.vue',
      },
    ]))
    expect(files.get('src/App.vue')).toContain('<fluent locale="de">')
    expect(files.get('src/App.vue')).not.toContain('<i18n')
  })

  it('inserts a <fluent> block next to an existing <fluent> block when vue-i18n is also active', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('fluent-vue'),
      'locales/en.ftl': 'hello = Hello\n',
      'src/App.vue': '<template><p>{{ $t(\'hello\') }}</p></template>\n<fluent locale="en">\nlocal = Local\n</fluent>\n<style scoped>\np { color: red; }\n</style>\n',
    }, {
      presets: [
        vueI18n(),
        fluentVue(),
      ],
    })
    await project.apply(project.plan([
      {
        type: 'set',
        key: 'new',
        locale: 'de',
        value: 'Neu',
        file: 'src/App.vue',
      },
    ]))
    const text = files.get('src/App.vue')!
    expect(text).toContain('<fluent locale="de">')
    expect(text).not.toContain('<i18n')
    expect(text.indexOf('<fluent locale="de">')).toBeLessThan(text.indexOf('<style'))
    expect(project.message('new', 'de', 'src/App.vue')?.value).toBe('Neu')
  })

  it('polyglot, globalize, i18n-js and ember-intl', async () => {
    const cases: [string, string, string, string][] = [
      [
        'node-polyglot',
        'src/a.js',
        'polyglot.t(\'a.b\')',
        'polyglot',
      ],
      [
        'globalize',
        'src/a.js',
        'Globalize.formatMessage(\'a/b\')',
        'globalize',
      ],
      [
        'i18n-js',
        'src/a.js',
        'I18n.t(\'a.b\')',
        'ruby-i18n-js',
      ],
      [
        'ember-intl',
        'app/templates/a.hbs',
        '<h1>{{t \'a.b\'}}</h1>',
        'ember-intl',
      ],
    ]
    for (const [dep, path, code, preset] of cases) {
      const { project } = await createTestProject({
        'package.json': pkg(dep),
        'translations/en.json': json({
          a: { b: 'x' },
        }),
        [path]: code,
      })
      expect(detected(project), dep).toEqual([preset])
      expect(usedKeys(project), dep).toEqual(['a.b'])
    }
  })

  it('ui5 properties bundles', async () => {
    const { project } = await createTestProject({
      'package.json': json({
        devDependencies: { '@ui5/cli': '*' },
      }),
      'webapp/i18n/i18n.properties': 'appTitle=App\nhello=Hello {0}\n',
      'webapp/i18n/i18n_de.properties': 'appTitle=Anwendung\n',
      'webapp/view/Main.view.xml': '<Page title="{i18n>appTitle}"/>',
      'webapp/controller/Main.controller.js': 'this.getResourceBundle().getText(\'hello\')',
    })
    expect(project.locales).toEqual(['en', 'de'])
    expect(usedKeys(project).sort()).toEqual(['appTitle', 'hello'])
  })

  it('lingui po catalogs keyed by message', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@lingui/core', '@lingui/react'),
      'src/locales/en/messages.po': 'msgid "Hello"\nmsgstr "Hello"\n\nmsgid "welcome"\nmsgstr "Welcome"\n',
      'src/a.tsx': 'const a = t`Hello`\nconst b = <Trans id="welcome" />',
    })
    expect(detected(project)).toEqual(['lingui'])
    expect(usedKeys(project).sort()).toEqual(['Hello', 'welcome'])
  })

  it('chrome extensions: _locales, getMessage, __MSG__ and the default locale', async () => {
    const { project, files } = await createTestProject({
      'manifest.json': json({ default_locale: 'de', name: '__MSG_appName__' }),
      '_locales/de/messages.json': json({
        appName: { message: 'App', description: 'Name' },
        hello: { message: 'Hallo $user$' },
      }),
      '_locales/en/messages.json': json({
        appName: { message: 'App' },
      }),
      'src/popup.js': 'chrome.i18n.getMessage(\'hello\')',
    })
    expect(detected(project)).toEqual(['chrome-extension'])
    expect(project.sourceLocale).toBe('de')
    expect(project.keys()).toEqual(['appName', 'hello'])
    expect(usedKeys(project).sort()).toEqual(['appName', 'hello'])
    await project.apply(project.plan([
      {
        type: 'set',
        key: 'hello',
        locale: 'en',
        value: 'Hello $user$',
      },
    ]))
    expect(JSON.parse(files.get('_locales/en/messages.json')!)).toEqual({
      appName: { message: 'App' },
      hello: { message: 'Hello $user$' },
    })
  })

  it('laravel php arrays, json strings and nested files', async () => {
    const { project } = await createTestProject({
      'composer.json': json({
        require: { 'laravel/framework': '^11' },
      }),
      'lang/en/auth.php': '<?php\n\nreturn [\n    \'failed\' => \'These credentials do not match.\',\n];\n',
      'lang/en/admin/users.php': '<?php return [\'title\' => \'Users :count\'];',
      'lang/en.json': json({ 'Welcome back!': 'Welcome back!' }),
      'resources/views/a.blade.php': '{{ __(\'auth.failed\') }} @lang(\'admin/users.title\') {{ __(\'Welcome back!\') }}',
    })
    expect(detected(project)).toEqual(['laravel'])
    expect(usedKeys(project)).toEqual(['auth.failed', 'admin.users.title', 'Welcome back!'])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('laravel-vue-i18n alongside laravel resolves the same keys from vue and blade', async () => {
    const { project } = await createTestProject({
      'composer.json': json({
        require: { 'laravel/framework': '^11' },
      }),
      'package.json': pkg('vue', 'laravel-vue-i18n'),
      'lang/en/auth.php': '<?php return [\'failed\' => \'Failed for :name\'];',
      'lang/en/admin/users.php': '<?php return [\'title\' => \'Users\'];',
      'lang/de/auth.php': '<?php return [\'failed\' => \'Fehlgeschlagen\'];',
      'lang/en.json': json({ 'Welcome back!': 'Welcome back!', 'One apple|Many apples': 'One apple|Many apples' }),
      'resources/js/Pages/Login.vue': '<template><h1>{{ $t(\'Welcome back!\') }}</h1><p>{{ $tChoice(\'One apple|Many apples\', 2) }}</p></template>\n<script setup>\nimport { trans, wTrans } from \'laravel-vue-i18n\'\nconst a = trans(\'auth.failed\', { name })\nconst b = wTrans(\'admin/users.title\')\n</script>\n',
      'resources/views/a.blade.php': '{{ __(\'auth.failed\') }}',
    })
    expect(detected(project)).toEqual(['laravel-vue-i18n', 'laravel'])
    expect(project.locales).toEqual(['en', 'de'])
    expect(project.keys()).toEqual([
      'One apple|Many apples',
      'Welcome back!',
      'admin.users.title',
      'auth.failed',
    ])
    expect(usedKeys(project).sort()).toEqual([
      'One apple|Many apples',
      'Welcome back!',
      'admin.users.title',
      'auth.failed',
      'auth.failed',
    ])
    const analysis = project.analyze()
    expect(analysis.undefinedUsages).toEqual([])
    expect(analysis.unused).toEqual([])
    expect(analysis.diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:auth.failed')
  })

  it('laravel-vue-i18n without composer, keyed by sentences in lang/{locale}.json', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue', 'laravel-vue-i18n'),
      'lang/en.json': json({ 'Welcome, :name!': 'Welcome, :name!' }),
      'lang/pt.json': json({ 'Welcome, :name!': 'Bem-vindo!' }),
      'resources/js/app.ts': 'import { transChoice, wTransChoice } from \'laravel-vue-i18n\'\ntransChoice(\'Welcome, :name!\', 1); wTransChoice(\'missing.key\', 2)',
    })
    expect(detected(project)).toEqual(['laravel-vue-i18n'])
    expect(usedKeys(project)).toEqual(['Welcome, :name!', 'missing.key'])
    const analysis = project.analyze()
    expect(analysis.undefinedUsages.map(u => u.key)).toEqual(['missing.key'])
    expect(analysis.diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:Welcome, :name!')
  })

  it('laravel-vue-i18n ignores the lang/php_{locale}.json files its Vite plugin writes', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue', 'laravel-vue-i18n'),
      'lang/en/auth.php': '<?php return [\'failed\' => \'Failed\'];',
      'lang/en.json': json({ 'Welcome back!': 'Welcome back!' }),
      'lang/php_en.json': json({ 'auth.failed': 'Failed' }),
    })
    expect(project.locales).toEqual(['en'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation')).toEqual([])
  })

  it('joomla ini files', async () => {
    const { project } = await createTestProject({
      'composer.json': json({
        require: { 'joomla/application': '*' },
      }),
      'language/en-GB/en-GB.com_demo.ini': 'COM_DEMO_TITLE="Demo"\n',
      'site/view.php': '<?php echo Text::_(\'COM_DEMO_TITLE\'); ?>',
    })
    expect(detected(project)).toEqual(['php-joomla'])
    expect(usedKeys(project)).toEqual(['COM_DEMO_TITLE'])
  })

  it('php gettext when listed', async () => {
    const { project } = await createTestProject({
      'locale/de/LC_MESSAGES/messages.po': 'msgid "Hello"\nmsgstr "Hallo"\n',
      'index.php': '<?php echo gettext("Hello"); echo _("Missing");',
    }, {
      presets: [
        phpGettext(),
      ],
      sourceLocale: 'de',
    })
    expect(usedKeys(project)).toEqual(['Hello', 'Missing'])
  })

  it('ruby on rails: top-level locale, lazy lookups, symbols', async () => {
    const { project, files } = await createTestProject({
      'Gemfile': 'source "https://rubygems.org"\ngem "rails", "~> 7.1"\n',
      'config/locales/en.yml': 'en:\n  users:\n    index:\n      title: Users\n  hello: Hello %{name}\n',
      'config/locales/de.yml': 'de:\n  hello: Hallo\n',
      'app/views/users/index.html.erb': '<h1><%= t(".title") %></h1>\n<p><%= t(:hello) %></p>',
    })
    expect(detected(project)).toEqual(['ruby-rails'])
    expect(project.keys()).toEqual(['hello', 'users.index.title'])
    expect(usedKeys(project)).toEqual(['users.index.title', 'hello'])
    expect(project.analyze().diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:hello')
    await project.apply(project.plan([
      {
        type: 'set',
        key: 'users.index.title',
        locale: 'de',
        value: 'Benutzer',
      },
    ]))
    expect(files.get('config/locales/de.yml')).toContain('de:\n  hello: Hallo\n  users:\n    index:\n      title: Benutzer')
  })

  it('jekyll', async () => {
    const { project } = await createTestProject({
      'Gemfile': 'gem \'jekyll-multiple-languages-plugin\'\n',
      '_i18n/en.yml': 'nav:\n  home: Home\n',
      'index.html': '<a>{% t nav.home %}</a>',
    })
    expect(detected(project)).toEqual(['jekyll'])
    expect(usedKeys(project)).toEqual(['nav.home'])
  })

  it('flutter_i18n', async () => {
    const { project } = await createTestProject({
      'pubspec.yaml': 'name: app\ndependencies:\n  flutter_i18n: ^0.36.0\n',
      'assets/flutter_i18n/en.json': json({ title: 'T', greet: 'Hi {name}' }),
      'lib/main.dart': 'Text(FlutterI18n.translate(context, "title")); I18nText("greet")',
    })
    expect(detected(project)).toEqual(['flutter'])
    expect(usedKeys(project)).toEqual(['title', 'greet'])
  })

  it('easy_localization, with plural and gender forms and positional placeholders', async () => {
    const { project } = await createTestProject({
      'pubspec.yaml': 'name: app\ndependencies:\n  easy_localization: ^3.0.0\n',
      'assets/translations/en-US.json': json({
        title: 'T',
        msg: '{} is written in {lang}',
        day: { one: '{} day', other: '{} days' },
        gender: { male: 'Hi man', female: 'Hi girl', other: 'Hi' },
        menu: { open: 'Open', close: 'Close' },
      }),
      'assets/translations/de-DE.json': json({ msg: 'Auf {lang} geschrieben' }),
      'lib/main.dart': [
        'Text(\'title\').tr();',
        '\'msg\'.tr(args: [\'Dart\'], namedArgs: {\'lang\': \'en\'});',
        'plural(\'day\', 2);',
        'context.tr(\'gender\', gender: \'male\');',
        'Text(tr("menu.open")); \'menu.close\'.plural(1);',
        'other.tr(\'nope\'); str(\'nope\');',
      ].join('\n'),
    })
    expect(detected(project)).toEqual(['easy-localization'])
    expect(project.locales).toEqual(['en-US', 'de-DE'])
    expect(usedKeys(project).sort()).toEqual([
      'day',
      'gender',
      'menu.close',
      'menu.open',
      'msg',
      'title',
    ])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual([])
    expect(analysis.diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:msg')
  })

  it('flutter_translate, with plural forms', async () => {
    const { project } = await createTestProject({
      'pubspec.yaml': 'name: app\ndependencies:\n  flutter_translate: ^4.0.0\n',
      'assets/i18n/en.json': json({
        app_bar: { title: 'Hi {name}' },
        plural: {
          demo: {
            zero: 'None',
            one: 'One',
            two: 'Two',
            other: '{{value}} times',
          },
          legacy: {
            0: 'None',
            1: 'One',
            2: 'Two',
            else: '{{value}} times',
          },
        },
      }),
      'lib/main.dart': 'Text(translate(\'app_bar.title\', args: {\'name\': n})); Text(translatePlural("plural.demo", _counter)); translatePlural(\'plural.legacy\', 3);',
    })
    expect(detected(project)).toEqual(['flutter-translate'])
    expect(usedKeys(project)).toEqual(['app_bar.title', 'plural.demo', 'plural.legacy'])
    expect(project.analyze().unused).toEqual([])
  })

  it('sveltekit-i18n uses the svelte preset', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('sveltekit-i18n'),
      'src/lib/translations/en/common.json': json({ title: 'T' }),
      'src/routes/+page.svelte': '<h1>{$t(\'common.title\')}</h1>',
    })
    expect(detected(project)).toEqual(['svelte-i18n'])
  })
})
