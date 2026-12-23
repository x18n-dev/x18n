import type { HardString, Plugin, Scanner, ScanResult, TextRange, UsageCandidate } from '@x18n/core'
import { createScanScope, isTextAttribute, loadParser, scanSource } from '../shared/js'

type SvelteCompiler = typeof import('svelte/compiler')
let compiler: Promise<SvelteCompiler> | undefined

interface SvelteNode {
  readonly type: string
  readonly start: number
  readonly end: number
}

function isSvelteNode(value: unknown): value is SvelteNode {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string' && 'start' in value && typeof value.start === 'number' && 'end' in value && typeof value.end === 'number'
}

// `<style>` blocks outside comments, found the way `preprocess` from `svelte/compiler` finds them for style preprocessors.
const styleBlocks = /<!--[\s\S]*?-->|(<style(?:\s+[^=>'"/\s]+=(?:"[^"]*"|'[^']*'|[^"'>\s]+)|\s+[^=>'"/\s]+)*\s*>)([\s\S]*?)<\/style>/g

/**
 * Blanks the content of every `<style>` block, keeping offsets and line breaks. Used when a component
 * does not parse as is: the parser rejects SCSS, Less and other style languages, which a preprocessor
 * may apply without a `lang`, and styles hold no usages.
 */
function blankStyles(text: string): string {
  return text.replace(styleBlocks, (block, open?: string, content = '') => open === undefined
    ? block
    : `${open}${content.replace(/[^\r\n]/g, ' ')}</style>`)
}

const expressionTypes = new Set([
  'ExpressionTag',
  'HtmlTag',
  'ConstTag',
  'RenderTag',
  'IfBlock',
  'EachBlock',
  'AwaitBlock',
  'KeyBlock',
])

function textHardString(node: SvelteNode, data: string, raw: string, attribute: SvelteNode & { name?: unknown } | undefined, textAttributes: readonly string[] | undefined, out: HardString[]): void {
  const text = data.trim()
  if (!text || !/\p{L}/u.test(text))
    return
  if (attribute) {
    if (typeof attribute.name === 'string' && isTextAttribute(attribute.name, textAttributes)) {
      // The whole attribute, which templates such as `{attr}={$_('{key}')}` replace.
      out.push({
        text,
        range: { start: attribute.start, end: attribute.end },
        kind: 'svelte-attribute',
        attribute: attribute.name,
      })
    }
    return
  }
  // `data` decodes entities, so its offsets do not match the source. `raw` is the source text.
  const start = node.start + (raw.length - raw.trimStart().length)
  out.push({
    text,
    range: { start, end: node.start + raw.trimEnd().length },
    kind: 'svelte-text',
  })
}

/** Svelte components: `<script>` and template expressions through the `js` scanner. Node only at first. */
export function svelte(): Plugin {
  const scanner: Scanner = {
    id: 'x18n:svelte',
    extensions: ['svelte'],
    runtime: 'node',
    async scan(file, ctx) {
      compiler ??= import('svelte/compiler')
      const [{ parse }, parseJs] = await Promise.all([
        compiler,
        loadParser(),
      ])
      const usages: UsageCandidate[] = []
      const keySlots: TextRange[] = []
      const hardStrings: HardString[] = []
      const add = (result: ScanResult): void => {
        usages.push(...result.usages)
        keySlots.push(...result.keySlots ?? [])
        hardStrings.push(...result.hardStrings ?? [])
      }
      let ast: unknown
      try {
        ast = parse(file.text, { modern: true })
      }
      catch (error) {
        // Retry with blank styles, which is enough when only a style block failed to parse.
        try {
          ast = parse(blankStyles(file.text), { modern: true })
        }
        catch {
          throw error
        }
      }
      // Scripts first, so template expressions see what they import and declare (`const tr = get(_)`).
      const scope = createScanScope()
      const scan = (text: string, offset: number, expression: boolean): void => {
        try {
          add(scanSource(parseJs, text, {
            calls: ctx.calls,
            offset,
            filename: 'component.ts',
            expression,
            hardStrings: !expression,
            scope,
          }))
        }
        catch {}
      }
      const visit = (node: unknown, parentType: string, attribute: SvelteNode | undefined): void => {
        if (Array.isArray(node)) {
          node.forEach(child => visit(child, parentType, attribute))
          return
        }
        if (typeof node !== 'object' || node === null)
          return
        if (!isSvelteNode(node)) {
          // `Fragment` and `Root` have no positions; walk through them.
          for (const child of Object.values(node))
            visit(child, parentType, attribute)
          return
        }
        if (node.type === 'Script')
          return
        if (expressionTypes.has(node.type) && 'expression' in node && isSvelteNode(node.expression))
          scan(file.text.slice(node.expression.start, node.expression.end), node.expression.start, true)
        if (node.type === 'Text' && 'data' in node && typeof node.data === 'string' && 'raw' in node && typeof node.raw === 'string') {
          textHardString(node, node.data, node.raw, parentType === 'Attribute'
            ? attribute
            : undefined, ctx.config.extract.attributes, hardStrings)
        }
        const owner = node.type === 'Attribute'
          ? node
          : attribute
        for (const [key, child] of Object.entries(node)) {
          if (key !== 'expression' && typeof child === 'object')
            visit(child, node.type, owner)
        }
      }
      const scripts: SvelteNode[] = []
      if (typeof ast === 'object' && ast !== null) {
        for (const key of ['module', 'instance']) {
          const script: unknown = Reflect.get(ast, key)
          if (isSvelteNode(script) && 'content' in script && isSvelteNode(script.content))
            scripts.push(script.content)
        }
      }
      // Module script first: it is the outer scope, so instance bindings overwrite its own and win in the template.
      for (const content of scripts)
        scan(file.text.slice(content.start, content.end), content.start, false)
      visit(ast, '', undefined)
      return { usages, keySlots, hardStrings }
    },
  }
  return {
    name: 'x18n:scanner-svelte',
    runtime: 'node',
    scanners: [scanner],
  }
}

export default svelte
