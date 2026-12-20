import { describe, it } from 'vitest'
import { vueI18nAdapter } from '../adapters/vue-i18n'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('vue-i18n plural cases', () => {
  it('selects singular and plural forms from a pipe plural message', async () => {
    const message = '{count} item | {count} items'
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: {
        en: { items: message },
      },
      files: {
        'locales/en.json': json({ items: message }),
      },
    }
    const project = await fixtureProject(vueI18nAdapter, fixture)
    const runtime = await createRuntime(vueI18nAdapter, fixture)
    const singular = await runtime.render({
      key: 'items',
      locale: 'en',
      params: { count: 1 },
    })
    const plural = await runtime.render({
      key: 'items',
      locale: 'en',
      params: { count: 2 },
    })
    expectConformance({
      capability: 'plural',
      runtime: vueI18nAdapter.id,
      version: vueI18nAdapter.version,
      caseId: 'plural-vue-i18n-pipe-forms',
      detail: 'singular and plural vue-i18n pipe forms',
      expected: ['1 item', '2 items'],
      x18n: project.message('items', 'en')?.value,
      runtimeValue: [singular.text, plural.text],
    })
  })
})
