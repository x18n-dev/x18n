import type { Project } from '@x18n/core'
import { createBuiltins } from '@x18n/builtins'
import { createMemoryHost, createProject, resolveConfig } from '@x18n/core'
import { describe, it } from 'vitest'
import { createSSRApp, defineComponent, h } from 'vue'
import { createI18n, useI18n } from 'vue-i18n'
import { renderToString } from 'vue/server-renderer'
import { MISSING_VALUE } from './adapters/shared'
import { vueI18nAdapter } from './adapters/vue-i18n'
import { expectConformance } from './support/expectations'

interface VueBlock {
  readonly locale: string
  readonly resource: Readonly<Record<string, string>>
}

type Messages = Readonly<Record<string, Readonly<Record<string, string>>>>
type ScopeOptions = Parameters<typeof useI18n>[0]
type Translate = (key: string, params?: Record<string, unknown>, options?: { readonly default: string }) => unknown

const globalMessages: Messages = {
  en: {
    shared: 'Shared EN',
    both: 'Global both EN',
  },
  de: {
    shared: 'Shared DE',
    both: 'Global both DE',
  },
}

function emptyGlobalMessages(): Messages {
  return {
    en: {},
    de: {},
  }
}

async function scopedProject(files: Record<string, string>, options: { readonly localeFallbacks?: Readonly<Record<string, string>> } = {}): Promise<Project> {
  const host = createMemoryHost({
    'package.json': JSON.stringify({
      dependencies: { 'vue': '*', 'vue-i18n': '*' },
    }),
    ...files,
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
      ...(options.localeFallbacks
        ? {
            localeFallbacks: { ...options.localeFallbacks },
          }
        : {}),
    },
    builtins: await createBuiltins(),
  })
  const project = createProject({ host, setup })
  await project.ready
  return project
}

function localeFiles(messages: Messages): Record<string, string> {
  return Object.fromEntries(Object.entries(messages).map(([locale, tree]) => [
    `locales/${locale}.json`,
    `${JSON.stringify(tree, null, 2)}\n`,
  ]))
}

function blockMarkup(blocks: readonly VueBlock[], global = false): string {
  return blocks.map(block => `<i18n${global ? ' global' : ''} locale="${block.locale}">${JSON.stringify(block.resource)}</i18n>`).join('\n')
}

function vueApp(options: {
  readonly keys: readonly string[]
  readonly scope?: string
  readonly blocks?: readonly VueBlock[]
  readonly globalBlocks?: readonly VueBlock[]
}): string {
  const lines = [
    '<script setup lang="ts">',
    'import { useI18n } from \'vue-i18n\'',
    `const { t } = useI18n(${options.scope ?? ''})`,
    ...options.keys.map(key => `t('${key}')`),
    '</script>',
  ]
  if (options.blocks?.length)
    lines.push(blockMarkup(options.blocks))
  if (options.globalBlocks?.length)
    lines.push(blockMarkup(options.globalBlocks, true))
  return `${lines.join('\n')}\n`
}

function runtimeBlocks(blocks: readonly VueBlock[] | undefined): readonly VueBlock[] | undefined {
  return blocks
}

async function renderVueApp(options: {
  readonly messages: Messages
  readonly locale: string
  readonly keys: readonly string[]
  readonly scope?: ScopeOptions
  readonly blocks?: readonly VueBlock[]
  readonly globalBlocks?: readonly VueBlock[]
  readonly fallbackLocale?: string | string[] | false | undefined
}): Promise<Readonly<Record<string, string | undefined>>> {
  const observed: Record<string, string | undefined> = {}
  const component = defineComponent({
    setup() {
      const { t } = options.scope
        ? useI18n(options.scope)
        : useI18n()
      const translate = t as Translate
      for (const key of options.keys) {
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
  if (options.blocks)
    component.__i18n = runtimeBlocks(options.blocks)
  if (options.globalBlocks)
    component.__i18nGlobal = runtimeBlocks(options.globalBlocks)

  const i18n = createI18n({
    legacy: false,
    locale: options.locale,
    fallbackLocale: options.fallbackLocale ?? false,
    messages: options.messages,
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

function expectScope(caseId: string, expected: unknown, x18nValue: unknown, runtimeValue: unknown): void {
  expectConformance({
    capability: 'scope',
    runtime: vueI18nAdapter.id,
    version: vueI18nAdapter.version,
    caseId,
    expected,
    x18n: x18nValue,
    runtimeValue,
  })
}

describe('vue-i18n component scopes', () => {
  it('default useI18n reads a component block, then the global layer', async () => {
    const blocks = [
      {
        locale: 'en',
        resource: { local: 'Local EN', both: 'Local both EN' },
      },
      {
        locale: 'de',
        resource: { local: 'Local DE' },
      },
    ] as const
    const keys = ['local', 'shared', 'both'] as const
    const expected = {
      en: {
        local: 'Local EN',
        shared: 'Shared EN',
        both: 'Local both EN',
      },
      de: {
        local: 'Local DE',
        shared: 'Shared DE',
        both: 'Global both DE',
      },
    } as const
    const project = await scopedProject({
      ...localeFiles(globalMessages),
      'src/App.vue': vueApp({ keys, blocks }),
    })
    for (const locale of ['en', 'de'] as const) {
      const runtime = await renderVueApp({
        messages: globalMessages,
        locale,
        keys,
        blocks,
      })
      for (const key of keys) {
        expectScope('scope-default', expected[locale][key], x18nText(project, 'src/App.vue', key, locale), runtime[key])
      }
    }
  })

  it('useScope global ignores the component block', async () => {
    const blocks = [
      {
        locale: 'en',
        resource: { local: 'Local EN' },
      },
    ] as const
    const keys = ['local', 'shared'] as const
    const expected = {
      en: {
        local: undefined,
        shared: 'Shared EN',
      },
      de: {
        local: undefined,
        shared: 'Shared DE',
      },
    } as const
    const project = await scopedProject({
      ...localeFiles(globalMessages),
      'src/App.vue': vueApp({
        keys,
        blocks,
        scope: '{ useScope: \'global\' }',
      }),
    })
    for (const locale of ['en', 'de'] as const) {
      const runtime = await renderVueApp({
        messages: globalMessages,
        locale,
        keys,
        blocks,
        scope: { useScope: 'global' },
      })
      for (const key of keys) {
        expectScope('scope-global', expected[locale][key], x18nText(project, 'src/App.vue', key, locale), runtime[key])
      }
    }
  })

  it('useScope isolated ignores the component block and keeps the global fallback', async () => {
    const blocks = [
      {
        locale: 'en',
        resource: { local: 'Local EN' },
      },
    ] as const
    const keys = ['local', 'shared'] as const
    const expected = {
      en: {
        local: undefined,
        shared: 'Shared EN',
      },
      de: {
        local: undefined,
        shared: 'Shared DE',
      },
    } as const
    const project = await scopedProject({
      ...localeFiles(globalMessages),
      'src/App.vue': vueApp({
        keys,
        blocks,
        scope: '{ useScope: \'isolated\' }',
      }),
    })
    for (const locale of ['en', 'de'] as const) {
      const runtime = await renderVueApp({
        messages: globalMessages,
        locale,
        keys,
        blocks,
        scope: { useScope: 'isolated' },
      })
      for (const key of keys) {
        expectScope('scope-isolated', expected[locale][key], x18nText(project, 'src/App.vue', key, locale), runtime[key])
      }
    }
  })

  it('a locale with no block value falls back to the global message', async () => {
    const blocks = [
      {
        locale: 'de',
        resource: { both: 'Local both DE' },
      },
    ] as const
    const keys = ['both'] as const
    const expected = {
      en: 'Global both EN',
      de: 'Local both DE',
    } as const
    const project = await scopedProject({
      ...localeFiles(globalMessages),
      'src/App.vue': vueApp({ keys, blocks }),
    })
    for (const locale of ['en', 'de'] as const) {
      const runtime = await renderVueApp({
        messages: globalMessages,
        locale,
        keys,
        blocks,
      })
      expectScope('scope-partial-lookup', expected[locale], x18nText(project, 'src/App.vue', 'both', locale), runtime.both)
    }
  })

  it('reports whether a global message reached by a locale fallback is unused', async () => {
    const blocks = [
      {
        locale: 'de',
        resource: { both: 'Local both DE' },
      },
    ] as const
    const project = await scopedProject({
      ...localeFiles(globalMessages),
      'src/App.vue': vueApp({
        keys: ['both'],
        blocks,
      }),
    })
    const runtime = await renderVueApp({
      messages: globalMessages,
      locale: 'en',
      keys: ['both'],
      blocks,
    })
    const x18nGlobalUsed = !project.analyze().unusedMessages.some(message => message.key === 'both' && message.file === undefined)
    expectScope('scope-partial-locale-global-reachable', true, x18nGlobalUsed, runtime.both !== undefined)
  })

  it('reads a global block through __i18nGlobal', async () => {
    const globalBlocks = [
      {
        locale: 'en',
        resource: { gkey: 'Global block EN' },
      },
    ] as const
    const project = await scopedProject({
      ...localeFiles(emptyGlobalMessages()),
      'src/Global.vue': vueApp({
        keys: ['gkey'],
        globalBlocks,
      }),
      'src/Reader.vue': vueApp({
        keys: ['gkey'],
      }),
    })

    const observed: { text?: string | undefined } = {}
    const Reader = defineComponent({
      setup() {
        const { t } = useI18n()
        const text = String(t('gkey', {}, { default: MISSING_VALUE }))
        observed.text = text === MISSING_VALUE
          ? undefined
          : text
        return () => h('span')
      },
    })
    const Global = defineComponent({
      setup() {
        useI18n()
        return () => h('div', h(Reader))
      },
    }) as ReturnType<typeof defineComponent> & { __i18nGlobal?: readonly VueBlock[] }
    Global.__i18nGlobal = globalBlocks

    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: emptyGlobalMessages(),
      missingWarn: false,
      fallbackWarn: false,
    })
    const app = createSSRApp({
      render: () => h(Global),
    })
    app.use(i18n)
    await renderToString(app)

    const x18nGlobalVisible = project.message('gkey', 'en') !== undefined
    expectScope('scope-global-block-visible-globally', true, x18nGlobalVisible, observed.text !== undefined)
  })

  it('reads a parent composer through useScope parent', async () => {
    const project = await scopedProject({
      ...localeFiles(emptyGlobalMessages()),
      'src/Parent.vue': vueApp({
        keys: ['local'],
        blocks: [
          {
            locale: 'en',
            resource: { local: 'Parent local EN' },
          },
        ],
      }),
      'src/Child.vue': vueApp({
        keys: ['local'],
        scope: '{ useScope: \'parent\' }',
      }),
    })

    let childText: string | undefined
    const Child = defineComponent({
      setup() {
        const { t } = useI18n({ useScope: 'parent' })
        const text = String(t('local', {}, { default: MISSING_VALUE }))
        childText = text === MISSING_VALUE
          ? undefined
          : text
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

    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      fallbackLocale: false,
      messages: emptyGlobalMessages(),
      missingWarn: false,
      fallbackWarn: false,
    })
    const app = createSSRApp({
      render: () => h(Parent),
    })
    app.use(i18n)
    await renderToString(app)

    expectScope('scope-parent-reads-ancestor', 'Parent local EN', x18nText(project, 'src/Child.vue', 'local', 'en'), childText)
  })

  it('walks the local block locale fallback chain before the global layer', async () => {
    const blocks = [
      {
        locale: 'de',
        resource: { both: 'Local both DE' },
      },
    ] as const
    const keys = ['both'] as const
    const project = await scopedProject({
      ...localeFiles(globalMessages),
      'src/App.vue': vueApp({ keys, blocks }),
    }, {
      localeFallbacks: { en: 'de' },
    })
    const runtime = await renderVueApp({
      messages: globalMessages,
      locale: 'en',
      keys,
      blocks,
      fallbackLocale: ['de'],
    })
    expectScope('scope-locale-fallback-order', 'Local both DE', x18nText(project, 'src/App.vue', 'both', 'en'), runtime.both)
  })

  it('keeps same-locale blocks separate when vue-i18n deep-copies them in order', async () => {
    const blocks = [
      {
        locale: 'en',
        resource: { a: 'A1', b: 'B1' },
      },
      {
        locale: 'en',
        resource: { a: 'A2', c: 'C2' },
      },
    ] as const
    const keys = ['a', 'b', 'c'] as const
    const project = await scopedProject({
      ...localeFiles(emptyGlobalMessages()),
      'src/App.vue': vueApp({ keys, blocks }),
    })
    const runtime = await renderVueApp({
      messages: emptyGlobalMessages(),
      locale: 'en',
      keys,
      blocks,
    })
    const x18nValues = Object.fromEntries(keys.map(key => [
      key,
      x18nText(project, 'src/App.vue', key, 'en'),
    ]))
    expectScope('scope-same-locale-block-merge', {
      a: 'A2',
      b: 'B1',
      c: 'C2',
    }, x18nValues, runtime)
  })
})
