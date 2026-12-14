import type { CallSpec, ConfigContext, ConfigDraft, KeyContext, MessageLayer, Preset } from '@x18n/core'
import { createLibraryPlugin } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import { sfcBlocks } from '../../finders/sfc-blocks'
import { braces, linked, messageLiteral } from '../../placeholders'

/**
 * The layer of a component's `<i18n>` blocks, read from its script.
 *
 * vue-i18n registers a block with the composer the component uses, and `getScope` puts a component without an explicit
 * scope on `local`: `'__i18n' in component ? 'local' : 'global'` when the call passes no options, `useScope || 'local'`
 * when it does. A block stays with the component under every scope but `parent`, which hands it to the ancestor's
 * composer. `global` and `isolated` never register it at all, so it reads as the component's own messages and nothing
 * else; a call that asks for those scopes resolves in the shared layer instead, which leaves the block unused.
 *
 * `parent` reads as `global`: its messages are readable by every component below that ancestor, and which ones those are
 * is the component tree, which this project does not track. A descendant that reads such a key is therefore not reported
 * missing. Reading the block as the file's own would report it missing there instead, and a false miss is what a layer is
 * for avoiding, so the leak wins.
 */
function blockLayer(scripts: readonly string[]): MessageLayer {
  // `parent` is the one scope that hands the block to another composer; every other scope keeps it with the component.
  return /useScope\s*:\s*(['"`])parent\1/.test(scripts.join('\n'))
    ? 'global'
    : 'file'
}

/** A `createI18n()` call takes its messages from anywhere, so the entry file is where its options are written. */
const entryFiles = [
  'src/main.ts',
  'src/main.js',
  'src/i18n.ts',
  'src/i18n.js',
  'src/app.ts',
  'src/app.js',
  'src/plugins/i18n.ts',
  'src/plugins/i18n.js',
  'main.ts',
  'main.js',
  'i18n.ts',
  'i18n.js',
]

/**
 * Whether the project builds the Options API instance, which is `createI18n` without `legacy: false`. There a component
 * reads its own `<i18n>` block through `$t`, and one without a composer call resolves it through its `$i18n`.
 */
async function legacyInstance(host: ConfigContext['host']): Promise<boolean> {
  for (const path of entryFiles) {
    const text = await host.readFile(path)
    if (text === undefined || !text.includes('createI18n'))
      continue
    return !/legacy\s*:\s*false/.test(text)
  }
  return false
}

type Piece = { segment: string, end: number } | undefined

const blank = /\s/

/** The segment in the bracket that starts at `start` and the index after its `]`, or undefined when vue-i18n would not read it. */
function bracket(raw: string, start: number): Piece {
  let i = start + 1
  while (blank.test(raw[i] ?? ''))
    i++
  let segment: string
  const quote = raw[i]
  if (quote === '"' || quote === '\'') {
    // No escapes: the key ends at the next quote of the same kind.
    const close = raw.indexOf(quote, i + 1)
    if (close < 0)
      return undefined
    segment = raw.slice(i + 1, close)
    i = close + 1
  }
  else {
    const from = i
    while (/\d/.test(raw[i] ?? ''))
      i++
    segment = raw.slice(from, i)
  }
  if (!segment)
    return undefined
  while (blank.test(raw[i] ?? ''))
    i++
  return raw[i] === ']'
    ? { segment, end: i + 1 }
    : undefined
}

/** The plain name that starts at `start` and runs up to a `.` or a `[`. */
function plain(raw: string, start: number): Piece {
  let end = start
  while (end < raw.length && raw[end] !== '.' && raw[end] !== '[')
    end++
  const segment = raw.slice(start, end)
  // vue-i18n stops reading at a blank or a stray bracket inside a plain name.
  return segment && !/[\s\]]/.test(segment)
    ? { segment, end }
    : undefined
}

/**
 * Rewrites the bracket segments of a vue-i18n path (`list[0].title`) to the project's key separator (`list.0.title`).
 * Returns undefined for a path without brackets or one vue-i18n does not read, and for literal keys, where a bracket
 * is part of the key.
 */
function vueI18nKey(raw: string, ctx: KeyContext): string | undefined {
  if (!raw.includes('[') || ctx.keySeparator === false)
    return undefined
  const segments: string[] = []
  let i = 0
  while (i < raw.length) {
    const piece = raw[i] === '['
      ? bracket(raw, i)
      : plain(raw, i)
    if (!piece)
      return undefined
    segments.push(piece.segment)
    i = piece.end
    if (raw[i] === '.') {
      // A dot is followed by a plain name, never by a bracket or the end.
      i++
      if (i === raw.length || raw[i] === '[')
        return undefined
    }
    else if (i < raw.length && raw[i] !== '[') {
      return undefined
    }
  }
  return segments.join(ctx.keySeparator)
}

const vueI18nParams: NonNullable<CallSpec['params']> = {
  arg: [1, 2],
  options: [
    'locale',
    'fallbackLocale',
    'default',
    'missing',
    'plural',
    'escapeParameter',
  ],
}

const vueI18nCalls: CallSpec[] = [
  {
    callee: [
      '$t',
      't',
      'tc',
      '$tc',
      'i18n.t',
      'i18n.global.t',
      '$i18n.t',
      'i18n.tc',
    ],
    params: vueI18nParams,
  },
  {
    // `te` answers whether a key exists, so it renders nothing and takes no message params.
    callee: [
      'te',
      '$te',
      'i18n.te',
      'i18n.global.te',
      '$i18n.te',
    ],
    text: false,
  },
  {
    // `tm` returns the messages under the key, such as a list: they count as used, and none of them is the text.
    callee: [
      'tm',
      '$tm',
      'i18n.tm',
      'i18n.global.tm',
      '$i18n.tm',
    ],
    params: vueI18nParams,
    subtree: true,
    text: false,
  },
  {
    callee: 'useI18n',
    factory: true,
    returns: ['t', 'tc'],
    params: vueI18nParams,
    layer: {
      option: 'useScope',
      file: ['local'],
      default: 'file',
    },
  },
  {
    callee: 'useI18n',
    factory: true,
    returns: ['te'],
    text: false,
    layer: {
      option: 'useScope',
      file: ['local'],
      default: 'file',
    },
  },
  {
    callee: 'useI18n',
    factory: true,
    returns: ['tm'],
    params: vueI18nParams,
    subtree: true,
    text: false,
    layer: {
      option: 'useScope',
      file: ['local'],
      default: 'file',
    },
  },
]

export function vueI18n(): Preset {
  return {
    name: 'vue-i18n',
    plugins: [
      createLibraryPlugin({
        name: 'x18n:vue-i18n',
        calls: vueI18nCalls,
        normalizeKey: vueI18nKey,
        templates: [
          {
            template: '{{ $t(\'{key}\'{args}) }}',
            kinds: ['vue-template-text'],
          },
          {
            template: ':{attr}="$t(\'{key}\'{args})"',
            kinds: ['vue-attribute'],
          },
          {
            template: 't(\'{key}\'{args})',
            kinds: ['js-string', 'js-template'],
            files: ['**/*.vue'],
            imports: ['import { useI18n } from \'vue-i18n\'', 'const { t } = useI18n()'],
          },
        ],
        placeholders: [
          {
            ...braces,
            implicit: ['n', 'count'],
          },
          linked,
        ],
        // A bare `@` starts a linked message, a bare brace a placeholder or a literal, and a bare `|` a plural list, so each of them is syntax.
        messageSyntax: {
          literals: [messageLiteral],
          reserved: '@{}|',
        },
      }),
      {
        name: 'x18n:vue-i18n-legacy',
        async config(draft: ConfigDraft, ctx) {
          if (!await legacyInstance(ctx.host))
            return
          // `$t` in a component of the Options API instance reads the block that component declares.
          draft.usage = {
            ...draft.usage,
            calls: draft.usage.calls.map((call) => {
              if (call.layer !== undefined)
                return call
              const callees = [
                call.callee,
              ].flat()
              if (!callees.some(name => name === '$t' || name === 'this.$t'))
                return call
              return {
                ...call,
                layer: { default: 'file' },
              }
            }),
          }
        },
      },
      // vue-i18n passes `n` and `count` to plural messages.
      sfcBlocks({ layerOf: blockLayer }),
    ],
  }
}

export default vueI18n
