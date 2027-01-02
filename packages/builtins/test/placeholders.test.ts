import { describe, expect, it } from 'vitest'
import { icu } from '../src/placeholders'
import { createTestProject, json } from './_utils'

const names = (value: string): string[] => icu.find(value).map(p => p.name)

describe('icu', () => {
  it('finds simple arguments', () => {
    expect(names('Hello {name}, you have {count, number}')).toEqual(['name', 'count'])
  })

  it('does not read the text of plural, select and selectordinal cases as arguments', () => {
    expect(names('{count, plural, =0 {Vide} one {1 fichier} other {# fichiers}}')).toEqual(['count'])
    expect(names('{count, plural, =0 {Empty} one {1 file} other {# files}}')).toEqual(['count'])
    expect(names('{g, select, male {him} female {her} other {them}}')).toEqual(['g'])
    expect(names('{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}')).toEqual(['n'])
    expect(names('{n, plural, offset:1 =0 {nobody} other {# others}}')).toEqual(['n'])
  })

  it('finds arguments nested inside cases', () => {
    expect(names('{n, plural, =1 {{name} left} other {{name} and # others left}}')).toEqual(['n', 'name', 'name'])
    expect(names('{g, select, male {{n, plural, one {# son} other {# sons {who}}}} other {x}}')).toEqual(['g', 'n', 'who'])
  })

  it('reports ranges of nested arguments', () => {
    const value = '{n, plural, other {hi {name}}}'
    const nested = icu.find(value)[1]!
    expect(value.slice(nested.range.start, nested.range.end)).toBe('{name}')
  })

  it('skips quoted braces', () => {
    expect(names('\'{\'literal\'}\' {name}')).toEqual(['name'])
  })

  it('skips quoted braces inside cases', () => {
    expect(names('{count, plural, one {\'{\' # item} other {# items}}')).toEqual(['count'])
    expect(names('{n, plural, one {\'}\' {name}} other {# {name}}}')).toEqual(['n', 'name', 'name'])
  })

  it('reads doubled apostrophes as apostrophes', () => {
    expect(names('{n, plural, other {\'{it\'\'s}\' {name}}}')).toEqual(['n', 'name'])
    expect(names('it\'\'{name}')).toEqual(['name'])
  })

  it('stops at an unclosed quote', () => {
    expect(names('{name} \'{ {other}')).toEqual(['name'])
  })
})

describe('icu paramType', () => {
  const type = (value: string): string => icu.paramType!(value)

  it('types ICU argument kinds', () => {
    expect(type('{name}')).toBe('string | number')
    expect(type('{count, plural, one {# item} other {# items}}')).toBe('number')
    expect(type('{n, selectordinal, one {#st} other {#th}}')).toBe('number')
    expect(type('{n, number}')).toBe('number')
    expect(type('{d, date}')).toBe('Date')
    expect(type('{d, time}')).toBe('Date')
  })

  it('types select cases as a literal union', () => {
    expect(type('{gender, select, male {He} female {She} other {They}}')).toBe('"male" | "female" | "other"')
    expect(type('{gender, select, male {{count, plural, one {#} other {#}}} other {They}}')).toBe('"male" | "other"')
  })

  it('falls back when select cases cannot be read', () => {
    expect(type('{gender, select}')).toBe('string | number')
    expect(type('{gender, select, male He}')).toBe('string | number')
  })
})

describe('icu validate', () => {
  const validate = (value: string): readonly string[] => icu.validate!(value)

  it('accepts quoted braces and doubled apostrophes', () => {
    expect(validate('\'{\' {name} \'}\'')).toEqual([])
    expect(validate('{count, plural, one {\'{\' # item} other {# items}}')).toEqual([])
    expect(validate('{n, plural, other {\'{it\'\'s}\' {name}}}')).toEqual([])
    expect(validate('it\'\'s {name}')).toEqual([])
  })

  it('reports unbalanced braces', () => {
    expect(validate('a } b')).toEqual(['Unexpected "}" at 2'])
    expect(validate('{name')).toEqual(['Unclosed "{"'])
    expect(validate('it\'\'{name')).toEqual(['Unclosed "{"'])
  })

  it('reports a plural without an other case', () => {
    expect(validate('{n, plural, one {x}}')).toEqual(['"n" plural has no "other" case'])
  })
})

describe('template search with builtin presets', () => {
  async function search(preset: string, value: string, query: string): Promise<string[]> {
    const { project } = await createTestProject({
      'locales/en.json': json({ example: value }),
    }, {
      presets: [preset],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    return project.search(query, { matchTemplates: true, exact: true }).map(hit => hit.key)
  }

  it.each([
    ['vue-i18n', 'Hi {name}{\'!\'}', 'Hi Alice!'],
    ['vue-i18n', 'Hi {0} < 5', 'Hi Alice < 5'],
    ['easy-localization', 'From {} to {}', 'From Paris to Rome'],
    ['i18next', 'Hi {{- user.name}}', 'Hi Alice'],
    ['i18next', 'Hi {{name}}', 'Hi Alice'],
    ['react-intl', 'Use \'{name}\' with {name}', 'Use {name} with Alice'],
    ['react-intl', 'Use \'<b>\' with {name}', 'Use <b> with Alice'],
    ['react-intl', 'Hi {name}', 'Hi Alice'],
    ['react-intl', 'Type \'{n, plural, one {x}}\' then {name}', 'Type {n, plural, one {x}} then Ada'],
    ['react-intl', 'Use \'<tag {\' with {name}', 'Use <tag { with Ada'],
    ['typesafe-i18n', 'Hi {name}', 'Hi Alice'],
    ['typesafe-i18n', 'Hi {name:string}!', 'Hi Ada!'],
    ['dotnet-resx', 'Hi {0}', 'Hi Alice'],
    ['php-gettext', '%s / %s', 'Paris / Rome'],
    ['php-gettext', 'Hi %1$s', 'Hi Alice'],
    ['php-gettext', 'Use <b> with %s', 'Use <b> with Alice'],
    ['ruby-rails', 'Hi %{name}', 'Hi Alice'],
    ['ruby-rails', 'Hi %{name} |||| bye', 'Hi Alice |||| bye'],
    ['ruby-i18n-js', 'Hi %{name}', 'Hi Alice'],
    ['polyglot', 'Hi %{name}', 'Hi Alice'],
    ['i18nice', 'Hi %{name}', 'Hi Alice'],
    ['python-gettext', 'Hi %(name)s', 'Hi Alice'],
  ])('%s matches %s against %s', async (preset, value, query) => {
    expect(await search(preset, value, query)).toEqual(['example'])
  })

  it('only returns the Rails message that can render the query', async () => {
    const { project } = await createTestProject({
      'Gemfile': 'gem "rails"\n',
      'config/locales/en.yml': [
        'en:',
        '  guide: "Use %%{name} to greet %{user}"',
        '  actual: "Use %{format} to greet %{user}"',
      ].join('\n'),
    })
    const keys = (query: string) => project.search(query, { matchTemplates: true, exact: true }).map(m => m.key)
    expect(keys('Use %s to greet Ada')).toEqual(['actual'])
    expect(keys('%%{name}')).toEqual(['guide'])
  })

  it('uses the shared ICU syntax once when two detected presets register it', async () => {
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'next-intl': '*', '@formatjs/cli': '*' },
      }),
      'messages/en.json': json({ greeting: 'Use \'{name}\' with {name}!' }),
    })
    expect(project.search('Use {name} with Ada!', { matchTemplates: true, exact: true }).map(m => m.key))
      .toEqual(['greeting'])
  })

  it.each(['@formatjs/cli', '@types/vscode'])('keeps both keys when Vue and %s recognize the same placeholder', async (dependency) => {
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
        devDependencies: { [dependency]: '*' },
      }),
      'locales/zh.json': json({ greeting: '你好{name}', literal: '你好世界' }),
      'src/View.vue': '<template>{{ $t(\'greeting\', { name: \'世界\' }) }}</template>',
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    const matches = project.search('你好世界', { matchTemplates: true, exact: true })
    expect(matches.map(m => [m.key, m.value])).toEqual([
      ['literal', '你好世界'],
      ['greeting', '你好{name}'],
    ])
    expect(project.usages({ key: matches[1]!.key }).map(m => m.usage.path)).toEqual(['src/View.vue'])
  })

  // printf reads "% o" as a conversion with a space flag. Python's rule treats it and URL escapes as text.
  it.each([
    {
      preset: 'Python gettext',
      manifest: { 'requirements.txt': 'Django\n' },
      share: ['share'],
      link: ['link'],
    },
    {
      preset: 'Joomla',
      manifest: {
        'composer.json': json({
          require: { 'joomla/application': '*' },
        }),
      },
      share: [],
      link: [],
    },
  ])('keeps literal percent signs in Vue messages when the project also uses $preset', async ({ manifest, share, link }) => {
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      ...manifest,
      'locales/en.json': json({
        share: '50% of {name}',
        progress: 'Progress: {value}%',
        battery: 'Battery: {value}% remaining',
        download: 'Downloaded {value}% (2/4)',
        offer: 'Save {value}% Today',
        weekly: 'Save {value}% this week',
        discount: '折扣{rate}%起',
        range: 'Save {min}%-{max}%',
        link: 'Read a%2Fb at https://example.org/a%20b with {name}',
        formatted: 'Hi {name} %d',
        precision: 'Price {name} %.*f',
        escaped: 'Save {amount}%%!',
      }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    const keys = (query: string) => project.search(query, { matchTemplates: true, exact: true }).map(m => m.key)
    expect(keys('50% of Ada')).toEqual(share)
    expect(keys('Progress: 50%')).toEqual(['progress'])
    expect(keys('Battery: 50% remaining')).toEqual(['battery'])
    expect(keys('Downloaded 50% (2/4)')).toEqual(['download'])
    expect(keys('Save 50% Today')).toEqual(['offer'])
    expect(keys('Save 50% this week')).toEqual(['weekly'])
    expect(keys('折扣80%起')).toEqual(['discount'])
    expect(keys('Save 5%-10%')).toEqual(['range'])
    expect(keys('Read a%2Fb at https://example.org/a%20b with Ada')).toEqual(link)
    expect(keys('Hi Ada 3')).toEqual([])
    expect(keys('Hi Ada %d')).toEqual([])
    expect(keys('Price Ada %.*f')).toEqual([])
    expect(keys('Save 25%%!')).toEqual([])
  })

  // These queries would match if a runtime construct became fixed text or an ordinary parameter.
  it.each([
    ['vue-i18n', 'Hi {name} @:greeting', 'Hi Alice @:greeting'],
    ['vue-i18n', 'Hi {name} | Hi everyone', 'Hi Alice | Hi everyone'],
    ['i18next', 'Hi {{name}}, {{n, number}}', 'Hi Alice, 3'],
    ['i18next', 'Hi {{name}} $t({{key}})', 'Hi Alice $t(other)'],
    ['i18next-shopify', 'Hi {name} $t({key})', 'Hi Alice $t(other)'],
    ['i18next', '<0>Hi {{name}}</0>', '<0>Hi Alice</0>'],
    ['react-intl', 'Hi {name} {n, plural, other {members}}', 'Hi Alice members'],
    ['react-intl', 'Hi {n, number}', 'Hi 42'],
    ['react-intl', 'Hi {name} {名字}', 'Hi Alice {名字}'],
    ['react-intl', 'Hi <b>{name}</b>', 'Hi <b>Alice</b>'],
    ['typesafe-i18n', 'Hi {name} {{member|members}}', 'Hi Alice {{member|members}}'],
    ['typesafe-i18n', 'Hi {date|weekday}', 'Hi Monday'],
    ['dotnet-resx', 'Hi {0,-10} {1:C}', 'Hi Alice 42'],
    ['dotnet-resx', 'Hi {0}, use {{braces}}', 'Hi Alice, use {{braces}}'],
    ['php-gettext', 'ID %s costs %02d', 'ID A costs 42'],
    ['php-gettext', '%s uses %%s', 'Alice uses %name'],
    ['php-gettext', '%s has %ld', 'Alice has %ld'],
    ['php-gettext', '%s has %\'_5s', 'Alice has %\'_5s'],
    ['php-gettext', 'Amount %1$s %3$*2$d', 'Amount Ada %3$*2$d'],
    ['php-gettext', 'Price %1$s %3$.*2$f', 'Price Ada %3$.*2$f'],
    ['android-strings', 'Hi %1$s, %2$tY', 'Hi Alice, %2$tY'],
    ['android-strings', 'Hi %1$s, %2$TB', 'Hi Alice, %2$TB'],
    ['ruby-rails', 'Save %{rate}%%', 'Save 50%%'],
    ['ruby-rails', 'Hi %{name}, %<n>d', 'Hi Alice, %<n>d'],
    ['polyglot', '%{smart_count} car |||| %{smart_count} cars', '1 car |||| 2 cars'],
    ['python-gettext', 'Hi %s, try %.1f', 'Hi Alice, try 7.1'],
    ['python-gettext', '%(name)s: %(amount) .2f', 'Ada: %(amount) .2f'],
    ['python-gettext', '%s: %+ d', 'Ada: %+ d'],
    ['python-gettext', '%(name)s: %(cost (USD)).2f', 'Ada: %(cost (USD)).2f'],
  ])('%s excludes %s from template matches for %s', async (preset, value, query) => {
    expect(await search(preset, value, query)).toEqual([])
  })
})
