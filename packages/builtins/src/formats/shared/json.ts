import type { Format, MessageNode, MessageTree, NodeRange } from '@x18n/core'
import type { Node, ParseError } from 'jsonc-parser'
import type { LiteralObject, LiteralSyntax } from './literal'
import { diffText, errors, pathId } from '@x18n/core'
import { parseTree, printParseErrorCode } from 'jsonc-parser'
import { indentUnit } from './index'
import { editLiteral } from './literal'

interface MutableTree { [segment: string]: MessageNode }

interface Member {
  readonly key: string
  /** Where the member starts: its key for a property, the value for an array item. */
  readonly start: number
  readonly keyRange: { start: number, end: number }
  readonly valueNode: Node
}

/** The members of an object, or the items of an array keyed by index. */
function membersOf(node: Node): Member[] {
  if (node.type === 'array') {
    return (node.children ?? []).map((valueNode, index) => ({
      key: String(index),
      start: valueNode.offset,
      keyRange: { start: valueNode.offset, end: valueNode.offset + valueNode.length },
      valueNode,
    }))
  }
  return (node.children ?? []).flatMap((property) => {
    const [keyNode, valueNode] = property.children ?? []
    if (!keyNode || !valueNode || typeof keyNode.value !== 'string')
      return []
    return [
      {
        key: keyNode.value,
        start: property.offset,
        keyRange: { start: keyNode.offset + 1, end: keyNode.offset + keyNode.length - 1 },
        valueNode,
      },
    ]
  })
}

function readNode(node: Node, path: string[], ranges: Map<string, NodeRange>): MessageNode {
  if (node.type === 'array') {
    return membersOf(node).map(({ key, keyRange, valueNode }) => readMember(valueNode, [...path, key], keyRange, ranges)).filter(item => item !== undefined)
  }
  const out: MutableTree = Object.create(null)
  for (const { key, keyRange, valueNode } of membersOf(node)) {
    const child = readMember(valueNode, [...path, key], keyRange, ranges)
    if (child !== undefined)
      out[key] = child
  }
  return out
}

/** One property or item: its ranges are recorded, and its value read. Anything but a message, object or array is dropped. */
function readMember(valueNode: Node, path: string[], keyRange: { start: number, end: number }, ranges: Map<string, NodeRange>): MessageNode | undefined {
  ranges.set(pathId(path), {
    key: keyRange,
    value: { start: valueNode.offset, end: valueNode.offset + valueNode.length },
  })
  if (valueNode.type === 'object' || valueNode.type === 'array')
    return readNode(valueNode, path, ranges)
  if (valueNode.type === 'string' || valueNode.type === 'number' || valueNode.type === 'boolean' || valueNode.type === 'null')
    return valueNode.value as string | number | boolean | null // jsonc-parser types `value` loosely; `type` fixes it
  return undefined
}

function objectOf(node: Node): LiteralObject {
  return {
    kind: 'object',
    range: { start: node.offset, end: node.offset + node.length },
    array: node.type === 'array',
    items: membersOf(node).map(({ key, start, valueNode }) => {
      const range = { start: valueNode.offset, end: valueNode.offset + valueNode.length }
      return {
        key,
        range: { start, end: range.end },
        value: valueNode.type === 'object' || valueNode.type === 'array'
          ? objectOf(valueNode)
          : {
              kind: 'scalar' as const,
              range,
              quote: undefined,
              empty: valueNode.value === '',
            },
      }
    }),
  }
}

/** The root object, or undefined for an empty file. */
function parseRoot(text: string, path: string, allowComments: boolean): Node | undefined {
  // jsonc-parser reports ValueExpected for blank text, and it rejects a leading BOM.
  // Blank the BOM rather than drop it, so offsets still point into `text` and edits keep it.
  const source = text.charCodeAt(0) === 0xFEFF
    ? ` ${text.slice(1)}`
    : text
  if (source.trim() === '')
    return undefined
  const problems: ParseError[] = []
  const root = parseTree(source, problems, { allowTrailingComma: true, disallowComments: !allowComments })
  if (problems.length > 0) {
    const first = problems[0]!
    throw errors.X18N2002({ path, reason: `${printParseErrorCode(first.error)} at offset ${first.offset}` })
  }
  if (root?.type === 'object')
    return root
  throw errors.X18N2003({ path })
}

const PARSE_FAIL = Symbol('parse-fail')

/**
 * Single-pass JSON/JSONC parser that builds `MessageTree` and `ranges` directly without allocating
 * an intermediate AST or per-member wrapper objects. Returns undefined on any syntax error or
 * non-object root so callers can fall back to `jsonc-parser` for exact error codes and messages.
 */
class JsonParser {
  pos: number
  readonly len: number
  readonly ranges = new Map<string, NodeRange>()

  constructor(readonly text: string, readonly allowComments: boolean) {
    this.len = text.length
    this.pos = text.charCodeAt(0) === 0xFEFF
      ? 1
      : 0
  }

  skipTrivia(): boolean {
    const text = this.text
    const len = this.len
    let p = this.pos
    while (p < len) {
      const c = text.charCodeAt(p)
      if (c === 32 || c === 10 || c === 13 || c === 9) {
        p++
        continue
      }
      if (this.allowComments && c === 47 /* / */) {
        const next = text.charCodeAt(p + 1)
        if (next === 47 /* // */) {
          p += 2
          while (p < len) {
            const ch = text.charCodeAt(p)
            if (ch === 10 || ch === 13)
              break
            p++
          }
          continue
        }
        if (next === 42 /* /* */) {
          const close = text.indexOf('*/', p + 2)
          if (close === -1)
            return false
          p = close + 2
          continue
        }
      }
      break
    }
    this.pos = p
    return true
  }

  readString(): string | typeof PARSE_FAIL {
    const text = this.text
    const len = this.len
    const start = this.pos
    let i = start + 1
    while (i < len) {
      const c = text.charCodeAt(i)
      if (c === 34 /* " */) {
        this.pos = i + 1
        return text.slice(start + 1, i)
      }
      if (c === 92 /* \ */)
        return this.readStringEscaped(start, i)
      if (c < 32)
        return PARSE_FAIL
      i++
    }
    return PARSE_FAIL
  }

  readStringEscaped(start: number, index: number): string | typeof PARSE_FAIL {
    const text = this.text
    const len = this.len
    let i = index + 2
    while (i < len) {
      const c = text.charCodeAt(i)
      if (c === 34 /* " */) {
        this.pos = i + 1
        try {
          return JSON.parse(text.slice(start, i + 1)) as string
        }
        catch {
          return PARSE_FAIL
        }
      }
      if (c === 92 /* \ */) {
        i += 2
        continue
      }
      if (c < 32)
        return PARSE_FAIL
      i++
    }
    return PARSE_FAIL
  }

  skipDigits(p: number): number {
    const text = this.text
    const len = this.len
    while (p < len) {
      const c = text.charCodeAt(p)
      if (c < 48 || c > 57)
        break
      p++
    }
    return p
  }

  readNumber(): number | typeof PARSE_FAIL {
    const text = this.text
    const len = this.len
    const start = this.pos
    let p = text.charCodeAt(start) === 45
      ? start + 1
      : start
    if (p >= len)
      return PARSE_FAIL
    const first = text.charCodeAt(p)
    if (first === 48) {
      p++
      if (p < len && text.charCodeAt(p) >= 48 && text.charCodeAt(p) <= 57)
        return PARSE_FAIL
    }
    else if (first >= 49 && first <= 57) {
      p = this.skipDigits(p + 1)
    }
    else {
      return PARSE_FAIL
    }
    if (p < len && text.charCodeAt(p) === 46) {
      const next = this.skipDigits(p + 1)
      if (next === p + 1)
        return PARSE_FAIL
      p = next
    }
    if (p < len && (text.charCodeAt(p) === 101 || text.charCodeAt(p) === 69)) {
      p++
      if (p < len && (text.charCodeAt(p) === 43 || text.charCodeAt(p) === 45))
        p++
      const next = this.skipDigits(p)
      if (next === p)
        return PARSE_FAIL
      p = next
    }
    this.pos = p
    return Number(text.slice(start, p))
  }

  readSeparator(closeCode: number): 'next' | 'done' | typeof PARSE_FAIL {
    if (!this.skipTrivia() || this.pos >= this.len)
      return PARSE_FAIL
    const sep = this.text.charCodeAt(this.pos)
    if (sep === closeCode) {
      this.pos++
      return 'done'
    }
    if (sep !== 44)
      return PARSE_FAIL
    this.pos++
    if (!this.skipTrivia())
      return PARSE_FAIL
    if (this.pos < this.len && this.text.charCodeAt(this.pos) === closeCode) {
      this.pos++
      return 'done'
    }
    return 'next'
  }

  readObject(prefix: string | undefined): MessageTree | typeof PARSE_FAIL {
    const text = this.text
    const len = this.len
    this.pos++
    if (!this.skipTrivia())
      return PARSE_FAIL
    const out: MutableTree = Object.create(null)
    if (this.pos < len && text.charCodeAt(this.pos) === 125) {
      this.pos++
      return out
    }
    while (this.pos < len) {
      if (text.charCodeAt(this.pos) !== 34)
        return PARSE_FAIL
      const keyStart = this.pos
      const key = this.readString()
      if (key === PARSE_FAIL)
        return PARSE_FAIL
      const keyEnd = this.pos
      if (!this.skipTrivia() || this.pos >= len || text.charCodeAt(this.pos) !== 58)
        return PARSE_FAIL
      this.pos++
      if (!this.skipTrivia())
        return PARSE_FAIL
      const id = prefix === undefined
        ? key
        : `${prefix}\u0000${key}`
      const valueRange = { start: this.pos, end: this.pos }
      this.ranges.set(id, {
        key: { start: keyStart + 1, end: keyEnd - 1 },
        value: valueRange,
      })
      const val = this.readValue(id)
      if (val === PARSE_FAIL)
        return PARSE_FAIL
      valueRange.end = this.pos
      out[key] = val
      const sep = this.readSeparator(125)
      if (sep === 'done')
        return out
      if (sep === PARSE_FAIL)
        return PARSE_FAIL
    }
    return PARSE_FAIL
  }

  readArray(prefix: string | undefined): MessageNode[] | typeof PARSE_FAIL {
    const text = this.text
    const len = this.len
    this.pos++
    if (!this.skipTrivia())
      return PARSE_FAIL
    const out: MessageNode[] = []
    if (this.pos < len && text.charCodeAt(this.pos) === 93) {
      this.pos++
      return out
    }
    let index = 0
    while (this.pos < len) {
      const key = String(index)
      const id = prefix === undefined
        ? key
        : `${prefix}\u0000${key}`
      const valueRange = { start: this.pos, end: this.pos }
      this.ranges.set(id, { key: valueRange, value: valueRange })
      const val = this.readValue(id)
      if (val === PARSE_FAIL)
        return PARSE_FAIL
      valueRange.end = this.pos
      out.push(val)
      index++
      const sep = this.readSeparator(93)
      if (sep === 'done')
        return out
      if (sep === PARSE_FAIL)
        return PARSE_FAIL
    }
    return PARSE_FAIL
  }

  readValue(id: string): MessageNode | typeof PARSE_FAIL {
    if (this.pos >= this.len)
      return PARSE_FAIL
    const c = this.text.charCodeAt(this.pos)
    if (c === 34)
      return this.readString()
    if (c === 123)
      return this.readObject(id)
    if (c === 91)
      return this.readArray(id)
    if (c === 116 && this.text.startsWith('true', this.pos)) {
      this.pos += 4
      return true
    }
    if (c === 102 && this.text.startsWith('false', this.pos)) {
      this.pos += 5
      return false
    }
    if (c === 110 && this.text.startsWith('null', this.pos)) {
      this.pos += 4
      return null
    }
    if (c === 45 || (c >= 48 && c <= 57))
      return this.readNumber()
    return PARSE_FAIL
  }

  parse(): { tree: MessageTree, ranges: Map<string, NodeRange> } | undefined {
    if (!this.skipTrivia())
      return undefined
    if (this.pos === this.len) {
      return this.text.trim() === ''
        ? { tree: {}, ranges: this.ranges }
        : undefined
    }
    if (this.text.charCodeAt(this.pos) !== 123)
      return undefined
    const tree = this.readObject(undefined)
    if (tree === PARSE_FAIL)
      return undefined
    if (!this.skipTrivia() || this.pos !== this.len)
      return undefined
    return { tree, ranges: this.ranges }
  }
}

export function createJsonFormat(id: string, extensions: readonly string[], allowComments: boolean, defaultIndent: number | undefined): Format {
  return {
    id,
    extensions,
    parse(text, ctx) {
      const fast = new JsonParser(text, allowComments).parse()
      if (fast !== undefined)
        return fast
      const root = parseRoot(text, ctx.path, allowComments)
      const ranges = new Map<string, NodeRange>()
      return {
        tree: root
          ? readNode(root, [], ranges) as MessageTree
          : {},
        ranges,
      }
    },
    edit(text, ops, ctx) {
      const syntax: LiteralSyntax = {
        open: '{',
        close: '}',
        separator: ': ',
        key: key => JSON.stringify(key),
        leaf: value => JSON.stringify(value),
        unit: indentUnit(text, ctx.indent ?? defaultIndent, '  '),
        trailingComma: false,
        arrays: true,
      }
      // A line break inside the braces, so the first key lands on its own indented line.
      // The BOM stays in front: trimEnd treats U+FEFF as whitespace and would drop it.
      const bom = text.charCodeAt(0) === 0xFEFF
      const prefix = `${bom ? '\uFEFF' : ''}${text.slice(bom ? 1 : 0).trimEnd()}`
      let next = parseRoot(text, ctx.path, allowComments) === undefined
        ? `${prefix}{\n}\n`
        : text
      for (const op of ops)
        next = editLiteral(next, objectOf(parseRoot(next, ctx.path, allowComments)!), op, syntax) // `next` is never blank
      return diffText(text, next)
    },
    serialize(tree, ctx) {
      const indent = ctx.indent ?? defaultIndent ?? 2
      return `${JSON.stringify(tree, null, indent === 'tab'
        ? '\t'
        : indent)}\n`
    },
  }
}

export interface JsonOptions {
  /** Spaces per level for new files. Existing files keep their indent. */
  readonly indent?: number
}
