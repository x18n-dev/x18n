import type { CallSpec, ConfigContext, ConfigDraft, MessageResolver, Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { icu, icuSyntax } from '../../placeholders'
import { findStoreAliases } from './wrappers'

function calleeNames(spec: CallSpec): readonly string[] {
  return typeof spec.callee === 'string'
    ? [spec.callee]
    : spec.callee
}

/** svelte-i18n tries a locale and each shorter spelling of it (`en-US`, then `en`), for the active and fallback locales. */
const resolveSvelteI18nMessage: MessageResolver = (query, ctx) => {
  const seen = new Set<string>()
  const locales: string[] = []
  for (const locale of ctx.localeChain(query.locale)) {
    const parts = locale.split('-')
    for (let index = parts.length - 1; index >= 0; index--) {
      const sub = parts.slice(0, index + 1).join('-')
      if (seen.has(sub))
        continue
      seen.add(sub)
      locales.push(sub)
    }
  }
  return locales.map(locale => ({
    layer: 'global' as const,
    locale,
  }))
}

export function svelteI18n(): Preset {
  return {
    name: 'svelte-i18n',
    plugins: [
      {
        ...createLibraryPlugin({
          name: 'x18n:svelte-i18n',
          calls: [
            {
              callee: [
                '$_',
                '_',
                // `format` is the same formatter as `$_` upstream, so its params sit in the same place.
                '$format',
                'format',
              ],
              // `$_('key', { values: { name } })`: the message params live in `options.values`.
              params: {
                arg: 1,
                property: 'values',
              },
              // `_` and `format` are stores there too: `get(_)('key')`, `const translate = get(_)`, `$i18n` for a renamed one.
              unwrap: ['get'],
            },
            {
            // `$json(id, locale)` takes a locale, not an options object, and returns the raw value under the key.
              callee: [
                '$json',
                'json',
              ],
              text: false,
              unwrap: ['get'],
            },
          ],
          templates: [
            {
              template: '{$_(\'{key}\'{args})}',
              kinds: ['svelte-text'],
              imports: ['import { _ } from \'svelte-i18n\''],
            },
            {
              template: '{attr}={$_(\'{key}\'{args})}',
              kinds: ['svelte-attribute'],
              imports: ['import { _ } from \'svelte-i18n\''],
            },
          ],
          placeholders: [icu],
          // `$t` and `t` are svelte-i18n's aliases of `$_` and sveltekit-i18n's own store and instance method, where the
          // params are a plain object. The detected dependencies say which library a project has.
          extra: async (draft: ConfigDraft, ctx: ConfigContext) => {
            const shared = ['$t', 't']
            const declared = new Set(draft.usage.calls.flatMap(calleeNames))
            if (!shared.every(name => declared.has(name))) {
              const params = ctx.hasDependency('svelte-i18n')
                ? { arg: 1, property: 'values' } as const
                : { arg: 1 }
              draft.usage = {
                ...draft.usage,
                calls: [
                  ...draft.usage.calls,
                  {
                    callee: shared.filter(name => !declared.has(name)),
                    params,
                    // `t` is svelte-i18n's store alias as well, read with `get(t)`.
                    unwrap: ['get'],
                  },
                ],
              }
            }
            const specs = new Map<string, CallSpec>()
            for (const call of draft.usage.calls) {
              for (const name of calleeNames(call)) {
                if (!specs.has(name))
                  specs.set(name, call)
              }
            }
            // A local wrapper re-exports a store under another name, and the project imports that name.
            const added: CallSpec[] = []
            for (const alias of await findStoreAliases(ctx.host)) {
              const spec = specs.get(alias.callee)
              if (!spec || specs.has(alias.exported))
                continue
              const call: CallSpec = { ...spec, callee: alias.exported }
              specs.set(alias.exported, call)
              added.push(call)
            }
            if (added.length) {
              draft.usage = {
                ...draft.usage,
                calls: [
                  ...draft.usage.calls,
                  ...added,
                ],
              }
            }
          },
          messageSyntax: icuSyntax,
        }),
        resolveMessage: resolveSvelteI18nMessage,
      },
    ],
  }
}

export default svelteI18n
