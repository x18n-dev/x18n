import type { MessageLeaf } from '../types/model'
import type { PlaceholderSyntax } from '../types/plugin'
import type { MessageParam } from '../types/project'

function paramType(syntax: string, text: string): string {
  if (syntax === 'x18n:icu') {
    if (/,\s*(?:plural|selectordinal)\b/.test(text))
      return 'number'
    if (/,\s*(?:date|time)\b/.test(text))
      return 'Date'
    if (/,\s*number\b/.test(text))
      return 'number'
  }
  return 'string | number'
}

/** Placeholder parameters of a message value, with their inferred types. */
export function paramsOf(value: MessageLeaf | undefined, syntaxes: readonly PlaceholderSyntax[]): MessageParam[] {
  if (typeof value !== 'string')
    return []
  const seen = new Set<string>()
  const params: MessageParam[] = []
  for (const syntax of syntaxes) {
    if (syntax.reference)
      continue
    for (const placeholder of syntax.find(value)) {
      if (seen.has(placeholder.name))
        continue
      seen.add(placeholder.name)
      params.push({
        name: placeholder.name,
        type: paramType(placeholder.syntax, placeholder.text),
      })
    }
  }
  return params
}
