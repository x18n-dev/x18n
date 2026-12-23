// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import type { Preset } from '@x18n/core'
import type { VueI18nOptions } from '../vue-i18n'
import { vueI18nPlugins } from '../vue-i18n/shared'
import { readNuxtConfig } from './shared'

function configText(config: string | undefined): string {
  return config === undefined
    ? ''
    : config
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function hasGlobalSFCScope(config: string | undefined): boolean {
  return /(['"]?)globalSFCScope\1\s*:\s*true\b/.test(configText(config))
}

function defaultSFCLang(config: string | undefined): string | undefined {
  return /defaultSFCLang\s*:\s*['"]([^'"]+)['"]/.exec(configText(config))?.[1]
}

export function nuxtI18n(options: VueI18nOptions = {}): Preset {
  const scopes = new Map<string, boolean>()
  const defaultLangs = new Map<string, string | undefined>()
  return {
    name: 'nuxt-i18n',
    plugins: [
      ...vueI18nPlugins(options, root => scopes.get(root), root => defaultLangs.get(root)),
      {
        name: 'x18n:nuxt-i18n',
        async config(draft, ctx) {
          const nuxtConfig = await readNuxtConfig(ctx.host)
          scopes.set(ctx.host.root, hasGlobalSFCScope(nuxtConfig))
          defaultLangs.set(ctx.host.root, defaultSFCLang(nuxtConfig))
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
