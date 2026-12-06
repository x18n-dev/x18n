import type { ConfigContext, ConfigDraft, Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { icu } from '../../placeholders'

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
              't',
              // `format` is the same formatter as `$_` upstream, so its params sit in the same place.
              '$format',
              'format',
            ],
            // `$_('key', { values: { name } })`: the message params live in `options.values`.
            params: {
              arg: 1,
              property: 'values',
            },
          },
          {
            // `$json(id, locale)` takes a locale, not an options object.
            callee: [
              '$json',
              'json',
            ],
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
        // `$t` is both svelte-i18n's alias of `$_` and sveltekit-i18n's own store. svelte-i18n reads params from
        // `options.values`, sveltekit-i18n takes them as a plain object, and the detected dependencies say which it is.
        extra: (draft: ConfigDraft, ctx: ConfigContext) => {
          if (draft.usage.calls.some(call => (typeof call.callee === 'string'
            ? [call.callee]
            : call.callee).includes('$t'))) {
            return
          }
          const values = ctx.hasDependency('svelte-i18n')
          draft.usage = {
            ...draft.usage,
            calls: [
              ...draft.usage.calls,
              {
                callee: '$t',
                params: values
                  ? { arg: 1, property: 'values' }
                  : { arg: 1 },
              },
            ],
          }
        },
      }),
    ],
  }
}

export default svelteI18n
