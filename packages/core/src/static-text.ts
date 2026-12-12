import type { Placeholder, TextRange } from './types/model'
import type { MessageLiteral, MessageSyntax, PlaceholderSyntax } from './types/plugin'

/** The text a message renders with no runtime input. */
export interface StaticText {
  readonly value: string
}

export interface StaticTextContext {
  readonly value: string
  readonly syntax: MessageSyntax
  readonly placeholders: readonly PlaceholderSyntax[]
}

/** A value, and how its syntax and its placeholders turn it into the text it renders. */
export interface MessageTextContext extends StaticTextContext {
  /** The text a placeholder reads, or undefined when it stays as written. */
  readonly placeholder?: ((placeholder: Placeholder) => string | undefined) | undefined
}

/** A span of the value that renders as other text. */
interface Piece {
  readonly range: TextRange
  /** What it renders as, or undefined when it stays as written. */
  readonly text: string | undefined
}

/** Literal spans of a value, sorted, or undefined when two of them overlap and the order is unclear. */
function literalSpans(value: string, syntax: MessageSyntax): MessageLiteral[] | undefined {
  const spans = (syntax.literals ?? [])
    .flatMap(literal => literal.find(value))
    .filter(span => span.range.end > span.range.start)
    .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end)
  let end = 0
  for (const span of spans) {
    if (span.range.start < end)
      return undefined
    end = span.range.end
  }
  return spans
}

function offsetIn(literals: readonly MessageLiteral[], offset: number): boolean {
  return literals.some(literal => offset >= literal.range.start && offset < literal.range.end)
}

/**
 * The spans that render as other text: the literals, and the placeholders outside them, so a
 * placeholder a literal decodes to stays text. Overlapping spans keep the first, and `runtime` says
 * a kept placeholder stayed as written.
 */
function textPieces(value: string, ctx: MessageTextContext, literals: readonly MessageLiteral[]): { readonly pieces: readonly Piece[], readonly runtime: boolean } {
  const found: Piece[] = literals.map(literal => ({ range: literal.range, text: literal.value }))
  for (const syntax of ctx.placeholders) {
    for (const placeholder of syntax.find(value)) {
      if (offsetIn(literals, placeholder.range.start))
        continue
      found.push({
        range: placeholder.range,
        text: ctx.placeholder?.(placeholder),
      })
    }
  }
  found.sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end)
  const pieces: Piece[] = []
  for (const piece of found) {
    const last = pieces.at(-1)
    if (last && piece.range.start < last.range.end)
      continue
    pieces.push(piece)
  }
  // A literal always decodes to a string, so only a placeholder can stay undefined.
  return {
    pieces,
    runtime: pieces.some(piece => piece.text === undefined),
  }
}

function render(value: string, pieces: readonly Piece[]): string {
  let out = ''
  let at = 0
  for (const piece of pieces) {
    out += value.slice(at, piece.range.start)
    out += piece.text ?? value.slice(piece.range.start, piece.range.end)
    at = piece.range.end
  }
  return out + value.slice(at)
}

/** A reserved character outside every literal starts syntax whose text is not the character itself. */
function hasReservedOutside(value: string, literals: readonly MessageLiteral[], reserved: string): boolean {
  if (reserved === '')
    return false
  for (let i = 0; i < value.length; i++) {
    if (!offsetIn(literals, i) && reserved.includes(value[i]!))
      return true
  }
  return false
}

/**
 * The text a value renders: its literals decoded, and each placeholder the context resolves replaced.
 * A placeholder the context leaves undefined stays as written, and so does a value with literals that
 * overlap or a placeholder inside one.
 */
export function renderMessageText(ctx: MessageTextContext): string {
  const literals = literalSpans(ctx.value, ctx.syntax)
  return literals === undefined
    ? ctx.value
    : render(ctx.value, textPieces(ctx.value, ctx, literals).pieces)
}

/**
 * The text a value renders, when nothing in it depends on runtime input. A placeholder reads a param,
 * and a reserved character starts syntax whose text is not the character itself, so each of those
 * leaves the value undefined.
 */
export function resolveStaticText(ctx: StaticTextContext): StaticText | undefined {
  const { value, syntax } = ctx
  if (value === '')
    return undefined
  const literals = literalSpans(value, syntax)
  if (literals === undefined)
    return undefined
  const { pieces, runtime } = textPieces(value, ctx, literals)
  return runtime || hasReservedOutside(value, literals, syntax.reserved ?? '')
    ? undefined
    : {
        value: render(value, pieces),
      }
}

/** Decoded fixed text before, between and after the slots. An empty part can separate two adjacent slots. */
function templateParts(ctx: StaticTextContext): string[] | undefined {
  const { value, syntax } = ctx
  const literals = literalSpans(value, syntax)
  if (!literals || (literals.at(-1)?.range.end ?? 0) > value.length)
    return undefined
  const syntaxText = render(value, literals.map(({ range }) => ({
    range,
    text: ' '.repeat(range.end - range.start),
  })))
  const pieces: Piece[] = literals.map(literal => ({ range: literal.range, text: literal.value }))
  for (const rule of ctx.placeholders) {
    if (rule.validate?.(syntaxText).length)
      return undefined
    const occurrences = rule.find(syntaxText).filter(({ range }) =>
      !literals.some(literal => range.start >= literal.range.start && range.end <= literal.range.end))
    if (rule.canMatchTemplate && !rule.canMatchTemplate(syntaxText, occurrences))
      return undefined
    if (occurrences.length && (rule.reference || !rule.canMatchTemplate))
      return undefined
    for (const { range } of occurrences)
      pieces.push({ range, text: undefined })
  }
  if (pieces.length === literals.length)
    return undefined
  pieces.sort((a, b) => a.range.start - b.range.start)
  const reserved = [
    ...syntax.reserved ?? '',
  ]
  const parts: string[] = []
  let fixed = ''
  let offset = 0
  let lastSlot: TextRange | undefined
  for (const { range, text } of pieces) {
    // Different rules can accept the same slot. Each rule must still get a chance to reject it above.
    if (text === undefined && lastSlot?.start === range.start && lastSlot.end === range.end)
      continue
    if (range.start < offset || range.end <= range.start || range.end > value.length)
      return undefined
    const raw = value.slice(offset, range.start)
    if (reserved.some(char => raw.includes(char)))
      return undefined
    fixed += raw
    if (text === undefined) {
      lastSlot = range
      parts.push(fixed)
      fixed = ''
    }
    else {
      fixed += text
    }
    offset = range.end
  }
  const tail = value.slice(offset)
  if (reserved.some(char => tail.includes(char)))
    return undefined
  parts.push(fixed + tail)
  return parts
}

/** Map lowercase offsets to the corresponding code point boundaries in the original query. */
function queryBoundaries(query: string): Map<number, number> {
  // A code point can occupy two code units (😀), or gain a code unit when lowercased (İ).
  // Map lowercase offsets to original boundaries so a slot cannot consume half of either.
  const boundaries = new Map<number, number>([
    [0, 0],
  ])
  let source = 0
  let folded = 0
  for (const char of query) {
    source += char.length
    folded += char.toLowerCase().length
    boundaries.set(folded, source)
  }
  return boundaries
}

function matchesTemplate(parts: readonly string[], query: string, boundaries: ReadonlyMap<number, number>): boolean {
  // Taking the earliest possible interior part leaves the most room for every later slot.
  // Each start is visited at most once, even when many slots or fixed parts repeat.
  const starts = boundaries.entries()
  let previousEnd = -1
  for (const [index, part] of parts.entries()) {
    const fixed = part.toLowerCase()
    let matched = false
    for (const [start, sourceStart] of starts) {
      if (start <= previousEnd)
        continue
      const end = start + fixed.length
      const sourceEnd = boundaries.get(end)
      if (sourceEnd !== undefined && (index < parts.length - 1 || sourceEnd === query.length)
        && query.slice(sourceStart, sourceEnd).toLowerCase() === fixed) {
        previousEnd = end
        matched = true
        break
      }
      if (index === 0)
        return false
    }
    if (!matched)
      return false
  }
  return true
}

/** Score whole templates by their non-whitespace fixed code points. A negative score means no match. */
export function createTemplateScorer(query: string, syntax: MessageSyntax, placeholders: readonly PlaceholderSyntax[]): (value: string) => number {
  const boundaries = queryBoundaries(query)
  // Two presets can register the same rules for one project.
  const rules = [
    ...new Set(placeholders),
  ]
  const uniqueSyntax = {
    ...syntax,
    literals: [
      ...new Set(syntax.literals),
    ],
  }
  return (value) => {
    const parts = templateParts({ value, syntax: uniqueSyntax, placeholders: rules })
    if (!parts)
      return -1
    let specificity = 0
    for (const fixed of parts) {
      for (const char of fixed) {
        if (/\S/.test(char))
          specificity++
      }
    }
    return specificity && matchesTemplate(parts, query, boundaries)
      ? specificity
      : -1
  }
}
