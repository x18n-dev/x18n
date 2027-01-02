import type { LiteralSyntax, MessageLiteral, MessageSyntax, Placeholder, PlaceholderSyntax, Plugin } from '@x18n/core'
import { bareId } from '../shared/ids'

const emptyPlaceholders: readonly Placeholder[] = []

// ICU rich text uses named tags, while i18next Trans also accepts numbered tags.
const richTag = /<\/?\w[\w:.-]*(?:\s[^<>]*)?\/?>/
// Every active opening brace in these syntaxes must start an argument that find() recognizes.
const complexBracedParam = /\{(?!\s*\w+\s*\})/

function canMatchDoubleBraces(value: string): boolean {
  // An interpolation with a formatter may not have a span of its own.
  return !/\{\{(?!-?\s*[\w.]+\s*\}\})/.test(value) && !richTag.test(value)
}

function canMatchPrintf(value: string): boolean {
  if (!value.includes('%'))
    return true
  // Android date and time conversions require a suffix and do not take numeric flags.
  // Neither "% Today" nor "% this week" starts a date conversion.
  if (/%(?:\d+\$)?[-<]*\d*[tT][HIj-mMSLNpzZsQA-DbhaYydeRTrFc]/.test(value))
    return false
  // Check for a conversion after the flags, width and precision. "50% of" has % o,
  // but "50% remaining" and "50% (2/4)" have literal percent signs.
  // A star can read the width or precision from a numbered argument (%3$.*2$f).
  const prefixes = /%(?:\d+\$)?(?:[-+ 0#,(<]|'.)*(?:[1-9]\d*|\*(?:\d+\$)?)?(?:\.(?:\*(?:\d+\$)?|\d*))?/g
  for (const match of value.matchAll(prefixes)) {
    const tail = value.slice(match.index + match[0].length)
    if (tail.startsWith('s') && /^%(?:[1-9]\d*\$)?$/.test(match[0]))
      continue
    if (/^(?:ll?|[Ljz])?[%@a-iABCE-HnopsSuXx]/.test(tail))
      return false
  }
  return true
}

function canMatchPythonPercent(value: string): boolean {
  if (value.includes('%%'))
    return false
  // Leave %s, %(name)s and the literal exceptions from find() alone.
  for (const { index } of value.matchAll(/%(?! |[\dA-F][A-F]|(?<=:\/\/\S*%)[\dA-Fa-f]{2}|(?:\(\w+\))?s)/g)) {
    let start = index + 1
    // A mapping key can contain parentheses, as in %(cost (USD)).2f.
    if (value[start] === '(') {
      let depth = 1
      start++
      while (depth && start < value.length) {
        const char = value[start++]
        if (char === '(')
          depth++
        else if (char === ')')
          depth--
      }
    }
    // Reject complete conversions, even ones find() skips (%.*f), but keep
    // ordinary punctuation such as the dash in {min}%-{max}%.
    if (/^[-#0+ ]*(?:[1-9]\d*|\*)?(?:\.(?:\d*|\*))?[hlL]?[c-giouxXEFGrsa]/.test(value.slice(start)))
      return false
  }
  return true
}

function byRegex(id: string, regex: RegExp, example: string, needle?: string, canMatchTemplate?: PlaceholderSyntax['canMatchTemplate']): PlaceholderSyntax {
  return {
    id,
    example,
    canMatchTemplate,
    find(value) {
      if (needle !== undefined && !value.includes(needle))
        return emptyPlaceholders
      regex.lastIndex = 0
      let match = regex.exec(value)
      if (!match)
        return emptyPlaceholders
      const out: Placeholder[] = []
      while (match) {
        out.push({
          syntax: id,
          text: match[0],
          name: match[1] ?? match[0],
          range: { start: match.index, end: match.index + match[0].length },
        })
        match = regex.exec(value)
      }
      return out
    },
  }
}

/** `{name}`: vue-i18n named interpolation and similar. */
export const braces: PlaceholderSyntax = byRegex('x18n:braces', /(?<![{$])\{\s*([\w.-]+)\s*\}(?!\})/g, '{name}', '{', () => true)
/** `{}`: easy_localization positional arguments. */
export const positionalBraces: PlaceholderSyntax = byRegex('x18n:positional-braces', /\{\}/g, '{}', '{}', () => true)
/** `{name}` with an optional type, formatters or switch-case: `{name:string}`, `{date|weekday}`, `{gender|{male: his, *: their}}`. `{{a|b}}` plurals are not placeholders. */
export const typedBraces: PlaceholderSyntax = byRegex(
  'x18n:typed-braces',
  /(?<![{$])\{\s*(\w+)\??\s*(?::[^{}|]*)?(?:\|(?:\{[^{}]*\}|[^{}]*))?\}(?!\})/g,
  '{name}',
  '{',
  value => !/\{(?!\s*\w+\s*(?::\s*string\s*)?\})/.test(value),
)
/** `{{name}}`: i18next interpolation, including `{{name, format}}` and `{{- raw}}`. */
export const doubleBraces: PlaceholderSyntax = byRegex(
  'x18n:double-braces',
  /\{\{-?\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g,
  '{{name}}',
  '{{',
  canMatchDoubleBraces,
)
/** `%{name}`: Rails, Polyglot. */
export const percentBraces: PlaceholderSyntax = byRegex('x18n:percent-braces', /%\{(\w+)\}/g, '%{name}', '%{', () => true)
/** `%s`, `%d`, `%1$s`: printf. */
export const printf: PlaceholderSyntax = byRegex(
  'x18n:printf',
  /%(?:(\d+)\$)?[-+ 0#]*(?:[1-9]\d*)?(?:\.\d+)?[sdifoxXeEgGc@]/g,
  '%s',
  '%',
  canMatchPrintf,
)
/**
 * `%(name)s`, `%s`, `%d`: Python percent formatting, as in gettext catalogs. No space flag, so `50% of` is text.
 * URL escapes are text too: those with an uppercase hex letter (`%2F`), and any `%XX` after `://` in the same word (`%20a`).
 */
export const pythonPercent: PlaceholderSyntax = byRegex(
  'x18n:python-percent',
  /(?<!%)%(?![\dA-F][A-F])(?!(?<=:\/\/\S*%)[\dA-Fa-f]{2})(?:\((\w+)\))?[-#0+]*(?:[1-9]\d*|\*)?(?:\.\d+)?[c-giouxXEFGrsa]/g,
  '%(name)s',
  '%',
  canMatchPythonPercent,
)
/** `@:key` and `@.modifier:key`: vue-i18n linked messages. */
export const linked: PlaceholderSyntax = {
  ...byRegex('x18n:linked', /@(?:\.\w+)?:\(?([\w.-]+)\)?/g, '@:key', '@'),
  reference: true,
}
/** `{ $name }`: Fluent variables. */
export const fluent: PlaceholderSyntax = byRegex('x18n:fluent', /\{\s*\$([\w-]+)(?:\s[^}]*)?\}/g, '{ $name }', '{')
/** `:name`: Laravel. */
export const colon: PlaceholderSyntax = byRegex('x18n:colon', /(?<![\w:]):([a-z_]\w*)/gi, ':name', ':')
/** `$name$`: Chrome extension messages. */
export const dollars: PlaceholderSyntax = byRegex('x18n:dollars', /\$(\w+)\$/g, '$name$', '$')
/** `{$INTERPOLATION}`, `{$START_LINK}`: Angular `$localize` placeholders in translation files. */
export const angular: PlaceholderSyntax = byRegex('x18n:angular', /\{\$([A-Z][A-Z0-9_]*)\}/g, '{$NAME}', '{$')
/** `{$0}`, `{$1}`: the numbered `<x>` elements of a `lit-localize` XLIFF file. */
export const litXliff: PlaceholderSyntax = byRegex('x18n:lit-xliff', /\{\$(\d+)\}/g, '{$0}', '{$')

const dotnetRe = /\{\{|\}\}|\{\s*(\w+)\s*(?:,\s*-?\d+\s*)?(?::[^{}]*)?\}/g

/** `{0}`, `{0:C}`, `{0,-10}`, `{name}`: .NET composite format items. `{{` and `}}` are literal braces. */
export const dotnet: PlaceholderSyntax = {
  id: 'x18n:dotnet',
  example: '{0}',
  canMatchTemplate: value => !complexBracedParam.test(value) && !value.includes('}}'),
  find(value) {
    if (!value.includes('{'))
      return emptyPlaceholders
    dotnetRe.lastIndex = 0
    const out: Placeholder[] = []
    let match = dotnetRe.exec(value)
    while (match) {
      if (match[1] !== undefined) {
        out.push({
          syntax: 'x18n:dotnet',
          text: match[0],
          name: match[1],
          range: { start: match.index, end: match.index + match[0].length },
        })
      }
      match = dotnetRe.exec(value)
    }
    return out
  },
}

/** `$t(key)` nesting in i18next. */
export const nesting: PlaceholderSyntax = {
  ...byRegex('x18n:nesting', /\$t\(([\w.:-]+)(?:,[^)]*)?\)/g, '$t(key)', '$t(', value => !value.includes('$t(')),
  reference: true,
}

/** Offset after the ICU quote that starts with the `'` at `start`: `'{'` and `'}'` are quoted literals, `''` is an apostrophe. */
function skipQuote(value: string, start: number, to: number): number {
  const next = value[start + 1]
  if (next === '\'')
    return start + 2
  if (next !== '{' && next !== '}')
    return start + 1
  let j = start + 1
  while (j < to) {
    if (value[j] === '\'') {
      if (value[j + 1] !== '\'')
        return j + 1
      j++
    }
    j++
  }
  return to
}

/** Offset after the `}` that closes the `{` at `start`, or -1. */
function closingBrace(value: string, start: number, to: number): number {
  let depth = 1
  let j = start + 1
  while (j < to && depth > 0) {
    if (value[j] === '\'') {
      j = skipQuote(value, j, to)
      continue
    }
    if (value[j] === '{')
      depth++
    else if (value[j] === '}')
      depth--
    j++
  }
  return depth > 0
    ? -1
    : j
}

/** Characters where ICU starts a quoted literal after an apostrophe: the syntax this preset family reads. */
const icuQuotes = new Set(['{', '}', '<', '>'])

/**
 * ICU quoting, the text a message renders as written: `''` is one apostrophe, and an apostrophe before syntax quotes
 * it, so `Use '{name}' here` renders `Use {name} here`. Declared by the ICU presets so an inline writes what renders.
 */
export const icuSyntax: MessageSyntax = {
  literals: [
    {
      id: 'x18n:icu-quote',
      find(value) {
        const out: MessageLiteral[] = []
        let i = 0
        while (i < value.length) {
          if (value[i] !== '\'') {
            i++
            continue
          }
          if (value[i + 1] === '\'') {
            out.push({
              syntax: 'x18n:icu-quote',
              text: '\'\'',
              value: '\'',
              range: { start: i, end: i + 2 },
            })
            i += 2
            continue
          }
          if (!icuQuotes.has(value[i + 1] ?? '')) {
            i++
            continue
          }
          // The quoted text runs to the next apostrophe, where a doubled one stays inside. A quote left open runs to
          // the end, as the parser reads it.
          let close = -1
          for (let j = i + 1; j < value.length; j++) {
            if (value[j] !== '\'')
              continue
            if (value[j + 1] === '\'') {
              j++
              continue
            }
            close = j
            break
          }
          const end = close === -1
            ? value.length
            : close + 1
          out.push({
            syntax: 'x18n:icu-quote',
            text: value.slice(i, end),
            value: value.slice(i + 1, close === -1
              ? value.length
              : close).replace(/''/g, '\''),
            range: { start: i, end },
          })
          i = end
        }
        return out
      },
    },
  ],
}

function skipIcuSpace(text: string, start: number): number {
  let i = start
  while (i < text.length && /\s/.test(text[i]!))
    i++
  return i
}

function readIcuOptionLabel(text: string, start: number): { readonly label: string, readonly end: number } | undefined {
  let i = start
  let label = ''
  if (text[i] === '\'') {
    i++
    while (i < text.length) {
      if (text[i] === '\'') {
        if (text[i + 1] === '\'') {
          label += '\''
          i += 2
          continue
        }
        i++
        break
      }
      label += text[i]
      i++
    }
  }
  else {
    while (i < text.length && !/[\s{]/.test(text[i]!))
      label += text[i++]
  }
  return label === ''
    ? undefined
    : { label, end: i }
}

function icuSelectOptions(text: string): string[] {
  const options: string[] = []
  let i = 0
  while (i < text.length) {
    i = skipIcuSpace(text, i)
    if (i >= text.length)
      break
    const label = readIcuOptionLabel(text, i)
    if (!label)
      return []
    i = skipIcuSpace(text, label.end)
    if (text[i] !== '{')
      return []
    const end = closingBrace(text, i, text.length)
    if (end === -1)
      return []
    options.push(label.label)
    i = end
  }
  return options
}

function icuParamType(text: string): string {
  const body = text.startsWith('{') && text.endsWith('}')
    ? text.slice(1, -1)
    : text
  const first = body.indexOf(',')
  if (first === -1)
    return 'string | number'
  const start = skipIcuSpace(body, first + 1)
  const type = /^[a-z]+/.exec(body.slice(start))?.[0]
  if (type === 'plural' || type === 'selectordinal' || type === 'number')
    return 'number'
  if (type === 'date' || type === 'time')
    return 'Date'
  if (type !== 'select')
    return 'string | number'
  const second = body.indexOf(',', start + type.length)
  if (second === -1)
    return 'string | number'
  const options = icuSelectOptions(body.slice(second + 1))
  return options.length === 0
    ? 'string | number'
    : options.map(option => JSON.stringify(option)).join(' | ')
}

/** ICU MessageFormat arguments: `{name}`, `{count, plural, ...}`. Nested sub-messages are scanned too. */
export const icu: PlaceholderSyntax = {
  id: 'x18n:icu',
  example: '{name}',
  paramType: icuParamType,
  canMatchTemplate: value => !/\{(?!\s*[\w.-]+\s*\})/.test(value) && !richTag.test(value),
  find(value) {
    if (!value.includes('{'))
      return emptyPlaceholders
    const out: Placeholder[] = []
    const scan = (from: number, to: number): void => {
      let i = from
      while (i < to) {
        const char = value[i]
        if (char === '\'') {
          i = skipQuote(value, i, to)
          continue
        }
        if (char !== '{') {
          i++
          continue
        }
        const j = closingBrace(value, i, to)
        if (j === -1)
          return
        const body = value.slice(i + 1, j - 1)
        const name = /^\s*([\w.-]+)/.exec(body)?.[1]
        if (name) {
          out.push({
            syntax: 'x18n:icu',
            text: value.slice(i, j),
            name,
            range: { start: i, end: j },
          })
        }
        // `{n, plural, one {sub} other {sub}}`: the case braces delimit sub-messages, so scan inside each one.
        let k = value.indexOf('{', i + 1)
        while (k !== -1 && k < j - 1) {
          const end = closingBrace(value, k, j - 1)
          if (end === -1)
            break
          scan(k + 1, end - 1)
          k = value.indexOf('{', end)
        }
        i = j
      }
    }
    scan(0, value.length)
    return out
  },
  validate(value) {
    if (!value.includes('{') && !value.includes('}'))
      return []
    let depth = 0
    let i = 0
    while (i < value.length) {
      const char = value[i]
      if (char === '\'') {
        i = skipQuote(value, i, value.length)
        continue
      }
      if (char === '{')
        depth++
      if (char === '}')
        depth--
      if (depth < 0)
        return [`Unexpected "}" at ${i}`]
      i++
    }
    if (depth > 0)
      return ['Unclosed "{"']
    const errors: string[] = []
    for (const match of value.matchAll(/\{\s*([\w.-]+)\s*,\s*(plural|select|selectordinal)\s*,([\s\S]*)\}/g)) {
      if (!/\bother\s*\{/.test(match[3] ?? ''))
        errors.push(`"${match[1]}" ${match[2]} has no "other" case`)
    }
    return errors
  },
}

/** Registers placeholder syntaxes. Presets call it with their library's syntaxes. */
export function placeholders(...syntaxes: PlaceholderSyntax[]): Plugin {
  return { name: `x18n:placeholders-${syntaxes.map(s => bareId(s.id)).join('-')}`, placeholders: syntaxes }
}

/** A syntax from a YAML shape such as `{name}`, `{{name}}` or `%{name}`, where `name` marks the name. */
export function placeholderFromShape(shape: string): PlaceholderSyntax {
  const [before, after] = shape.split('name')
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // The shape comes from the plugin config, so this is plugin data rather than a built-in capability id.
  return byRegex(`shape:${shape}`, new RegExp(`${escape(before ?? '')}\\s*([\\w.-]+)\\s*${escape(after ?? '')}`, 'g'), shape)
}

/** Text the message syntax reads as text: a space or a line feed, which is all it skips inside a literal. */
function isSkip(char: string | undefined): boolean {
  return char === ' ' || char === '\n'
}

/** Offset after the spaces at `at`. */
function skipSpaces(value: string, at: number): number {
  let i = at
  while (isSkip(value[i]))
    i++
  return i
}

/** The text of one `\` escape in a literal: `\\`, `\'`, `\uXXXX`, `\UXXXXXX`. Undefined for an unknown one, which the compiler rejects. */
function literalEscape(value: string, at: number): { readonly value: string, readonly end: number } | undefined {
  const next = value[at + 1]
  if (next === '\\' || next === '\'')
    return { value: next, end: at + 2 }
  if (next !== 'u' && next !== 'U')
    return undefined
  const digits = next === 'u'
    ? 4
    : 6
  const hex = value.slice(at + 2, at + 2 + digits)
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length !== digits)
    return undefined
  const codePoint = Number.parseInt(hex, 16)
  if (codePoint > 0x10FFFF)
    return undefined
  // A surrogate is not a code point: the compiler writes a replacement character.
  return {
    value: codePoint <= 0xD7FF || codePoint >= 0xE000
      ? String.fromCodePoint(codePoint)
      : '\uFFFD',
    end: at + 2 + digits,
  }
}

/** The `{'...'}` literal that starts at `at`, when the syntax closes it. */
function quotedLiteralAt(value: string, at: number): MessageLiteral | undefined {
  let i = skipSpaces(value, at + 1)
  if (value[i] !== '\'')
    return undefined
  let text = ''
  let closed = false
  i++
  while (i < value.length) {
    const char = value[i]!
    // A line feed ends the body unterminated, which the compiler rejects.
    if (char === '\n')
      return undefined
    if (char === '\'') {
      closed = true
      i++
      break
    }
    if (char === '\\') {
      const escape = literalEscape(value, i)
      if (!escape)
        return undefined
      text += escape.value
      i = escape.end
      continue
    }
    text += char
    i++
  }
  if (!closed)
    return undefined
  const end = skipSpaces(value, i)
  if (value[end] !== '}')
    return undefined
  return {
    syntax: 'x18n:literal',
    text: value.slice(at, end + 1),
    value: text,
    range: { start: at, end: end + 1 },
  }
}

/**
 * `{'@'}` and `\@`: text the syntax decodes instead of reading it as syntax. The escape covers
 * `\@`, `\{`, `\}`, `\|` and `\\`; any other `\` stays text, as the syntax reads it.
 */
export const messageLiteral: LiteralSyntax = {
  id: 'x18n:literal',
  find(value) {
    const out: MessageLiteral[] = []
    let i = 0
    while (i < value.length) {
      if (value[i] === '{') {
        const literal = quotedLiteralAt(value, i)
        if (literal) {
          out.push(literal)
          i = literal.range.end
          continue
        }
      }
      else if (value[i] === '\\' && /[\\@{}|]/.test(value[i + 1] ?? '')) {
        out.push({
          syntax: 'x18n:literal',
          text: value.slice(i, i + 2),
          value: value[i + 1]!,
          range: { start: i, end: i + 2 },
        })
        i += 2
        continue
      }
      i++
    }
    return out
  },
}
