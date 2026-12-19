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
    messages: globalMessages,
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
  const globalLayer: Readonly<Record<ProbeKey, string | undefined>> = {
    globalOnly: 'Global only EN',
    localOnly: undefined,
    globalBlockOnly: hasGlobalBlock ? 'Global block only EN' : undefined,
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
