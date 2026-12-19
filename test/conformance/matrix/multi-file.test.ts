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

const globalMessages: Messages = {
  en: {},
}

const sharedResource = {
  shared: 'Shared EN',
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function componentSource(keys: readonly string[], block?: string): string {
  return [
    '<script setup lang="ts">',
    'import { useI18n } from \'vue-i18n\'',
    'const { t } = useI18n()',
    ...keys.map(key => `t('${key}')`),
    '</script>',
    ...block
      ? [block]
      : [],
  ].join('\n')
}

async function matrixProject(): Promise<Project> {
  const block = '<i18n locale="en" src="../shared/en.json"></i18n>'
  const host = createMemoryHost({
    'package.json': JSON.stringify({
      dependencies: { 'vue': '*', 'vue-i18n': '*' },
    }),
    'locales/en.json': json(globalMessages.en),
    'shared/en.json': json(sharedResource),
    'src/A.vue': `${componentSource(['shared'], block)}\n`,
    'src/B.vue': `${componentSource(['shared'], block)}\n`,
    'src/C.vue': `${componentSource(['shared'])}\n`,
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

async function renderComponent(block: VueBlock | undefined): Promise<string | undefined> {
  let observed: string | undefined
  const component = defineComponent({
    setup() {
      const { t } = useI18n()
      const translate = t as Translate
      const text = String(translate('shared', {}, { default: MISSING_VALUE }))
      observed = text === MISSING_VALUE
        ? undefined
        : text
      return () => h('div')
    },
  }) as ReturnType<typeof defineComponent> & {
    __i18n?: readonly VueBlock[]
  }
  if (block)
    component.__i18n = [block]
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

describe('vue-i18n shared src block across components', () => {
  it('attaches the block as a file layer for each referencing component and not for others', async () => {
    const project = await matrixProject()
    const block: VueBlock = {
      locale: 'en',
      resource: sharedResource,
    }

    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-shared-src-first-host',
      detail: 'src/A.vue shared extends the shared src block',
      expected: 'Shared EN',
      x18n: x18nText(project, 'src/A.vue', 'shared', 'en'),
      runtimeValue: await renderComponent(block),
    })
    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-shared-src-second-host',
      detail: 'src/B.vue shared extends the shared src block',
      expected: 'Shared EN',
      x18n: x18nText(project, 'src/B.vue', 'shared', 'en'),
      runtimeValue: await renderComponent(block),
    })
    expectConformance({
      capability: 'scope',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'scope-vue-i18n-shared-src-non-host',
      detail: 'src/C.vue shared has no block and stays global',
      expected: undefined,
      x18n: x18nText(project, 'src/C.vue', 'shared', 'en'),
      runtimeValue: await renderComponent(undefined),
    })
  })
})
