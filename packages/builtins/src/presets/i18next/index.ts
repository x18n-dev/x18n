import type { Plugin, Preset } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { i18nextCliPlugin } from './cli-config'
import { i18nextPlugin } from './plugin'

const resolveI18next: Plugin = {
  name: 'x18n:i18next-resolution',
  resolveMessage(query, ctx) {
    const locales = ctx.localeChain(query.locale)
    if (!ctx.namespaced) {
      return locales.map(locale => ({
        layer: 'global' as const,
        locale,
      }))
    }
    // Canonical keys always join namespace and rest with `:`.
    const at = query.key.indexOf(':')
    const namespace = at > 0
      ? query.key.slice(0, at)
      : ctx.namespace.default
    const rest = at > 0
      ? query.key.slice(at + 1)
      : query.key
    const namespaces = [
      ...new Set([
        namespace,
        ...ctx.namespace.fallback,
      ].filter((name): name is string => name !== undefined)),
    ]
    const keys = namespaces.length > 0
      ? namespaces.map(name => `${name}:${rest}`)
      : [query.key]
    // Requested namespaces and fallbackNS are outer, the language fallback hierarchy inner.
    return keys.flatMap(key => locales.map(locale => ({
      layer: 'global' as const,
      locale,
      key,
    })))
  },
}

export function i18next(): Preset {
  return {
    name: 'i18next',
    plugins: [i18nextPlugin, i18nextCliPlugin, resolveI18next],
  }
}

export default i18next
