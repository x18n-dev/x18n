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

const messages: Messages = {
  en: {
    both: 'Global both EN',
    globalOnly: 'Global only EN',
  },
  de: {
    both: 'Global both DE',
    globalOnly: 'Global only DE',
  },
}
const block: VueBlock = {
  locale: 'de',
  resource: { both: 'Local both DE' },
}

function source(): string {
  return [
    '<script setup lang="ts">',
    'import { useI18n } from \'vue-i18n\'',
    'const { t } = useI18n()',
    't(\'both\')',
    't(\'globalOnly\')',
    '</script>',
    '<i18n locale="de">{"both":"Local both DE"}</i18n>',
    '',
  ].join('\n')
}

function textOf(project: Project, key: string, locale: string): string | undefined {
  const usage = project.usages().find(match => match.usage.path === 'src/App.vue' && match.usage.key === key)?.usage
  if (!usage)
    throw new Error(`No usage of "${key}"`)
  const value = usage.layer === 'file'
    ? project.lookup(key, locale, usage.file)?.value
    : project.message(key, locale)?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

async function render(key: 'both' | 'globalOnly'): Promise<string | undefined> {
  let observed: string | undefined
  const component = defineComponent({
    setup() {
      const { t } = useI18n()
      const translate = t as Translate
      const text = String(translate(key, {}, { default: MISSING_VALUE }))
      observed = text === MISSING_VALUE
        ? undefined
        : text
      return () => h('div')
    },
  }) as ReturnType<typeof defineComponent> & { __i18n?: readonly VueBlock[] }
  component.__i18n = [block]
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: ['de'],
    messages,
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

describe('vue-i18n partial block and locale fallback cases', () => {
  it('walks local locale fallback before global and falls back to global for a missing local key', async () => {
    const host = createMemoryHost({
      'package.json': JSON.stringify({
        dependencies: { 'vue': '*', 'vue-i18n': '*' },
      }),
      'locales/en.json': `${JSON.stringify(messages.en, null, 2)}\n`,
      'locales/de.json': `${JSON.stringify(messages.de, null, 2)}\n`,
      'src/App.vue': source(),
    })
    const setup = await resolveConfig({
      host,
      config: {
        sourceLocale: 'en',
        locales: ['en', 'de'],
        localeFallbacks: { en: 'de' },
        resources: [
          { pattern: 'locales/{locale}.json' },
        ],
        presets: ['vue-i18n'],
      },
      builtins: await createBuiltins(),
    })
    const project = createProject({ host, setup })
    await project.ready

    const expected = {
      both: 'Local both DE',
      globalOnly: 'Global only EN',
    } as const
    for (const key of ['both', 'globalOnly'] as const) {
      expectConformance({
        capability: 'scope',
        runtime: vueI18nAdapter.id,
        version: vueI18nAdapter.version,
        caseId: `scope-vue-i18n-partial-locale-fallback-${key}`,
        detail: `en lookup with de block and de fallback for ${key}`,
        expected: expected[key],
        x18n: textOf(project, key, 'en'),
        runtimeValue: await render(key),
      })
    }
  })
})
