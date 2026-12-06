import type { ConfigContext, ConfigDraft, Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { icu } from '../../placeholders'

/** True when the manifest lists the package: the two libraries spell `$t` params differently and share the name. */
async function installed(ctx: ConfigContext, name: string): Promise<boolean> {
  const text = await ctx.host.readFile('package.json')
  if (text === undefined)
    return false
  try {
    const manifest = JSON.parse(text) as Record<string, Record<string, unknown> | undefined>
    return ['dependencies', 'devDependencies', 'peerDependencies'].some(field => manifest[field]?.[name] !== undefined)
  }
  catch {
    return false
  }
}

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
        // `options.values`, sveltekit-i18n takes them as a plain object, and only the manifest says which library it is.
        extra: async (draft: ConfigDraft, ctx: ConfigContext) => {
          if (draft.usage.calls.some(call => call.callee === '$t'))
            return
          const values = await installed(ctx, 'svelte-i18n')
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
