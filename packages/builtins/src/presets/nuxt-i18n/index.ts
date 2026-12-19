// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import type { Preset } from '@x18n/core'
import type { VueI18nOptions } from '../vue-i18n'
import { vueI18nPlugins } from '../vue-i18n/shared'
import { readNuxtConfig } from './shared'

function hasGlobalSFCScope(config: string | undefined): boolean {
  if (config === undefined)
    return false
  const text = config
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  return /(['"]?)globalSFCScope\1\s*:\s*true\b/.test(text)
}

export function nuxtI18n(options: VueI18nOptions = {}): Preset {
  const scopes = new Map<string, boolean>()
  return {
    name: 'nuxt-i18n',
    plugins: [
      ...vueI18nPlugins(options, context => scopes.get(context.host.root)),
      {
        name: 'x18n:nuxt-i18n',
        async config(draft, ctx) {
          const nuxtConfig = await readNuxtConfig(ctx.host)
          scopes.set(ctx.host.root, hasGlobalSFCScope(nuxtConfig))
          const langDir = nuxtConfig
            ? /langDir:\s*['"]([^'"]+)['"]/.exec(nuxtConfig)?.[1]?.replace(/^\.\/|\/$/g, '')
            : undefined
          const dirs = langDir
            ? [`i18n/${langDir}`, langDir]
            : ['i18n/locales', 'locales', 'lang']
          draft.resources = [
            ...draft.resources,
            ...dirs.map(dir => ({ pattern: `${dir}/{locale}.{ext}` })),
          ]
        },
      },
    ],
  }
}

export default nuxtI18n
