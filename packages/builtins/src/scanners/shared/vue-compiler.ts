import type { AttributeNode, ElementNode, TemplateChildNode, TextNode } from '@vue/compiler-core'
import type { TextRange } from '@x18n/core'

const ELEMENT = 1
const TEXT = 2
const ATTRIBUTE = 6

interface SfcScriptBlock {
  readonly content: string
  readonly lang: string | undefined
  readonly offset: number
  readonly setup: boolean
}

interface SfcCustomBlock {
  readonly type: string
  readonly attrs: Readonly<Record<string, string | true>>
  readonly content: string
  readonly range: TextRange
}

interface ParsedSfc {
  readonly scripts: readonly SfcScriptBlock[]
  readonly templateChildren: readonly TemplateChildNode[] | undefined
  readonly templateUnsupported: boolean
  readonly customBlocks: readonly SfcCustomBlock[]
}

export type BaseParse = typeof import('@vue/compiler-core').baseParse
let loader: Promise<BaseParse> | undefined
let cached: BaseParse | undefined

// Bounded per-parser cache so `sfc-blocks` and the `vue` scanner share a single parse for `<i18n>` SFCs
// without retaining ASTs indefinitely.
const maxSfcCacheEntries = 2048
const sfcParseCache = new WeakMap<BaseParse, Map<string, ParsedSfc>>()

export function loadVueParser(): Promise<BaseParse> {
  loader ??= import('@vue/compiler-core').then((mod) => {
    cached = mod.baseParse
    return mod.baseParse
  })
  return loader
}

/** Returns the Vue parser synchronously once `loadVueParser()` has resolved, without eagerly importing `@vue/compiler-core`. */
export function loadedVueParser(): BaseParse | undefined {
  return cached
}

function attrsOf(node: ElementNode): Record<string, string | true> {
  const attrs: Record<string, string | true> = {}
  for (const prop of node.props) {
    if (prop.type === ATTRIBUTE) {
      const attr = prop as AttributeNode
      attrs[attr.name] = attr.value
        ? attr.value.content
        : true
    }
  }
  return attrs
}

function textContent(node: ElementNode): { content: string, range: TextRange } | undefined {
  if (node.children.length === 0)
    return undefined
  const first = node.children[0]
  if (!first || first.type !== TEXT)
    return undefined
  const text = first as TextNode
  return {
    content: text.content,
    range: { start: text.loc.start.offset, end: text.loc.end.offset },
  }
}

function readScriptBlock(node: ElementNode, attrs: Readonly<Record<string, string | true>>): SfcScriptBlock | undefined {
  if (typeof attrs.src === 'string')
    return undefined
  const body = textContent(node)
  if (!body)
    return undefined
  return {
    content: body.content,
    lang: typeof attrs.lang === 'string'
      ? attrs.lang
      : undefined,
    offset: body.range.start,
    setup: attrs.setup !== undefined && attrs.setup !== 'false',
  }
}

function readTemplateChildren(node: ElementNode, attrs: Readonly<Record<string, string | true>>): readonly TemplateChildNode[] | undefined {
  if (typeof attrs.src === 'string')
    return undefined
  if (typeof attrs.lang === 'string' && attrs.lang !== 'html')
    return undefined
  return node.children
}

function readCustomBlock(node: ElementNode, attrs: Readonly<Record<string, string | true>>, source: string): SfcCustomBlock {
  const body = textContent(node)
  if (body) {
    return {
      type: node.tag,
      attrs,
      content: body.content,
      range: body.range,
    }
  }
  const closing = `</${node.tag}>`
  const closeStart = source.slice(node.loc.end.offset - closing.length, node.loc.end.offset) === closing
    ? node.loc.end.offset - closing.length
    : node.loc.end.offset
  const openEnd = source.indexOf('>', node.loc.start.offset)
  const start = openEnd >= 0 && openEnd + 1 <= closeStart
    ? openEnd + 1
    : closeStart
  return {
    type: node.tag,
    attrs,
    content: '',
    range: { start, end: closeStart },
  }
}

/**
 * Parses a Vue SFC with `@vue/compiler-core`'s `baseParse` in SFC mode.
 * Avoids `@vue/compiler-sfc`'s transforms, source maps and unbounded `parseCache`.
 *
 * When `consume` is true (used by the Vue scanner after block discovery), a cached entry is returned and removed
 * without caching misses so plain `.vue` files neither evict pending block entries nor retain AST memory.
 */
export function parseSfc(baseParse: BaseParse, source: string, options?: { readonly consume?: boolean }): ParsedSfc {
  let cache = sfcParseCache.get(baseParse)
  const cached = cache?.get(source)
  if (cached !== undefined) {
    if (options?.consume)
      cache!.delete(source)
    return cached
  }
  const ast = baseParse(source, {
    parseMode: 'sfc',
    onError() {},
  })
  const scripts: SfcScriptBlock[] = []
  let templateChildren: readonly TemplateChildNode[] | undefined
  let templateUnsupported = false
  const customBlocks: SfcCustomBlock[] = []
  for (const child of ast.children) {
    if (child.type !== ELEMENT || child.tag === 'style')
      continue
    const attrs = attrsOf(child)
    if (child.tag === 'script') {
      const script = readScriptBlock(child, attrs)
      if (script)
        scripts.push(script)
    }
    else if (child.tag === 'template') {
      const children = readTemplateChildren(child, attrs)
      if (children === undefined)
        templateUnsupported = true
      templateChildren ??= children
    }
    else {
      customBlocks.push(readCustomBlock(child, attrs, source))
    }
  }
  const parsed: ParsedSfc = {
    scripts,
    templateChildren,
    templateUnsupported,
    customBlocks,
  }
  if (!options?.consume) {
    if (!cache) {
      cache = new Map()
      sfcParseCache.set(baseParse, cache)
    }
    else if (cache.size >= maxSfcCacheEntries) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined)
        cache.delete(oldest)
    }
    cache.set(source, parsed)
  }
  return parsed
}
