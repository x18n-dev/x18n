import type { ConfigContext, ConfigDraft, Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { icu, icuSyntax } from '../../placeholders'

export function svelteI18n(): Preset {
  return {
    name: 'svelte-i18n',
    plugins: [
      createLibraryPlugin({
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
        extra: (draft: ConfigDraft, ctx: ConfigContext) => {
          const shared = ['$t', 't']
          const declared = draft.usage.calls.flatMap(call => (typeof call.callee === 'string'
            ? [call.callee]
            : call.callee))
          if (shared.every(name => declared.includes(name)))
            return
          const params = ctx.hasDependency('svelte-i18n')
            ? { arg: 1, property: 'values' } as const
            : { arg: 1 }
          draft.usage = {
            ...draft.usage,
            calls: [
              ...draft.usage.calls,
              {
                callee: shared.filter(name => !declared.includes(name)),
                params,
                // `t` is svelte-i18n's store alias as well, read with `get(t)`.
                unwrap: ['get'],
              },
            ],
          }
        },
        messageSyntax: icuSyntax,
      }),
    ],
  }
}

export default svelteI18n
