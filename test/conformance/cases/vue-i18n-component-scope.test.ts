import type { Project } from '@x18n/core'
import { createBuiltins } from '@x18n/builtins'
import { createMemoryHost, createProject, resolveConfig } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { createSSRApp, defineComponent, h, resolveComponent } from 'vue'
import { createI18n, I18nT, useI18n } from 'vue-i18n'
import { renderToString } from 'vue/server-renderer'
import { MISSING_VALUE } from '../adapters/shared'
import { vueI18nAdapter } from '../adapters/vue-i18n'
import { divergenceFor } from '../support/divergences'
import { expectConformance } from '../support/expectations'

interface VueBlock {
  readonly locale: string
  readonly resource: Readonly<Record<string, string>>
}

type Translate = (key: string, params?: Record<string, unknown>, options?: { readonly default: string }) => unknown

async function projectWith(files: Record<string, string>): Promise<Project> {
  const host = createMemoryHost({
    'package.json': JSON.stringify({
      dependencies: { 'vue': '*', 'vue-i18n': '*' },
    }),
    'locales/en.json': '{}\n',
    ...files,
  })
  const setup = await resolveConfig({
    host,
    config: {
      sourceLocale: 'en',
      locales: ['en'],
      resources: [
        { pattern: 'locales/{locale}.json' },
      ],
      presets: ['vue-i18n'],
    },
    builtins: await createBuiltins(),
  })
  const project = createProject({ host, setup })
  await project.ready
  return project
}

function x18nText(project: Project, path: string, key: string, locale: string): string | undefined {
  const usage = project.usages().find(match => match.usage.path === path && match.usage.key === key)?.usage
  if (!usage)
    throw new Error(`No usage of "${key}" in ${path}`)
  const message = usage.layer === 'file'
    ? project.lookup(key, locale, usage.file)
    : project.message(key, locale)
  const value = message?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

function observedValue(value: unknown): string | undefined {
  const text = String(value)
  return text === MISSING_VALUE
    ? undefined
    : text
}

function legacyI18n(locale = 'en') {
  return createI18n({
    legacy: true,
    locale,
    fallbackLocale: false,
    messages: { en: {} },
    missingWarn: false,
    fallbackWarn: false,
  })
}

describe('vue-i18n component graph parent scope', () => {
  it('reads the nearest parent component local block', async () => {
    const project = await projectWith({
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><Child /></template>',
        '<i18n locale="en">{ "local": "Parent local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Parent.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Parent local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Parent),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-nearest-local',
      detail: 'useScope parent reads the direct parent component local block',
      expected: 'Parent local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('reads a template keypath through the component own local composer', async () => {
    const project = await projectWith({
      'src/Banner.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n({ useScope: \'local\' })',
        '</script>',
        '<template><i18n-t keypath="sale" tag="p" /></template>',
        '<i18n locale="en">{ "sale": "Today" }</i18n>',
        '',
      ].join('\n'),
    })

    const Banner = defineComponent({
      setup() {
        useI18n({ useScope: 'local' })
        return () => h(I18nT, { keypath: 'sale', tag: 'p' })
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Banner.__i18n = [
      {
        locale: 'en',
        resource: { sale: 'Today' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Banner),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    const html = await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-template-keypath-local',
      detail: '<i18n-t keypath> reads its template owner local block',
      expected: 'Today',
      x18n: x18nText(project, 'src/Banner.vue', 'sale', 'en'),
      runtimeValue: html.replace(/<[^>]*>/g, '') || undefined,
    })
  })

  it('reads the nearest parent component through a path alias', async () => {
    const project = await projectWith({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'@/Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><Child /></template>',
        '<i18n locale="en">{ "local": "Parent local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Parent.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Parent local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Parent),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-alias-import',
      detail: 'useScope parent follows a component import through a tsconfig path alias',
      expected: 'Parent local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('reads the nearest parent through a statically registered global component', async () => {
    const project = await projectWith({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          paths: {
            '@/*': ['./src/*'],
          },
        },
      }),
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'import GlobalChild from \'@/Child.vue\'',
        'const i18n = createI18n({ legacy: false, locale: \'en\' })',
        'createApp(App).component(\'GlobalChild\', GlobalChild).use(i18n)',
        '',
      ].join('\n'),
      'src/App.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><global-child /></template>',
        '<i18n locale="en">{ "local": "App local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const App = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(resolveComponent('GlobalChild')))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    App.__i18n = [
      {
        locale: 'en',
        resource: { local: 'App local EN' },
      },
    ]
    const app = createSSRApp(App)
    app.component('GlobalChild', Child)
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-global-component',
      detail: 'useScope parent follows a component registered with app.component',
      expected: 'App local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('keeps static parent scope when an unrelated component has an unknown tag', async () => {
    const project = await projectWith({
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><Child /></template>',
        '<i18n locale="en">{ "local": "Parent local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
      'src/Other.vue': [
        '<template><UnknownWidget /></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Parent.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Parent local EN' },
      },
    ]
    const app = createSSRApp(Parent)
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-unrelated-unknown-tag',
      detail: 'an unknown tag in an unrelated component does not disable parent scope',
      expected: 'Parent local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('skips an ancestor that only builds a global composer', async () => {
    const project = await projectWith({
      'src/Grand.vue': [
        '<script setup lang="ts">',
        'import Parent from \'./Parent.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><Parent /></template>',
        '<i18n locale="en">{ "local": "Grand local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n({ useScope: \'global\' })',
        '</script>',
        '<template><Child /></template>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n({ useScope: 'global' })
        return () => h('div', h(Child))
      },
    })
    const Grand = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Parent))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Grand.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Grand local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Grand),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-skips-global-ancestor',
      detail: 'useScope parent skips an ancestor with only a global composer',
      expected: 'Grand local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('stops at a parent local composer that has no local block', async () => {
    const project = await projectWith({
      'locales/en.json': JSON.stringify({ shared: 'Global shared' }),
      'src/Grand.vue': [
        '<script setup lang="ts">',
        'import Parent from \'./Parent.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><Parent /></template>',
        '<i18n locale="en">{ "shared": "Grand local" }</i18n>',
        '',
      ].join('\n'),
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n({ locale: \'en\' })',
        '</script>',
        '<template><Child /></template>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'shared\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('shared', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n({ locale: 'en' })
        return () => h('div', h(Child))
      },
    })
    const Grand = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Parent))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Grand.__i18n = [
      {
        locale: 'en',
        resource: { shared: 'Grand local' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Grand),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: {
        en: { shared: 'Global shared' },
      },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-local-composer-without-block',
      detail: 'useScope parent stops at a local composer with no block and falls back to global',
      expected: 'Global shared',
      x18n: x18nText(project, 'src/Child.vue', 'shared', 'en'),
      runtimeValue: observed,
    })
  })
})

describe('vue-i18n legacy component i18n options', () => {
  it('reads a component i18n option through $t', async () => {
    const project = await projectWith({
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\ncreateI18n({ locale: \'en\' })\n',
      'src/App.vue': '<template><Child /></template>\n',
      'src/Child.vue': [
        '<script>',
        'export default {',
        '  i18n: {',
        '    messages: {',
        '      en: { greet: \'Child option\' },',
        '    },',
        '  },',
        '}',
        '</script>',
        '<template><p>{{ $t(\'greet\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = {
      i18n: {
        messages: {
          en: { greet: 'Child option' },
        },
      },
      render(this: { readonly $t: Translate }) {
        observed = observedValue(this.$t('greet', {}, { default: MISSING_VALUE }))
        return h('span')
      },
    }
    const App = {
      render: () => h('div', h(Child)),
    }
    const app = createSSRApp(App)
    app.use(legacyI18n())
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-legacy-component-option',
      detail: 'legacy $t reads the component i18n option messages',
      expected: 'Child option',
      x18n: x18nText(project, 'src/Child.vue', 'greet', 'en'),
      runtimeValue: observed,
    })
  })

  it('merges a root component i18n option into the global composer', async () => {
    const project = await projectWith({
      'src/main.ts': [
        'import { createApp } from \'vue\'',
        'import { createI18n } from \'vue-i18n\'',
        'import App from \'./App.vue\'',
        'const i18n = createI18n({ locale: \'en\' })',
        'createApp(App).use(i18n)',
      ].join('\n'),
      'src/App.vue': [
        '<script>',
        'export default {',
        '  i18n: {',
        '    messages: {',
        '      en: { rootKey: \'Root option\' },',
        '    },',
        '  },',
        '}',
        '</script>',
        '<template><Child /></template>',
        '',
      ].join('\n'),
      'src/Child.vue': '<template><p>{{ $t(\'rootKey\') }}</p></template>\n',
    })

    let observed: string | undefined
    const Child = {
      render(this: { readonly $t: Translate }) {
        observed = observedValue(this.$t('rootKey', {}, { default: MISSING_VALUE }))
        return h('span')
      },
    }
    const App = {
      i18n: {
        messages: {
          en: { rootKey: 'Root option' },
        },
      },
      render: () => h('div', h(Child)),
    }
    const app = createSSRApp(App)
    app.use(legacyI18n())
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-legacy-root-option',
      detail: 'legacy root component i18n option merges into the global composer',
      expected: 'Root option',
      x18n: x18nText(project, 'src/Child.vue', 'rootKey', 'en'),
      runtimeValue: observed,
    })
  })
})

describe('vue-i18n dynamic component scope divergences', () => {
  it('keeps a parent call conservative under a dynamic component', async () => {
    const project = await projectWith({
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><component :is="Child" /></template>',
        '<i18n locale="en">{ "local": "Parent local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Parent.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Parent local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Parent),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    const caseId = 'scope-vue-i18n-parent-dynamic-component'
    const divergence = divergenceFor('scope', vueI18nAdapter.id, caseId)
    expect(divergence?.issue).toBe('#203')
    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId,
      detail: 'dynamic component leaves the parent chain incomplete',
      expected: 'Parent local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('keeps a parent call conservative under a router view', async () => {
    const project = await projectWith({
      'src/Layout.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><RouterView /></template>',
        '<i18n locale="en">{ "local": "Layout local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Layout = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Layout.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Layout local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Layout),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-router-view',
      detail: 'router view leaves the parent chain incomplete',
      expected: 'Layout local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('keeps a parent call conservative with a runtime composer option', async () => {
    const project = await projectWith({
      'src/Parent.vue': [
        '<script setup lang="ts">',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'useI18n()',
        '</script>',
        '<template><Child /></template>',
        '<i18n locale="en">{ "local": "Parent local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const options = { useScope: \'parent\' }',
        'const { t } = useI18n(options)',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const options = { useScope: 'parent' as const }
        const { t } = useI18n(options)
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Parent.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Parent local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Parent),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-runtime-composer',
      detail: 'runtime composer options leave the parent target unresolved',
      expected: 'Parent local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })

  it('keeps a parent call conservative in a component with a mixin', async () => {
    const project = await projectWith({
      'src/Parent.vue': [
        '<script>',
        'import Child from \'./Child.vue\'',
        'import { useI18n } from \'vue-i18n\'',
        'export default {',
        '  components: { Child },',
        '  mixins: [{ mounted() {} }],',
        '  setup() {',
        '    useI18n()',
        '    return {}',
        '  },',
        '}',
        '</script>',
        '<template><Child /></template>',
        '<i18n locale="en">{ "local": "Parent local EN" }</i18n>',
        '',
      ].join('\n'),
      'src/Child.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        '</script>',
        '<template><p>{{ t(\'local\') }}</p></template>',
        '',
      ].join('\n'),
    })

    let observed: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        observed = observedValue((t as Translate)('local', {}, { default: MISSING_VALUE }))
        return () => h('span')
      },
    })
    const Parent = defineComponent({
      mixins: [
        {
          mounted() {},
        },
      ],
      setup() {
        useI18n()
        return () => h('div', h(Child))
      },
    }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
    Parent.__i18n = [
      {
        locale: 'en',
        resource: { local: 'Parent local EN' },
      },
    ]
    const app = createSSRApp({
      render: () => h(Parent),
    })
    app.use(createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    }))
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-mixin',
      detail: 'a component mixin keeps the component graph conservative',
      expected: 'Parent local EN',
      x18n: x18nText(project, 'src/Child.vue', 'local', 'en'),
      runtimeValue: observed,
    })
  })
})
