import type { Project } from '@x18n/core'
import { createBuiltins } from '@x18n/builtins'
import { createMemoryHost, createProject, resolveConfig } from '@x18n/core'
import { describe, it } from 'vitest'
import { createSSRApp, defineComponent, h } from 'vue'
import { createI18n, useI18n } from 'vue-i18n'
import { renderToString } from 'vue/server-renderer'
import { MISSING_VALUE } from '../adapters/shared'
import { vueI18nAdapter } from '../adapters/vue-i18n'
import { expectConformance } from '../support/expectations'

interface VueBlock {
  readonly locale: string
  readonly resource: Readonly<Record<string, string>>
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

type Messages = Readonly<Record<string, Readonly<Record<string, string>>>>
type Translate = (key: string, params?: Record<string, unknown>, options?: { readonly default: string }) => unknown

type BlockKind = 'none' | 'local' | 'global' | 'mixed'
type ComposerKind = 'default' | 'local' | 'global' | 'isolated'

const blockValues = ['none', 'local', 'global', 'mixed'] as const
const composerValues = [
  'default',
  'local',
  'global',
  'isolated',
] as const
const probeKeys = [
  'globalOnly',
  'localOnly',
  'globalBlockOnly',
  'both',
] as const
type ProbeKey = typeof probeKeys[number]

const globalMessages: Messages = {
  en: {
    globalOnly: 'Global only EN',
    both: 'Global both EN',
  },
}

const localBlocks: readonly VueBlock[] = [
  {
    locale: 'en',
    resource: {
      localOnly: 'Local only EN',
      both: 'Local both EN',
    },
  },
]

const globalBlocks: readonly VueBlock[] = [
  {
    locale: 'en',
    resource: {
      globalBlockOnly: 'Global block only EN',
    },
  },
]

function blocksFor(block: BlockKind): { readonly local?: readonly VueBlock[] | undefined, readonly global?: readonly VueBlock[] | undefined } {
  switch (block) {
    case 'none':
      return {}
    case 'local':
      return { local: localBlocks }
    case 'global':
      return { global: globalBlocks }
    case 'mixed':
      return { local: localBlocks, global: globalBlocks }
  }
}

function blockMarkup(blocks: readonly VueBlock[], global = false): string {
  return blocks.map(block => `<i18n${global ? ' global' : ''} locale="${block.locale}">${JSON.stringify(block.resource)}</i18n>`).join('\n')
}

function vueApp(options: {
  readonly keys: readonly string[]
  readonly composer: ComposerKind
  readonly blocks?: readonly VueBlock[] | undefined
  readonly globalBlocks?: readonly VueBlock[] | undefined
}): string {
  const call = options.composer === 'default'
    ? 'useI18n()'
    : `useI18n({ useScope: '${options.composer}' })`
  const lines = [
    '<script setup lang="ts">',
    'import { useI18n } from \'vue-i18n\'',
    `const { t } = ${call}`,
    ...options.keys.map(key => `t('${key}')`),
    '</script>',
  ]
  if (options.blocks?.length)
    lines.push(blockMarkup(options.blocks))
  if (options.globalBlocks?.length)
    lines.push(blockMarkup(options.globalBlocks, true))
  return `${lines.join('\n')}\n`
}

async function projectFor(block: BlockKind, composer: ComposerKind): Promise<Project> {
  const { local, global } = blocksFor(block)
  const host = createMemoryHost({
    'package.json': JSON.stringify({
      dependencies: { 'vue': '*', 'vue-i18n': '*' },
    }),
    'locales/en.json': `${JSON.stringify(globalMessages.en, null, 2)}\n`,
    'src/App.vue': vueApp({
      keys: probeKeys,
      composer,
      blocks: local,
      globalBlocks: global,
    }),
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

async function renderVueApp(block: BlockKind, composer: ComposerKind): Promise<Readonly<Record<ProbeKey, string | undefined>>> {
  const observed: Record<ProbeKey, string | undefined> = {
    globalOnly: undefined,
    localOnly: undefined,
    globalBlockOnly: undefined,
    both: undefined,
  }
  const { local, global } = blocksFor(block)
  const component = defineComponent({
    setup() {
      const { t } = composer === 'default'
        ? useI18n()
        : useI18n({ useScope: composer })
      const translate = t as Translate
      for (const key of probeKeys) {
        const text = String(translate(key, {}, { default: MISSING_VALUE }))
        observed[key] = text === MISSING_VALUE
          ? undefined
          : text
      }
      return () => h('div')
    },
  }) as ReturnType<typeof defineComponent> & {
    __i18n?: readonly VueBlock[]
    __i18nGlobal?: readonly VueBlock[]
  }
  if (local)
    component.__i18n = local
  if (global)
    component.__i18nGlobal = global

  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: false,
    messages: structuredClone(globalMessages),
    missingWarn: false,
    fallbackWarn: false,
  })
  const app = createSSRApp({
    render: () => h(component),
  })
  app.use(i18n)
  await renderToString(app)
  return observed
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

function expectedFor(block: BlockKind, composer: ComposerKind, key: ProbeKey): string | undefined {
  const hasLocal = block === 'local' || block === 'mixed'
  const hasGlobalBlock = block === 'global' || block === 'mixed'
  const globalBlockActive = hasGlobalBlock && (composer === 'global' || (composer === 'default' && !hasLocal))
  const globalLayer: Readonly<Record<ProbeKey, string | undefined>> = {
    globalOnly: 'Global only EN',
    localOnly: undefined,
    globalBlockOnly: globalBlockActive ? 'Global block only EN' : undefined,
    both: 'Global both EN',
  }
  if (composer === 'global' || composer === 'isolated')
    return globalLayer[key]
  const localLayer: Readonly<Record<ProbeKey, string | undefined>> = {
    globalOnly: undefined,
    localOnly: hasLocal ? 'Local only EN' : undefined,
    globalBlockOnly: undefined,
    both: hasLocal ? 'Local both EN' : undefined,
  }
  return localLayer[key] ?? globalLayer[key]
}

describe('vue-i18n component block and composer cases', () => {
  for (const block of blockValues) {
    for (const composer of composerValues) {
      it(`${block} block with ${composer} composer`, async () => {
        const project = await projectFor(block, composer)
        const runtime = await renderVueApp(block, composer)
        for (const key of probeKeys) {
          expectConformance({
            capability: 'scope',
            runtime: vueI18nAdapter.id,
            version: vueI18nAdapter.version,
            caseId: `vue-i18n-scope-${block}-${composer}-${key}`,
            detail: `vue-i18n block=${block} composer=${composer} key=${key}`,
            expected: expectedFor(block, composer, key),
            x18n: x18nText(project, 'src/App.vue', key, 'en'),
            runtimeValue: runtime[key],
          })
        }
      })
    }
  }
})

describe('vue-i18n legacy Options API', () => {
  it('reads a component block through $t in a legacy project', async () => {
    const host = createMemoryHost({
      'package.json': JSON.stringify({
        dependencies: { 'vue': '*', 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify({ greet: 'Hello global' }, null, 2)}\n`,
      'src/main.ts': 'import { createI18n } from \'vue-i18n\'\ncreateI18n({ locale: \'en\' })\n',
      'src/App.vue': [
        '<template><p>{{ $t(\'greet\') }}</p></template>',
        '<i18n locale="en">',
        JSON.stringify({ greet: 'Hello from block' }, null, 2),
        '</i18n>',
        '',
      ].join('\n'),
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

    let observed: string | undefined
    const component = defineComponent({
      render() {
        const translate: unknown = Reflect.get(this, '$t')
        if (typeof translate !== 'function')
          throw new Error('legacy $t is not available')
        const text = String(Reflect.apply(translate, this, [
          'greet',
          {},
          { default: MISSING_VALUE },
        ]))
        observed = text === MISSING_VALUE
          ? undefined
          : text
        return () => h('div')
      },
    }) as ReturnType<typeof defineComponent> & {
      __i18n?: readonly VueBlock[]
    }
    component.__i18n = [
      {
        locale: 'en',
        resource: { greet: 'Hello from block' },
      },
    ]
    const i18n = createI18n({
      locale: 'en',
      fallbackLocale: false,
      messages: {
        en: { greet: 'Hello global' },
      },
      missingWarn: false,
      fallbackWarn: false,
    })
    const app = createSSRApp({
      render: () => h(component),
    })
    app.use(i18n)
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-legacy-options-block',
      detail: 'legacy $t reads the component i18n block',
      expected: 'Hello from block',
      x18n: x18nText(project, 'src/App.vue', 'greet', 'en'),
      runtimeValue: observed,
    })
  })
})

describe('vue-i18n mixed component blocks', () => {
  async function mixedProject(composer: 'default' | 'global'): Promise<Project> {
    const host = createMemoryHost({
      'package.json': JSON.stringify({
        dependencies: { 'vue': '*', 'vue-i18n': '*' },
      }),
      'locales/en.json': '{}\n',
      'src/App.vue': `${vueApp({
        keys: ['localOnly'],
        composer,
        blocks: localBlocks,
        globalBlocks,
      })}\n`,
      'src/Reader.vue': `${vueApp({
        keys: ['globalBlockOnly'],
        composer: 'default',
      })}\n`,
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

  async function renderMixed(composer: 'default' | 'global'): Promise<string | undefined> {
    let observed: string | undefined
    const Reader = defineComponent({
      setup() {
        const { t } = useI18n()
        const translate = t as Translate
        const text = String(translate('globalBlockOnly', {}, { default: MISSING_VALUE }))
        observed = text === MISSING_VALUE
          ? undefined
          : text
        return () => h('span')
      },
    })
    const App = defineComponent({
      setup() {
        if (composer === 'global')
          useI18n({ useScope: 'global' })
        else
          useI18n()
        return () => h('div', h(Reader))
      },
    }) as ReturnType<typeof defineComponent> & {
      __i18n?: readonly VueBlock[]
      __i18nGlobal?: readonly VueBlock[]
    }
    App.__i18n = localBlocks
    App.__i18nGlobal = globalBlocks
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    })
    const app = createSSRApp({
      render: () => h(App),
    })
    app.use(i18n)
    await renderToString(app)
    return observed
  }

  it('merges a global block only for an explicit global composer', async () => {
    const defaultProject = await mixedProject('default')
    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-mixed-global-block-default',
      detail: 'mixed local and global blocks with default local useI18n',
      expected: undefined,
      x18n: x18nText(defaultProject, 'src/Reader.vue', 'globalBlockOnly', 'en'),
      runtimeValue: await renderMixed('default'),
    })
    const globalProject = await mixedProject('global')
    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-mixed-global-block-global',
      detail: 'mixed local and global blocks with explicit global useI18n',
      expected: 'Global block only EN',
      x18n: x18nText(globalProject, 'src/Reader.vue', 'globalBlockOnly', 'en'),
      runtimeValue: await renderMixed('global'),
    })
  })
})

describe('vue-i18n globalSFCScope config', () => {
  async function scopeProject(globalSFCScope: boolean): Promise<Project> {
    const host = createMemoryHost({
      'package.json': JSON.stringify({
        dependencies: { 'vue': '*', 'vue-i18n': '*' },
      }),
      'locales/en.json': '{}\n',
      'src/App.vue': `${vueApp({
        keys: ['localOnly'],
        composer: globalSFCScope ? 'global' : 'default',
        blocks: localBlocks,
      })}\n`,
      'src/Reader.vue': `${vueApp({
        keys: ['localOnly'],
        composer: 'default',
      })}\n`,
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        presets: globalSFCScope
          ? [
              [
                'vue-i18n',
                { globalSFCScope: true },
              ],
            ]
          : ['vue-i18n'],
      },
      builtins: await createBuiltins(),
    })
    const project = createProject({ host, setup })
    await project.ready
    return project
  }

  async function renderScope(globalSFCScope: boolean): Promise<string | undefined> {
    let observed: string | undefined
    const Reader = defineComponent({
      setup() {
        const { t } = useI18n()
        const translate = t as Translate
        const text = String(translate('localOnly', {}, { default: MISSING_VALUE }))
        observed = text === MISSING_VALUE
          ? undefined
          : text
        return () => h('span')
      },
    })
    const App = defineComponent({
      setup() {
        if (globalSFCScope)
          useI18n({ useScope: 'global' })
        else
          useI18n()
        return () => h('div', h(Reader))
      },
    }) as ReturnType<typeof defineComponent> & {
      __i18n?: readonly VueBlock[]
      __i18nGlobal?: readonly VueBlock[]
    }
    if (globalSFCScope)
      App.__i18nGlobal = localBlocks
    else
      App.__i18n = localBlocks
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: { en: {} },
      missingWarn: false,
      fallbackWarn: false,
    })
    const app = createSSRApp({
      render: () => h(App),
    })
    app.use(i18n)
    await renderToString(app)
    return observed
  }

  it('turns every SFC block into a global resource when enabled', async () => {
    for (const globalSFCScope of [false, true]) {
      const project = await scopeProject(globalSFCScope)
      expectConformance({
        capability: 'scope',
        runtime: vueI18nAdapter.id,
        version: vueI18nAdapter.version,
        caseId: `scope-vue-i18n-global-sfc-scope-${globalSFCScope}`,
        detail: `globalSFCScope=${globalSFCScope} reader lookup`,
        expected: globalSFCScope ? 'Local only EN' : undefined,
        x18n: x18nText(project, 'src/Reader.vue', 'localOnly', 'en'),
        runtimeValue: await renderScope(globalSFCScope),
      })
    }
  })
})

describe('vue-i18n locale map SFC block', () => {
  it('reads a top-level locale map block for each locale', async () => {
    const host = createMemoryHost({
      'package.json': JSON.stringify({
        dependencies: { 'vue': '*', 'vue-i18n': '*' },
      }),
      'locales/en.json': '{}\n',
      'src/App.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n()',
        't(\'greet\')',
        '</script>',
        '<i18n>',
        '{',
        '  "en": { "greet": "Hello EN" },',
        '  "de": { "greet": "Hallo DE" }',
        '}',
        '</i18n>',
        '',
      ].join('\n'),
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en', 'de'],
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        presets: ['vue-i18n'],
      },
      builtins: await createBuiltins(),
    })
    const project = createProject({ host, setup })
    await project.ready

    async function renderLocale(locale: 'en' | 'de'): Promise<string | undefined> {
      let observed: string | undefined
      const component = defineComponent({
        setup() {
          const { t } = useI18n()
          const translate = t as Translate
          const text = String(translate('greet', {}, { default: MISSING_VALUE }))
          observed = text === MISSING_VALUE
            ? undefined
            : text
          return () => h('div')
        },
      }) as ReturnType<typeof defineComponent> & {
        __i18n?: readonly VueBlock[]
      }
      component.__i18n = [
        {
          locale: 'en',
          resource: { greet: 'Hello EN' },
        },
        {
          locale: 'de',
          resource: { greet: 'Hallo DE' },
        },
      ]
      const i18n = createI18n({
        legacy: false,
        locale,
        fallbackLocale: false,
        messages: { en: {}, de: {} },
        missingWarn: false,
        fallbackWarn: false,
      })
      const app = createSSRApp({
        render: () => h(component),
      })
      app.use(i18n)
      await renderToString(app)
      return observed
    }

    const expected = {
      en: 'Hello EN',
      de: 'Hallo DE',
    } as const
    for (const locale of ['en', 'de'] as const) {
      expectConformance({
        capability: 'scope',
        runtime: vueI18nAdapter.id,
        version: vueI18nAdapter.version,
        caseId: `scope-vue-i18n-locale-map-block-${locale}`,
        detail: `locale map block @${locale}`,
        expected: expected[locale],
        x18n: x18nText(project, 'src/App.vue', 'greet', locale),
        runtimeValue: await renderLocale(locale),
      })
    }
  })
})

describe('vue-i18n parent composer fallback', () => {
  it('reads the global composer when useScope parent has no ancestor composer', async () => {
    const host = createMemoryHost({
      'package.json': JSON.stringify({
        dependencies: { 'vue': '*', 'vue-i18n': '*' },
      }),
      'locales/en.json': json({ globalOnly: 'Global only EN' }),
      'src/App.vue': [
        '<script setup lang="ts">',
        'import { useI18n } from \'vue-i18n\'',
        'const { t } = useI18n({ useScope: \'parent\' })',
        't(\'globalOnly\')',
        '</script>',
        '',
      ].join('\n'),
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

    let observed: string | undefined
    const component = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        const translate = t as Translate
        const text = String(translate('globalOnly', {}, { default: MISSING_VALUE }))
        observed = text === MISSING_VALUE
          ? undefined
          : text
        return () => h('div')
      },
    })
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: {
        en: { globalOnly: 'Global only EN' },
      },
      missingWarn: false,
      fallbackWarn: false,
    })
    const app = createSSRApp({
      render: () => h(component),
    })
    app.use(i18n)
    await renderToString(app)

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-parent-no-ancestor-global',
      detail: 'useScope parent without an ancestor composer reads the global layer',
      expected: 'Global only EN',
      x18n: x18nText(project, 'src/App.vue', 'globalOnly', 'en'),
      runtimeValue: observed,
    })
  })
})
