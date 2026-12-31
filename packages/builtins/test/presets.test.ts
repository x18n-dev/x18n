import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { extractItems, findCandidates } from '../src/extractors'
import { createTestProject, json } from './_utils'

function pkg(...deps: string[]): string {
  return json({
    dependencies: Object.fromEntries(deps.map(dep => [dep, '*'])),
  })
}

async function write(project: Project, ops: Parameters<Project['plan']>[0]): Promise<void> {
  const plan = project.plan(ops)
  await project.apply(plan, {
    answers: Object.fromEntries(plan.decisions.map(d => [d.id, d.default])),
  })
}

describe('tier 1 presets', () => {
  it('next-intl: useTranslations namespaces and t.rich', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl'),
      'messages/en.json': json({
        Home: { title: 'Hi {name}', rich: '<b>x</b>' },
        About: { text: 'a' },
      }),
      'app/page.tsx': [
        `import { useTranslations } from 'next-intl'`,
        `export default function Page() { const t = useTranslations('Home'); return <h1>{t('title', { name: 'x' })}{t.rich('rich', {})}</h1> }`,
        `export async function generateMetadata() { const t = await getTranslations({ namespace: 'About' }); return t('text') }`,
      ].join('\n'),
    })
    expect(project.explain().presets.find(p => p.name === 'next-intl')?.reason).toBe('detected')
    expect(project.usages().map(m => m.usage.key)).toEqual(['Home.title', 'Home.rich', 'About.text'])
    expect(project.analyze().unused).toEqual([])
  })

  it('next-intl: a namespace that is no literal leaves its keys dynamic, an absent one is the root', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl'),
      'messages/en.json': json({
        Home: { title: 'Title' },
      }),
      'app/page.tsx': [
        `import { useTranslations } from 'next-intl'`,
        `import { getTranslations } from 'next-intl/server'`,
        `export function useLabel(namespace: string) { const t = useTranslations(namespace); return t('title') }`,
        `export async function label(namespace: string) { const t = await getTranslations(namespace); return t('title') }`,
        `export async function scoped(locale: string, namespace: string) { const t = await getTranslations({ locale, namespace }); return t('title') }`,
        `export function Root() { const t = useTranslations(); return t('Home.title') }`,
        // An options object without a namespace is the root, not a namespace that cannot be read.
        `export async function generateMetadata({ params: { locale } }) { const t = await getTranslations({ locale }); return t('Home.title') }`,
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.key, m.usage.dynamic])).toEqual([
      [undefined, 'unknown'],
      [undefined, 'unknown'],
      [undefined, 'unknown'],
      ['Home.title', false],
      ['Home.title', false],
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('next-intl: many scopes in one file and one function', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl'),
      'messages/en.json': json({
        common: { save: 'Save' },
        components: {
          specific: { label: 'L' },
        },
        Metadata: { title: 'T' },
        Page: { heading: 'H' },
      }),
      'app/page.tsx': [
        `import { useTranslations } from 'next-intl'`,
        `import { getTranslations } from 'next-intl/server'`,
        `export async function generateMetadata({ params: { locale } }) {`,
        `  const t = await getTranslations({ locale, namespace: 'Metadata' })`,
        `  const tPage = await getTranslations('Page')`,
        `  return { title: t('title'), description: tPage('heading') }`,
        `}`,
        `export function Button() {`,
        `  const t = useTranslations('common')`,
        `  const tSpecific = useTranslations('components.specific')`,
        `  return <button title={tSpecific('label')}>{t('save')}</button>`,
        `}`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'Metadata.title',
      'Page.heading',
      'components.specific.label',
      'common.save',
    ])
    expect(project.analyze().unused).toEqual([])
  })

  it('react-intl: formatMessage, FormattedMessage and defineMessages', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-intl'),
      'lang/en.json': json({ 'app.title': 'T', 'app.hello': 'Hello {name}', 'app.count': '{n, plural, one {# item} other {# items}}' }),
      'lang/de.json': json({ 'app.title': 'T', 'app.hello': 'Hallo {who}', 'app.count': '{n, plural, one {# Ding}}' }),
      'src/App.tsx': [
        `const m = defineMessages({ title: { id: 'app.title' } })`,
        `intl.formatMessage({ id: 'app.hello' }, { name })`,
        `const el = <FormattedMessage id="app.count" />`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['app.title', 'app.hello', 'app.count'])
    const codes = project.analyze().diagnostics.map(d => `${d.code}:${d.key}`)
    expect(codes).toContain('x18n:placeholder-mismatch:app.hello')
    expect(codes).toContain('x18n:invalid-syntax:app.count')
  })

  it('next-intl: plural cases whose text differs by locale are not placeholder mismatches', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl'),
      'messages/en.json': json({ total: '{count, plural, =0 {Empty} one {1 file} other {# files}}' }),
      'messages/fr.json': json({ total: '{count, plural, =0 {Vide} one {1 fichier} other {# fichiers}}' }),
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:placeholder-mismatch')).toEqual([])
  })

  it('svelte-i18n: $_ in markup and script', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        page: { title: 'T', body: 'B' },
      }),
      'src/App.svelte': `<script>\n  import { _ } from 'svelte-i18n'\n  const x = $_('page.body')\n</script>\n<h1 title={$_('page.title')}>Hello</h1>`,
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['page.body', 'page.title'])
  })

  it('svelte-i18n: sub-locale lookup falls back to the base locale', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({ greet: 'Hello EN' }),
      'src/locales/en-US.json': json({}),
      'src/App.svelte': `<script>\n  import { _ } from 'svelte-i18n'\n</script>\n<p>{$_('greet')}</p>`,
    })
    expect(project.lookup('greet', 'en-US')?.value).toBe('Hello EN')
  })

  it('svelte-i18n: get(_), its aliases and renamed stores', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        a: 'A',
        b: 'B',
        c: 'C',
        d: 'D',
        unused: 'U',
      }),
      'src/lib/i18n.ts': [
        `import { get } from 'svelte/store'`,
        `import { _ } from 'svelte-i18n'`,
        `export const greet = () => get(_)('a')`,
        `const translate = get(_)`,
        `export const bye = () => translate('b')`,
      ].join('\n'),
      'src/App.svelte': `<script>\n  import { get } from 'svelte/store'\n  import { _ as i18n } from 'svelte-i18n'\n  const tr = get(i18n)\n</script>\n<p>{$i18n('c')}</p><p>{tr('d')}</p>`,
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['a', 'b', 'c', 'd'])
  })

  it('svelte-i18n: a store re-exported from a wrapper module', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({ a: 'A', b: 'B', unused: 'U' }),
      'src/lib/i18n.ts': `export { _ as i18n } from 'svelte-i18n'`,
      'src/C.svelte': [
        `<script>`,
        `  import { get } from 'svelte/store'`,
        `  import { i18n } from './lib/i18n'`,
        `  const tr = get(i18n)`,
        `</script>`,
        `<p>{tr('a')}</p><p>{$i18n('b')}</p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['a', 'b'])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:unused-key').map(d => d.key)).toEqual(['unused'])
  })

  it('svelte-i18n: a wrapper that imports and exports the store in two statements', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n'),
      'src/locales/en.json': json({ a: 'A' }),
      'src/lib/translate.ts': [
        `import { _ } from 'svelte-i18n'`,
        `export { _ as tr }`,
      ].join('\n'),
      'src/app.ts': [
        `import { get } from 'svelte/store'`,
        `import { tr } from './lib/translate'`,
        `export const a = get(tr)('a')`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['a'])
  })

  it('svelte-i18n: a wrapper re-exporting another library is not a store', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n'),
      'src/locales/en.json': json({ a: 'A' }),
      'src/lib/i18n.ts': `export { t as tr } from 'i18next'`,
      'src/app.ts': `import { tr } from './lib/i18n'\nexport const a = tr('a')`,
    })
    expect(project.usages()).toEqual([])
  })

  it('svelte-i18n: message params come from values', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        greeting: 'Hello',
        welcome: 'Hello {name}',
      }),
      'src/App.svelte': [
        `<script>`,
        `  import { _ } from 'svelte-i18n'`,
        `</script>`,
        `<p>{$_('welcome', { values: { who: 'Alice', unused: 'Bob' } })}</p>`,
        `<p>{$_('greeting', { values })}</p>`,
        // `format` is the same formatter as `$_` upstream, so its params are read the same way.
        `<p>{format('welcome', { values: { name: 'Ada' } })}</p>`,
      ].join('\n'),
    })
    const problems = project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')
    expect(problems.map(d => [d.key, d.message])).toEqual([
      ['welcome', 'The params of "welcome" differ from its placeholders in en: missing name; unused who, unused.'],
    ])
    expect(project.usages().map(m => m.usage.params)).toEqual([
      ['who', 'unused'],
      undefined,
      ['name'],
    ])
  })

  it('sveltekit-i18n: the t instance method takes the params as a plain object', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('sveltekit-i18n', '@sveltekit-i18n/base'),
      'src/locales/en.json': json({
        welcome: 'Hello {name}',
      }),
      'src/app.ts': [
        `import { I18n } from '@sveltekit-i18n/base'`,
        `const i18n = new I18n()`,
        `const { t } = i18n`,
        `export const x = t('welcome', { name: 'Ada' })`,
      ].join('\n'),
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')).toEqual([])
    expect(project.usages().map(m => m.usage.params)).toEqual([
      ['name'],
    ])
  })

  it('svelte-i18n: $t reads params from values, as its $_ alias does', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        welcome: 'Hello {name}',
      }),
      'src/App.svelte': `<p>{$t('welcome', { values: { who: 'Ada' } })}</p>`,
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch').map(d => d.message)).toEqual([
      'The params of "welcome" differ from its placeholders in en: missing name; unused who.',
    ])
  })

  it('sveltekit-i18n: $t takes the params as a plain object', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('sveltekit-i18n', '@sveltekit-i18n/base'),
      'src/locales/en.json': json({
        welcome: 'Hello {name}',
      }),
      'src/App.svelte': `<p>{$t('welcome', { name: 'Ada' })}</p>`,
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')).toEqual([])
    expect(project.usages().map(m => m.usage.params)).toEqual([
      ['name'],
    ])
  })

  it('svelte-i18n: a values property written beside a spread is still read', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        welcome: 'Hello {name}',
      }),
      'src/App.svelte': [
        `<script>`,
        `  import { _ } from 'svelte-i18n'`,
        `  const extra = {}`,
        `</script>`,
        `<p>{$_('welcome', { values: { name: 'Ada' }, ...extra })}</p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.params)).toEqual([
      ['name'],
    ])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')).toEqual([])
  })

  it('svelte-i18n: an options object with a spread keeps the params unknown', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        welcome: 'Hello {name}',
      }),
      'src/App.svelte': [
        `<script>`,
        `  import { _ } from 'svelte-i18n'`,
        `  const options = {}`,
        `</script>`,
        `<p>{$_('welcome', { ...options })}</p>`,
      ].join('\n'),
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')).toEqual([])
    expect(project.usages().map(m => m.usage.params)).toEqual([undefined])
  })

  it('svelte-i18n: template expressions read constants of the script', async () => {
    const component = `<script>\n  import { _ } from 'svelte-i18n'\n  const key = 'greeting'\n  const keys = { title: 'welcome' }\n</script>\n<h1>{$_(key)}</h1><p>{$_(keys.title)}</p>`
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({ greeting: 'Hello', welcome: 'Welcome', unused: 'U' }),
      'src/App.svelte': component,
    })
    const usages = project.usages().map(m => m.usage)
    expect(usages.map(u => [
      u.key,
      u.dynamic,
      component.slice(u.range.start, u.range.end),
    ])).toEqual([
      ['greeting', false, 'greeting'],
      ['welcome', false, 'welcome'],
    ])
    expect(project.analyze().unused).toEqual(['unused'])
  })

  it('svelte-i18n: the instance script wins over the module script', async () => {
    // The template reads the instance `key`, wherever the module script sits in the file.
    const component = `<script>\n  import { _ } from 'svelte-i18n'\n  const key = 'instance'\n</script>\n<p>{$_(key)}</p>\n<script context="module">\n  const key = 'module'\n</script>`
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({ instance: 'I', module: 'M' }),
      'src/App.svelte': component,
    })
    const usages = project.usages().map(m => [
      m.usage.key,
      component.slice(m.usage.range.start, m.usage.range.end),
    ])
    expect(usages).toEqual([
      ['instance', 'instance'],
    ])
  })

  it('solid-primitives-i18n: t calls with double-brace placeholders', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@solid-primitives/i18n', 'solid-js'),
      'src/locales/en.json': json({
        home: { title: 'Hi {{name}}' },
      }),
      'src/App.tsx': `export default () => <h1>{t('home.title', { name: 'x' })}</h1>`,
    })
    expect(project.explain().presets.find(p => p.name === 'solid-primitives-i18n')?.reason).toBe('detected')
    expect(project.usages().map(m => m.usage.key)).toEqual(['home.title'])
  })

  it('paraglide: m.key() and m[\'key\']() usages', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@inlang/paraglide-js'),
      'messages/en.json': json({ 'hello_world': 'Hello {name}', 'a.b': 'AB' }),
      'src/App.svelte': `<h1>{m.hello_world({ name })}</h1>\n<p>{m['a.b']()}</p>`,
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['hello_world', 'a.b'])
  })

  it('fluent-react: <Localized>, useLocalization and withLocalization', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@fluent/react', 'react'),
      'public/locales/en/main.ftl': 'hello = Hello { $name }\ntitle = Title\n',
      'public/locales/en/extra.ftl': 'bye = Bye\n',
      'public/locales/de/main.ftl': 'hello = Hallo { $who }\n',
      'src/App.tsx': [
        `const a = <Localized id="hello" vars={{ name }}><p>Hello</p></Localized>`,
        `function B() { const { l10n } = useLocalization(); return l10n.getString('title') }`,
        `function C(props) { return props.getString('bye') }`,
        `export default withLocalization(C)`,
        `const getString = (id) => id`,
        `getString('not-a-key')`,
      ].join('\n'),
    })
    expect(project.explain().presets.find(p => p.name === 'fluent-react')?.reason).toBe('detected')
    expect(project.keys()).toEqual(['bye', 'hello', 'title'])
    expect(project.usages().map(m => m.usage.key)).toEqual(['hello', 'title', 'bye'])
    expect(project.analyze().diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:hello')
  })

  it('fluent-react: attributes read through attrs are used', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@fluent/react'),
      'src/locales/en.ftl': 'login = Sign in\n    .title = Sign in to your account\n',
      'src/App.tsx': `export const App = () => <Localized id="login" attrs={{ title: true }}><button title="Sign in">Sign in</button></Localized>\n`,
    })
    expect(project.keys()).toEqual(['login', 'login.title'])
    expect(project.analyze().unused).toEqual([])
  })

  it('fluent-react: extracts JSX text into <Localized>', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@fluent/react'),
      'src/locales/en.ftl': 'title = Title\n',
      'src/App.tsx': `export function App() {\n  const { l10n } = useLocalization()\n  const label = 'Sign in'\n  return <p>Welcome home</p>\n}\n`,
    })
    expect(findCandidates(project).map(c => c.replacement)).toEqual(['l10n.getString(\'signIn\')', '<Localized id="welcomeHome" />'])
  })

  it('typesafe-i18n: TS locale files, namespaces, LL.a.b() usages and typed placeholders', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('typesafe-i18n'),
      'src/i18n/en/index.ts': [
        `import type { BaseTranslation } from '../i18n-types'`,
        `const en = {`,
        `  HI: 'Hi {name:string}!',`,
        `  apples: '{count:number} {{apple|apples}}',`,
        `  photo: '{gender|{male: his, female: her, *: their}} photo',`,
        `  nav: { home: 'Home', about: 'About' },`,
        `} satisfies BaseTranslation`,
        `export default en`,
      ].join('\n'),
      'src/i18n/en/dashboard/index.ts': `const en_dashboard = { title: 'Dashboard' }\nexport default en_dashboard\n`,
      'src/i18n/de/index.ts': [
        `import type { Translation } from '../i18n-types'`,
        `const de: Translation = { HI: 'Hallo {who}!', apples: '{count} {{Apfel|Äpfel}}', photo: '{sex|{male: sein, *: ihr}} Foto', nav: { home: 'Start', about: 'Über' } }`,
        `export default de`,
      ].join('\n'),
      'src/i18n/i18n-util.ts': `export const baseLocale = 'en'`,
      'src/App.tsx': `export const App = () => <h1>{LL.HI({ name })}{LL.nav.home()}{LL.apples(3)}{LL.photo({ gender })}</h1>`,
      'src/routes/+page.svelte': `<p>{$LL.dashboard.title()}</p>`,
    })
    expect(project.explain().presets.find(p => p.name === 'typesafe-i18n')?.reason).toBe('detected')
    expect(project.locales).toEqual(['en', 'de'])
    expect(project.keys()).toEqual([
      'HI',
      'apples',
      'dashboard.title',
      'nav.about',
      'nav.home',
      'photo',
    ])
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'HI',
      'nav.home',
      'apples',
      'photo',
      'dashboard.title',
    ])
    const { diagnostics, unused } = project.analyze()
    expect(unused).toEqual(['nav.about'])
    expect(diagnostics.filter(d => d.code === 'x18n:placeholder-mismatch').map(d => d.message)).toEqual([
      '"HI" in de has different placeholders than en: missing name; unexpected who.',
      '"photo" in de has different placeholders than en: missing gender; unexpected sex.',
    ])
  })

  it('cargo-i18n: Cargo.toml, i18n.toml and fl! usages', async () => {
    const { project } = await createTestProject({
      'Cargo.toml': '[package]\nname = "app"\n\n[dependencies]\ni18n-embed = { version = "0.16", features = [\n  "fluent-system",\n] }\nrust-embed = "8"\n\n[dependencies.i18n-embed-fl]\nversion = "0.10"\n',
      'i18n.toml': 'fallback_language = "en-GB"\n\n[fluent]\nassets_dir = "./locales"\n',
      'locales/en-GB/app.ftl': 'hello-arg = Hello { $name }!\nlogin =\n    .title = Log in\nunused = Unused\n',
      'locales/de/app.ftl': 'hello-arg = Hallo { $user }!\n',
      'src/main.rs': 'fl!(LANGUAGE_LOADER, "hello-arg", name = "Bob");\nfl!(crate::loader(), "login", "title");\nfl!("missing-id");\n',
    })
    expect(project.explain().presets.find(p => p.name === 'cargo-i18n')?.reason).toBe('detected')
    expect(project.sourceLocale).toBe('en-GB')
    expect(project.locales).toEqual(['en-GB', 'de'])
    expect(project.keys()).toEqual(['hello-arg', 'login.title', 'unused'])
    expect(project.usages().map(m => m.usage.key)).toEqual(['hello-arg', 'login', 'missing-id'])
    const report = project.analyze()
    expect(report.unused).toEqual(['unused'])
    expect(report.diagnostics.map(d => `${d.code}:${d.key}`)).toEqual(expect.arrayContaining(['x18n:placeholder-mismatch:hello-arg', 'x18n:missing-key:missing-id']))
    expect(report.diagnostics.map(d => `${d.code}:${d.key}`)).not.toContain('x18n:missing-key:login')
  })

  it('cargo-i18n: workspace dependencies and the default i18n folder', async () => {
    const { project } = await createTestProject({
      'Cargo.toml': '[workspace]\nmembers = ["app"]\n\n[workspace.dependencies]\n"i18n-embed-fl" = "0.10"\n',
      'i18n/en/app.ftl': 'title = App\n',
    })
    expect(project.explain().presets.find(p => p.name === 'cargo-i18n')?.reason).toBe('detected')
    expect(project.keys()).toEqual(['title'])
  })

  it.each([
    ['a dotted key', '[dependencies]\ni18n-embed-fl.workspace = true\n'],
    ['a quoted dotted key', '[dependencies]\n"i18n-embed".version = "0.16"\n'],
    ['build-dependencies', '[build-dependencies]\ni18n-embed = "0.16"\n'],
    ['target build-dependencies', '[target.\'cfg(unix)\'.build-dependencies]\ni18n-embed-fl = "0.10"\n'],
  ])('cargo-i18n: detected from %s', async (_, cargo) => {
    const { project } = await createTestProject({ 'Cargo.toml': `[package]\nname = "app"\n\n${cargo}` })
    expect(project.explain().presets.find(p => p.name === 'cargo-i18n')?.reason).toBe('detected')
  })

  it('cargo-i18n: a renamed dependency reports its alias', async () => {
    const { project } = await createTestProject({ 'Cargo.toml': '[dependencies]\nfl = { package = "i18n-embed-fl", version = "0.10" }\n' })
    expect(project.explain().presets.find(p => p.name === 'cargo-i18n')?.reason).not.toBe('detected')
  })

  it('vscode-extension: package.nls files and %key% references', async () => {
    const { project } = await createTestProject({
      'package.json': json({
        devDependencies: { '@types/vscode': '*' },
        contributes: {
          commands: [
            { title: '%cmd.open%' },
          ],
        },
      }),
      'package.nls.json': json({ 'cmd.open': 'Open' }),
      'package.nls.de.json': json({ 'cmd.open': 'Öffnen' }),
      'src/extension.ts': `vscode.l10n.t('Hello')`,
    })
    expect(project.locales).toEqual(['en', 'de'])
    expect(project.usages().map(m => m.usage.key)).toContain('cmd.open')
  })

  it('nuxt-i18n: langDir defaults', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@nuxtjs/i18n'),
      'nuxt.config.ts': `export default defineNuxtConfig({ i18n: { langDir: 'locales' } })`,
      'i18n/locales/en.json': json({ hi: 'Hi' }),
      'pages/index.vue': `<template><p>{{ $t('hi') }}</p></template>`,
    })
    expect(project.keys()).toEqual(['hi'])
    expect(project.analyze().unused).toEqual([])
  })

  it('nuxt-i18n: .js and .ts locale files, plain or with defineI18nLocale', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('@nuxtjs/i18n'),
      'i18n/locales/en.ts': `export default defineI18nLocale(async locale => ({\n  hi: 'Hi',\n}))\n`,
      'i18n/locales/de.js': `export default defineI18nLocale(() => {\n  return {\n    hi: 'Hallo',\n  }\n})\n`,
      'i18n/locales/fr.js': `export default {\n  hi: 'Salut',\n}\n`,
      'pages/index.vue': `<template><p>{{ $t('hi') }}</p></template>`,
    })
    expect(project.locales).toEqual(['en', 'de', 'fr'])
    expect(['en', 'de', 'fr'].map(locale => project.message('hi', locale)?.value)).toEqual(['Hi', 'Hallo', 'Salut'])
    expect(project.analyze().undefinedUsages).toEqual([])
    await write(project, [
      {
        type: 'set',
        key: 'bye',
        locale: 'en',
        value: 'Bye',
      },
    ])
    expect(files.get('i18n/locales/en.ts')).toBe(`export default defineI18nLocale(async locale => ({\n  hi: 'Hi',\n  bye: 'Bye',\n}))\n`)
  })

  it('nuxt-i18n-micro: page messages over global ones', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('nuxt-i18n-micro', 'nuxt'),
      'nuxt.config.ts': `export default defineNuxtConfig({ i18n: { translationDir: 'i18n' } })`,
      'i18n/en.json': json({ 'link.back': 'Back', 'title': 'Site', 'greet': 'Hi {name}' }),
      'i18n/pages/pageA/en.json': json({ title: 'Page A' }),
      'i18n/pages/products-id/en.json': json({ title: 'Product' }),
      'app/pages/pageA.vue': `<template><a>{{ $t('link.back') }}</a><h2>{{ $t('title') }}</h2></template>`,
      'app/pages/products/[id].vue': `<template><h2>{{ $t('title') }}</h2></template>`,
      'app/components/Hello.vue': `<script setup>\nconst { $t: t } = useNuxtApp()\nconst title = t('title')\n</script>\n<template><i18n-t keypath="greet" /></template>`,
    })
    expect(project.explain().presets.find(p => p.name === 'nuxt-i18n-micro')?.reason).toBe('detected')
    expect(project.keys()).toEqual([
      'greet',
      'link.back',
      'pages.pageA.title',
      'pages.products-id.title',
      'title',
    ])
    expect(project.usages().map(m => `${m.usage.path}:${m.usage.key}`)).toEqual([
      'app/components/Hello.vue:title',
      'app/components/Hello.vue:greet',
      'app/pages/pageA.vue:link.back',
      'app/pages/pageA.vue:pages.pageA.title',
      'app/pages/products/[id].vue:pages.products-id.title',
    ])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual([])
    expect(analysis.undefinedUsages).toEqual([])

    files.set('i18n/pages/pageA/en.json', json({ 'title': 'Page A', 'link.back': 'Home' }))
    await project.update([
      { type: 'change', path: 'i18n/pages/pageA/en.json' },
    ])
    expect(project.usages({ path: 'app/pages/pageA.vue' }).map(m => m.usage.key)).toEqual(['pages.pageA.link.back', 'pages.pageA.title'])
  })

  it('vue-i18n: a factory te binds and does not carry the text', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n', 'vue'),
      'src/locales/en.json': json({
        plain: 'Plain',
      }),
      'src/App.vue': [
        `<script setup>`,
        `const { t, te, te: has } = useI18n()`,
        `const a = t('plain')`,
        `const b = te('plain')`,
        `const c = has('plain')`,
        `</script>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.text])).toEqual([
      ['plain', undefined],
      ['plain', false],
      ['plain', false],
    ])
  })

  it('svelte-i18n: $json takes the raw value, not the text', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        page: { title: 'T' },
      }),
      'src/App.svelte': `<script>\n  import { json } from 'svelte-i18n'\n  const page = json('page')\n</script>`,
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.text])).toEqual([
      ['page', false],
    ])
  })

  it('next-intl: the t members that answer do not carry the text', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl', 'next'),
      'messages/en.json': json({
        plain: 'Plain',
      }),
      'src/a.tsx': [
        `import { useTranslations } from 'next-intl'`,
        `const t = useTranslations('ns')`,
        `const a = t('plain')`,
        `const b = t.raw('plain')`,
        `const c = t.has('plain')`,
        `const d = t.rich('plain', {})`,
        `const e = t.markup('plain', {})`,
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.text])).toEqual([
      ['plain', undefined],
      ['plain', false],
      ['plain', false],
      ['plain', false],
      ['plain', false],
    ])
  })

  it('svelte-i18n: ICU quoting is decoded to the text it renders', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18n', 'svelte'),
      'src/locales/en.json': json({
        apos: 'Don\'\'t stop',
        quoted: 'Use \'{name}\' here',
      }),
      'src/App.svelte': `<p>{$_('apos')}</p>`,
    })
    expect(project.staticText('apos', 'en')?.value).toBe('Don\'t stop')
    expect(project.staticText('quoted', 'en')?.value).toBe('Use {name} here')
  })

  it('next-intl: ICU quoting is decoded to the text it renders', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl', 'next'),
      'messages/en.json': json({
        apos: 'Don\'\'t stop',
      }),
      'src/a.tsx': `const t = useTranslations()`,
    })
    expect(project.staticText('apos', 'en')?.value).toBe('Don\'t stop')
  })

  it('vue-i18n: static call params are recorded', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({
        app: {
          greeting: 'Hello {name}',
          literal: 'Hello {name}',
          fallback: 'Hello {name}',
          choice: 'Hello {name}',
          constant: 'Hello {name}',
        },
      }),
      'src/App.vue': `<script setup>
const name = 'Ada'
const { t } = useI18n()
const constant = t('app.constant', { name })
</script>
<template>
  <h1>{{ $t('app.greeting', { name: 'Ada', items: ['a', 'b'] }) }}</h1>
  <p>{{ $t('app.fallback', 'Default', { name: 'Ada' }) }}</p>
  <p>{{ $tc('app.choice', 3, { name: 'Ada' }) }}</p>
</template>`,
    })
    const params = new Map(project.usages().map(m => [m.usage.key, m.usage.paramValues] as const))
    expect(params.get('app.greeting')).toEqual({ name: 'Ada' })
    expect(params.get('app.fallback')).toEqual({ name: 'Ada' })
    expect(params.get('app.choice')).toEqual({ name: 'Ada' })
    expect(params.get('app.constant')).toEqual({ name: 'Ada' })
  })

  it('nuxt-i18n-micro: route names and dynamic keys', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('nuxt-i18n-micro', 'nuxt'),
      'locales/en.json': json({
        title: 'Site',
        list: { a: 'A' },
      }),
      'locales/pages/about/en.json': json({
        title: 'About',
        items: { a: 'A' },
      }),
      'pages/(marketing)/about.vue': `<script setup>\nconst { $t } = useI18n()\n$t(\`items.\${id}\`)\n$t(\`list.\${id}\`)\n</script>\n<template>{{ $t('title') }}</template>`,
      'components/pages/about.vue': `<template>{{ $t('title') }}</template>`,
    })
    expect(project.usages().map(m => `${m.usage.path}:${m.usage.key}`)).toEqual([
      'components/pages/about.vue:title',
      'pages/(marketing)/about.vue:pages.about.items.',
      'pages/(marketing)/about.vue:list.',
      'pages/(marketing)/about.vue:pages.about.title',
    ])
  })

  it('i18next: plural suffixes count as the base key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({ apple_one: 'apple', apple_other: 'apples', greet: 'Hi {{name}}' }),
      'src/a.ts': `i18next.t('apple', { count: 2 }); i18next.t('greet', { name })`,
    })
    expect(project.keys()).toEqual(['translation:apple_one', 'translation:apple_other', 'translation:greet'])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual([])
    expect(analysis.undefinedUsages).toEqual([])
  })

  it('i18next: context, ordinal and plural suffixes stack on the base key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({
        friend_other: 'friends',
        friend_male_one: 'a boyfriend',
        friend_male_other: 'boyfriends',
        place_ordinal_one: '{{count}}st',
        place_ordinal_other: '{{count}}th',
      }),
      'src/a.ts': `i18next.t('friend', { context: 'male', count: 2 }); i18next.t('place', { count: 1, ordinal: true })`,
    })
    const analysis = project.analyze()
    expect(analysis.unused).toEqual([])
    expect(analysis.undefinedUsages).toEqual([])
    expect(project.lookup('translation:friend', 'en')?.value).toBe('friends')
    expect(project.lookup('translation:place', 'en')?.value).toBe('{{count}}th')
  })

  it('i18next: a locale needs only the plural categories whole numbers select', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({ apple_one: 'an apple', apple_other: 'apples' }),
      'locales/fr/translation.json': json({ apple_one: 'une pomme', apple_other: 'pommes' }),
      'locales/es/translation.json': json({ apple_one: 'una manzana', apple_other: 'manzanas', apple_many: 'de manzanas' }),
      'src/a.ts': `i18next.t('apple', { count })`,
    })
    const missing = Object.fromEntries(project.analyze().coverage.map(c => [c.locale, c.missing]))
    // French `many` starts at 1,000,000: it is allowed, not required.
    expect(missing).toEqual({ en: [], es: [], fr: [] })
    expect(project.get('translation:apple_many')?.missing).toEqual([])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation')).toEqual([])
  })

  it('i18next: each locale needs the plural categories of its own language', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({
        apple_zero: 'no apples',
        apple_one: 'an apple',
        apple_other: 'apples',
        place_ordinal_one: '1st',
        place_ordinal_other: 'nth',
      }),
      'locales/ja/translation.json': json({ apple_other: 'りんご', place_ordinal_other: '番目' }),
      'locales/ru/translation.json': json({ apple_one: 'яблоко', apple_other: 'яблока', place_ordinal_other: '-й' }),
      'src/a.ts': `i18next.t('apple', { count }); i18next.t('place', { count, ordinal: true })`,
    })
    const missing = Object.fromEntries(project.analyze().coverage.map(c => [c.locale, c.missing]))
    // English has no `zero` category: `apple_zero` is optional. English ordinals have `two` and `few`.
    expect(missing).toEqual({
      en: ['translation:place_ordinal_few', 'translation:place_ordinal_two'],
      ja: [],
      ru: ['translation:apple_few', 'translation:apple_many'],
    })
    expect(project.get('translation:apple_one')?.missing).toEqual([])
    expect(project.lookup('translation:apple', 'ja')?.value).toBe('りんご')

    const diagnostic = project.analyze().diagnostics.find(d => d.code === 'x18n:missing-translation' && d.key === 'translation:apple_few')!
    expect(diagnostic.location?.path).toBe('locales/en/translation.json')
    const copy = diagnostic.fixes.find(fix => fix.title === 'Copy the source value')!
    await project.apply(project.plan(copy.ops))
    expect(project.message('translation:apple_few', 'ru')?.value).toBe('apples')
  })

  it('i18next: a locale with one form only shows it', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({ apple_one: 'an apple', apple_other: 'apples' }),
      'locales/de/translation.json': json({ apple_one: 'ein Apfel' }),
      'src/a.ts': `i18next.t('apple', { count })`,
    })
    expect(project.lookup('translation:apple', 'de')?.value).toBe('ein Apfel')
  })
})

describe('tier 2 presets', () => {
  it('svelte-i18next: $i18n.t in markup and script, with i18next keys', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('svelte-i18next', 'i18next', 'svelte'),
      'locales/en/translation.json': json({
        title: 'T',
        greet: 'Hi {{name}}',
        apple_one: 'apple',
        apple_other: 'apples',
        unused: 'U',
      }),
      'locales/en/errors.json': json({ notFound: 'Not found' }),
      'src/routes/+page.svelte': [
        '<script>',
        '  import { getContext } from \'svelte\'',
        '  const i18n = getContext("i18n")',
        '  const label = $i18n.t(\'greet\', { name: \'Ada\' })',
        '</script>',
        '<h1 title={$i18n.t(\'errors:notFound\')}>{$i18n.t(\'title\')}</h1>',
        '<p>{$i18n.t(\'apple\', { count: 2 })} {$i18n.t(\'notFound\', { ns: \'errors\' })} {$i18n.t(\'missing\')}</p>',
      ].join('\n'),
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    })
    const detected = project.explain().presets.filter(p => p.reason === 'detected').map(p => p.name)
    expect(detected).toEqual(['svelte-i18next', 'i18next', 'general'])
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'translation:greet',
      'errors:notFound',
      'translation:title',
      'translation:apple',
      'errors:notFound',
      'translation:missing',
    ])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual(['translation:unused'])
    expect(analysis.undefinedUsages.map(u => u.key)).toEqual(['translation:missing'])
  })
})

describe('dotnet-resx', () => {
  const data = (entries: Record<string, string>): string => `<?xml version="1.0" encoding="utf-8"?>
<root>
${Object.entries(entries).map(([name, value]) => `  <data name="${name}" xml:space="preserve">\n    <value>${value}</value>\n  </data>\n`).join('')}</root>
`
  const files = {
    'src/App/App.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web" />',
    'src/App/Resources/SharedResource.resx': data({
      'Hello': 'Hello {0}',
      'Save changes': 'Save changes',
      'Title': 'Title',
      'Nav.Home': 'Home',
    }),
    'src/App/Resources/SharedResource.de.resx': data({ Hello: 'Hallo {0}' }),
    'src/App/Resources/SharedResource.pt-BR.resx': data({ Hello: 'Olá {0}' }),
    'src/App/Resources/Views.Home.Index.resx': data({ Welcome: 'Welcome' }),
    'src/App/Views/Home/Index.cshtml': '@inject IViewLocalizer Localizer\n<h1>@Localizer["Hello", name]</h1>\n<p>@Localizer["Welcome"]</p>',
    'src/App/Pages/Nav.razor': '@inject IStringLocalizer<SharedResource> Loc\n<a>@Loc["Nav.Home"]</a>',
    'src/App/Controllers/HomeController.cs': [
      'var a = _localizer["Save changes"];',
      'var b = localizer.GetString("Title");',
      'var c = Properties.Resources.Hello;',
      'var d = Resources.ResourceManager.GetString(name);',
      'using App.Resources.Shared;',
    ].join('\n'),
  }

  it('detects the project, reads locales from file names and finds usages in .cs, .cshtml and .razor', async () => {
    const { project } = await createTestProject(files)
    expect(project.explain().presets.find(p => p.name === 'dotnet-resx')?.reason).toBe('detected')
    expect(project.locales).toEqual(['en', 'de', 'pt-BR'])
    expect(project.keys()).toEqual([
      'Hello',
      'Nav.Home',
      'Save changes',
      'Title',
      'Welcome',
    ])
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'Hello',
      'Hello',
      'Nav.Home',
      'Save changes',
      'Title',
      'Welcome',
    ])
    expect(project.analyze().unused).toEqual([])
  })

  it('is not detected without a .csproj', async () => {
    const { project } = await createTestProject({
      'Resources/Strings.resx': data({ a: 'A' }),
    })
    expect(project.explain().presets.find(p => p.name === 'dotnet-resx')?.reason).toBe('not-detected')
  })

  it('writes into existing files and creates new locale files next to the source', async () => {
    const { project, files: written } = await createTestProject(files)
    await project.apply(project.plan([
      {
        type: 'set',
        key: 'Title',
        locale: 'de',
        value: 'Titel',
      },
      {
        type: 'set',
        key: 'Title',
        locale: 'fr',
        value: 'Titre',
      },
    ]))
    expect(written.get('src/App/Resources/SharedResource.de.resx')).toBe(data({ Hello: 'Hallo {0}', Title: 'Titel' }))
    expect(written.get('src/App/Resources/SharedResource.fr.resx')).toContain('  <data name="Title" xml:space="preserve">\n    <value>Titre</value>\n  </data>\n</root>\n')
    expect(project.locales).toEqual(['en', 'de', 'fr', 'pt-BR'])
    expect(project.message('Title', 'fr')?.resource).toBe('src/App/Resources/SharedResource.fr.resx@fr')
  })

  it('reads `X.<name>.resx` as a locale only when `X.resx` exists', async () => {
    const { project } = await createTestProject({
      'App.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web" />',
      'Resources/Views.Shared.Nav.resx': data({ Home: 'Home' }),
      'Resources/Views.Shared.Nav.de.resx': data({ Home: 'Start' }),
      'Resources/Pages.App.resx': data({ Title: 'App' }),
    })
    expect(project.locales).toEqual(['en', 'de'])
    expect(project.message('Title', 'en')?.resource).toBe('Resources/Pages.App.resx@en')
    expect(project.message('Home', 'de')?.resource).toBe('Resources/Views.Shared.Nav.de.resx@de')
  })

  it('compares composite format items, not escaped braces', async () => {
    const { project } = await createTestProject({
      'App.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web" />',
      'Strings.resx': data({ Price: '{0:C} for {1,-10} {{literal}}', Hi: 'Hi {name}' }),
      'Strings.de.resx': data({ Price: '{0:N2} für {2} {{other}}', Hi: 'Hallo {name}' }),
    })
    const mismatches = project.analyze().diagnostics.filter(d => d.code === 'x18n:placeholder-mismatch')
    expect(mismatches.map(d => d.message)).toEqual(['"Price" in de has different placeholders than en: missing 1; unexpected 2.'])
  })
})

// Cases that i18n-ally-next fixed after the fork of i18n-ally.
describe('namespaces', () => {
  it('react-i18next: folders, keyPrefix, flat dotted keys, Translation and withTranslation', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next', 'i18next'),
      'locales/en/translation.json': json({ 'common.stackTrace': 'Stack', 'title': 'T' }),
      'locales/en/errors.json': json({ notFound: 'Not found' }),
      'locales/en/pages/home.json': json({
        title: 'Home',
        foo: {
          bar: { baz: 'B' },
        },
      }),
      'src/A.tsx': [
        `function A() { const { t } = useTranslation(); return t('common.stackTrace') + t('errors:notFound') }`,
        `function B() { const { t } = useTranslation('pages/home', { keyPrefix: 'foo.bar' }); return t('baz') + t('translation:title') }`,
        `function C() { const { t } = useTranslation('pages/home'); return t('title') + t('pages/home:foo.bar.baz') }`,
        `function E() { const { t } = useTranslation(undefined, { keyPrefix: 'common' }); return t('stackTrace') }`,
        `function F() { return <Translation ns="pages/home" keyPrefix="foo.bar">{t => <p>{t('baz')}</p>}</Translation> }`,
      ].join('\n'),
      'src/D.tsx': `function D({ t }) { return t('notFound') }\nexport default withTranslation('errors')(D)\n`,
      'src/G.tsx': `function G({ t }) { return t('baz') }\nexport default withTranslation('pages/home', { keyPrefix: 'foo.bar' })(G)\n`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespaces}.json' },
      ],
      keyStyle: 'flat',
    })
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'translation:common.stackTrace',
      'errors:notFound',
      'pages/home:foo.bar.baz',
      'translation:title',
      'pages/home:title',
      'pages/home:foo.bar.baz',
      'translation:common.stackTrace',
      'pages/home:foo.bar.baz',
      'errors:notFound',
      'pages/home:foo.bar.baz',
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('react-i18next: a namespace that is no literal leaves its keys dynamic unless they name one', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next', 'i18next'),
      'locales/en/translation.json': json({
        title: 'T',
        user: { title: 'U' },
      }),
      'locales/en/errors.json': json({ title: 'E' }),
      'src/A.tsx': [
        `function A({ ns }) { const { t } = useTranslation(ns); return t('title') + t('errors:title') }`,
        // `null`, `void 0` and `{undefined}` pass no namespace.
        `function C() { const t = i18next.getFixedT(null, null, 'user'); return t('title') }`,
        `function D() { const t = i18next.getFixedT(null, void 0, 'user'); return t('title') }`,
        `function E() { return <Translation ns={undefined}>{t => <p>{t('title')}</p>}</Translation> }`,
      ].join('\n'),
      // The namespace of the folder does not stand in for one the scanner cannot read.
      'src/admin/F.tsx': `function F({ ns }) { const { t } = useTranslation(ns); return t('title') }`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespaces}.json' },
      ],
      namespace: {
        byFile: { 'src/admin/**': 'errors' },
      },
    })
    expect(project.usages().map(m => [m.usage.key, m.usage.dynamic, m.usage.scopeNamespace])).toEqual([
      [undefined, 'unknown', undefined],
      ['errors:title', false, undefined],
      ['translation:user.title', false, undefined],
      ['translation:user.title', false, undefined],
      ['translation:title', false, undefined],
      [undefined, 'unknown', undefined],
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
    expect(project.analyze().unused).toEqual([])
  })

  it('react-i18next: a namespace that is no literal leaves keys known without namespaces', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next', 'i18next'),
      'locales/en.json': json({ title: 'T' }),
      'src/A.tsx': `import { NS } from './ns'\nfunction A() { const { t } = useTranslation(NS); return t('title') + t('missing') }`,
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    expect(project.usages().map(m => [m.usage.key, m.usage.dynamic])).toEqual([
      ['title', false],
      ['missing', false],
    ])
    expect(project.analyze().undefinedUsages.map(u => u.key)).toEqual(['missing'])
  })

  it('i18next: a configured default namespace and explicit ones', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({ a: 'A' }),
      'locales/en/errors.json': json({ x: 'X' }),
      'src/a.ts': `i18next.t('x'); i18next.t('errors:x'); i18next.t('translation:a')`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      namespace: { default: 'errors' },
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['errors:x', 'errors:x', 'translation:a'])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('i18next: fallbackNS from the init code finds keys missing in the scope namespace', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next', 'i18next'),
      'src/i18n.ts': `i18next.init({ defaultNS: 'app', fallbackNS: ['common'] })`,
      'locales/en/app.json': json({ title: 'App', save: 'Save app' }),
      'locales/en/common.json': json({ save: 'Save', delete: 'Delete' }),
      'locales/en/event.json': json({ name: 'Name' }),
      'src/Event.tsx': `const { t } = useTranslation('event'); t('name'); t('delete'); t('nope'); t('app:title')`,
      'src/App.tsx': `const { t } = useTranslation(); t('save'); t('delete')`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    })
    expect(project.config.namespace).toMatchObject({
      default: 'app',
      fallback: ['common'],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'app:save',
      'common:delete',
      'event:name',
      'common:delete',
      'event:nope',
      'app:title',
    ])
    expect(project.analyze().undefinedUsages.map(u => u.key)).toEqual(['event:nope'])
  })

  it('i18next: keeps fallbackNS resolution when nsSeparator is false', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next'),
      'src/i18n.ts': `i18next.init({ defaultNS: 'app', fallbackNS: ['common'], nsSeparator: false })`,
      'locales/en/app.json': json({ title: 'Title EN' }),
      'locales/fr/common.json': json({ title: 'Titre FR' }),
      'src/App.tsx': `const { t } = useTranslation(); t('title')`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
    })
    expect(project.config.namespace).toMatchObject({
      separator: false,
      default: 'app',
      fallback: ['common'],
    })
    expect(project.lookup('app:title', 'fr')?.value).toBe('Titre FR')
    expect(project.analyze().coverage.find(c => c.locale === 'fr')?.missing).not.toContain('app:title')
  })

  const i18nextCliConfig = [
    `import { defineConfig } from 'i18next-cli'`,
    `export default defineConfig({`,
    `  locales: ['de', 'en'],`,
    `  extract: {`,
    `    input: ['src/**/*.{ts,tsx}'],`,
    `    output: 'public/locales/{{language}}/{{namespace}}.json',`,
    `    primaryLanguage: 'en',`,
    `    defaultNS: 'app',`,
    `    fallbackNS: 'common',`,
    `    nsSeparator: '|',`,
    `    keySeparator: false,`,
    `    functions: ['t', '*.t', 'translate'],`,
    `    transComponents: ['Trans', 'Message'],`,
    `    useTranslationNames: ['useTranslation', { name: 'useScoped', nsArg: 1 }],`,
    `    ignore: ['src/legacy/**'],`,
    `  },`,
    `})`,
  ].join('\n')

  it('react-i18next: reads the i18next-cli config', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next', 'i18next'),
      'i18next.config.ts': i18nextCliConfig,
      'public/locales/en/app.json': json({ 'title': 'App', 'menu.open': 'Open' }),
      'public/locales/en/common.json': json({ save: 'Save' }),
      'public/locales/en/pages/home.json': json({ hello: 'Hello' }),
      'public/locales/de/app.json': json({ title: 'App' }),
      'public/locales/fr/app.json': json({ title: 'App' }),
      'src/App.tsx': [
        `const { t } = useTranslation(); t('menu.open'); t('save'); t('pages/home|hello')`,
        `translate('title'); <Message i18nKey="save" />`,
        `function Home() { const { t } = useScoped('x', 'pages/home'); return t('hello') }`,
      ].join('\n'),
      'src/legacy/old.ts': `translate('gone')`,
    })
    expect(project.config).toMatchObject({
      sourceLocale: 'en',
      locales: ['de', 'en'],
      keySeparator: false,
      resources: [
        { pattern: 'public/locales/{locale}/{namespaces}.json' },
      ],
      namespace: {
        separator: '|',
        default: 'app',
        fallback: ['common'],
      },
    })
    expect(project.config.usage.exclude).toContain('src/legacy/**')
    expect(project.config.usage.calls.filter(spec => spec.callee === 'useTranslation')).toHaveLength(1)
    expect(project.config.usage.calls.find(spec => spec.callee === 'translate')?.params).toMatchObject({
      arg: [1, 2],
    })
    expect(project.usages().map(m => m.usage.key)).toEqual([
      'app:menu.open',
      'common:save',
      'pages/home:hello',
      'app:title',
      'common:save',
      'pages/home:hello',
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('i18next: the x18n config wins over the i18next-cli config', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'i18next.config.ts': i18nextCliConfig,
      'locales/de/common.json': json({ save: 'Speichern' }),
    }, {
      sourceLocale: 'de',
      locales: ['de'],
      keyStyle: 'nested',
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      namespace: { default: 'common', separator: ':' },
    })
    expect(project.config).toMatchObject({
      sourceLocale: 'de',
      locales: ['de'],
      keyStyle: 'nested',
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      namespace: {
        separator: ':',
        default: 'common',
        fallback: ['common'],
      },
    })
  })

  it('i18next: values of the i18next-cli config that are not literals are skipped', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'i18next.config.js': [
        `const locales = process.env.LOCALES.split(',')`,
        `const config = {`,
        `  locales,`,
        `  extract: {`,
        `    output: (language, namespace) => \`locales/\${language}/\${namespace}.json\`,`,
        `    primaryLanguage: process.env.PRIMARY,`,
        `    defaultNS: false,`,
        `    fallbackNS: [getFallback(), 'shared'],`,
        `    functions: [...names, \`tr\`],`,
        `    ...more,`,
        `  },`,
        `}`,
        `module.exports = config`,
      ].join('\n'),
      'locales/en/translation.json': json({ a: 'A' }),
    })
    expect(project.config).toMatchObject({
      sourceLocale: 'en',
      locales: undefined,
      resources: [],
      namespace: {
        default: undefined,
        fallback: ['shared'],
      },
    })
  })

  it('namespace.byFile names the namespace of keys per source folder', async () => {
    const { project } = await createTestProject({
      'locales/en/a.json': json({ productName: 'A' }),
      'locales/en/b.json': json({ productName: 'B' }),
      'a/src/index.js': `t('productName'); t('b:productName')`,
      'b/src/index.js': `t('productName')`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      namespace: {
        separator: ':',
        byFile: { 'a/**': 'a', 'b/**': 'b' },
      },
      usage: {
        calls: [
          { callee: 't' },
        ],
      },
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['a:productName', 'b:productName', 'b:productName'])
    expect(project.analyze().unused).toEqual([])
  })

  it('a custom separator and a hook with a fixed namespace', async () => {
    const { project, files } = await createTestProject({
      'locales/en/shared.json': json({
        type: { bug: 'Bug' },
      }),
      'locales/en/common.json': json({ ok: 'OK' }),
      'src/a.ts': `const { t } = useSharedTranslation(); t('type.bug'); t('common|ok')`,
    }, {
      resources: [
        { pattern: 'locales/{locale}/{namespace}.json' },
      ],
      namespace: { separator: '|' },
      usage: {
        calls: [
          { callee: 'useSharedTranslation', factory: true, namespace: 'shared' },
        ],
      },
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['shared:type.bug', 'common:ok'])
    expect(project.parseKey('common|ok')).toBe('common:ok')
    await project.apply(project.plan([
      { type: 'rename', from: 'shared:type.bug', to: 'common:bug' },
    ]))
    expect(files.get('src/a.ts')).toBe(`const { t } = useSharedTranslation(); t('common|bug'); t('common|ok')`)
  })

  it('angular-localize: reads angular.json, i18n attributes and $localize', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('@angular/core', '@angular/localize'),
      'angular.json': json({
        projects: {
          app: {
            i18n: {
              sourceLocale: { code: 'en-GB', subPath: '' },
              locales: {
                tr: 'src/locale/messages.tr.json',
                es: { translation: 'src/locale/messages.es.json' },
              },
            },
            architect: {
              'extract-i18n': {
                options: { format: 'json', outputPath: 'src/locale' },
              },
            },
          },
        },
      }),
      'src/locale/messages.json': json({
        locale: 'en-GB',
        translations: {
          'home.intro': 'Hi, I\'m {$START_LINK}kæm{$CLOSE_LINK}.',
          'nav.blog': 'Blog',
          'title.projects': 'Projects',
          'unused.key': 'Unused',
        },
      }),
      'src/locale/messages.tr.json': json({
        locale: 'tr',
        translations: {
          'home.intro': 'Merhaba, ben {$START_LINK}kæm{$CLOSE_LINK}.',
          'nav.blog': 'Blog',
          'title.projects': 'Projeler',
          'unused.key': 'Kullanılmıyor',
        },
      }),
      'src/locale/messages.es.json': json({
        locale: 'es',
        translations: {
          'home.intro': 'Hola, soy {$START_LINK}kæm.',
          'title.projects': 'Proyectos',
          'unused.key': 'Sin usar',
        },
      }),
      'src/app/home.html': [
        `<p i18n="@@home.intro">Hi, I'm <a routerLink="/kam">kæm</a>.</p>`,
        `<a title="Blog" i18n-title="site menu|Blog link@@nav.blog">Blog</a>`,
        `<p i18n="@@missing.key">Missing</p>`,
      ].join('\n'),
      'src/app/app.routes.ts': `export const routes = [{ path: 'projects', title: $localize\`:@@title.projects:Projects\` }]`,
    })
    expect(project.explain().presets.find(p => p.name === 'angular-localize')?.reason).toBe('detected')
    expect(project.sourceLocale).toBe('en-GB')
    expect([...project.locales].sort()).toEqual(['en-GB', 'es', 'tr'])
    expect(project.keys()).toEqual([
      'home.intro',
      'nav.blog',
      'title.projects',
      'unused.key',
    ])
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'home.intro',
      'missing.key',
      'nav.blog',
      'title.projects',
    ])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual(['unused.key'])
    expect(analysis.undefinedUsages.map(u => u.key)).toEqual(['missing.key'])
    expect(analysis.diagnostics.filter(d => d.code === 'x18n:placeholder-mismatch').map(d => [d.key, d.locale])).toEqual([
      ['home.intro', 'es'],
    ])

    await write(project, [
      {
        type: 'set',
        key: 'nav.blog',
        locale: 'es',
        value: 'Blog',
      },
    ])
    expect(JSON.parse(files.get('src/locale/messages.es.json')!)).toEqual({
      locale: 'es',
      translations: {
        'home.intro': 'Hola, soy {$START_LINK}kæm.',
        'title.projects': 'Proyectos',
        'unused.key': 'Sin usar',
        'nav.blog': 'Blog',
      },
    })
  })

  it('angular-localize: XLIFF files and messages without custom ids', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('@angular/core', '@angular/localize'),
      'angular.json': json({
        projects: {
          app: {
            root: '',
            i18n: {
              locales: { tr: 'src/locale/messages.tr.xlf' },
            },
            architect: {
              'extract-i18n': {
                options: { outputPath: 'src/locale' },
              },
            },
          },
        },
      }),
      'src/locale/messages.xlf': [
        `<?xml version="1.0" encoding="UTF-8" ?>`,
        `<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">`,
        `  <file source-language="en-US" datatype="plaintext" original="ng2.template">`,
        `    <body>`,
        `      <trans-unit id="2023484548631819319" datatype="html">`,
        `        <source>Hello world</source>`,
        `      </trans-unit>`,
        `      <trans-unit id="8889534073701065911" datatype="html">`,
        `        <source>Welcome, <x id="INTERPOLATION" equiv-text="{{ name }}"/>!</source>`,
        `      </trans-unit>`,
        `    </body>`,
        `  </file>`,
        `</xliff>`,
        ``,
      ].join('\n'),
      'src/locale/messages.tr.xlf': [
        `<?xml version="1.0" encoding="UTF-8" ?>`,
        `<xliff version="1.2" xmlns="urn:oasis:names:tc:xliff:document:1.2">`,
        `  <file source-language="en-US" target-language="tr" datatype="plaintext" original="ng2.template">`,
        `    <body>`,
        `      <trans-unit id="2023484548631819319" datatype="html">`,
        `        <source>Hello world</source>`,
        `        <target>Merhaba dünya</target>`,
        `      </trans-unit>`,
        `      <trans-unit id="8889534073701065911" datatype="html">`,
        `        <source>Welcome, <x id="INTERPOLATION" equiv-text="{{ name }}"/>!</source>`,
        `      </trans-unit>`,
        `    </body>`,
        `  </file>`,
        `</xliff>`,
        ``,
      ].join('\n'),
      'src/app/app.html': `<h1 i18n>Hello world</h1>\n<p i18n="site intro|Shown on the home page">Welcome, {{ name }}!</p>`,
    })
    expect(project.sourceLocale).toBe('en-US')
    expect(project.usages().map(m => m.usage.key)).toEqual(['2023484548631819319', '8889534073701065911'])
    expect(project.analyze().unused).toEqual([])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-translation').map(d => d.key)).toEqual(['8889534073701065911'])
    await write(project, [
      {
        type: 'set',
        key: '8889534073701065911',
        locale: 'tr',
        value: 'Hoş geldin, {$INTERPOLATION}!',
      },
    ])
    expect(files.get('src/locale/messages.tr.xlf')).toContain('<target>Hoş geldin, <x id="INTERPOLATION" equiv-text="{{ name }}"/>!</target>')
  })

  it('angular-localize: not detected without an i18n block', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@angular/localize'),
      'angular.json': json({
        projects: { app: {} },
      }),
    })
    expect(project.explain().presets.find(p => p.name === 'angular-localize')?.reason).toBe('not-detected')
  })

  it('ngx-translate: standalone translate() and ternary before pipe', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        a: { yes: 'Yes', no: 'No' },
        standalone: { key: 'Standalone' },
      }),
      'src/app/app.component.html': `{{ (ok ? 'a.yes' : 'a.no') | translate }}`,
      'src/app/app.component.ts': [
        `import { translate } from '@ngx-translate/core'`,
        `export function label() { return translate('standalone.key') }`,
      ].join('\n'),
    })
    expect(project.explain().presets.find(p => p.name === 'ngx-translate')?.reason).toBe('detected')
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['a.no', 'a.yes', 'standalone.key'])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('ngx-translate: the HTML translate attribute is not a key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        real: { key: 'Real' },
      }),
      'src/app/app.component.html': [
        `<html translate="no">`,
        `<p translate='yes'>x</p>`,
        `<p translate="real.key"></p>`,
        `</html>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['real.key'])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('ngx-translate: an argument of an earlier pipe is not a key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        real: { key: 'Real' },
      }),
      'src/app/app.component.html': [
        `<p>{{ tx | explanationKey: 'title' | translate }}</p>`,
        `<p>{{ tx | explanationKey:'title' | translate }}</p>`,
        `<p>{{ 'real.key' | translate }}</p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['real.key'])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('ngx-translate: an operand of a concatenation is not a key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        real: { key: 'Real' },
      }),
      'src/app/app.component.html': [
        `<p>{{ 'salesHub.links.' + link.id + '.title' | translate }}</p>`,
        `<p>{{ 'salesHub.links.' + link.id + '.text' | translate }}</p>`,
        `<p>{{ 'a.' +'b' | translate }}</p>`,
        `<p>{{ 'a.' +`,
        `  'b' | translate }}</p>`,
        `<p>{{ 'real.key' | translate }}</p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['real.key'])
    expect(project.analyze().undefinedUsages).toEqual([])
  })

  it('ngx-translate: a key beside a concatenation still matches', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        else: { key: 'E' },
        beside: { key: 'B' },
      }),
      'src/app/app.component.html': [
        `<p>{{ ok ? 'a.' + id : 'else.key' | translate }}</p>`,
        `<p>{{ ('a.' + id | translate) + ('beside.key' | translate) }}</p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['beside.key', 'else.key'])
    expect(project.analyze().unused).toEqual([])
  })

  it('ngx-translate: every branch of a nested ternary before pipe', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        level: { great: 'Great', average: 'Average', low: 'Low' },
      }),
      'src/app/app.component.html': `{{ (n >= 75 ? 'level.great' : n >= 50 ? 'level.average' : 'level.low') | translate }}`,
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['level.average', 'level.great', 'level.low'])
    expect(project.analyze().unused).toEqual([])
  })

  it('ngx-translate: the pipe and attribute shapes still match', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        attr: { key: 'A' },
        start: { key: 'S' },
        bound: { key: 'B' },
        a: { yes: 'Yes', no: 'No' },
        else: { key: 'E' },
        object: { key: 'O' },
        params: { key: 'P {{count}}' },
      }),
      'src/app/app.component.html': [
        `<p translate="attr.key"></p>`,
        `<p>{{ 'start.key' | translate }}</p>`,
        `<p [title]="'bound.key' | translate"></p>`,
        `<p>{{ (ok ? 'a.yes' : 'a.no') | translate }}</p>`,
        `<p>{{ ok ? label : 'else.key' | translate }}</p>`,
        `<p [translateParams]="{ label: 'object.key' | translate }"></p>`,
        `<p>{{ 'params.key' | translate: { count: n } }}</p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'a.no',
      'a.yes',
      'attr.key',
      'bound.key',
      'else.key',
      'object.key',
      'params.key',
      'start.key',
    ])
    expect(project.analyze().unused).toEqual([])
  })

  it('ngx-translate: literal bound directives and whitespace', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        attr: { spaced: 'S' },
        bound: { key: 'B', double: 'D', template: 'T' },
        bind: { key: 'K', space: 'S' },
      }),
      'src/app/app.component.html': [
        `<p translate = "attr.spaced"></p>`,
        `<p [translate] = "'bound.key'"></p>`,
        `<p [translate]='"bound.double"'></p>`,
        '<p [translate]="`bound.template`"></p>',
        `<p bind-translate="'bind.key'"></p>`,
        `<p bind-translate = "'bind.space'"></p>`,
        `<p [translate]="someKey"></p>`,
        `<p bind-translate="someKey"></p>`,
        '<p [translate]="`bound.${id}`"></p>', // eslint-disable-line no-template-curly-in-string
        `<p data-bind-translate="'bind.data'"></p>`,
        `<p translate="yes"></p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'attr.spaced',
      'bind.key',
      'bind.space',
      'bound.double',
      'bound.key',
      'bound.template',
    ])
    expect(project.analyze().unused).toEqual([])
  })

  it('angular-i18next: pipes, array keys, ternaries and service calls', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({
        a: '1',
        b: '2',
        c: '3',
        d: '4',
        e: '5',
        f: '6',
        g: '7',
        h: '8',
        i: '9',
        unused: 'x',
      }),
      'src/locales/en.admin.json': json({ title: 'Admin' }),
      'src/app/app.html': [
        '<p>{{ \'a\' | i18next }}</p>',
        '<p [title]="\'b\' | i18nextEager"></p>',
        '<p>{{ \'c\' | i18nextCap }}</p>',
        '<p>{{ \'d\' | i18next: { count: 2 } | i18nextFormat: \'cap\' }}</p>',
        '<p>{{ (on ? \'e\' : \'f\') | i18next }}</p>',
        '<p>{{ [\'g\', \'h\'] | i18next }}</p>',
        '<p>{{ \'admin:title\' | i18next }}</p>',
        '<p>{{ \'nope\' | i18nextFormat }}</p>',
      ].join('\n'),
      'src/app/app.ts': 'export class App { t() { return this.i18NextService.t(\'i\') } }',
    })
    expect(project.explain().presets.find(p => p.name === 'angular-i18next')?.reason).toBe('detected')
    const used = new Set(project.usages().map(m => m.usage.key))
    for (const key of [
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
    ])
      expect(used, key).toContain(`translation:${key}`)
    expect(used).toContain('admin:title')
    expect(used).not.toContain('translation:nope')
    expect(used).not.toContain('translation:unused')
  })

  it('angular-i18next: services and pipes under any name, with their options', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({
        a: '1',
        b: '2',
        c: '3',
        d: '4',
        e: '5',
      }),
      'src/locales/en.admin.json': json({ f: '6' }),
      'src/app/app.ts': [
        'export class App {',
        '  constructor(@Inject(I18NEXT_SERVICE) private lang: ITranslationService, private pipe: I18NextPipe) {}',
        '  words = inject(I18NEXT_SERVICE)',
        '  run() {',
        '    this.lang.t(\'a\')',
        '    this.words.t(\'b\', { count: 2, name: x })',
        '    this.lang.exists(\'c\')',
        '    this.pipe.transform(\'d\')',
        '    this.lang.t(\'f\', { ns: \'admin\' })',
        '    this.other.t(\'nope\')',
        '  }',
        '}',
      ].join('\n'),
    })
    const found = project.usages()
    expect(new Set(found.map(m => m.usage.key))).toEqual(new Set([
      'translation:a',
      'translation:b',
      'translation:c',
      'translation:d',
      'admin:f',
    ]))
    expect(found.find(m => m.usage.key === 'translation:b')!.usage.params).toEqual(['name'])
  })

  it('angular-i18next: pipe options and dynamic keys', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({
        a: '1',
        status: { on: 'On', off: 'Off' },
        tpl: { x: '2' },
        free: '3',
      }),
      'src/locales/en.admin.json': json({ b: '4' }),
      'src/app/app.html': [
        '{{ \'b\' | i18next: { ns: \'admin\', name: who } }}',
        '{{ \'a\' | i18next: { defaultValue: \'Hi\', count: 1 } }}',
        '{{ (\'status.\' + state) | i18next }}',
        '{{ `tpl.${x}` | i18nextEager }}', // eslint-disable-line no-template-curly-in-string
      ].join('\n'),
    })
    const found = project.usages()
    const b = found.find(m => m.usage.key === 'admin:b')!
    expect(b.usage.params).toEqual(['name'])
    expect(found.find(m => m.usage.key === 'translation:a')!.usage.defaultValue).toBe('Hi')
    const unused = project.analyze().unused
    expect(unused).toContain('translation:free')
    expect(unused).not.toContain('translation:status.on')
    expect(unused).not.toContain('translation:tpl.x')
  })

  it('angular-i18next: an unknown key in a pipe keeps others from being called unused only with a prefix', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ a: '1' }),
      'src/app/app.html': '{{ label | i18next }}',
    })
    expect(project.usages().map(m => m.usage.dynamic)).toEqual(['unknown'])
  })

  it('angular-i18next: provider namespace and scope reach pipes, not services', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({
        plain: '1',
        svc: '2',
        kept: '3',
        out: '4',
      }),
      'src/locales/en.feature.json': json({
        person: { name: 'N' },
        title: 'T',
        own: 'O',
      }),
      'src/app/feature/feature.component.ts': [
        '@Component({ templateUrl: \'./feature.component.html\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'feature\' }, { provide: I18NEXT_SCOPE, useValue: \'person\' }] })',
        'export class Feature { constructor(private i18NextService: I18NextService) { this.i18NextService.t(\'svc\') } }',
      ].join('\n'),
      'src/app/feature/feature.component.html': [
        '{{ \'name\' | i18next }}',
        '{{ \'title\' | i18next }}',
        '{{ \'translation:kept\' | i18next }}',
        '{{ \'out\' | i18next: { prependNamespace: false, prependScope: false } }}',
      ].join('\n'),
      'src/app/routes/feature.module.ts': 'export const p = [{ provide: I18NEXT_NAMESPACE, useValue: [\'feature\', \'other\'] }]',
      'src/app/routes/page/page.html': '{{ \'own\' | i18next }}',
      'src/app/outside.html': '{{ \'plain\' | i18next }}',
    })
    const keys = new Set(project.usages().map(m => m.usage.key))
    for (const key of [
      'feature:person.name',
      'feature:title',
      'translation:kept',
      'translation:out',
      'translation:svc',
      'feature:own',
      'translation:plain',
    ])
      expect(keys, key).toContain(key)
  })

  it('angular-i18next: keys of an array provider fall back in order', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ base: '1' }),
      'src/locales/en.feature.json': json({ first: '2' }),
      'src/locales/en.other.json': json({ second: '3' }),
      'src/app/routes/feature.module.ts': 'export const p = [{ provide: I18NEXT_NAMESPACE, useValue: [\'feature\', \'other\'] }]',
      'src/app/routes/page.html': '{{ \'first\' | i18next }}{{ \'second\' | i18next }}{{ \'base\' | i18next }}',
    })
    expect(project.analyze().unused).toEqual([])
    expect(project.usages().map(m => m.usage.key)).toEqual(['feature:first', 'other:second', 'translation:base'])
  })

  it('angular-i18next: providers reach child components through templates', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ free: '1' }),
      'src/locales/en.feature.json': json({
        inChild: '2',
        inGrand: '3',
        spare: '4',
        attr: '5',
      }),
      'src/locales/en.other.json': json({ mine: '6' }),
      'src/a/parent.ts': '@Component({ selector: \'app-parent\', templateUrl: \'./parent.html\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'feature\' }] })\nexport class Parent {}',
      'src/a/parent.html': '<app-child></app-child><div appAttr></div><app-own />',
      'src/b/child.ts': '@Component({ selector: \'app-child\', templateUrl: \'./child.html\' })\nexport class Child {}',
      'src/b/child.html': '{{ \'inChild\' | i18next }}<app-grand />',
      'src/c/grand.ts': '@Component({ selector: \'app-grand\', template: `{{ \'inGrand\' | i18next }}` })\nexport class Grand {}',
      'src/d/attr.ts': '@Component({ selector: \'[appAttr]\', template: `{{ \'attr\' | i18next }}` })\nexport class Attr {}',
      'src/e/own.ts': '@Component({ selector: \'app-own\', template: `{{ \'mine\' | i18next }}`, providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'other\' }] })\nexport class Own {}',
      'src/f/free.ts': '@Component({ selector: \'app-free\', template: `{{ \'free\' | i18next }}` })\nexport class Free {}',
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'feature:attr',
      'feature:inChild',
      'feature:inGrand',
      'other:mine',
      'translation:free',
    ])
    expect(project.analyze().unused).toEqual(['feature:spare'])
  })

  it('angular-i18next: module and route providers reach the components they name', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ outside: '1' }),
      'src/locales/en.mod.json': json({ declared: '2' }),
      'src/locales/en.route.json': json({ lazy: '3', eager: '4', grand: '5' }),
      'src/m/feature.module.ts': '@NgModule({ declarations: [Declared], providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'mod\' }] })\nexport class M {}',
      'src/other/declared.ts': '@Component({ selector: \'app-d\', template: `{{ \'declared\' | i18next }}` })\nexport class Declared {}',
      'src/app/routes.ts': [
        'export const routes = [',
        '  { path: \'a\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'route\' }], children: [',
        '    { path: \'b\', component: Eager },',
        '    { path: \'c\', loadComponent: () => import(\'../lazy/lazy\').then(m => m.Lazy) },',
        '    { path: \'d\', loadChildren: () => import(\'../lazy/more.routes\') },',
        '  ] },',
        '  { path: \'x\', component: Outside },',
        ']',
      ].join('\n'),
      'src/here/eager.ts': '@Component({ selector: \'app-e\', template: `{{ \'eager\' | i18next }}` })\nexport class Eager {}',
      'src/lazy/lazy.ts': '@Component({ selector: \'app-l\', template: `{{ \'lazy\' | i18next }}` })\nexport class Lazy {}',
      'src/lazy/more.routes.ts': 'export default [{ path: \'\', component: Grand }]',
      'src/lazy/grand.ts': '@Component({ selector: \'app-g\', template: `{{ \'grand\' | i18next }}` })\nexport class Grand {}',
      'src/here/outside.ts': '@Component({ selector: \'app-o\', template: `{{ \'outside\' | i18next }}` })\nexport class Outside {}',
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'mod:declared',
      'route:eager',
      'route:grand',
      'route:lazy',
      'translation:outside',
    ])
  })

  it('angular-i18next: several scopes are tried in order', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({
        first: { a: '1' },
        second: { b: '2' },
        c: '3',
      }),
      'src/x.ts': '@Component({ selector: \'app-x\', template: `{{ \'a\' | i18next }}{{ \'b\' | i18next }}{{ \'c\' | i18next }}`, providers: [{ provide: I18NEXT_SCOPE, useValue: [\'first\', \'second\'] }] })\nexport class X {}',
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['translation:first.a', 'translation:second.b', 'translation:c'])
  })

  it('angular-i18next: a scope also counts in the default namespace, as the library tries it', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({
        person: { name: '1' },
      }),
      'src/locales/en.feature.json': json({ title: '2' }),
      'src/x.ts': '@Component({ selector: \'app-x\', template: `{{ \'name\' | i18next }}{{ \'title\' | i18next }}`, providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'feature\' }, { provide: I18NEXT_SCOPE, useValue: \'person\' }] })\nexport class X {}',
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['translation:person.name', 'feature:title'])
  })

  it('angular-i18next: several components in one file keep their own providers', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ free: '1' }),
      'src/locales/en.a.json': json({ inA: '2' }),
      'src/locales/en.b.json': json({ inB: '3' }),
      'src/x.ts': [
        '@Component({ selector: \'app-a\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'a\' }], template: `{{ \'inA\' | i18next }}` })',
        'export class A {}',
        '@Component({ selector: \'app-b\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'b\' }], template: `{{ \'inB\' | i18next }}` })',
        'export class B {}',
        '@Component({ selector: \'app-c\', template: `{{ \'free\' | i18next }}` })',
        'export class C {}',
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['a:inA', 'b:inB', 'translation:free'])
  })

  it('angular-i18next: providers reach routed components through router-outlet', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ outside: '1' }),
      'src/locales/en.shell.json': json({ inner: '2', lazy: '3' }),
      'src/shell.ts': '@Component({ selector: \'app-shell\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'shell\' }], template: `<router-outlet />` })\nexport class Shell {}',
      'src/inner.ts': '@Component({ selector: \'app-inner\', template: `{{ \'inner\' | i18next }}` })\nexport class Inner {}',
      'src/lazy.ts': '@Component({ selector: \'app-lazy\', template: `{{ \'lazy\' | i18next }}` })\nexport class Lazy {}',
      'src/outside.ts': '@Component({ selector: \'app-out\', template: `{{ \'outside\' | i18next }}` })\nexport class Outside {}',
      'src/routes.ts': 'export const routes = [{ path: \'a\', component: Shell, children: [{ path: \'b\', component: Inner }, { path: \'c\', loadComponent: () => import(\'./lazy\').then(m => m.Lazy) }] }, { path: \'x\', component: Outside }]',
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual(['shell:inner', 'shell:lazy', 'translation:outside'])
  })

  it('angular-i18next: a bootstrapped component with an outlet reaches every route', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.root.json': json({ page: '1' }),
      'src/root.ts': '@Component({ selector: \'app-root\', providers: [{ provide: I18NEXT_NAMESPACE, useValue: \'root\' }], template: `<router-outlet />` })\nexport class Root {}',
      'src/main.ts': 'bootstrapApplication(Root, config)',
      'src/page.ts': '@Component({ selector: \'app-page\', template: `{{ \'page\' | i18next }}` })\nexport class Page {}',
      'src/routes.ts': 'export const routes = [{ path: \'\', component: Page }]',
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['root:page'])
  })

  it('angular-i18next: getFixedT on a service of any name', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ other: '1' }),
      'src/locales/en.admin.json': json({
        form: { name: '2' },
      }),
      'src/x.ts': 'export class X { constructor(@Inject(I18NEXT_SERVICE) private lang: ITranslationService) {\n  const t = this.lang.getFixedT(null, \'admin\', \'form\')\n  t(\'name\')\n} }',
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['admin:form.name'])
  })

  it('angular-i18next: titles and validation messages', async () => {
    const files = {
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ home: 'Home' }),
      'src/locales/en.validation.json': json({
        required: 'Required',
        control_specific: {
          email: { required: 'Email needed' },
        },
      }),
      'src/app/app.ts': 'export class App { constructor(private title: Title) { this.title.setTitle(\'home\') } }',
    }
    const plain = await createTestProject(files)
    expect(plain.project.usages()).toEqual([])
    expect(plain.project.analyze().unused).toContain('validation:required')
    const { project } = await createTestProject({
      ...files,
      'src/app/config.ts': 'import \'angular-i18next\'\nexport const p = [{ provide: Title, useClass: I18NextTitle }]',
      'src/app/form.html': '<input formControlName="a"><i18next-validation-message></i18next-validation-message>',
    })
    expect(project.usages().map(m => m.usage.key)).toEqual(['translation:home'])
    expect(project.analyze().unused).not.toContain('validation:required')
    expect(project.analyze().unused).not.toContain('validation:control_specific.email.required')
  })

  it('angular-i18next: is not detected from i18next alone', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en.json': json({ a: '1' }),
    })
    expect(project.explain().presets.find(p => p.name === 'angular-i18next')?.reason).not.toBe('detected')
  })

  it('angular-i18next: extracts hard strings to pipes', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', 'i18next', 'angular-i18next'),
      'src/locales/en.translation.json': json({ existing: 'Already here' }),
      'src/app/app.html': '<h1 title="Main title">Welcome back</h1>',
    })
    await project.apply(project.plan([
      {
        type: 'extract',
        items: extractItems(project, findCandidates(project)),
      },
    ]))
    expect(project.text('src/app/app.html')).toBe('<h1 [title]="\'mainTitle\' | i18next">{{ \'welcomeBack\' | i18next }}</h1>')
  })

  it('adonisjs: code, Edge templates, file prefixes and ICU params', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@adonisjs/core', '@adonisjs/i18n'),
      'config/i18n.ts': 'export default defineConfig({ defaultLocale: \'fr\', fallbackLocales: { \'de-CH\': \'de\' }, formatter: formatters.icu() })',
      'resources/lang/fr/messages.json': json({
        a: 'A',
        b: 'B { name }',
        c: 'C',
        d: 'D',
        e: 'E',
        spare: 'S',
      }),
      'resources/lang/fr/validator.json': json({
        shared: {
          messages: { required: 'Requis' },
        },
      }),
      'resources/lang/fr/pages/home.yaml': 'title: Accueil\n',
      'resources/lang/de/messages.json': json({ a: 'A de' }),
      'resources/lang/de-CH/messages.json': json({}),
      'app/a.ts': [
        'export function x({ i18n }, ctx) {',
        '  i18n.t(\'messages.a\')',
        '  ctx.i18n.t(\'messages.b\', { name: 1 })',
        '  i18nManager.locale(\'fr\').t(\'messages.c\')',
        '  const other = i18nManager.locale(\'de\')',
        '  other.t(\'messages.d\')',
        '}',
      ].join('\n'),
      'resources/views/home.edge': '<h1>{{ t(\'messages.e\') }}</h1>\n<p>{{{ t("pages.home.title", { a: 1 }) }}}</p>\n<p>{{ format(\'nope.key\') }}</p>',
    })
    expect(project.explain().presets.find(p => p.name === 'adonisjs')?.reason).toBe('detected')
    expect(project.sourceLocale).toBe('fr')
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'messages.a',
      'messages.b',
      'messages.c',
      'messages.d',
      'messages.e',
      'pages.home.title',
    ])
    expect(project.usages({
      key: project.parseKey('messages.b'),
    })[0]!.usage.params).toEqual(['name'])
    expect(project.analyze().unused).toEqual(['messages.spare'])
  })

  it('transloco: prefix and its older name read scope the keys of an element', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@jsverse/transloco'),
      'src/assets/i18n/en.json': json({
        page: { a: 'A', b: 'B', d: 'D', f: 'F' },
        other: {
          e: 'E',
          long: { key: 'G' },
        },
        c: 'C',
      }),
      'src/app/a.html': [
        '<ng-container *transloco="let t; prefix: \'page\'"><p>{{ t(\'a\') }}</p></ng-container>',
        '<ng-container *transloco="let t; read: \'page\'"><p>{{ t(\'b\') }}</p></ng-container>',
        '<p>{{ \'c\' | transloco }}</p>',
        '<ng-template transloco let-t prefix="page"><p>{{ t(\'d\') }}</p></ng-template>',
        '<div *transloco="let t; prefix: \'page\'"><i *transloco="let t; prefix: \'other\'">{{ t(\'e\') }}</i>{{ t(\'f\') }}{{ \'c\' | transloco }}</div>',
      ].join('\n'),
      'src/app/b.ts': '@Component({ template: `<p *transloco="let t; prefix: \'other\'">{{ t(\'long.key\') }}</p>` })\nexport class B {}',
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'c',
      'c',
      'other.e',
      'other.long.key',
      'page.a',
      'page.b',
      'page.d',
      'page.f',
    ])
    expect(project.analyze().unused).toEqual([])
  })

  it('transloco: literal bound directives and whitespace', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@jsverse/transloco'),
      'src/assets/i18n/en.json': json({
        directive: {
          plain: 'P',
          space: 'S',
          bound: 'B',
          double: 'D',
          template: 'T',
          bind: 'B',
          bindSpace: 'S',
        },
      }),
      'src/app/a.html': [
        `<p transloco="directive.plain"></p>`,
        `<p transloco = "directive.space"></p>`,
        `<p [transloco] = "'directive.bound'"></p>`,
        `<p [transloco]='"directive.double"'></p>`,
        '<p [transloco]="`directive.template`"></p>',
        `<p bind-transloco="'directive.bind'"></p>`,
        `<p bind-transloco = "'directive.bindSpace'"></p>`,
        `<p [transloco]="someKey"></p>`,
        `<p bind-transloco="someKey"></p>`,
        '<p [transloco]="`directive.${id}`"></p>', // eslint-disable-line no-template-curly-in-string
        `<p data-bind-transloco="'directive.data'"></p>`,
        `<p [transloco]="'directive.' + id"></p>`,
      ].join('\n'),
    })
    expect(project.usages().map(m => m.usage.key).sort()).toEqual([
      'directive.bind',
      'directive.bindSpace',
      'directive.bound',
      'directive.double',
      'directive.plain',
      'directive.space',
      'directive.template',
    ])
    expect(project.analyze().unused).toEqual([])
  })

  it('transloco: a kebab-case scope folder is a camelCase key prefix', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('@jsverse/transloco'),
      'src/assets/i18n/en.json': json({ hello: 'Hello' }),
      'src/assets/i18n/todos-page/en.json': json({ title: 'Todos' }),
      'src/assets/i18n/de.json': json({ hello: 'Hallo' }),
      'src/app/todos.component.html': `<h1>{{ 'todosPage.title' | transloco }}</h1><p>{{ 'hello' | transloco }}</p>`,
    })
    expect(project.keys()).toEqual(['hello', 'todosPage.title'])
    expect(project.analyze().undefinedUsages).toEqual([])
    await project.apply(project.plan([
      {
        type: 'set',
        key: 'todosPage.title',
        locale: 'de',
        value: 'Aufgaben',
      },
    ]))
    expect(JSON.parse(files.get('src/assets/i18n/todos-page/de.json')!)).toEqual({ title: 'Aufgaben' })
  })
})

describe('glossary check', () => {
  it('matches terms as whole words', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({ a: 'Open the workspace', b: 'Workspaces list', c: 'Homepage' }),
      'locales/de.json': json({ a: 'Öffne den Ordner', b: 'Liste', c: 'Startseite' }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      glossary: [
        {
          term: 'Workspace',
          translations: { de: 'Arbeitsbereich' },
        },
        {
          term: 'Home',
          translations: { de: 'Start' },
        },
      ],
      checks: { 'x18n:glossary': 'warning' },
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:glossary').map(d => d.key)).toEqual(['a'])
  })

  it('matches terms inside text written without spaces', async () => {
    const { project } = await createTestProject({
      'locales/ja.json': json({ a: 'ふりがなをフォントに内蔵。', b: 'ふりがなを表示する' }),
      'locales/en.json': json({ a: 'Furigana built into the font.', b: 'Show furigana' }),
      'locales/zh.json': json({ a: '字体内置注音。', b: '显示拼音' }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      sourceLocale: 'ja',
      glossary: [
        {
          term: 'ふりがな',
          translations: { en: 'Furigana', zh: '注音' },
        },
      ],
      checks: { 'x18n:glossary': 'warning' },
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:glossary').map(d => [d.key, d.locale])).toEqual([
      ['b', 'zh'],
    ])
  })

  it('matches a term followed by letters of an unspaced script, and is on by default', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({ a: 'Connect to x18n', b: 'Open x18n' }),
      'locales/ko.json': json({ a: 'x18n에 연결', b: 'x18nx 열기' }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      glossary: [
        { term: 'x18n', doNotTranslate: true },
      ],
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:glossary').map(d => [d.key, d.locale, d.severity])).toEqual([
      ['b', 'ko', 'warning'],
    ])
  })

  it('matches the forms of a term and of its translation at the start of a word', async () => {
    const { project } = await createTestProject({
      'locales/en.json': json({
        a: 'Full on this date',
        b: 'Go to your booking page',
        c: 'Your bookings',
        d: 'Booking',
      }),
      'locales/nb.json': json({
        a: 'Fullt på denne datoen',
        b: 'Gå til bestillingssiden din',
        c: 'Reservasjonene dine',
        d: 'Bestilling',
      }),
      'locales/de.json': json({
        a: 'An diesem Datum ausgebucht',
        b: 'Zu deiner Reservierungsseite',
        c: 'Deine Reservierungen',
        d: 'Reservierung',
      }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      glossary: [
        {
          term: 'Date',
          translations: { nb: 'Dato', de: 'Datum' },
          forms: {
            nb: ['datoen', 'datoer'],
          },
        },
        {
          term: 'Booking',
          translations: { nb: 'Bestilling', de: 'Reservierung' },
          forms: {
            en: ['bookings'],
            nb: ['bestillingen', 'bestillings'],
            de: ['Reservierungen', 'Reservierungs'],
          },
        },
      ],
      checks: { 'x18n:glossary': 'warning' },
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:glossary').map(d => [d.key, d.locale])).toEqual([
      ['c', 'nb'],
    ])
  })
})

describe('x18n:placeholder-mismatch', () => {
  it('skips linked messages and the implicit plural names of vue-i18n', async () => {
    const { project } = await createTestProject({
      'package.json': json({
        dependencies: { 'vue-i18n': '*' },
      }),
      'locales/en.json': json({
        follow: 'Follow back',
        you: 'Follows you',
        days: 'in 0 days|tomorrow|in {n} days',
        hi: 'Hi {name}',
      }),
      'locales/fr.json': json({
        follow: 'Suivre',
        you: '@:follow',
        days: 'dans {v} jours',
        hi: 'Salut',
      }),
    }, {
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
    })
    const problems = project.analyze().diagnostics.filter(d => d.code === 'x18n:placeholder-mismatch').map(d => d.message)
    expect(problems).toEqual([
      '"days" in fr has different placeholders than en: unexpected v.',
      '"hi" in fr has different placeholders than en: missing name.',
    ])
  })
})

describe('preset params sources', () => {
  it('reads params for next-intl and skips the members that take none', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('next-intl'),
      'messages/en.json': json({ greet: 'Hello {name}', rich: 'Hi {name}' }),
      'src/a.tsx': [
        `import { useTranslations } from 'next-intl'`,
        `const t = useTranslations()`,
        `t('greet', { nam: 'x' })`,
        `t.rich('rich', { name: 'Ada' })`,
        `t.raw('greet')`,
        `t.has('greet')`,
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.params])).toEqual([
      [
        'greet',
        ['nam'],
      ],
      [
        'rich',
        ['name'],
      ],
      ['greet', undefined],
      ['greet', undefined],
    ])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch').map(d => d.message)).toEqual([
      'The params of "greet" differ from its placeholders in en: missing name; unused nam.',
    ])
  })

  it('reads params for react-intl calls and JSX props', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-intl'),
      'lang/en.json': json({ 'app.hello': 'Hello {name}', 'app.title': 'Title' }),
      'src/App.tsx': [
        `const a = <FormattedMessage id="app.hello" values={{ who: 'Ada' }} />`,
        `const b = <FormattedMessage id="app.hello" />`,
        `intl.formatMessage({ id: 'app.hello' }, { name: 'Ada' })`,
        `intl.formatMessage({ id: 'app.title' })`,
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.params])).toEqual([
      [
        'app.hello',
        ['who'],
      ],
      ['app.hello', []],
      [
        'app.hello',
        ['name'],
      ],
      ['app.title', []],
    ])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch').map(d => d.message)).toEqual([
      'The params of "app.hello" differ from its placeholders in en: missing name; unused who.',
      'The params of "app.hello" differ from its placeholders in en: missing name.',
    ])
  })

  it('reads params for lingui calls and JSX props without checking descriptors', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@lingui/core'),
      'src/locales/en/messages.po': 'msgid "Hello {name}"\nmsgstr "Hello {name}"\n',
      'src/a.tsx': [
        `import { i18n } from '@lingui/core'`,
        `import { useLingui } from '@lingui/react'`,
        `i18n._('Hello {name}', { nam: 'Ada' })`,
        `const { t } = useLingui()`,
        `t('Hello {name}', { name: 'Ada' })`,
        `const m = msg({ id: 'Hello {name}', message: 'Hello {name}' })`,
        `const el = <Trans id="Hello {name}" values={{ name: 'Ada' }} />`,
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.params])).toEqual([
      [
        'Hello {name}',
        ['nam'],
      ],
      [
        'Hello {name}',
        ['name'],
      ],
      ['Hello {name}', undefined],
      [
        'Hello {name}',
        ['name'],
      ],
    ])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch').map(d => d.message)).toEqual([
      'The params of "Hello {name}" differ from its placeholders in en: missing name; unused nam.',
    ])
  })

  it('reads params for nuxt-i18n-micro calls and leaves has alone', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('nuxt-i18n-micro', 'nuxt'),
      'locales/en.json': json({ greet: 'Hi {name}', title: 'Title' }),
      'app/app.vue': [
        '<script setup>',
        'const { $t, $has } = useI18n()',
        'const a = $t(\'greet\', { nam: \'Ada\' })',
        'const b = $t(\'greet\', { name: \'Ada\' })',
        'const c = $has(\'greet\')',
        '</script>',
      ].join('\n'),
    })
    expect(project.usages().map(m => [m.usage.raw, m.usage.params])).toEqual([
      [
        'greet',
        ['nam'],
      ],
      [
        'greet',
        ['name'],
      ],
      ['greet', undefined],
    ])
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch').map(d => d.message)).toEqual([
      'The params of "greet" differ from its placeholders in en: missing name; unused nam.',
    ])
  })
})

describe('x18n:param-mismatch', () => {
  it('compares the params of i18next calls with the placeholders of the source message', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('react-i18next'),
      'locales/en/translation.json': json({
        greet: 'Hello {{name}}',
        author: 'By {{author.name}}',
        plain: 'Hello',
        nested: '$t(greet)',
        place_ordinal_one: '{{count}}st',
        items: '{{count}} items',
      }),
      'src/a.tsx': [
        `const { t } = useTranslation()`,
        `t('greet', { nam: 1 })`,
        `t('greet', { name, count: 1, ns: 'translation', defaultValue: 'Hi', context: 'x' })`,
        `t('author', { author })`,
        `t('greet', opts)`,
        `t('greet', { ...opts })`,
        `t('greet', { [k]: 1 })`,
        `t('greet', 'Hello {{name}}', { name })`,
        `t('greet')`,
        `t('plain', { name })`,
        `t('nested', { name })`,
        `t('place', { count: 1, ordinal: true })`,
        `t('items', { count })`,
      ].join('\n'),
    })
    const problems = project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')
    expect(problems.map(d => [d.message, d.severity, d.location?.path])).toEqual([
      ['The params of "translation:greet" differ from its placeholders in en: missing name; unused nam.', 'warning', 'src/a.tsx'],
      ['The params of "translation:greet" differ from its placeholders in en: missing name.', 'warning', 'src/a.tsx'],
    ])
    expect(problems.map(d => project.usages({ key: d.key }).find(m => m.usage.range.start === d.location?.range?.start)?.usage.params)).toEqual([
      ['nam'],
      [],
    ])
  })

  it('compares the params of Vue I18n calls and ignores implicit names', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({
        greet: 'Hello {name}',
        items: '{count} items',
        hello: 'Hello {name}',
      }),
      'src/App.vue': `<template>
  <h1>{{ $t('greet', { nam: 'x' }) }}</h1>
  <p>{{ $t('items') }}</p>
  <p>{{ $t('hello', { name: 'Ada', count: 2 }) }}</p>
</template>`,
    })
    const problems = project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')
    expect(problems.map(d => d.message)).toEqual([
      'The params of "greet" differ from its placeholders in en: missing name; unused nam.',
    ])
  })

  it('compares the params of ngx-translate calls, and leaves the marker and a params function alone', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@angular/core', '@ngx-translate/core'),
      'src/assets/i18n/en.json': json({
        greet: 'Hello {{name}}',
        author: 'By {{author.name}}',
        plain: 'Hello',
      }),
      'src/app/app.component.ts': [
        `import { _, translate } from '@ngx-translate/core'`,
        `export class AppComponent {`,
        `  readonly ok = translate('greet', { name: 'x' })`,
        `  readonly fn = translate('greet', () => ({ name: this.name() }))`,
        `  readonly marker = _('greet')`,
        `  bad() { return this.translate.instant('greet', { nam: 1 }) }`,
        `  none() { return this.translate.get('greet') }`,
        `  nested() { return this.translate.stream('author', { author }) }`,
        `  extra() { return this.translateService.instant('plain', { name }) }`,
        `}`,
      ].join('\n'),
    })
    const problems = project.analyze().diagnostics.filter(d => d.code === 'x18n:param-mismatch')
    expect(problems.map(d => d.message)).toEqual([
      'The params of "greet" differ from its placeholders in en: missing name; unused nam.',
      'The params of "greet" differ from its placeholders in en: missing name.',
    ])
    // `-` where the scanner read no params: the function and the marker.
    expect(project.usages().map(m => `${m.usage.key} ${m.usage.params?.join(',') ?? '-'}`)).toEqual([
      'greet name',
      'greet -',
      'greet -',
      'greet nam',
      'greet ',
      'author author',
      'plain name',
    ])
  })

  it('reads the default value of a call, which the missing-key fix writes', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('i18next'),
      'locales/en/translation.json': json({}),
      'src/a.ts': `i18next.t('a', 'Default A'); i18next.t('b', { defaultValue: 'Default B', n }); i18next.t('c', 'Default C', { n }); i18next.t('d', { defaultValue: x })`,
    })
    expect(project.usages().map(m => m.usage.defaultValue)).toEqual([
      'Default A',
      'Default B',
      'Default C',
      undefined,
    ])
    for (const diagnostic of project.analyze().diagnostics.filter(d => d.code === 'x18n:missing-key'))
      await project.apply(project.plan(diagnostic.fixes[0]!.ops))
    expect(['a', 'b', 'c', 'd'].map(key => project.message(`translation:${key}`, 'en')?.value)).toEqual([
      'Default A',
      'Default B',
      'Default C',
      '',
    ])
  })
})

describe('vue-i18n <i18n src> blocks', () => {
  it('reads every locale of the referenced file and writes edits to it', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/components/Hello.vue': `<script setup>\nconst { t } = useI18n()\n</script>\n<template><p>{{ t('hello') }}</p></template>\n<i18n src="./Hello.i18n.json"></i18n>\n`,
      'src/components/Hello.i18n.json': json({
        en: { hello: 'Hello' },
        de: { hello: 'Hallo' },
      }),
    })
    expect(project.locales).toEqual(['en', 'de'])
    expect(project.message('hello', 'de', 'src/components/Hello.vue')?.value).toBe('Hallo')
    expect(project.analyze().undefinedUsages).toEqual([])
    await write(project, [
      {
        type: 'set',
        key: 'bye',
        locale: 'de',
        value: 'Tschüss',
        file: 'src/components/Hello.vue',
      },
    ])
    await write(project, [
      {
        type: 'set',
        key: 'hello',
        locale: 'en',
        value: 'Hi',
        file: 'src/components/Hello.vue',
      },
    ])
    expect(JSON.parse(files.get('src/components/Hello.i18n.json')!)).toEqual({
      en: { hello: 'Hi' },
      de: { hello: 'Hallo', bye: 'Tschüss' },
    })
    expect(project.analyze().diagnostics.filter(d => d.severity === 'error')).toEqual([])
    expect(files.get('src/components/Hello.vue')).toContain('<i18n src="./Hello.i18n.json"></i18n>')
  })

  it('picks up the first block a component gains, without a restart', async () => {
    const script = `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('hello') }}</p></template>\n`
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'x' }),
      'src/Hello.vue': script,
    })
    expect(project.resources.map(r => r.id)).toEqual(['src/locales/en.json@en'])
    files.set('src/Hello.vue', `${script}<i18n locale="en">\n{\n  "hello": "Hi"\n}\n</i18n>\n`)
    await project.update([
      {
        type: 'change',
        path: 'src/Hello.vue',
      },
    ])
    expect(project.resources.map(r => r.id).includes('src/Hello.vue#0@en')).toBe(true)
    expect(project.message('hello', 'en', 'src/Hello.vue')?.value).toBe('Hi')
  })

  it('keeps src blocks for the same file and different locales distinct', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/shared.json': json({ hello: 'Hello' }),
      'src/A.vue': '<i18n src="./shared.json" locale="en"></i18n>\n',
      'src/B.vue': '<i18n src="./shared.json" locale="de"></i18n>\n',
    })
    expect(project.resources.filter(r => r.path === 'src/shared.json').map(r => [
      r.id,
      r.locale,
      r.layer,
      r.file,
      r.hosts,
    ])).toEqual([
      [
        'src/shared.json@en',
        'en',
        'file',
        'src/A.vue',
        undefined,
      ],
      [
        'src/shared.json@de',
        'de',
        'file',
        'src/B.vue',
        undefined,
      ],
    ])
    expect(project.message('hello', 'en', 'src/A.vue')?.value).toBe('Hello')
    expect(project.message('hello', 'de', 'src/B.vue')?.value).toBe('Hello')
    expect(project.message('hello', 'en')).toBeUndefined()
    expect(project.message('hello', 'en', 'src/B.vue')).toBeUndefined()
  })

  it('attaches a shared src file to every referencing host as file layer', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales.json': json({
        en: { shared: 'Shared' },
        de: { shared: 'Geteilt' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('shared') }}</p></template>\n<i18n src="./locales.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('shared') }}</p></template>\n<i18n src="./locales.json"></i18n>\n`,
      'src/C.vue': '<template><p>{{ $t(\'shared\') }}</p></template>\n',
    })
    expect(project.resources.filter(r => r.path === 'src/locales.json').map(r => [
      r.id,
      r.locale,
      r.layer,
      r.file,
      r.hosts,
    ])).toEqual([
      [
        'src/locales.json#0@en',
        'en',
        'file',
        undefined,
        ['src/A.vue', 'src/B.vue'],
      ],
      [
        'src/locales.json#1@de',
        'de',
        'file',
        undefined,
        ['src/A.vue', 'src/B.vue'],
      ],
    ])
    expect(project.message('shared', 'en', 'src/A.vue')?.value).toBe('Shared')
    expect(project.message('shared', 'de', 'src/B.vue')?.value).toBe('Geteilt')
    expect(project.message('shared', 'en', 'src/C.vue')).toBeUndefined()
    expect(project.message('shared', 'en')).toBeUndefined()
    expect(project.keys({ file: 'src/A.vue' })).toContain('shared')
    expect(project.keys({ file: 'src/B.vue' })).toContain('shared')
    expect(project.keys({ file: 'src/C.vue' })).not.toContain('shared')
    expect(project.analyze().undefinedUsages.map(usage => usage.path)).toEqual(['src/C.vue'])
    expect(project.get('shared', 'src/A.vue')?.usages.map(({ usage }) => usage.path).sort()).toEqual(['src/A.vue', 'src/B.vue'])
    const fileUsage = project.usages().find(match => match.usage.path === 'src/A.vue' && match.usage.key === 'shared')!.usage
    expect(fileUsage.binding).toMatchObject({
      layer: 'file',
      file: 'src/A.vue',
      hosts: ['src/A.vue', 'src/B.vue'],
    })
    const globalUsage = project.usages().find(match => match.usage.path === 'src/C.vue' && match.usage.key === 'shared')!.usage
    expect(globalUsage.binding).toMatchObject({ layer: 'global' })
    expect(globalUsage.binding?.hosts).toBeUndefined()
    expect(project.get('shared', 'src/B.vue')?.usages.map(({ usage }) => usage.path).sort()).toEqual(['src/A.vue', 'src/B.vue'])
    await write(project, [
      {
        type: 'set',
        key: 'shared',
        locale: 'en',
        value: 'Common',
        file: 'src/B.vue',
      },
    ])
    expect(JSON.parse(files.get('src/locales.json')!)).toEqual({
      en: { shared: 'Common' },
      de: { shared: 'Geteilt' },
    })
  })

  it('keeps a shared src layer one resource for unused checks and diagnostics', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales.json': json({
        en: { used: 'Used', dead: '' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('used') }}</p></template>\n<i18n src="./locales.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>Static</p></template>\n<i18n src="./locales.json"></i18n>\n`,
      'src/C.vue': '<template><p>{{ $t(\'dead\') }}</p></template>\n',
    })
    const unused = project.analyze().unusedMessages
    expect(unused).toHaveLength(1)
    expect(unused[0]).toMatchObject({
      key: 'dead',
      file: 'src/A.vue',
      hosts: ['src/A.vue', 'src/B.vue'],
    })
    expect(unused[0]?.resource).toBeDefined()
    const empty = project.analyze().diagnostics.filter(d => d.code === 'x18n:empty-translation' && d.key === 'dead')
    expect(empty.map(d => d.file)).toEqual(['src/A.vue'])
    expect(project.get('dead', 'src/A.vue')?.diagnostics.filter(d => d.code === 'x18n:empty-translation')).toHaveLength(1)
    expect(project.get('dead', 'src/B.vue')?.diagnostics.filter(d => d.code === 'x18n:empty-translation')).toHaveLength(1)
    const deletion = project.planUnused()
    expect(deletion.keys.map(({ key, file }) => [key, file])).toEqual([
      ['dead', 'src/A.vue'],
    ])
    await project.apply(deletion.plan)
    expect(JSON.parse(files.get('src/locales.json')!)).toEqual({
      en: { used: 'Used' },
    })
  })

  it('deletes only the unused shared src resource when two resources share a host and key', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/first.json': json({
        en: { k: 'First' },
      }),
      'src/second.json': json({
        en: { k: 'Second' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>A</p></template>\n<i18n src="./first.json"></i18n>\n<i18n src="./second.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>B</p></template>\n<i18n src="./first.json"></i18n>\n`,
      'src/C.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('k') }}</p></template>\n<i18n src="./second.json"></i18n>\n`,
    })
    const unused = project.analyze().unusedMessages
    expect(unused).toHaveLength(1)
    expect(unused[0]).toMatchObject({
      key: 'k',
      file: 'src/A.vue',
      hosts: ['src/A.vue', 'src/B.vue'],
    })
    const deletion = project.planUnused()
    expect(deletion.keys.map(({ key, file, hosts }) => [key, file, hosts])).toEqual([
      [
        'k',
        'src/A.vue',
        ['src/A.vue', 'src/B.vue'],
      ],
    ])
    await project.apply(deletion.plan)
    expect(JSON.parse(files.get('src/first.json')!)).toEqual({ en: {} })
    expect(JSON.parse(files.get('src/second.json')!)).toEqual({
      en: { k: 'Second' },
    })
  })

  it('groups every locale of a shared src block in one unused layer', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales.json': json({
        en: { dead: 'Dead' },
        de: { dead: 'Tot' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>A</p></template>\n<i18n src="./locales.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>B</p></template>\n<i18n src="./locales.json"></i18n>\n`,
    })
    const unused = project.analyze().unusedMessages
    expect(unused).toHaveLength(1)
    expect(unused[0]).toMatchObject({
      key: 'dead',
      file: 'src/A.vue',
      hosts: ['src/A.vue', 'src/B.vue'],
    })
    const deletion = project.planUnused()
    expect(deletion.keys).toHaveLength(1)
    expect(deletion.keys[0]?.messages.map(m => m.locale)).toEqual(['en', 'de'])
    await project.apply(deletion.plan)
    expect(JSON.parse(files.get('src/locales.json')!)).toEqual({ en: {}, de: {} })
  })

  it('deletes only an unused inline key when a shared src key shares its host', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/shared.json': json({
        en: { x: 'Shared' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>A</p></template>\n<i18n locale="en">{ "x": "Inline" }</i18n>\n<i18n src="./shared.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n src="./shared.json"></i18n>\n`,
    })
    const unused = project.analyze().unusedMessages
    expect(unused).toHaveLength(1)
    expect(unused[0]).toMatchObject({ key: 'x', file: 'src/A.vue', resourcePath: 'src/A.vue' })
    const deletion = project.planUnused()
    expect(deletion.keys.map(k => [k.key, k.file, k.resourcePath])).toEqual([
      ['x', 'src/A.vue', 'src/A.vue'],
    ])
    await project.apply(deletion.plan)
    expect(JSON.parse(files.get('src/shared.json')!)).toEqual({
      en: { x: 'Shared' },
    })
    expect(files.get('src/A.vue')).not.toContain('Inline')
  })

  it('keeps an inline diagnostic off a shared src host with the same key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/shared.json': json({
        en: { x: 'Shared' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n locale="en">{ "x": "" }</i18n>\n<i18n src="./shared.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n src="./shared.json"></i18n>\n`,
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:empty-translation' && d.key === 'x').map(d => d.file)).toEqual(['src/A.vue'])
    expect(project.get('x', 'src/A.vue')?.diagnostics.filter(d => d.code === 'x18n:empty-translation')).toHaveLength(1)
    expect(project.get('x', 'src/B.vue')?.diagnostics.filter(d => d.code === 'x18n:empty-translation')).toEqual([])
  })

  it('reads a global block as global and a normal block as file in one component', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'global' })\n</script>\n<template><p>{{ t('g') }}{{ t('l') }}</p></template>\n<i18n global locale="en">{ "g": "Global" }</i18n>\n<i18n locale="en">{ "l": "Local" }</i18n>\n`,
    })
    expect(project.resources.filter(r => r.path === 'src/A.vue').map(r => [r.id, r.layer, r.file, r.hosts])).toEqual([
      [
        'src/A.vue#0@en',
        'global',
        undefined,
        undefined,
      ],
      [
        'src/A.vue#1@en',
        'file',
        'src/A.vue',
        undefined,
      ],
    ])
    expect(project.message('g', 'en')?.value).toBe('Global')
    expect(project.message('g', 'en', 'src/A.vue')).toBeUndefined()
    expect(project.message('l', 'en', 'src/A.vue')?.value).toBe('Local')
    expect(project.message('l', 'en')).toBeUndefined()
  })

  it('reads globalSFCScope from preset options', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/A.vue': `<script setup>\nconst { t } = useI18n()\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n locale="en">{ "x": "X" }</i18n>\n`,
    }, {
      presets: [
        [
          'vue-i18n',
          { globalSFCScope: true },
        ],
      ],
    })
    expect(project.resources.filter(r => r.path === 'src/A.vue').map(r => [r.layer, r.file, r.hosts])).toEqual([
      ['global', undefined, undefined],
    ])
    expect(project.message('x', 'en')?.value).toBe('X')
  })

  it('reads globalSFCScope from nuxt config', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@nuxtjs/i18n'),
      'nuxt.config.ts': 'export default defineNuxtConfig({ i18n: { globalSFCScope: true } })\n',
      'src/A.vue': `<script setup>\nconst { t } = useI18n()\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n locale="en">{ "x": "X" }</i18n>\n`,
    })
    expect(project.resources.filter(r => r.path === 'src/A.vue').map(r => [r.layer, r.file, r.hosts])).toEqual([
      ['global', undefined, undefined],
    ])
  })

  it('reads customBlocks.defaultSFCLang from nuxt config', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@nuxtjs/i18n'),
      'nuxt.config.ts': `export default defineNuxtConfig({ i18n: { customBlocks: { defaultSFCLang: 'json5' } } })\n`,
      'src/A.vue': `<script setup>\nconst { t } = useI18n()\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n locale="en">\n{\n  // JSON5 comment\n  x: 'X',\n}\n</i18n>\n`,
    })
    expect(project.resources.find(r => r.path === 'src/A.vue')?.format).toBe('x18n:json5')
    expect(project.message('x', 'en', 'src/A.vue')?.value).toBe('X')
  })

  it('lets explicit globalSFCScope: false override nuxt config', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@nuxtjs/i18n'),
      'nuxt.config.ts': 'export default defineNuxtConfig({ i18n: { globalSFCScope: true } })\n',
      'src/A.vue': `<script setup>\nconst { t } = useI18n()\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n locale="en">{ "x": "X" }</i18n>\n`,
    }, {
      presets: [
        [
          'nuxt-i18n',
          { globalSFCScope: false },
        ],
      ],
    })
    expect(project.resources.filter(r => r.path === 'src/A.vue').map(r => [r.layer, r.file, r.hosts])).toEqual([
      ['file', 'src/A.vue', undefined],
    ])
    expect(project.message('x', 'en', 'src/A.vue')?.value).toBe('X')
    expect(project.message('x', 'en')).toBeUndefined()
  })

  it('promotes a shared src block to global when any referencing block is global', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/shared.json': json({
        en: { x: 'Shared' },
      }),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'global' })\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n global src="./shared.json"></i18n>\n`,
      'src/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('x') }}</p></template>\n<i18n src="./shared.json"></i18n>\n`,
    })
    expect(project.resources.filter(r => r.path === 'src/shared.json').map(r => [r.layer, r.file, r.hosts])).toEqual([
      ['global', undefined, undefined],
    ])
    expect(project.message('x', 'en')?.value).toBe('Shared')
    expect(project.message('x', 'en', 'src/B.vue')).toBeUndefined()
  })

  it('keeps same-locale blocks separate and reports overlapping keys', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('a') }}{{ t('b') }}{{ t('c') }}</p></template>\n<i18n locale="en">{ "a": "A1", "b": "B1" }</i18n>\n<i18n locale="en">{ "a": "A2", "c": "C2" }</i18n>\n`,
    })
    expect(project.resources.filter(r => r.path === 'src/A.vue').map(r => r.id)).toEqual([
      'src/A.vue#0@en',
      'src/A.vue#1@en',
    ])
    expect(project.message('b', 'en', 'src/A.vue')?.value).toBe('B1')
    expect(project.message('c', 'en', 'src/A.vue')?.value).toBe('C2')
    const conflicts = project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict' && d.key === 'a')
    expect(conflicts).toHaveLength(1)
  })

  it('reports duplicate global resources and requires a resource choice for edits', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'locales/en.json': json({ dup: 'File', move: 'File move' }),
      'src/A.vue': '<script setup>\nimport { useI18n } from \'vue-i18n\'\nuseI18n({ useScope: \'global\' })\n</script>\n<i18n global locale="en">{ "dup": "Block", "move": "Block move" }</i18n>\n',
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict').map(d => d.key)).toContain('dup')
    const blockResource = project.resources.find(r => r.path === 'src/A.vue' && r.layer === 'global')!
    const fileResource = project.resources.find(r => r.path === 'locales/en.json' && r.layer === 'global')!
    expect(project.message('dup', 'en', undefined, blockResource.id)?.value).toBe('Block')
    expect(project.message('dup', 'en', undefined, fileResource.id)?.value).toBe('File')

    const setPlan = project.plan([
      {
        type: 'set',
        key: 'dup',
        locale: 'en',
        value: 'New',
      },
    ])
    expect(setPlan.decisions).toHaveLength(1)
    const decision = setPlan.decisions[0]!
    expect(decision.options.map(o => o.label).sort()).toEqual(['locales/en.json', 'src/A.vue#0'])
    const blockOption = decision.options.find(o => o.label === 'src/A.vue#0')!
    const setAnswered = project.plan([
      {
        type: 'set',
        key: 'dup',
        locale: 'en',
        value: 'New',
      },
    ], {
      answers: { [decision.id]: blockOption.id },
    })
    expect(setAnswered.decisions).toEqual([])
    await project.apply(setAnswered)
    expect(JSON.parse(files.get('locales/en.json')!).dup).toBe('File')
    expect(files.get('src/A.vue')).toContain('"dup": "New"')

    const deletePlan = project.plan([
      {
        type: 'delete',
        key: 'move',
        locales: ['en'],
      },
    ])
    expect(deletePlan.decisions).toHaveLength(1)
    const deleteDecision = deletePlan.decisions[0]!
    const fileOption = deleteDecision.options.find(o => o.label === 'locales/en.json')!
    await project.apply(project.plan([
      {
        type: 'delete',
        key: 'move',
        locales: ['en'],
      },
    ], {
      answers: { [deleteDecision.id]: fileOption.id },
    }))
    expect(files.get('src/A.vue')).toContain('Block move')
    expect(JSON.parse(files.get('locales/en.json')!).move).toBeUndefined()

    const explicit = project.plan([
      {
        type: 'delete',
        key: 'dup',
        layer: 'global',
        resource: blockResource.id,
      },
    ])
    expect(explicit.decisions).toEqual([])
    await project.apply(explicit)
    expect(files.get('src/A.vue')).not.toContain('"dup"')
    expect(JSON.parse(files.get('locales/en.json')!).dup).toBe('File')
    expect(project.get('dup', undefined, 'missing-resource' as never)).toBeUndefined()
  })

  it('keeps reading every block after an edit moves them', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/Hello.vue': `<template><p>{{ $t('a') }}</p></template>\n<i18n locale="en">{ "a": "A" }</i18n>\n<i18n locale="de">{ "a": "B" }</i18n>\n`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'a',
        locale: 'en',
        value: 'A longer value',
        file: 'src/Hello.vue',
      },
    ])
    expect(files.get('src/Hello.vue')).toContain('<i18n locale="de">{ "a": "B" }</i18n>')
    expect(['en', 'de'].map(locale => project.message('a', locale, 'src/Hello.vue')?.value)).toEqual(['A longer value', 'B'])
  })

  it('takes the locale attribute and the format from the src extension', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('hello') }}</p></template>\n<i18n locale="en" src="../messages/hello.en.yaml"></i18n>\n`,
      'messages/hello.en.yaml': 'hello: Hello\n',
    })
    expect(project.message('hello', 'en', 'src/Hello.vue')?.value).toBe('Hello')
    expect(project.analyze().undefinedUsages).toEqual([])
    await write(project, [
      {
        type: 'set',
        key: 'hello',
        locale: 'en',
        value: 'Hi',
      },
    ])
    expect(files.get('messages/hello.en.yaml')).toBe('hello: Hi\n')
  })

  it('reads src file names with # and ?', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/Hello.vue': `<template><p>{{ $t('a') }}{{ $t('b') }}</p></template>\n<i18n locale="en" src="./a#1.json"></i18n>\n<i18n locale="de" src="./b?raw.json"></i18n>\n`,
      'src/a#1.json': json({ a: 'A' }),
      'src/b?raw.json': json({ b: 'B' }),
    })
    expect(project.message('a', 'en', 'src/Hello.vue')?.value).toBe('A')
    expect(project.message('b', 'de', 'src/Hello.vue')?.value).toBe('B')
  })

  it('skips a src above the project root or in a format blocks cannot hold', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/Hello.vue': `<i18n src="../../a.json"></i18n>\n<i18n src="./messages.ts"></i18n>\n`,
      'a.json': json({
        en: { a: 'A' },
      }),
      'src/messages.ts': `export default { en: { a: 'A' } }\n`,
    })
    expect(project.keys()).toEqual([])
    expect(project.analyze().diagnostics.filter(d => d.severity === 'error')).toEqual([])
  })
})

describe('vue-i18n local scope', () => {
  const banner = `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
  <button>{{ t('buy') }}</button>
</template>

<i18n locale="en">
{ "title": "Sale", "buy": "Buy now" }
</i18n>
`
  const footer = `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <p>{{ t('buy') }}</p>
</template>

<i18n locale="en">
{ "title": "Footer" }
</i18n>
`

  it('reads a block as the messages of its own component', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': banner,
      'src/components/Footer.vue': footer,
    })
    const { diagnostics, unused } = project.analyze()
    // The shared title and the two block titles are three different messages.
    expect(diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    // Footer's block has no `buy`, and neither does the shared layer, so it is missing.
    expect(diagnostics.filter(d => d.code === 'x18n:missing-key').map(d => [d.key, d.location?.path])).toEqual([
      ['buy', 'src/components/Footer.vue'],
    ])
    // `unused` stays keyed by spelling: the shared `title` counts as read by Banner's file layer usage. The per-message
    // `unusedMessages` carries the layer, and the checks test covers it.
    expect(unused).toEqual([])
  })

  it('addresses a block message by the file that owns it', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': banner,
    })
    // Without a file the query sees the shared layer, which is what every caller wants today.
    expect(project.message('title', 'en')?.value).toBe('My App')
    expect(project.message('title', 'en', 'src/components/Banner.vue')?.value).toBe('Sale')
    expect(project.keys({ file: 'src/components/Banner.vue' })).toEqual(['buy', 'title'])
    expect(project.keys()).toEqual(['title'])
    // `get` and `lookup` take the same file, and `get` keeps only the usages of that layer.
    expect(project.get('title')?.messages.map(m => m.value)).toEqual(['My App'])
    expect(project.get('title', 'src/components/Banner.vue')?.messages.map(m => m.value)).toEqual(['Sale'])
    expect(project.get('title', 'src/components/Banner.vue')?.usages.map(({ usage }) => usage.layer)).toEqual(['file'])
    expect(project.lookup('title', 'en', 'src/components/Banner.vue')?.value).toBe('Sale')
    expect(project.usages({ file: 'src/components/Banner.vue' }).map(({ usage }) => usage.key)).toEqual(['title', 'buy'])
  })

  it('writes a key without a file to the shared layer, not into another component\'s block', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('only-local') }}</h2>
  <p>{{ t('title') }}</p>
</template>

<i18n locale="en">
{ "only-local": "Local only", "title": "Sale" }
</i18n>
`,
    })
    // A key that only another component's block holds: a shared write adds a shared message, it does not touch that block.
    await write(project, [
      {
        type: 'set',
        key: 'only-local',
        locale: 'en',
        value: 'Shared value',
      },
    ])
    expect(project.message('only-local', 'en')?.value).toBe('Shared value')
    expect(project.message('only-local', 'en', 'src/components/Banner.vue')?.value).toBe('Local only')
    expect(files.get('src/locales/en.json')).toContain('Shared value')
    expect(files.get('src/components/Banner.vue')).toContain('Local only')
    expect(files.get('src/components/Banner.vue')).not.toContain('Shared value')

    // A key in both layers: without a file the shared message changes and the block keeps its own value.
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'en',
        value: 'My App 2',
      },
    ])
    expect(project.message('title', 'en')?.value).toBe('My App 2')
    expect(project.message('title', 'en', 'src/components/Banner.vue')?.value).toBe('Sale')
    expect(files.get('src/locales/en.json')).toContain('My App 2')
    expect(files.get('src/components/Banner.vue')).not.toContain('My App 2')
  })

  it('inserts a block for a locale the component does not have yet', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/locales/de.json': json({ title: 'Meine App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>

<i18n locale="en">
{ "title": "Sale" }
</i18n>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'de',
        value: 'Ausverkauf',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text).toContain('<i18n locale="de">')
    expect(text).toContain('Ausverkauf')
    expect(project.message('title', 'de', 'src/components/Banner.vue')?.value).toBe('Ausverkauf')
    // The shared messages stay as they were.
    expect(project.message('title', 'de')?.value).toBe('Meine App')
  })

  it('renames a block key inside its own block', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': banner,
    })
    await write(project, [
      {
        type: 'rename',
        from: 'buy',
        to: 'purchase',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text).toContain('purchase')
    expect(project.message('purchase', 'en', 'src/components/Banner.vue')?.value).toBe('Buy now')
    // Nothing of the rename reaches the shared file.
    expect(files.get('src/locales/en.json')).not.toContain('purchase')
  })

  it('renames and deletes a key both layers hold without a file', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'Shared title' }),
      'src/locales/de.json': json({ title: 'Geteilter Titel' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n',
      'src/components/Banner.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Banner title" }</i18n>\n<i18n locale="de">{ "title": "Banner-Titel" }</i18n>\n`,
      'src/components/Footer.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Footer title" }</i18n>\n<i18n locale="de">{ "title": "Footer-Titel" }</i18n>\n`,
    })
    await write(project, [
      {
        type: 'rename',
        from: 'title',
        to: 'heading',
      },
    ])
    expect(project.message('heading', 'en')?.value).toBe('Shared title')
    expect(project.message('heading', 'de')?.value).toBe('Geteilter Titel')
    expect(project.message('heading', 'en', 'src/components/Banner.vue')?.value).toBe('Banner title')
    expect(project.message('heading', 'de', 'src/components/Banner.vue')?.value).toBe('Banner-Titel')
    expect(project.message('heading', 'en', 'src/components/Footer.vue')?.value).toBe('Footer title')
    expect(project.message('heading', 'de', 'src/components/Footer.vue')?.value).toBe('Footer-Titel')
    expect(project.message('title', 'en')).toBeUndefined()
    expect(project.message('title', 'en', 'src/components/Banner.vue')).toBeUndefined()
    expect(files.get('src/Global.vue')).toContain('heading')
    expect(files.get('src/components/Banner.vue')).toContain('heading')
    expect(files.get('src/components/Footer.vue')).toContain('heading')
    expect(project.analyze().undefinedUsages).toEqual([])

    await write(project, [
      {
        type: 'delete',
        key: 'heading',
      },
    ])
    expect(project.message('heading', 'en')).toBeUndefined()
    expect(project.message('heading', 'en', 'src/components/Banner.vue')).toBeUndefined()
    expect(project.message('heading', 'en', 'src/components/Footer.vue')).toBeUndefined()
    expect(files.get('src/locales/en.json')).not.toContain('"heading"')
    expect(files.get('src/components/Banner.vue')).not.toContain('"heading"')
    expect(files.get('src/components/Footer.vue')).not.toContain('"heading"')
  })

  it('renames and deletes a key prefix across both layers without a file', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({
        nav: { home: 'Shared home', about: 'About' },
      }),
      'src/Global.vue': '<template><p>{{ $t(\'nav.home\') }}</p><p>{{ $t(\'nav.about\') }}</p></template>\n',
      'src/components/Banner.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('nav.home') }}</p></template>\n<i18n locale="en">{ "nav": { "home": "Block home" } }</i18n>\n`,
    })
    await write(project, [
      {
        type: 'rename-prefix',
        from: 'nav',
        to: 'menu',
      },
    ])
    expect(project.message('menu.home', 'en')?.value).toBe('Shared home')
    expect(project.message('menu.about', 'en')?.value).toBe('About')
    expect(project.message('menu.home', 'en', 'src/components/Banner.vue')?.value).toBe('Block home')
    expect(project.message('nav.home', 'en')).toBeUndefined()
    expect(project.message('nav.home', 'en', 'src/components/Banner.vue')).toBeUndefined()
    expect(files.get('src/Global.vue')).toContain('menu.home')
    expect(files.get('src/Global.vue')).toContain('menu.about')
    expect(files.get('src/components/Banner.vue')).toContain('menu.home')

    await write(project, [
      {
        type: 'delete',
        key: 'menu',
      },
    ])
    expect(project.message('menu.home', 'en')).toBeUndefined()
    expect(project.message('menu.about', 'en')).toBeUndefined()
    expect(project.message('menu.home', 'en', 'src/components/Banner.vue')).toBeUndefined()
    expect(files.get('src/locales/en.json')).not.toContain('"menu"')
    expect(files.get('src/components/Banner.vue')).not.toContain('"menu"')
  })

  it('puts a new block next to the existing ones', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/locales/de.json': json({ title: 'Meine App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>

<i18n locale="en">
{ "title": "Sale" }
</i18n>

<style scoped>
h2 { color: red; }
</style>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'de',
        value: 'Ausverkauf',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    // The block joins the existing one, above the styles rather than past them.
    expect(text.indexOf('<i18n locale="de">')).toBeGreaterThan(text.indexOf('<i18n locale="en">'))
    expect(text.indexOf('<i18n locale="de">')).toBeLessThan(text.indexOf('<style'))
    expect(project.message('title', 'de', 'src/components/Banner.vue')?.value).toBe('Ausverkauf')
  })

  it('inserts blocks for several missing locales into one component', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>

<i18n locale="en">
{ "title": "Sale" }
</i18n>

<style scoped>
h2 { color: red; }
</style>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'fr',
        value: 'Soldes',
        file: 'src/components/Banner.vue',
      },
      {
        type: 'set',
        key: 'title',
        locale: 'de',
        value: 'Ausverkauf',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text.match(/<i18n locale="fr">/g)).toHaveLength(1)
    expect(text.match(/<i18n locale="de">/g)).toHaveLength(1)
    expect(text.indexOf('<i18n locale="fr">')).toBeLessThan(text.indexOf('<style'))
    expect(text.indexOf('<i18n locale="de">')).toBeLessThan(text.indexOf('<style'))
    expect(project.message('title', 'fr', 'src/components/Banner.vue')?.value).toBe('Soldes')
    expect(project.message('title', 'de', 'src/components/Banner.vue')?.value).toBe('Ausverkauf')
  })

  it('inserts the first block into a component that has none', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/locales/de.json': json({ title: 'Meine App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'de',
        value: 'Ausverkauf',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text).toContain('<i18n locale="de">')
    expect(project.message('title', 'de', 'src/components/Banner.vue')?.value).toBe('Ausverkauf')
  })

  it('inserts after an empty <i18n> block without splitting later tags', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>

<i18n locale="en"></i18n>

<style scoped>
h2 { color: red; }
</style>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'de',
        value: 'Ausverkauf',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text).toContain('<i18n locale="de">')
    expect(text.indexOf('<i18n locale="de">')).toBeLessThan(text.indexOf('<style'))
    expect(text.slice(text.indexOf('<style'))).toBe('<style scoped>\nh2 { color: red; }\n</style>\n')
    expect(project.message('title', 'de', 'src/components/Banner.vue')?.value).toBe('Ausverkauf')
  })

  it('keeps a src block format when inserting another locale block', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>

<i18n src="./messages.i18n.yaml"></i18n>

<style scoped>
h2 { color: red; }
</style>
`,
      'src/components/messages.i18n.yaml': 'en:\n  title: Sale\nde:\n  title: Ausverkauf\n',
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'fr',
        value: 'Soldes',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text).toContain('<i18n locale="fr" lang="yaml">')
    expect(text.indexOf('<i18n locale="fr" lang="yaml">')).toBeLessThan(text.indexOf('<style'))
    expect(project.message('title', 'fr', 'src/components/Banner.vue')?.value).toBe('Soldes')
  })

  it('falls back to JSON when an existing block has an unknown lang', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>

<template>
  <h2>{{ t('title') }}</h2>
</template>

<i18n locale="en" lang="bogus">
{ "title": "Sale" }
</i18n>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'de',
        value: 'Ausverkauf',
        file: 'src/components/Banner.vue',
      },
    ])
    const text = files.get('src/components/Banner.vue')!
    expect(text).toContain('<i18n locale="de">')
    expect(project.message('title', 'de', 'src/components/Banner.vue')?.value).toBe('Ausverkauf')
  })

  it('writes a key with a file only to the block layer', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/locales/de.json': json({ title: 'Meine App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'

const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p><p>{{ t('other') }}</p></template>
<i18n locale="en">
{ "title": "Sale", "other": "Other block" }
</i18n>
<i18n locale="de">
{ "title": "Ausverkauf" }
</i18n>
`,
    })
    await write(project, [
      {
        type: 'set',
        key: 'title',
        locale: 'en',
        value: 'New sale',
        file: 'src/components/Banner.vue',
      },
      {
        type: 'set',
        key: 'title',
        locale: 'fr',
        value: 'Soldes',
        file: 'src/components/Banner.vue',
      },
    ])
    expect(project.message('title', 'en', 'src/components/Banner.vue')?.value).toBe('New sale')
    expect(project.message('title', 'fr', 'src/components/Banner.vue')?.value).toBe('Soldes')
    expect(project.message('title', 'en')?.value).toBe('My App')
    expect(files.get('src/locales/en.json')).not.toContain('New sale')
    expect(files.get('src/components/Banner.vue')).toContain('New sale')
    expect(files.get('src/components/Banner.vue')).toContain('<i18n locale="fr">')

    // A key the shared layer holds but the block does not: a file write adds a block message, not changes the shared one.
    const second = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App', other: 'Other' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p><p>{{ t('other') }}</p></template>
<i18n locale="en">{ "other": "Block other" }</i18n>
`,
    })
    await write(second.project, [
      {
        type: 'set',
        key: 'title',
        locale: 'en',
        value: 'Block title',
        file: 'src/components/Banner.vue',
      },
    ])
    expect(second.project.message('title', 'en', 'src/components/Banner.vue')?.value).toBe('Block title')
    expect(second.project.lookup('title', 'en', 'src/components/Banner.vue')?.value).toBe('Block title')
    expect(second.project.message('title', 'en')?.value).toBe('My App')
    expect(second.files.get('src/locales/en.json')).not.toContain('Block title')
  })

  it('creates a first block and fills the inline or src block of a component', async () => {
    const noBlock = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/components/Banner.vue': `<script setup lang="ts">
import { useI18n } from 'vue-i18n'
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('title') }}</p></template>
`,
    })
    await write(noBlock.project, [
      {
        type: 'set',
        key: 'title',
        locale: 'en',
        value: 'Block title',
        file: 'src/components/Banner.vue',
      },
    ])
    expect(noBlock.files.get('src/components/Banner.vue')).toContain('<i18n locale="en">')
    expect(noBlock.project.message('title', 'en', 'src/components/Banner.vue')?.value).toBe('Block title')
    expect(noBlock.project.message('title', 'en')?.value).toBe('My App')

    const mixed = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/Hello.vue': `<script setup lang="ts">
const { t } = useI18n({ useScope: 'local' })
</script>
<template><p>{{ t('hello') }}</p></template>
<i18n locale="en" src="./hello.en.json"></i18n>
<i18n locale="de">{ "hello": "Hallo" }</i18n>
<style scoped>
h1 { color: red; }
</style>
`,
      'src/hello.en.json': json({ hello: 'Hello' }),
    })
    await write(mixed.project, [
      {
        type: 'set',
        key: 'extra',
        locale: 'de',
        value: 'Extra',
        file: 'src/Hello.vue',
      },
      {
        type: 'set',
        key: 'hello',
        locale: 'en',
        value: 'Hi',
        file: 'src/Hello.vue',
      },
      {
        type: 'set',
        key: 'bonjour',
        locale: 'fr',
        value: 'Bonjour',
        file: 'src/Hello.vue',
      },
    ])
    expect(JSON.parse(mixed.files.get('src/hello.en.json')!)).toEqual({ hello: 'Hi' })
    expect(mixed.project.message('extra', 'de', 'src/Hello.vue')?.value).toBe('Extra')
    expect(mixed.project.message('bonjour', 'fr', 'src/Hello.vue')?.value).toBe('Bonjour')
    const vue = mixed.files.get('src/Hello.vue')!
    expect(vue.indexOf('<i18n locale="fr">')).toBeGreaterThan(vue.indexOf('<i18n locale="de">'))
    expect(vue.indexOf('<i18n locale="fr">')).toBeLessThan(vue.indexOf('<style'))
    expect(vue).toContain('Extra')
    expect(mixed.files.get('src/hello.en.json')).not.toContain('bonjour')
  })

  it('reads a block of a component without a composer as its own file', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/Hello.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n',
    })
    // vue-i18n never merges a plain block into the shared messages, and a template `$t` reads the global composer.
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    expect(project.message('title', 'en')?.value).toBe('My App')
    expect(project.message('title', 'en', 'src/Hello.vue')?.value).toBe('Hello')
  })

  it('reads $t of an Options API instance through the component block', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\nexport const i18n = createI18n({ messages: { en: {} } })\n',
      'src/Hello.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n',
    })
    // No `legacy: false`: each component's `$i18n` holds its own block, and `$t` reads it.
    expect(project.analyze().undefinedUsages).toEqual([])
    expect(project.message('title', 'en', 'src/Hello.vue')?.value).toBe('Hello')
  })

  it('reads $t of a Composition API instance as a shared call', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\nexport const i18n = createI18n({ legacy: false })\n',
      'src/Hello.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n',
    })
    // The block is never registered on the global composer, so `$t` cannot read it.
    expect(project.analyze().undefinedUsages.map(u => u.key)).toEqual(['title'])
  })

  it('reads a block with a bare useI18n() as the component\'s own', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n()\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Hello", "extra": "Extra" }</i18n>\n`,
    })
    expect(project.resources.map(r => [
      r.id,
      r.layer,
      r.file,
    ])).toEqual([
      ['src/locales/en.json@en', 'global', undefined],
      ['src/Hello.vue#0@en', 'file', 'src/Hello.vue'],
    ])
    // The call reads the block, which shadows the shared `title`; `extra` and the shared `title` are unread.
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    expect(project.analyze().unusedMessages).toEqual([
      { key: 'extra', file: 'src/Hello.vue' },
      { key: 'title', file: undefined },
    ])
  })

  it('keeps a block of a global-scope component out of the shared messages', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'global' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n`,
    })
    // vue-i18n never registers the block for a global composer, so its message stays the component's own and unread.
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    expect(project.message('title', 'en')?.value).toBe('My App')
    expect(project.analyze().unusedMessages).toEqual([
      { key: 'title', file: 'src/Hello.vue' },
    ])
  })

  it('keeps a block of a parent-scope component its own, since vue-i18n uses the ancestor composer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'parent' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n`,
    })
    const analysis = project.analyze()
    // The block is registered with no composer, so it is its own message set and does not collide with the shared one.
    expect(analysis.diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    // The call reads the shared title; the block's title is unread.
    expect(analysis.unusedMessages).toEqual([
      { key: 'title', file: 'src/Hello.vue' },
    ])
  })

  it('reads a block of an isolated-scope component as its own unread layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'isolated' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n`,
    })
    // vue-i18n's isolated composer does not register the component block, so the call reads the shared message.
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    expect(project.message('title', 'en')?.value).toBe('My App')
    expect(project.message('title', 'en', 'src/Hello.vue')?.value).toBe('Hello')
    expect(project.get('title')?.usages.map(({ usage }) => usage.layer)).toEqual(['global'])
    expect(project.analyze().unusedMessages).toEqual([
      { key: 'title', file: 'src/Hello.vue' },
    ])
  })

  it('keeps a non-literal useScope as a shared call', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'My App' }),
      'src/Hello.vue': `<script setup>\nfunction currentScope() { return 'local' }\nconst { t } = useI18n({ useScope: currentScope() })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Hello" }</i18n>\n`,
    })
    expect(project.message('title', 'en')?.value).toBe('My App')
    expect(project.get('title')?.usages.map(({ usage }) => usage.layer)).toEqual(['global'])
    expect(project.get('title', 'src/Hello.vue')?.usages).toEqual([])
    expect(project.analyze().unusedMessages).toEqual([
      { key: 'title', file: 'src/Hello.vue' },
    ])
  })

  it('reports a global or parent call whose key only its own block holds', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ base: 'Base' }),
      'src/Global.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'global' })\n</script>\n<template><p>{{ t('base') }}</p><p>{{ t('only-global') }}</p></template>\n<i18n locale="en">{ "only-global": "Global block" }</i18n>\n`,
      'src/Parent.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'parent' })\n</script>\n<template><p>{{ t('base') }}</p><p>{{ t('only-parent') }}</p></template>\n<i18n locale="en">{ "only-parent": "Parent block" }</i18n>\n`,
    })
    const analysis = project.analyze()
    expect(analysis.diagnostics.filter(d => d.code === 'x18n:key-conflict')).toEqual([])
    expect(analysis.diagnostics.filter(d => d.code === 'x18n:missing-key').map(d => [d.key, d.location?.path])).toEqual([
      ['only-global', 'src/Global.vue'],
      ['only-parent', 'src/Parent.vue'],
    ])
    expect(analysis.unusedMessages).toEqual([
      { key: 'only-global', file: 'src/Global.vue' },
      { key: 'only-parent', file: 'src/Parent.vue' },
    ])
  })

  it('reads t and $t in one component from the layers they name', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'Shared title', shared: 'Shared' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('local') }}</p><p>{{ t('title') }}</p><p>{{ $t('title') }}</p><p>{{ $t('shared') }}</p></template>\n<i18n locale="en">{ "local": "Block local", "title": "Block title" }</i18n>\n`,
    })
    expect(project.analyze().unusedMessages).toEqual([])
    expect(project.get('title')?.usages).toHaveLength(1)
    expect(project.get('title')?.usages.map(({ usage }) => usage.layer)).toEqual(['global'])
    expect(project.get('title', 'src/Hello.vue')?.usages.map(({ usage }) => usage.layer)).toEqual(['file'])
    expect(project.get('local', 'src/Hello.vue')?.usages).toHaveLength(1)
    expect(project.lookup('title', 'en')?.value).toBe('Shared title')
    expect(project.lookup('title', 'en', 'src/Hello.vue')?.value).toBe('Block title')
  })

  it('reports a duplicate inside one component', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('a') }}</p></template>\n<i18n locale="en">{ "a": "A" }</i18n>\n<i18n locale="en">{ "a": "B" }</i18n>\n`,
    })
    expect(project.analyze().diagnostics.filter(d => d.code === 'x18n:key-conflict').map(d => d.key)).toEqual(['a'])
  })

  it('counts the calls that resolve to each layer of a key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ 'title': 'Shared title', 'shared-only': 'Shared only' }),
      'src/components/A.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p><p>{{ t('shared-only') }}</p></template>\n<i18n locale="en">{ "title": "A title" }</i18n>\n`,
      'src/components/B.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "B title" }</i18n>\n`,
      'src/components/C.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n',
    })
    const paths = (file?: string, key = 'title'): string[] => project.get(key, file)?.usages.map(({ usage }) => usage.path) ?? []
    // Each block message counts its own file's calls; a component without a block is a shared call.
    expect(paths('src/components/A.vue')).toEqual(['src/components/A.vue'])
    expect(paths('src/components/B.vue')).toEqual(['src/components/B.vue'])
    expect(paths()).toEqual(['src/components/C.vue'])
    // A call whose block lacks the key resolves to the shared message.
    expect(paths(undefined, 'shared-only')).toEqual(['src/components/A.vue'])
  })

  it('scopes the diagnostics of a key detail to its layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'App' }),
      'src/locales/de.json': json({ title: 'App de' }),
      'src/components/Banner.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Sale" }</i18n>\n<i18n locale="de">{ "title": "Ausverkauf" }</i18n>\n`,
      'src/components/Footer.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('other') }}</p></template>\n<i18n locale="en">{ "title": "Footer", "other": "Other" }</i18n>\n<i18n locale="de">{ "title": "Fuß", "other": "Andere" }</i18n>\n`,
    })
    const codes = (file?: string): [string, string | undefined, string | undefined][] => project.get('title', file)?.diagnostics.map(d => [d.code, d.key, d.file]) ?? []
    // Banner's title is used and translated; Footer's unused title is not Banner's diagnostic.
    expect(codes('src/components/Banner.vue')).toEqual([])
    expect(codes('src/components/Footer.vue')).toEqual([
      ['x18n:unused-key', 'title', 'src/components/Footer.vue'],
    ])
    expect(codes()).toEqual([
      ['x18n:unused-key', 'title', undefined],
    ])
  })

  it('reads the shared messages through a call whose block lacks the key', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('shared') }}</p><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Hello", "other": "Other" }</i18n>\n`,
    })
    // The call is defined through the shared layer, so lookup follows the same order as resolution.
    expect(project.analyze().undefinedUsages).toEqual([])
    expect(project.lookup('shared', 'en', 'src/Hello.vue')?.value).toBe('Shared')
    expect(project.lookup('title', 'en', 'src/Hello.vue')?.value).toBe('Hello')
    // The block's `title` is its own message, not the shared one.
    expect(project.lookup('title', 'en')).toBeUndefined()
  })

  it('walks the locale fallback chain in the file layer before the shared layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ both: 'Global both EN' }),
      'src/locales/de.json': json({ both: 'Global both DE' }),
      'src/App.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('both') }}</p></template>\n<i18n locale="de">{ "both": "Local both DE" }</i18n>\n`,
    }, {
      localeFallbacks: { en: 'de' },
    })
    expect(project.lookup('both', 'en', 'src/App.vue')?.value).toBe('Local both DE')
    expect(project.lookup('both', 'de', 'src/App.vue')?.value).toBe('Local both DE')
    const analysis = project.analyze()
    expect(analysis.coverage.map(c => [
      c.locale,
      c.translated,
      c.missing,
      c.empty,
    ])).toEqual([
      ['en', 1, [], []],
      ['de', 1, [], []],
    ])
    // The block supplies both locales through the fallback chain, so the shared message is never read.
    expect(analysis.unusedMessages).toEqual([
      {
        key: 'both',
        file: undefined,
      },
    ])
    expect(analysis.undefinedUsages).toEqual([])
    expect(analysis.diagnostics.filter(d => d.code === 'x18n:identical-to-source')).toEqual([])
  })

  it('counts a shared message used by a file-layer call in the locale its block lacks', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ both: 'Global both EN' }),
      'src/locales/de.json': json({ both: 'Global both DE' }),
      'src/App.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('both') }}</p></template>\n<i18n locale="de">{ "both": "Local both DE" }</i18n>\n`,
    })
    expect(project.lookup('both', 'en', 'src/App.vue')?.value).toBe('Global both EN')
    expect(project.lookup('both', 'de', 'src/App.vue')?.value).toBe('Local both DE')
    const analysis = project.analyze()
    expect(analysis.unusedMessages).toEqual([])
    expect(analysis.undefinedUsages).toEqual([])
  })

  it('finds a message of a component block in search', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ shared: 'Shared' }),
      'src/Hello.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Sale" }</i18n>\n`,
    })
    expect(project.search('Sale').map(m => [m.key, m.file, m.value])).toEqual([
      ['title', 'src/Hello.vue', 'Sale'],
    ])
  })

  it('searches every layer of a spelling and keeps each match in its layer', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({ title: 'Title shared' }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p></template>\n',
      'src/components/Banner.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Title banner" }</i18n>\n`,
      'src/components/Footer.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Title footer" }</i18n>\n`,
    })
    const matches = project.search('Title').map(m => [m.key, m.file, m.value]).sort((a, b) => (a[1] ?? '').localeCompare(b[1] ?? ''))
    expect(matches).toEqual([
      ['title', undefined, 'Title shared'],
      ['title', 'src/components/Banner.vue', 'Title banner'],
      ['title', 'src/components/Footer.vue', 'Title footer'],
    ])
    expect(project.get('title')?.usages.map(({ usage }) => usage.path)).toEqual(['src/Global.vue'])
    expect(project.get('title', 'src/components/Banner.vue')?.usages.map(({ usage }) => usage.path)).toEqual(['src/components/Banner.vue'])
    expect(project.get('title', 'src/components/Footer.vue')?.usages.map(({ usage }) => usage.path)).toEqual(['src/components/Footer.vue'])
    expect(project.search('Title banner', { exact: true }).map(m => [m.key, m.file, m.value])).toEqual([
      ['title', 'src/components/Banner.vue', 'Title banner'],
    ])
  })

  it('plans the unused deletion per message across layers', async () => {
    const { project, files } = await createTestProject({
      'package.json': pkg('vue-i18n'),
      'src/locales/en.json': json({
        'title': 'Shared title',
        'dead': 'Shared dead',
        'ghost': 'Shared ghost',
        'shared-only': 'Shared only',
      }),
      'src/Global.vue': '<template><p>{{ $t(\'title\') }}</p><p>{{ $t(\'dead\') }}</p></template>\n',
      'src/components/Banner.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p><p>{{ t('ghost') }}</p><p>{{ t('shared-only') }}</p></template>\n<i18n locale="en">{ "title": "Banner title", "dead": "Banner dead", "ghost": "Banner ghost" }</i18n>\n`,
      'src/components/Footer.vue': `<script setup>\nconst { t } = useI18n({ useScope: 'local' })\n</script>\n<template><p>{{ t('title') }}</p></template>\n<i18n locale="en">{ "title": "Footer title", "dead": "Footer dead" }</i18n>\n`,
    })
    expect(project.analyze().unusedMessages).toEqual([
      { key: 'dead', file: 'src/components/Banner.vue' },
      { key: 'dead', file: 'src/components/Footer.vue' },
      { key: 'ghost', file: undefined },
    ])
    const deletion = project.planUnused()
    expect(deletion.kept).toEqual([])
    expect(deletion.keys.map(k => [
      k.key,
      k.file,
      k.messages.map(m => m.path),
    ])).toEqual([
      [
        'dead',
        'src/components/Banner.vue',
        ['src/components/Banner.vue'],
      ],
      [
        'dead',
        'src/components/Footer.vue',
        ['src/components/Footer.vue'],
      ],
      [
        'ghost',
        undefined,
        ['src/locales/en.json'],
      ],
    ])
    await project.apply(deletion.plan)
    expect(project.message('dead', 'en')?.value).toBe('Shared dead')
    expect(project.message('dead', 'en', 'src/components/Banner.vue')).toBeUndefined()
    expect(project.message('dead', 'en', 'src/components/Footer.vue')).toBeUndefined()
    expect(project.message('ghost', 'en')).toBeUndefined()
    expect(project.message('ghost', 'en', 'src/components/Banner.vue')?.value).toBe('Banner ghost')
    expect(project.message('title', 'en')?.value).toBe('Shared title')
    expect(files.get('src/locales/en.json')).not.toContain('ghost')
    expect(files.get('src/locales/en.json')).toContain('"dead"')
  })
})

describe('gravity-ui-i18n', () => {
  const keys = (project: Project): (string | undefined)[] => project.usages().map(m => m.usage.key)

  it('reads keyset folders, bound and keyset helpers', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@gravity-ui/i18n', 'react'),
      'src/i18n-keysets/common/en.json': json({ hello: 'Hello {{name}}', started: 'Started' }),
      'src/i18n-keysets/common/ru.json': json({ hello: 'Привет' }),
      'src/i18n-keysets/page.home/en.json': json({
        title: 'Home',
        seconds: { one: '{{count}} second', other: '{{count}} seconds' },
      }),
      'src/components/Header/i18n/en.json': json({ label: 'Label' }),
      'src/App.jsx': [
        'const i18nCommon = i18n.bind(null, \'common\')',
        'const t = i18n.keyset(\'Header\')',
        'i18nCommon(\'hello\', { name }); i18n.i18n(\'page.home\', \'title\'); i18nInstance.i18n(\'page.home\', \'seconds\', { count }); t(\'label\')',
      ].join('\n'),
    })
    expect(project.explain().presets.filter(p => p.reason === 'detected').map(p => p.name)).toContain('gravity-ui-i18n')
    expect(project.locales).toEqual(['en', 'ru'])
    expect(project.keys()).toEqual([
      'Header.label',
      'common.hello',
      'common.started',
      'page.home.seconds.one',
      'page.home.seconds.other',
      'page.home.title',
    ])
    expect(keys(project)).toEqual([
      'common.hello',
      'page.home.title',
      'page.home.seconds',
      'Header.label',
    ])
    const analysis = project.analyze()
    expect(analysis.unused).toEqual(['common.started'])
    expect(analysis.diagnostics.map(d => `${d.code}:${d.key}`)).toContain('x18n:placeholder-mismatch:common.hello')
  })

  it('reads every keyset from one file per locale', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@gravity-ui/i18n'),
      'src/i18n/en.json': json({
        wizard: { 'label_no-access': 'No access' },
        Button: { label: 'Label' },
      }),
      'src/index.js': 'const i18n = new I18N()\nconst keyset = i18n.keyset(\'wizard\')\nkeyset(\'label_no-access\')',
      // A module-level keyset function named `i18n` takes the key first.
      'src/Button.js': 'const i18n = i18nInstance.keyset(\'Button\')\ni18n(\'label\', \'x\')',
    })
    expect(keys(project)).toEqual(['Button.label', 'wizard.label_no-access'])
    expect(project.analyze().unused).toEqual([])
  })

  it('leaves a key dynamic when its keyset is no literal', async () => {
    const { project } = await createTestProject({
      'package.json': pkg('@gravity-ui/i18n'),
      'src/i18n/en.json': json({
        page: { title: 'Title' },
      }),
      'src/index.js': 'i18n.i18n(getKeyset(), \'title\'); i18n.i18n(`page`, \'title\')',
    })
    expect(project.usages().map(m => [m.usage.key, m.usage.dynamic])).toEqual([
      [undefined, 'unknown'],
      [undefined, 'unknown'],
    ])
    expect(project.analyze().undefinedUsages).toEqual([])
  })
})
