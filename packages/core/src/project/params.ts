import type { MessageLeaf } from '../types/model'
import type { PlaceholderSyntax } from '../types/plugin'
import type { MessageParam } from '../types/project'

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
        type: syntax.paramType?.(placeholder.text) ?? 'string | number',
      })
    }
  }
  return params
}
