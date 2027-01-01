import type { CallSpec, ScanResult } from '@x18n/core'
import { createLineIndex, createMemoryHost, createProject, resolveConfig } from '@x18n/core'
import { describe, expect, it, vi } from 'vitest'
import { createBuiltins } from '../src'
import { i18next } from '../src/presets/i18next'
import { reactI18next } from '../src/presets/react-i18next'
import { reactIntl } from '../src/presets/react-intl'
import { svelteI18n } from '../src/presets/svelte-i18n'
import { vueI18n } from '../src/presets/vue-i18n'
import { loadParser, scanSource } from '../src/scanners/shared/js'
import { loadVueParser, parseSfc } from '../src/scanners/shared/vue-compiler'
import { createTestProject, json } from './_utils'

const calls: CallSpec[] = [
  {
    callee: ['t', '$t', 'i18n.t'],
    namespace: { arg: 1, property: 'ns' },
  },
  {
    callee: 'useTranslation',
    factory: true,
    returns: ['t'],
    namespace: { arg: 0 },
    keyPrefix: { arg: 1, property: 'keyPrefix' },
  },
  {
    callee: 'Trans',
    key: { arg: 0, property: 'i18nKey' },
  },
  {
    callee: 'tr',
    types: ['TFunction'],
  },
  {
    callee: 'defineMessages',
    key: { arg: 0, property: '*.id' },
  },
  { callee: 'useSharedTranslation', factory: true, namespace: 'shared' },
]

async function scan(code: string, filename = 'a.tsx'): Promise<ScanResult> {
  return scanSource(await loadParser(), code, { calls, filename })
}

function keys(result: ScanResult, code: string): string[] {
  return result.usages.map(u => `${u.raw}|${code.slice(u.range.start, u.range.end)}|${u.kind}|${u.dynamic}|${u.namespace ?? ''}|${u.keyPrefix ?? ''}`)
}

describe('js scanner', () => {
  it('finds declared calls, members and option namespaces', async () => {
    const code = `t('a.b'); i18n.t("c"); this.$t('d'); t('e', { ns: 'auth' }); other('x')`
    expect(keys(await scan(code), code)).toEqual([
      'a.b|a.b|call|false||',
      'c|c|call|false||',
      'd|d|call|false||',
      'e|e|call|false|auth|',
    ])
  })

  it('follows factories, aliases and renamed imports per function', async () => {
    const code = [
      `import { t as tr2 } from 'i18next'`,
      `function A() { const { t } = useTranslation('auth', { keyPrefix: 'login' }); return t('title') }`,
      `function B() { const { t: tt } = useTranslation(['common']); const t3 = tt; return t3('save') }`,
      `tr2('plain')`,
      `function C(tr: TFunction) { tr('typed') }`,
    ].join('\n')
    expect(keys(await scan(code), code)).toEqual([
      'title|title|call|false|auth|login',
      'save|save|call|false|common|',
      'plain|plain|call|false||',
      'typed|typed|call|false||',
    ])
  })

  it('reads the namespace of a typed translate function from its type argument', async () => {
    const code = [
      `interface Props { t: TFunction<'props'> }`,
      `export type Other = { t: TFunction }`,
      `function A(t: TFunction<'shared', undefined>) { t('a') }`,
      `function B(t: TFunction<['first', 'second']>) { t('b') }`,
      `function C({ t: tr }: { t: TFunction<'inline'> }) { tr('c') }`,
      `function D({ t }: Props) { t('d') }`,
      `function E({ t }: Other) { t('e') }`,
    ].join('\n')
    expect(keys(await scan(code), code)).toEqual([
      'a|a|call|false|shared|',
      'b|b|call|false|first|',
      'c|c|call|false|inline|',
      'd|d|call|false|props|',
      'e|e|call|false||',
    ])
  })

  it('gives a hook with a fixed namespace that namespace', async () => {
    const code = `const { t } = useSharedTranslation(); t('a')`
    expect(keys(await scan(code), code)).toEqual(['a|a|call|false|shared|'])
  })

  it('reads constants, markers, selectors, templates and JSX', async () => {
    const code = [
      `const KEY = 'const.key'`,
      `const KEYS = { title: 'obj.title' } as const`,
      `t(KEY); t(KEYS.title); t($ => $.sel.ector)`,
      `t(\`pages.\${id}.title\`); t(\`static\`); t(variable)`,
      `const m = /* @x18n-key */ 'marked'`,
      `// @x18n-keys`,
      `const list = ['l1', 'l2']`,
      `const el = <Trans i18nKey="jsx.key" />`,
      `defineMessages({ a: { id: 'msg.a' }, b: { id: 'msg.b' } })`,
    ].join('\n')
    expect(keys(await scan(code), code)).toEqual([
      'const.key|const.key|constant|false||',
      'obj.title|obj.title|constant|false||',
      'sel.ector|sel.ector|selector|false||',
      'pages.|pages.|call|prefix||',
      'static|static|call|false||',
      'variable|variable|call|unknown||',
      'jsx.key|jsx.key|call|false||',
      'msg.a|msg.a|call|false||',
      'msg.b|msg.b|call|false||',
      'marked|marked|marker|false||',
      'l1|l1|marker|false||',
      'l2|l2|marker|false||',
    ])
  })

  it('records the call of a key literal, not of keys picked from a condition or a constant', async () => {
    const code = `const K = 'k'; t('a', { n: 1 }); t(\`b\`); t(ok ? 'c' : 'd'); t(K); <Trans i18nKey="e" />`
    const result = await scan(code)
    expect(result.usages.map(u => `${u.raw}|${u.expression
      ? code.slice(u.expression.start, u.expression.end)
      : ''}`)).toEqual([
      'a|t(\'a\', { n: 1 })',
      'b|t(`b`)',
      'c|',
      'd|',
      'k|',
      'e|',
    ])
  })

  it('reads the params and default value of a call where the spec says', async () => {
    const spec: CallSpec = {
      callee: 'tx',
      params: {
        arg: [1, 2],
      },
      defaultValue: [
        { arg: 1 },
        { arg: 1, property: 'defaultValue' },
      ],
    }
    const code = `tx('a'); tx('b', { n, 'm': 1, f() {} }); tx('c', 'C', { n }); tx('d', { defaultValue: 'D' }); tx('e', opts); tx('f', { ...opts }); tx('g', { [k]: 1 }); tx(ok ? 'h' : 'i', { n })`
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.ts',
    })
    expect(result.usages.map(u => [u.raw, u.params, u.defaultValue])).toEqual([
      ['a', [], undefined],
      [
        'b',
        ['n', 'm', 'f'],
        undefined,
      ],
      [
        'c',
        ['n'],
        'C',
      ],
      [
        'd',
        ['defaultValue'],
        'D',
      ],
      ['e', undefined, undefined],
      ['f', undefined, undefined],
      ['g', undefined, undefined],
      [
        'h',
        ['n'],
        undefined,
      ],
      [
        'i',
        ['n'],
        undefined,
      ],
    ])
  })

  it('reads translate functions out of stores, not other stores', async () => {
    const storeCalls: CallSpec[] = [
      { callee: '$_' },
      {
        callee: '_',
        unwrap: ['get'],
      },
    ]
    const code = [
      `import { get as read, writable } from 'svelte/store'`,
      `import { _ as i18n } from 'svelte-i18n'`,
      `const other = writable(() => '')`,
      `get(_)('a')`,
      `const translate = get(_)`,
      `translate('b')`,
      `read(i18n)('c')`,
      `const tr = read(i18n)`,
      `tr('d')`,
      `$i18n('e')`,
      `get(other)('not-a-key')`,
      `const notTranslate = get(other)`,
      `notTranslate('not-a-key')`,
      `$tr('not-a-key')`,
      `get(_, 'not-a-key')`,
    ].join('\n')
    const result = scanSource(await loadParser(), code, { calls: storeCalls, filename: 'a.ts' })
    expect(result.usages.map(u => u.raw)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('reads the params object from a property of the argument', async () => {
    const spec: CallSpec = {
      callee: 'tx',
      params: {
        arg: [1, 2],
        property: 'values',
      },
    }
    const code = `tx('a'); tx('b', { values: { n, 'm': 1 } }); tx('c', { locale: 'en' }); tx('d', { values: opts }); tx('e', opts); tx('f', { values: { ...opts } }); tx('g', 'G', { values: { n } })`
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.ts',
    })
    expect(result.usages.map(u => [u.raw, u.params])).toEqual([
      ['a', []],
      [
        'b',
        ['n', 'm'],
      ],
      ['c', []],
      ['d', undefined],
      ['e', undefined],
      ['f', undefined],
      [
        'g',
        ['n'],
      ],
    ])
  })

  it('stops at an unreadable params source instead of trying the next candidate', async () => {
    const spec: CallSpec = {
      callee: 'tx',
      params: [
        { arg: 1, property: 'values' },
        { arg: 1 },
      ],
    }
    const code = `tx('a', { values: opts }); tx('b', { other: 1 }); tx('c', { values: { n } })`
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.ts',
    })
    expect(result.usages.map(u => [u.raw, u.params])).toEqual([
      ['a', undefined],
      [
        'b',
        ['other'],
      ],
      [
        'c',
        ['n'],
      ],
    ])
  })

  it('reads params from the first matching source in a list', async () => {
    const spec: CallSpec = {
      callee: 'tx',
      key: { arg: 0, property: 'id' },
      params: [
        { arg: 0, property: 'values' },
        { arg: 1 },
      ],
    }
    const code = `tx({ id: 'a', values: { n } }); tx({ id: 'b' }, { m }); tx({ id: 'c' })`
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.ts',
    })
    expect(result.usages.map(u => [
      u.raw,
      u.params,
      u.paramsRange
        ? code.slice(u.paramsRange.start, u.paramsRange.end)
        : undefined,
      u.callRange
        ? code.slice(u.callRange.start, u.callRange.end)
        : undefined,
      u.callArgs?.length,
    ])).toEqual([
      [
        'a',
        ['n'],
        '{ n }',
        `tx({ id: 'a', values: { n } })`,
        1,
      ],
      [
        'b',
        ['m'],
        '{ m }',
        `tx({ id: 'b' }, { m })`,
        2,
      ],
      [
        'c',
        [],
        undefined,
        `tx({ id: 'c' })`,
        1,
      ],
    ])
  })

  it('keeps params metadata for constant and conditional keys', async () => {
    const spec: CallSpec = {
      callee: 't',
      params: { arg: 1 },
    }
    const code = `const KEY = 'greet'\nt(KEY, { name: 'Ada' })\nt(flag ? 'a' : 'b', { n: 1 })`
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.ts',
    })
    expect(result.usages.map(u => [
      u.raw,
      u.kind,
      u.params,
      u.paramsRange
        ? code.slice(u.paramsRange.start, u.paramsRange.end)
        : undefined,
    ])).toEqual([
      [
        'greet',
        'constant',
        ['name'],
        '{ name: \'Ada\' }',
      ],
      [
        'a',
        'call',
        ['n'],
        '{ n: 1 }',
      ],
      [
        'b',
        'call',
        ['n'],
        '{ n: 1 }',
      ],
    ])
  })

  it('records the params object range and the options the library reads', async () => {
    const spec: CallSpec = {
      callee: 'tx',
      params: {
        arg: [1, 2],
        options: ['ns', 'defaultValue'],
      },
    }
    const code = `tx('a'); tx('b', 'B', { n }); tx('c', { ns: 'x', n: 1 })`
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.ts',
    })
    expect(result.usages.map(u => [
      u.raw,
      u.paramsRange
        ? code.slice(u.paramsRange.start, u.paramsRange.end)
        : undefined,
      u.paramsOptions,
    ])).toEqual([
      [
        'a',
        undefined,
        ['ns', 'defaultValue'],
      ],
      [
        'b',
        '{ n }',
        ['ns', 'defaultValue'],
      ],
      [
        'c',
        '{ ns: \'x\', n: 1 }',
        ['ns', 'defaultValue'],
      ],
    ])
  })

  it('reads the params object of a JSX member and its spread', async () => {
    const spec: CallSpec = {
      callee: 'Widget',
      key: { arg: 0, property: 'id' },
      params: { arg: 0, property: 'values' },
    }
    const code = [
      `const a = <Widget id="a" values={{ name }} />`,
      `const b = <Widget id="b" />`,
      `const c = <Widget id="c" values={opts} />`,
      `const d = <Widget id="d" {...props} />`,
    ].join('\n')
    const result = scanSource(await loadParser(), code, {
      calls: [spec],
      filename: 'a.tsx',
    })
    expect(result.usages.map(u => [
      u.raw,
      u.params,
      u.paramsRange
        ? code.slice(u.paramsRange.start, u.paramsRange.end)
        : undefined,
    ])).toEqual([
      [
        'a',
        ['name'],
        '{ name }',
      ],
      ['b', [], undefined],
      ['c', undefined, undefined],
      ['d', undefined, undefined],
    ])
  })

  it('collects hard strings outside translate calls', async () => {
    const code = `import x from 'mod'; console.log('debug'); const a = <p title="Hover me">Hello world</p>; const b = 'Some text'; t('key')`
    const hard = (await scan(code)).hardStrings!.map(h => `${h.kind}:${h.text}`)
    expect(hard).toEqual(['jsx-attribute:Hover me', 'jsx-text:Hello world', 'js-string:Some text'])
  })

  it('skips oxc-parser on non-i18n barrel and pure-type files without losing hard strings or aliased calls', async () => {
    const realParse = await loadParser()
    let parseCount = 0
    const spyParse: typeof realParse = (...args) => {
      parseCount++
      return realParse(...args)
    }

    // Pure barrel and type files containing the letter `t` inside identifiers (`export`, `import`, `interface`, `count`)
    for (const code of [
      `export * from './types'\nexport { count, title } from './constants'\n`,
      `import type { Item } from './item'\nexport interface State {\n  count: number\n  total: number\n}\n`,
      `export function add(left: number, right: number): number {\n  return left + right\n}\n`,
    ]) {
      const res = scanSource(spyParse, code, {
        calls,
        filename: 'a.ts',
        hardStrings: true,
        onParse: () => {},
      })
      expect(res.usages).toEqual([])
      expect(res.hardStrings).toEqual([])
    }
    expect(parseCount).toBe(0)

    // File without i18n calls but WITH a hard string still parses and finds the hard string.
    const hardRes = scanSource(spyParse, `import { ref } from 'vue'\nexport const title = 'Hello world'\n`, {
      calls,
      filename: 'a.ts',
      hardStrings: true,
    })
    expect(parseCount).toBe(1)
    expect(hardRes.usages).toEqual([])
    expect(hardRes.hardStrings?.map(h => h.text)).toEqual(['Hello world'])

    // File with a single-letter `t` call still parses and finds the usage.
    const callRes = scanSource(spyParse, `export const label = t('nav.home')\n`, {
      calls,
      filename: 'a.ts',
      hardStrings: false,
    })
    expect(parseCount).toBe(2)
    expect(callRes.usages.map(u => u.raw)).toEqual(['nav.home'])
  })
})

describe('project usages', () => {
  it('scans Vue SFCs and resolves missing and unused keys', async () => {
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '11' },
      }),
      'src/locales/en.json': json({
        a: 'A',
        b: 'B',
        unused: 'x',
        pages: { home: 'H' },
        block: 'x',
      }),
      'src/App.vue': [
        '<script setup lang="ts">',
        'const { t } = useI18n()',
        't(\'a\')',
        '</script>',
        '<template>',
        '  <p>{{ $t(\'b\') }}</p>',
        '  <p v-t="\'block\'" />',
        '  <i18n-t keypath="missing.key" />',
        '  <CommonLocalizedNumber keypath="b" :count="1" />',
        '  <i18n-t :keypath="ok ? \'a\' : \'block\'" />',
        '  <p>{{ $t(`pages.${x}`) }}</p>', // eslint-disable-line no-template-curly-in-string
        '</template>',
        '<i18n lang="json">{ "en": { "local": "L" } }</i18n>',
      ].join('\n'),
    }, {
      presets: [
        vueI18n(),
      ],
    })
    const analysis = project.analyze()
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'a',
      'b',
      'block',
      'missing.key',
      'b',
      'a',
      'block',
      'pages.',
    ])
    const text = project.text('src/App.vue')!
    expect(project.usages().map(({ usage: { expression } }) => expression && text.slice(expression.start, expression.end))).toEqual([
      't(\'a\')',
      '$t(\'b\')',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      '$t(`pages.${x}`)', // eslint-disable-line no-template-curly-in-string
    ])
    expect(analysis.unused).toEqual(['local', 'unused'])
    expect(analysis.undefinedUsages.map(u => u.key)).toEqual(['missing.key'])
    const missing = analysis.diagnostics.find(d => d.code === 'x18n:missing-key')!
    expect(project.text('src/App.vue')!.slice(missing.location!.range.start, missing.location!.range.end)).toBe('missing.key')
    expect(project.keyAt('src/App.vue', project.text('src/App.vue')!.indexOf('b\')'))).toMatchObject({ type: 'key', key: 'b', source: 'usage' })
    expect(project.message('local', 'en', 'src/App.vue')?.value).toBe('L')
  })

  it('merges usage.regex with the Vue AST scanner', async () => {
    const { project } = await createTestProject({
      'src/locales/en.json': json({
        called: 'Called',
        custom: 'Custom',
        unused: 'Unused',
      }),
      'src/App.vue': [
        '<template>',
        '  <div data-i18n="custom" />',
        '  <p>{{ $t(\'called\') }}</p>',
        '</template>',
      ].join('\n'),
    }, {
      presets: [
        vueI18n(),
      ],
      usage: {
        regex: [
          {
            extensions: ['vue'],
            patterns: ['data-i18n=["\']({key})["\']'],
          },
        ],
      },
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['called', 'custom'])
    expect(project.analyze().unused).toEqual(['unused'])
  })

  it('reads static Vuetify translated props as usages', async () => {
    const { project } = await createTestProject({
      'src/locales/en.json': json({
        bound: 'Bound',
        camel: 'Camel',
        close: 'Close',
        table: { noRecordsFound: 'No records' },
      }),
      'src/App.vue': [
        '<template>',
        '  <v-data-table-server no-data-text="table.noRecordsFound" />',
        '  <VAlert close-label="close" />',
        '  <v-data-table-server noDataText="camel" />',
        '  <v-data-table-server :no-data-text="$t(\'bound\')" />',
        '  <v-btn title="not a key" />',
        '  <VAlert title="not a key" />',
        '  <div no-data-text="not.a.key" />',
        '  <v-data-table-server custom-prop="not.a.key" />',
        '</template>',
      ].join('\n'),
    }, {
      presets: [
        vueI18n(),
      ],
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.kind])).toEqual([
      ['table.noRecordsFound', 'call'],
      ['close', 'call'],
      ['camel', 'call'],
      ['bound', 'call'],
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('scans Astro frontmatter, template expressions and scripts', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({
        page: { title: 'T' },
        hero: { title: 'H', alt: 'A' },
        items: { one: '1' },
        a: 'A',
        unused: 'x',
      }),
      'src/pages/index.astro': [
        '---',
        'import { t } from \'i18next\'',
        'const title = t(\'page.title\')',
        '---',
        '<!-- {t(\'commented.out\')} -->',
        '<html>',
        '<head><title>{title}</title><style>p { color: red }</style></head>',
        '<body>',
        '  <h1 data-x="{not.an.expression}">{t(\'hero.title\')}</h1>',
        '  <img alt={t(\'hero.alt\')} src="/a.png">',
        '  <ul>{items.map(item => <li title="Don\'t">{t(`items.${item}`)}</li>)}</ul>', // eslint-disable-line no-template-curly-in-string
        '  {/* t(\'in.comment\') */}',
        '  <p>{cond ? t(\'a\') : t(\'missing\')}</p>',
        '</body>',
        '</html>',
        '<script>',
        '  import i18next from \'i18next\'',
        '  document.title = i18next.t(\'client.title\')',
        '</script>',
      ].join('\n'),
    }, {
      presets: [
        i18next(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'page.title',
      'hero.title',
      'hero.alt',
      'items.',
      'a',
      'missing',
      'client.title',
    ])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual(['unused'])
    expect(analysis.undefinedUsages.map(u => u.key)).toEqual(['missing', 'client.title'])
  })

  it.each([
    [
      'an escaped backslash before the closing quote',
      '<p>{t(\'a\\\\\')}{t(\'b\')}</p>',
      ['a\\', 'b'],
    ],
    [
      'an escaped quote',
      '<p>{t(\'a\\\'b\')}{t(\'c\')}</p>',
      ['a\'b', 'c'],
    ],
    [
      'a regex literal holding a quote',
      '<p>{x.replace(/[/\']/g, \'\')}{t(\'c\')}</p>',
      ['c'],
    ],
    [
      'a division after a value',
      '<p>{t(\'a\', { n: x / 2 })}{t(\'c\')}</p>',
      ['a', 'c'],
    ],
    ['an unterminated string ending in a backslash', '<p>{\'ab\\c', []],
  ])('finds Astro expression keys past %s', { timeout: 2000 }, async (_, template, expected) => {
    const { project } = await createTestProject({
      'locales/en.json': json({}),
      'src/index.astro': template,
    }, {
      presets: [
        i18next(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(expected)
  })

  it('scans Svelte components whose style block is SCSS, at the source positions', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({ title: 'T', greeting: 'Hello', footer: 'Bye' }),
      'src/App.svelte': [
        '<script>',
        '  import { _ } from \'svelte-i18n\'',
        '  const title = $_(\'title\')',
        '</script>',
        '',
        '<p>{$_(\'greeting\')}</p>',
        '',
        '<style lang="scss">',
        '  $accent: #c00;',
        '  @mixin muted { opacity: 0.5; }',
        '  // nested rules',
        '  p {',
        '    color: $accent;',
        '    &:hover { @include muted; }',
        '  }',
        '</style>',
        '',
        '<footer>{$_(\'footer\')}</footer>',
      ].join('\n'),
    }, {
      presets: [
        svelteI18n(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    const text = project.text('src/App.svelte')!
    const lines = createLineIndex(text)
    expect(project.usages().map(({ usage: { key, range } }) => {
      const { line, character } = lines.position(range.start)
      return `${key}|${text.slice(range.start, range.end)}|${line}:${character}`
    })).toEqual([
      'title|title|2:20',
      'greeting|greeting|5:8',
      'footer|footer|17:13',
    ])
  })

  it('scans a Svelte component whose style block holds a closing tag in a CSS string', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({ greeting: 'Hello', footer: 'Bye' }),
      'src/App.svelte': [
        '<script>',
        '  import { _ } from \'svelte-i18n\'',
        '</script>',
        '<p>{$_(\'greeting\')}</p>',
        '<style>',
        '  p::after { content: "</style>" }',
        '</style>',
        '<footer>{$_(\'footer\')}</footer>',
      ].join('\n'),
    }, {
      presets: [
        svelteI18n(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['greeting', 'footer'])
  })

  it.each([
    ['an attribute-less style block', '<style>'],
    ['a style block typed text/scss', '<style type="text/scss">'],
  ])('scans a Svelte component whose style block is SCSS with %s', async (_, open) => {
    const { project } = await createTestProject({
      'locales/en.json': json({ greeting: 'Hello' }),
      'src/App.svelte': [
        '<script>',
        '  import { _ } from \'svelte-i18n\'',
        '</script>',
        '<p>{$_(\'greeting\')}</p>',
        open,
        '  $accent: #c00;',
        '</style>',
      ].join('\n'),
    }, {
      presets: [
        svelteI18n(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['greeting'])
  })

  it('applies namespaces, key prefixes and derived keys with i18next', async () => {
    const { project } = await createTestProject({
      'locales/en/common.json': json({ save: 'Save', item_one: '1', item_other: 'n' }),
      'locales/en/auth.json': json({
        login: { title: 'T' },
      }),
      'src/App.tsx': [
        `const { t } = useTranslation('auth', { keyPrefix: 'login' })`,
        `t('title'); t('common:save'); t('common:item', { count: 1 })`,
      ].join('\n'),
    }, {
      presets: [
        reactI18next(),
      ],
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['auth:login.title', 'common:save', 'common:item'])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual([])
    expect(analysis.undefinedUsages).toEqual([])
  })

  it('honours keysInUse and inline suppression', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({
        runtime: { a: 'x' },
        used: 'y',
      }),
      'src/a.ts': `// x18n-disable-next-line\nt('nope')\nintl.formatMessage({ id: 'used' })`,
    }, {
      presets: [
        reactIntl(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      usage: {
        keysInUse: ['runtime.*'],
      },
    })
    expect(project.analyze().unused).toEqual([])
    expect(project.analyze().undefinedUsages).toEqual([])
  })
})

describe('params object metadata in templates', () => {
  it('records params object ranges in Vue and Svelte templates', async () => {
    const vue = `<template>\n  <p>{{ $t('greet', { name: 'Ada' }) }}</p>\n  <p>{{ $t('greet', { locale: 'en' }) }}</p>\n</template>\n`
    const svelte = `<script>\n  import { _ } from 'svelte-i18n'\n</script>\n<p>{$_('greet', { values: { who: 'Ada' } })}</p>\n`
    const { project } = await createTestProject({
      'locales/en.json': json({ greet: 'Hello {name}' }),
      'src/a.vue': vue,
      'src/b.svelte': svelte,
    }, {
      presets: [
        vueI18n(),
        svelteI18n(),
      ],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.usages().map(({ usage }) => [
      usage.path,
      usage.params,
      usage.paramsRange
        ? project.text(usage.path)!.slice(usage.paramsRange.start, usage.paramsRange.end)
        : undefined,
      usage.paramsOptions,
    ])).toEqual([
      [
        'src/a.vue',
        ['name'],
        `{ name: 'Ada' }`,
        [
          'locale',
          'fallbackLocale',
          'default',
          'missing',
          'plural',
          'escapeParameter',
        ],
      ],
      [
        'src/a.vue',
        ['locale'],
        `{ locale: 'en' }`,
        [
          'locale',
          'fallbackLocale',
          'default',
          'missing',
          'plural',
          'escapeParameter',
        ],
      ],
      [
        'src/b.svelte',
        ['who'],
        `{ who: 'Ada' }`,
        undefined,
      ],
    ])
  })
})

describe('shared Vue SFC parse cache and single file reads', () => {
  it('shares parsed Vue SFC AST between block discovery and Vue scanner and frees on consume', async () => {
    const realBaseParse = await loadVueParser()
    const spyBaseParse = vi.fn(realBaseParse) as typeof realBaseParse
    const sfcWithBlock = `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('hi') }}</p></template>\n<i18n locale="en">\n{ "hi": "Hello" }\n</i18n>\n`
    const plainSfc = `<template><p>{{ $t('global') }}</p></template>\n`

    // Discovery parses and caches the `<i18n>` SFC; consuming in the Vue scanner reuses the cached parse.
    const first = parseSfc(spyBaseParse, sfcWithBlock)
    const second = parseSfc(spyBaseParse, sfcWithBlock, { consume: true })
    expect(second).toBe(first)
    expect(spyBaseParse).toHaveBeenCalledTimes(1)

    // After consumption, the entry is no longer retained.
    parseSfc(spyBaseParse, sfcWithBlock, { consume: true })
    expect(spyBaseParse).toHaveBeenCalledTimes(2)

    // Consuming a non-cached plain SFC does not populate the cache.
    parseSfc(spyBaseParse, plainSfc, { consume: true })
    parseSfc(spyBaseParse, plainSfc, { consume: true })
    expect(spyBaseParse).toHaveBeenCalledTimes(4)
  })

  it('reads an <i18n> .vue component from disk only once on initial load and once on incremental update', async () => {
    const component = (msg: string) => `<script setup lang="ts">\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('hi') }}</p></template>\n<i18n locale="en">\n{ "hi": "${msg}" }\n</i18n>\n`
    const memory = createMemoryHost({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/Hello.vue': component('Hello'),
    })
    const reads = new Map<string, number>()
    const host = {
      ...memory,
      async readFile(path: string) {
        reads.set(path, (reads.get(path) ?? 0) + 1)
        return memory.readFile(path)
      },
    }
    const project = createProject({
      host,
      setup: await resolveConfig({
        host,
        config: {},
        builtins: await createBuiltins(),
      }),
    })
    await project.ready
    expect(reads.get('src/Hello.vue')).toBe(1)
    expect(project.analyze().undefinedUsages).toEqual([])

    // Editing Hello.vue should also read it only once across discovery, resource loading and scanning.
    reads.clear()
    memory.files.set('src/Hello.vue', component('Hello updated'))
    await project.update([
      { type: 'change', path: 'src/Hello.vue' },
    ])
    expect(reads.get('src/Hello.vue')).toBe(1)
    expect(project.message('hi', 'en', 'src/Hello.vue')?.value).toBe('Hello updated')
  })
})
