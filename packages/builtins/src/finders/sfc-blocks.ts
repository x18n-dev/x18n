import type { Format, MessageLayer, MessageTree, NodeRange, Plugin, ResourceBlock, ResourceCandidate, TextRange } from '@x18n/core'
import { isMessageObject, pathId } from '@x18n/core'
import { json } from '../formats/json'
import { json5 } from '../formats/json5'
import { yaml } from '../formats/yaml'
import { loadVueParser, parseSfc } from '../scanners/shared/vue-compiler'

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
  json: 'json',
  json5: 'json5',
  yaml: 'yaml',
  yml: 'yaml',
}

/** A format for blocks that hold every locale (`{ "en": {...}, "de": {...} }`): each resource sees its locale's subtree. */
function localeRoot(base: Format): Format {
  return {
    id: `sfc-${base.id}`,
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
  const base = bases.find(f => f.id === (formatOfLang[block.lang ?? 'json'] ?? 'json'))!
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
      format: `sfc-${base.id}`,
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
        format: `sfc-${base.id}`,
        block,
      },
    ]
  }
}

/**
 * Vue `<i18n>` blocks: one resource per block and locale (`locale="en"`, or every top-level locale key).
 * A block with `src` is a resource in the referenced file, so edits go there.
 */
export interface SfcBlocksOptions {
  /**
   * The layer a component's blocks belong to, from the preset's reading of its composer scope. Undefined, and a scope
   * that cannot be read statically, mean `global`.
   */
  readonly layerOf?: ((scripts: readonly string[]) => MessageLayer) | undefined
}

export function sfcBlocks(options: SfcBlocksOptions = {}): Plugin {
  const bases = [
    json(),
    json5(),
    yaml(),
  ].flatMap(plugin => plugin.formats ?? [])
  const blockFormats = bases.map(localeRoot)
  return {
    name: 'x18n:finder-sfc-blocks',
    formats: blockFormats,
    localeFinders: [
      {
        id: 'sfc-blocks',
        async find(ctx) {
          const files = await ctx.host.glob(['**/*.vue'], { ignore: ctx.config.usage.exclude, gitignore: true })
          const matched: { readonly path: string, readonly text: string }[] = []
          await forEachLimit(files, 64, async (path) => {
            const text = await ctx.host.readFile(path)
            if (text?.includes('<i18n'))
              matched.push({ path, text })
          })
          if (matched.length === 0)
            return []
          matched.sort(compareByPath)
          const baseParse = await loadVueParser()
          const components = parseComponents(baseParse, matched, options.layerOf)
          const references = countReferences(components)
          const srcTexts = new Map<string, string | undefined>()
          const readSrc = async (path: string): Promise<string | undefined> => {
            if (!srcTexts.has(path))
              srcTexts.set(path, await ctx.host.readFile(path))
            return srcTexts.get(path)
          }
          const out = await blockCandidates(bases, components, references, readSrc, ctx.config.sourceLocale)
          return out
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
}

interface ParsedComponent {
  readonly path: string
  readonly layer: MessageLayer
  readonly blocks: readonly ParsedBlock[]
}

/** The `<i18n>` blocks of every component, and the layer its composer scope gives them. */
function parseComponents(
  baseParse: Awaited<ReturnType<typeof loadVueParser>>,
  matched: readonly { readonly path: string, readonly text: string }[],
  layerOf: SfcBlocksOptions['layerOf'],
): ParsedComponent[] {
  return matched.map(({ path, text }) => {
    const { customBlocks, scripts } = parseSfc(baseParse, text)
    const layer = layerOf?.(scripts.map(script => script.content)) ?? 'global'
    const blocks: ParsedBlock[] = []
    for (const [index, { type, attrs, content, range }] of customBlocks.entries()) {
      if (type !== 'i18n')
        continue
      blocks.push({
        index,
        range,
        lang: typeof attrs.lang === 'string'
          ? attrs.lang
          : undefined,
        locale: typeof attrs.locale === 'string'
          ? attrs.locale
          : undefined,
        content,
        src: typeof attrs.src === 'string'
          ? attrs.src
          : undefined,
      })
    }
    return { path, layer, blocks }
  })
}

/** The components that reference each `src` file: one host may own it, several hosts share it. */
function countReferences(components: readonly ParsedComponent[]): Map<string, Set<string>> {
  const references = new Map<string, Set<string>>()
  for (const { path, blocks } of components) {
    for (const block of blocks) {
      const src = block.src === undefined
        ? undefined
        : srcFile(path, block.src, block.lang)
      if (!src)
        continue
      const hosts = references.get(src.path) ?? new Set<string>()
      hosts.add(path)
      references.set(src.path, hosts)
    }
  }
  return references
}

/** One resource per block and locale, with the layer that `references` and the host's composer scope give it. */
/** The resources of a block that lives in the component itself. */
function inlineCandidates(
  bases: readonly Format[],
  host: string,
  layer: MessageLayer,
  block: ParsedBlock,
  sourceLocale: string,
): ResourceCandidate[] {
  return blockResources(bases, {
    path: host,
    content: block.content,
    locale: block.locale,
    block: {
      index: block.index,
      range: block.range,
      lang: block.lang ?? 'json',
    },
    layer,
    file: layer === 'file'
      ? host
      : undefined,
    src: false,
  }, sourceLocale)
}

/** The resources of a block that reads a `src` file, and nothing when that file does not read or is already emitted. */
async function srcCandidates(
  bases: readonly Format[],
  references: ReadonlyMap<string, Set<string>>,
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
  const id = `${src.path}\u0000${block.locale ?? ''}`
  if (emitted.has(id))
    return []
  const srcText = await readSrc(src.path)
  if (srcText === undefined)
    return []
  emitted.add(id)
  // One component on the file layer owns the file. Several components share it, so it is global.
  const owned = references.get(src.path)?.size === 1 && layer === 'file'
  // Locales of a `src` file share it, so each is a block that spans the whole file.
  return blockResources(bases, {
    path: src.path,
    content: srcText,
    locale: block.locale,
    block: {
      index: block.index,
      range: { start: 0, end: srcText.length },
      lang: src.lang,
    },
    layer: owned ? 'file' : 'global',
    file: owned ? host : undefined,
    src: true,
  }, sourceLocale)
}

/** One resource per block and locale, with the layer that `references` and the host's composer scope give it. */
async function blockCandidates(
  bases: readonly Format[],
  components: readonly ParsedComponent[],
  references: ReadonlyMap<string, Set<string>>,
  readSrc: (path: string) => Promise<string | undefined>,
  sourceLocale: string,
): Promise<ResourceCandidate[]> {
  const out: ResourceCandidate[] = []
  const emitted = new Set<string>()
  for (const { path, layer, blocks } of components) {
    for (const block of blocks) {
      out.push(...block.src === undefined
        ? inlineCandidates(bases, path, layer, block, sourceLocale)
        : await srcCandidates(bases, references, readSrc, emitted, path, layer, block, sourceLocale))
    }
  }
  return out
}

/** fluent-vue `<fluent locale="en">` blocks in Vue SFCs, read with the `ftl` format. */
export function sfcFluentBlocks(): Plugin {
  return {
    name: 'x18n:finder-sfc-fluent-blocks',
    localeFinders: [
      {
        id: 'sfc-fluent-blocks',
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
          for (const { path, text } of matched) {
            parseSfc(baseParse, text).customBlocks.forEach((block, index) => {
              if (block.type === 'fluent' && typeof block.attrs.locale === 'string') {
                out.push({
                  path,
                  locale: block.attrs.locale,
                  namespace: undefined,
                  format: 'ftl',
                  block: { index, range: block.range, lang: 'ftl' },
                })
              }
            })
          }
          return out
        },
      },
    ],
  }
}
