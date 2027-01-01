import type { CallSpec, ConfigDraft, KeyContext, Plugin, ResolvedConfig, UsageBindingProjectContext } from '@x18n/core'
// Detection and syntax adapted from i18n-ally (MIT), src/frameworks/*
import type { SfcBlocksOptions } from '../../finders/sfc-blocks'
import type { VueI18nOptions } from './index'
import type { VueImportConfig } from './project-config'
import { createLibraryPlugin } from '@x18n/core'
import { sfcBlocks } from '../../finders/sfc-blocks'
import { braces, linked, messageLiteral } from '../../placeholders'
import { vueI18nTypegen } from '../shared/typegen'
import { buildVueComponentGraph, canReuseVueComponentGraph, globalBlockActive, hasLocalBlock, resolveOwnerScopeWithDependencies, resolveParentScopeWithDependencies } from './graph'
import { vueI18nLegacyOptions } from './legacy-options'
import { emptyVueImportConfig, loadVueProjectConfig } from './project-config'

const globalAttribute = /^(?:true)?$/i

interface VueI18nProjectState {
  readonly legacy: boolean
  readonly rootPaths: ReadonlySet<string>
  readonly importConfig: VueImportConfig
  readonly globalComponents: ReadonlyMap<string, string>
  readonly globalRegistryComplete: boolean
}

const emptyGlobalComponents: ReadonlyMap<string, string> = new Map()

interface VueComponentGraphCache {
  graph?: ReturnType<typeof buildVueComponentGraph> | undefined
  token?: string | undefined
  config?: {
    readonly allBlocksGlobal: boolean
    readonly importConfig: VueImportConfig
    readonly globalComponents: ReadonlyMap<string, string>
    readonly globalRegistryComplete: boolean
  } | undefined
}

function componentGraphCache(ctx: UsageBindingProjectContext): VueComponentGraphCache {
  return ctx.cache.get<VueComponentGraphCache>('vue-i18n:component-graph', () => ({}))
}

function hasAddedEdge(previous: NonNullable<VueComponentGraphCache['graph']>, next: NonNullable<VueComponentGraphCache['graph']>): boolean {
  for (const [child, parents] of next.parents) {
    for (const parent of parents) {
      if (!previous.parents.get(child)?.has(parent))
        return true
    }
  }
  return false
}

function potentialStatusChanged(previous: NonNullable<VueComponentGraphCache['graph']>, next: NonNullable<VueComponentGraphCache['graph']>): boolean {
  for (const path of next.components.keys()) {
    if (previous.components.has(path) && previous.potentialTargets.has(path) !== next.potentialTargets.has(path))
      return true
  }
  return false
}

function refreshComponentGraphCache(options: VueI18nOptions, scopeOf: ((root: string) => boolean | undefined) | undefined, projectOf: (config: ResolvedConfig) => VueI18nProjectState, ctx: UsageBindingProjectContext): VueComponentGraphCache {
  const cache = componentGraphCache(ctx)
  const allBlocksGlobal = (options.globalSFCScope ?? scopeOf?.(ctx.host.root)) === true
  const paths = ctx.sourcePaths()
  const project = projectOf(ctx.config)
  if (!cache.graph || !canReuseVueComponentGraph(cache.graph, paths, ctx.text, allBlocksGlobal, project.importConfig, project.globalComponents, project.globalRegistryComplete)) {
    const previous = cache.graph
    const graph = buildVueComponentGraph({
      paths,
      text: ctx.text,
      allBlocksGlobal,
      importConfig: project.importConfig,
      globalComponents: project.globalComponents,
      globalRegistryComplete: project.globalRegistryComplete,
      previous,
    })
    const config = {
      allBlocksGlobal,
      importConfig: project.importConfig,
      globalComponents: project.globalComponents,
      globalRegistryComplete: project.globalRegistryComplete,
    }
    if (graph === undefined) {
      cache.token = undefined
    }
    else {
      const changed = previous !== undefined && (
        cache.config === undefined
        || cache.config.allBlocksGlobal !== config.allBlocksGlobal
        || cache.config.importConfig !== config.importConfig
        || cache.config.globalComponents !== config.globalComponents
        || cache.config.globalRegistryComplete !== config.globalRegistryComplete
        || hasAddedEdge(previous, graph)
        || potentialStatusChanged(previous, graph)
      )
      if (cache.token === undefined)
        cache.token = '0'
      else if (changed)
        cache.token = String(Number(cache.token) + 1)
    }
    cache.graph = graph
    cache.config = config
  }
  return cache
}

/**
 * The layer of one `<i18n>` block.
 *
 * A normal block is component-local; `<i18n global>` and every block under `globalSFCScope` target the shared layer.
 * A global block is a resource only when the component's static composer setup activates it; an inactive block is skipped.
 */
function blockLayer(
  options: VueI18nOptions,
  projectOf: (config: ResolvedConfig) => VueI18nProjectState,
  scopeOf?: (root: string) => boolean | undefined,
): NonNullable<SfcBlocksOptions['layerOf']> {
  const activeCache = new WeakMap<readonly string[], Map<string, boolean>>()
  return (scripts, block, context) => {
    const allGlobal = (options.globalSFCScope ?? scopeOf?.(context.host.root)) === true
    const attr = block.attrs.global
    const isGlobal = attr !== undefined && (attr === true || globalAttribute.test(attr))
    const project = projectOf(context.config)
    if (isGlobal || allGlobal) {
      if (project.legacy)
        return 'global'
      const componentHasLocal = hasLocalBlock(block.componentBlocks?.map(item => ({
        tag: item.tag,
        attrs: item.attrs,
      })) ?? [], allGlobal)
      let cache = activeCache.get(scripts)
      if (!cache) {
        cache = new Map()
        activeCache.set(scripts, cache)
      }
      const key = `${componentHasLocal ? 'local' : 'global'}:${block.scriptLangs?.join('\u0000') ?? ''}`
      let active = cache.get(key)
      if (active === undefined) {
        active = globalBlockActive(scripts.map((content, index) => ({ content, lang: block.scriptLangs?.[index] })), {
          hasLocalBlock: componentHasLocal,
          legacy: false,
        })
        cache.set(key, active)
      }
      return active
        ? 'global'
        : false
    }
    if (project.legacy && block.path !== undefined && project.rootPaths.has(block.path))
      return 'global'
    return 'file'
  }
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
    // Options API component instance APIs; legacy mode maps these to the component block.
    callee: [
      '$t',
      '$tc',
      '$i18n.t',
      '$i18n.tc',
    ],
    params: vueI18nParams,
  },
  {
    callee: [
      't',
      'tc',
      'i18n.t',
      'i18n.global.t',
      'i18n.tc',
    ],
    params: vueI18nParams,
  },
  {
    // `te` answers whether a key exists, so it renders nothing and takes no message params.
    callee: [
      '$te',
      '$i18n.te',
    ],
    text: false,
  },
  {
    callee: [
      'te',
      'i18n.te',
      'i18n.global.te',
    ],
    text: false,
  },
  {
    // `tm` returns the messages under the key, such as a list: they count as used, and none of them is the text.
    callee: [
      '$tm',
      '$i18n.tm',
    ],
    params: vueI18nParams,
    subtree: true,
    text: false,
  },
  {
    callee: [
      'tm',
      'i18n.tm',
      'i18n.global.tm',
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

const legacyFileCallees = new Set([
  '$t',
  '$tc',
  '$te',
  '$tm',
  '$i18n.t',
  '$i18n.tc',
  '$i18n.te',
  '$i18n.tm',
  'this.$t',
  'this.$tc',
  'this.$te',
  'this.$tm',
  'this.$i18n.t',
  'this.$i18n.tc',
  'this.$i18n.te',
  'this.$i18n.tm',
])

const projectStateKey = Symbol('x18n:vue-i18n-project-state')

function stateOf(config: ResolvedConfig): VueI18nProjectState | undefined {
  // SAFETY: the preset attaches the state as an enumerable symbol on its config draft; core copies it onto the frozen config.
  return Object.getOwnPropertyDescriptor(config, projectStateKey)?.value as VueI18nProjectState | undefined
}

export function vueI18nPlugins(
  options: VueI18nOptions = {},
  scopeOf?: (root: string) => boolean | undefined,
  defaultLangOf?: (root: string) => string | undefined,
): Plugin[] {
  const projectOf = (config: ResolvedConfig): VueI18nProjectState => stateOf(config) ?? {
    legacy: false,
    rootPaths: new Set(),
    importConfig: emptyVueImportConfig,
    globalComponents: emptyGlobalComponents,
    globalRegistryComplete: true,
  }
  return [
    createLibraryPlugin({
      name: 'x18n:vue-i18n',
      typegen: vueI18nTypegen,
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
      localeFinders: [
        vueI18nLegacyOptions(projectOf),
      ],
      async config(draft: ConfigDraft, ctx) {
        const info = await loadVueProjectConfig(ctx.host)
        const state: VueI18nProjectState = {
          legacy: info.legacy,
          rootPaths: info.rootPaths,
          importConfig: info.importConfig,
          globalComponents: info.globalComponents,
          globalRegistryComplete: info.globalRegistryComplete,
        }
        Object.defineProperty(draft, projectStateKey, {
          value: state,
          enumerable: true,
          configurable: true,
        })
        if (!info.legacy)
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
            if (!callees.every(name => legacyFileCallees.has(name)))
              return call
            return {
              ...call,
              layer: { default: 'file' },
            }
          }),
        }
      },
    },
    // A static component graph resolves parent scope where imports and template usage make the tree complete.
    {
      name: 'x18n:vue-i18n-component-scope',
      usageRevision(ctx) {
        return refreshComponentGraphCache(options, scopeOf, projectOf, ctx).token
      },
      bindUsage(candidate, ctx) {
        const owner = candidate.templateOwner === true
        if (!owner && candidate.layerOption !== 'parent')
          return undefined
        const cache = componentGraphCache(ctx)
        const graph = cache.graph ?? refreshComponentGraphCache(options, scopeOf, projectOf, ctx).graph
        const resolution = graph
          ? owner
            ? resolveOwnerScopeWithDependencies(graph, ctx.path)
            : resolveParentScopeWithDependencies(graph, ctx.path)
          : undefined
        const target = resolution?.target
        const dependencies = resolution?.dependencies.length
          ? { dependencies: resolution.dependencies }
          : {}
        return target === undefined
          ? { layer: 'global', ...dependencies }
          : {
              layer: 'file',
              file: target,
              ...dependencies,
            }
      },
    },
    // A local composer walks the whole locale fallback chain in the file layer before the global composer.
    {
      name: 'x18n:vue-i18n-resolution',
      resolveMessage(query, ctx) {
        const locales = ctx.localeChain(query.locale)
        if (query.layer === 'file' && query.file !== undefined) {
          return [
            ...locales.map(locale => ({
              layer: 'file' as const,
              locale,
              file: query.file,
            })),
            ...locales.map(locale => ({
              layer: 'global' as const,
              locale,
            })),
          ]
        }
        return locales.map(locale => ({
          layer: 'global' as const,
          locale,
        }))
      },
    },
    // vue-i18n passes `n` and `count` to plural messages.
    sfcBlocks({
      layerOf: blockLayer(options, projectOf, scopeOf),
      defaultLang: context => defaultLangOf?.(context.host.root),
    }),
  ]
}
