import type { FinderContext, Format, MessageLayer, MessageTree, NodeRange, Plugin, ResourceBlock, ResourceCandidate, TextRange } from '@x18n/core'
import { isMessageObject, pathId, resourceHosts } from '@x18n/core'
import { ftl } from '../formats/ftl'
import { json } from '../formats/json'
import { json5 } from '../formats/json5'
import { yaml } from '../formats/yaml'
import { loadParser } from '../scanners/shared/js'
import { loadVueParser, parseSfc } from '../scanners/shared/vue-compiler'
import { bareId, builtinId } from '../shared/ids'

function compareByPath(a: { readonly path: string }, b: { readonly path: string }): number {
  if (a.path < b.path)
    return -1
  if (a.path > b.path)
    return 1
  return 0
}

async function forEachLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length)
      await fn(items[next++]!)
  }
  await Promise.all(Array.from({
    length: Math.min(limit, items.length),
  }, worker))
}

const formatOfLang: Readonly<Record<string, string>> = {
  json: 'x18n:json',
  json5: 'x18n:json5',
  yaml: 'x18n:yaml',
  yml: 'x18n:yaml',
}

/** A format for blocks that hold every locale (`{ "en": {...}, "de": {...} }`): each resource sees its locale's subtree. */
function localeRoot(base: Format): Format {
  return {
    id: builtinId(`sfc-${bareId(base.id)}`),
    extensions: [],
    parse(text, ctx) {
      const parsed = base.parse(text, ctx)
      const subtree = parsed.tree[ctx.locale]
      const tree: MessageTree = subtree !== undefined && isMessageObject(subtree)
        ? subtree
        : {}
      const ranges = new Map<string, NodeRange>()
      const prefix = `${pathId([ctx.locale])}\u0000`
      for (const [id, range] of parsed.ranges ?? []) {
        if (id.startsWith(prefix))
          ranges.set(id.slice(prefix.length), range)
      }
      return { tree, ranges }
    },
    edit: base.edit
      ? (text, ops, ctx) => base.edit!(text, ops.map(op => ({
          ...op,
          path: [ctx.locale, ...op.path],
        })), ctx)
      : undefined,
  }
}

/** Resolves `src` against the SFC's folder (builtins have no `node:path`); undefined above the project root. */
function resolveSrc(from: string, src: string): string | undefined {
  const parts = src.startsWith('/')
    ? []
    : from.split('/').slice(0, -1)
  for (const part of src.split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined)
        return undefined
    }
    else if (part && part !== '.') {
      parts.push(part)
    }
  }
  return parts.join('/')
}

/** The file and lang of a `src` block, if one of the block formats can read it; a `.js` or `.ts` file is not parsed as JSON. */
function srcFile(from: string, src: string, lang: string | undefined): { readonly path: string, readonly lang: string } | undefined {
  const path = resolveSrc(from, src)
  if (path === undefined)
    return undefined
  const fileLang = lang ?? path.slice(path.lastIndexOf('.') + 1)
  return Object.hasOwn(formatOfLang, fileLang)
    ? { path, lang: fileLang }
    : undefined
}

interface I18nBlock {
  /** The `.vue` file, or the file named by `src`. */
  readonly path: string
  readonly content: string
  /** The `locale` attribute. */
  readonly locale: string | undefined
  readonly block: ResourceBlock
  /** `global` for messages the whole project reads, `file` for messages only `file` reads. */
  readonly layer: MessageLayer
  /** The `.vue` file that owns a `file` layer block. */
  readonly file: string | undefined
  readonly src: boolean
}

/** One resource per locale of a block: its `locale` attribute, or every top-level key. */
function blockResources(bases: readonly Format[], i18n: I18nBlock, sourceLocale: string): ResourceCandidate[] {
  const { path, locale, block } = i18n
  const base = bases.find(f => f.id === (formatOfLang[block.lang ?? 'json'] ?? 'x18n:json'))!
  // A `locale` block from `src` is the whole file, a plain resource.
  if (locale) {
    return [
      {
        path,
        locale,
        namespace: undefined,
        layer: i18n.layer,
        file: i18n.file,
        format: base.id,
        block: i18n.src ? undefined : block,
      },
    ]
  }
  try {
    const locales = Object.keys(base.parse(i18n.content, {
      path,
      locale: '',
      namespace: undefined,
      indent: undefined,
    }).tree)
    return locales.map((locale, i) => ({
      path,
      locale,
      namespace: undefined,
      layer: i18n.layer,
      file: i18n.file,
      format: builtinId(`sfc-${bareId(base.id)}`),
      block: { ...block, index: block.index * 1000 + i },
    }))
  }
  catch {
    return [
      {
        path,
        locale: sourceLocale,
        namespace: undefined,
        layer: i18n.layer,
        file: i18n.file,
        format: builtinId(`sfc-${bareId(base.id)}`),
        block,
      },
    ]
  }
}

/** One custom block passed to a preset's block layer judgement. */
interface SfcBlock {
  /** Block tag, such as `i18n` or `fluent`. */
  readonly tag: string
  /** Block attributes as parsed from the SFC. */
  readonly attrs: Readonly<Record<string, string | true>>
  readonly index: number
  readonly locale: string | undefined
  readonly lang: string | undefined
  readonly src: string | undefined
  /** The `.vue` file that holds the block. */
  readonly path?: string | undefined
  /** Every block of the same component, so a preset can read block activation from the whole block set. */
  readonly componentBlocks?: readonly SfcBlock[] | undefined
  /** Script block languages in declaration order, matching the `scripts` argument of `layerOf`. */
  readonly scriptLangs?: readonly (string | undefined)[] | undefined
}

function insertBlockHook(
  tag: string,
  close: string,
  defaultFormat: Format,
  formatOf: (lang: string) => Format,
  defaultLang?: (context: FinderContext) => string | undefined,
) {
  return (input: Parameters<NonNullable<import('@x18n/core').LocaleFinder['insertBlock']>>[0], context: FinderContext) => {
    if (!input.path.endsWith('.vue'))
      return undefined
    const owned = input.resources.filter(resource => resourceHosts(resource).includes(input.path) && resource.block !== undefined)
    const lang = owned.find(resource => resource.block?.lang !== undefined)?.block?.lang ?? defaultLang?.(context) ?? bareId(defaultFormat.id)
    const format = formatOf(lang)
    const text = input.text ?? ''
    const lastClose = text.lastIndexOf(close)
    const at = lastClose < 0
      ? text.length
      : lastClose + close.length
    return {
      format,
      insert: (list: readonly { readonly locale: string, readonly content: string }[]) => [
        {
          range: { start: at, end: at },
          text: `${at === text.length && text.length > 0 && !text.endsWith('\n')
            ? '\n'
            : ''}${list.map(({ locale, content }) => `\n<${tag} locale="${locale}"${format.id === 'x18n:json' || tag === 'fluent'
            ? ''
            : ` lang="${bareId(format.id)}"`}>\n${content.trim()}\n</${tag}>\n`).join('')}`,
        },
      ],
    }
  }
}

/** Options of the Vue SFC block finder. */
export interface SfcBlocksOptions {
  /**
   * The layer one block belongs to, from the preset's reading of its composer scope and block attributes. `false` skips
   * the block because its runtime activation is statically false. Undefined, and a scope that cannot be read
   * statically, mean `global`.
   */
  readonly layerOf?: ((scripts: readonly string[], block: SfcBlock, context: FinderContext) => MessageLayer | false) | undefined
  /** Default language of an inline block without a `lang` attribute. Default `json`. */
  readonly defaultLang?: ((context: FinderContext) => string | undefined) | undefined
}

/**
 * Vue `<i18n>` blocks: one resource per block and locale (`locale="en"`, or every top-level locale key).
 * A block with `src` is a resource in the referenced file, so edits go there.
 *
 * A block's range and layer move only when its own component changes, so a change re-reads the files it names and the
 * parsed rest of the project stays in memory.
 */
export function sfcBlocks(options: SfcBlocksOptions = {}): Plugin {
  const bases = [
    json(),
    json5(),
    yaml(),
  ].flatMap(plugin => plugin.formats ?? [])
  const blockFormats = bases.map(localeRoot)
  const blockFormat = (id: string): Format => bases.find(format => format.id === id)!
  const insertBlock = insertBlockHook('i18n', '</i18n>', blockFormat('x18n:json'), lang => blockFormat(formatOfLang[lang] ?? 'x18n:json'), context => options.defaultLang?.(context) ?? 'json')
  return {
    name: 'x18n:finder-sfc-blocks',
    formats: blockFormats,
    localeFinders: [
      {
        id: 'x18n:sfc-blocks',
        holdsBlock: text => text.includes('<i18n'),
        insertBlock,
        async find(ctx) {
          const [baseParse] = await Promise.all([
            loadVueParser(),
            loadParser(),
          ])
          // Kept by the project, which owns the discovery: a change answers for the files it names.
          const known = ctx.cache.get('sfc-blocks:components', () => new Map<string, ParsedComponent>())
          const srcTexts = ctx.cache.get('sfc-blocks:sources', () => new Map<string, string | undefined>())
          const inlineCache = ctx.cache.get('sfc-blocks:inline', () => new Map<string, { readonly component: ParsedComponent, readonly candidates: readonly (readonly ResourceCandidate[])[] }>())
          const layerOf = options.layerOf === undefined
            ? undefined
            : (scripts: readonly string[], block: SfcBlock): MessageLayer | false => options.layerOf!(scripts, block, ctx)
          await refreshComponents(baseParse, ctx, known, srcTexts, inlineCache, layerOf)
          const components = [
            ...known.values(),
          ].sort(compareByPath)
          if (components.length === 0)
            return []
          const references = collectReferences(components)
          const readSrc = async (path: string): Promise<string | undefined> => {
            if (!srcTexts.has(path))
              srcTexts.set(path, await ctx.host.readFile(path))
            return srcTexts.get(path)
          }
          return blockCandidates(bases, components, references, readSrc, ctx.config.sourceLocale, options.defaultLang?.(ctx) ?? 'json', inlineCache)
        },
      },
    ],
  }
}

/** One `<i18n>` block of a component, as found before the layer of its `src` file is known. */
interface ParsedBlock {
  readonly index: number
  readonly range: TextRange
  readonly lang: string | undefined
  readonly locale: string | undefined
  readonly content: string
  readonly src: string | undefined
  readonly layer: MessageLayer
}

interface ParsedComponent {
  readonly path: string
  readonly blocks: readonly ParsedBlock[]
}

/** The `<i18n>` blocks of one component, and the layer its composer scope gives them. */
function parseComponent(
  baseParse: Awaited<ReturnType<typeof loadVueParser>>,
  { path, text }: { readonly path: string, readonly text: string },
  layerOf: ((scripts: readonly string[], block: SfcBlock) => MessageLayer | false) | undefined,
): ParsedComponent {
  const { customBlocks, scripts } = parseSfc(baseParse, text)
  const contents = scripts.map(script => script.content)
  const scriptLangs = scripts.map(script => script.lang)
  const raw = customBlocks.flatMap(({ type, attrs, content, range }, index) => {
    if (type !== 'i18n')
      return []
    return [
      {
        content,
        range,
        block: {
          tag: type,
          attrs,
          index,
          locale: typeof attrs.locale === 'string'
            ? attrs.locale
            : undefined,
          lang: typeof attrs.lang === 'string'
            ? attrs.lang
            : undefined,
          src: typeof attrs.src === 'string'
            ? attrs.src
            : undefined,
          path,
        } satisfies SfcBlock,
      },
    ]
  })
  const componentBlocks = raw.map(item => item.block)
  const blocks: ParsedBlock[] = []
  for (const { content, range, block } of raw) {
    const { index, lang, locale, src } = block
    const layer = layerOf?.(contents, { ...block, componentBlocks, scriptLangs }) ?? 'global'
    if (layer === false)
      continue
    blocks.push({
      index,
      range,
      lang,
      locale,
      content,
      src,
      layer,
    })
  }
  return { path, blocks }
}

/**
 * Reads the components the change names, and every component when there is no `changed`. A component that lost its
 * block, or went away, leaves the cache, so a discovery that follows a change sees exactly what the project holds.
 */
async function refreshComponents(
  baseParse: Awaited<ReturnType<typeof loadVueParser>>,
  ctx: FinderContext,
  known: Map<string, ParsedComponent>,
  srcTexts: Map<string, string | undefined>,
  inlineCache: Map<string, { readonly component: ParsedComponent, readonly candidates: readonly (readonly ResourceCandidate[])[] }>,
  layerOf: ((scripts: readonly string[], block: SfcBlock) => MessageLayer | false) | undefined,
): Promise<void> {
  const paths = ctx.changed === undefined
    ? await ctx.host.glob(['**/*.vue'], { ignore: ctx.config.usage.exclude, gitignore: true })
    : ctx.changed
  if (ctx.changed === undefined) {
    known.clear()
    srcTexts.clear()
    inlineCache.clear()
  }
  else {
    // A `src` file is read again on its own change: its block spans the whole file.
    for (const path of paths)
      srcTexts.delete(path)
  }
  const components = paths.filter(path => path.endsWith('.vue'))
  await forEachLimit(components, 64, async (path) => {
    const text = await ctx.host.readFile(path)
    if (text === undefined || !text.includes('<i18n')) {
      known.delete(path)
      inlineCache.delete(path)
      return
    }
    const component = parseComponent(baseParse, { path, text }, layerOf)
    if (component.blocks.length === 0) {
      known.delete(path)
      inlineCache.delete(path)
    }
    else {
      known.set(path, component)
    }
  })
}

/** One block that references a `src` file, with the host and layer it gives the referenced content. */
interface SrcReference {
  readonly host: string
  readonly layer: MessageLayer
  readonly locale: string | undefined
}

/** The blocks that reference each `src` file: one host may own it, several hosts share it. */
function collectReferences(components: readonly ParsedComponent[]): Map<string, SrcReference[]> {
  const references = new Map<string, SrcReference[]>()
  for (const { path, blocks } of components) {
    for (const block of blocks) {
      const src = block.src === undefined
        ? undefined
        : srcFile(path, block.src, block.lang)
      if (!src)
        continue
      const list = references.get(src.path) ?? []
      list.push({ host: path, layer: block.layer, locale: block.locale })
      references.set(src.path, list)
    }
  }
  return references
}

/** The resources of a block that lives in the component itself. */
function inlineCandidates(
  bases: readonly Format[],
  host: string,
  layer: MessageLayer,
  block: ParsedBlock,
  sourceLocale: string,
  defaultLang: string,
): ResourceCandidate[] {
  return blockResources(bases, {
    path: host,
    content: block.content,
    locale: block.locale,
    block: {
      index: block.index,
      range: block.range,
      lang: block.lang ?? defaultLang,
    },
    layer,
    file: layer === 'file'
      ? host
      : undefined,
    src: false,
  }, sourceLocale)
}

/** The resources of a block that reads a `src` file, and nothing when that file does not read or was already emitted. */
async function srcCandidates(
  bases: readonly Format[],
  references: ReadonlyMap<string, readonly SrcReference[]>,
  readSrc: (path: string) => Promise<string | undefined>,
  emitted: Set<string>,
  host: string,
  layer: MessageLayer,
  block: ParsedBlock,
  sourceLocale: string,
): Promise<ResourceCandidate[]> {
  const src = block.src === undefined
    ? undefined
    : srcFile(host, block.src, block.lang)
  if (!src)
    return []
  const srcText = await readSrc(src.path)
  if (srcText === undefined)
    return []
  // Locales of a `src` file share it, so each is a block that spans the whole file.
  const candidates = blockResources(bases, {
    path: src.path,
    content: srcText,
    locale: block.locale,
    block: {
      index: block.index,
      range: { start: 0, end: srcText.length },
      lang: src.lang,
    },
    layer: 'file',
    file: host,
    src: true,
  }, sourceLocale)
  return candidates.flatMap((candidate): ResourceCandidate[] => {
    const id = `${src.path}\u0000${candidate.locale}`
    if (emitted.has(id))
      return []
    emitted.add(id)
    const covering = (references.get(src.path) ?? []).filter(ref => ref.locale === undefined || ref.locale === candidate.locale)
    const list = covering.length > 0
      ? covering
      : [
          { host, layer, locale: block.locale },
        ]
    if (list.some(ref => ref.layer === 'global')) {
      return [
        {
          ...candidate,
          layer: 'global' as const,
          file: undefined,
          hosts: undefined,
        },
      ]
    }
    const hosts = [
      ...new Set(list.map(ref => ref.host)),
    ].sort()
    return [
      {
        ...candidate,
        layer: 'file' as const,
        file: hosts.length === 1
          ? hosts[0]
          : undefined,
        hosts: hosts.length > 1
          ? hosts
          : undefined,
      },
    ]
  })
}

/** One resource per block and locale, with the layer that `references` and the host's composer scope give it. */
async function blockCandidates(
  bases: readonly Format[],
  components: readonly ParsedComponent[],
  references: ReadonlyMap<string, readonly SrcReference[]>,
  readSrc: (path: string) => Promise<string | undefined>,
  sourceLocale: string,
  defaultLang: string,
  inlineCache: Map<string, { readonly component: ParsedComponent, readonly candidates: readonly (readonly ResourceCandidate[])[] }>,
): Promise<ResourceCandidate[]> {
  const out: ResourceCandidate[] = []
  const emitted = new Set<string>()
  for (const component of components) {
    const { path, blocks } = component
    const cached = inlineCache.get(path)
    let inline = cached?.component === component
      ? cached.candidates
      : undefined
    if (!inline) {
      inline = blocks.map(block => block.src === undefined
        ? inlineCandidates(bases, path, block.layer, block, sourceLocale, defaultLang)
        : [])
      inlineCache.set(path, { component, candidates: inline })
    }
    for (const [index, block] of blocks.entries()) {
      out.push(...(block.src === undefined
        ? inline[index]!
        : await srcCandidates(bases, references, readSrc, emitted, path, block.layer, block, sourceLocale)))
    }
  }
  return out
}

/** Options of the fluent-vue block finder. */
export interface SfcFluentBlocksOptions {
  /**
   * The layer a component's `<fluent>` blocks belong to. Default `file`: the block is the component's own bundle, which no
   * other component reads. `false` skips the block because its runtime activation is statically false.
   */
  readonly layerOf?: ((scripts: readonly string[], block: SfcBlock, context: FinderContext) => MessageLayer | false) | undefined
}

/** fluent-vue `<fluent locale="en">` blocks in Vue SFCs, read with the `ftl` format. */
export function sfcFluentBlocks(options: SfcFluentBlocksOptions = {}): Plugin {
  const ftlFormat = ftl().formats!.find(format => format.id === 'x18n:ftl')!
  const insertBlock = insertBlockHook('fluent', '</fluent>', ftlFormat, () => ftlFormat)
  return {
    name: 'x18n:finder-sfc-fluent-blocks',
    localeFinders: [
      {
        id: 'x18n:sfc-fluent-blocks',
        holdsBlock: text => text.includes('<fluent'),
        insertBlock,
        async find(ctx) {
          const files = await ctx.host.glob(['**/*.vue'], { ignore: ctx.config.usage.exclude, gitignore: true })
          const matched: { readonly path: string, readonly text: string }[] = []
          await forEachLimit(files, 64, async (path) => {
            const text = await ctx.host.readFile(path)
            if (text?.includes('<fluent'))
              matched.push({ path, text })
          })
          if (matched.length === 0)
            return []
          matched.sort(compareByPath)
          const baseParse = await loadVueParser()
          const out: ResourceCandidate[] = []
          interface FluentSrcReference {
            readonly path: string
            readonly locale: string
            readonly hosts: Set<string>
            global: boolean
          }
          const srcReferences = new Map<string, FluentSrcReference>()
          for (const { path, text } of matched) {
            const sfc = parseSfc(baseParse, text)
            const scripts = sfc.scripts.map(script => script.content)
            const lastLocaleBlock = new Map<string, number>()
            sfc.customBlocks.forEach((block, index) => {
              if (block.type === 'fluent' && typeof block.attrs.locale === 'string')
                lastLocaleBlock.set(block.attrs.locale, index)
            })
            sfc.customBlocks.forEach((block, index) => {
              if (block.type !== 'fluent' || typeof block.attrs.locale !== 'string')
                return
              const locale = block.attrs.locale
              if (lastLocaleBlock.get(locale) !== index)
                return
              const layer = options.layerOf?.(scripts, {
                tag: block.type,
                attrs: block.attrs,
                index,
                locale,
                lang: typeof block.attrs.lang === 'string'
                  ? block.attrs.lang
                  : undefined,
                src: typeof block.attrs.src === 'string'
                  ? block.attrs.src
                  : undefined,
              }, ctx) ?? 'file'
              if (layer === false)
                return
              const src = typeof block.attrs.src === 'string'
                ? resolveSrc(path, block.attrs.src)
                : undefined
              if (src !== undefined) {
                const key = `${src}\u0000${locale}`
                const reference = srcReferences.get(key) ?? {
                  path: src,
                  locale,
                  hosts: new Set<string>(),
                  global: false,
                }
                reference.hosts.add(path)
                if (layer === 'global')
                  reference.global = true
                srcReferences.set(key, reference)
                return
              }
              out.push({
                path,
                locale,
                namespace: undefined,
                layer,
                file: layer === 'file'
                  ? path
                  : undefined,
                format: 'x18n:ftl',
                block: { index, range: block.range, lang: 'ftl' },
              })
            })
          }
          for (const reference of srcReferences.values()) {
            if (await ctx.host.readFile(reference.path) === undefined)
              continue
            const hosts = [...reference.hosts].sort()
            out.push({
              path: reference.path,
              locale: reference.locale,
              namespace: undefined,
              layer: reference.global ? 'global' : 'file',
              file: !reference.global && hosts.length === 1
                ? hosts[0]
                : undefined,
              hosts: !reference.global && hosts.length > 1
                ? hosts
                : undefined,
              format: 'x18n:ftl',
              block: undefined,
            })
          }
          return out
        },
      },
    ],
  }
}
