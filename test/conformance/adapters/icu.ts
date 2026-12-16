/** Placeholder names of an ICU MessageFormat AST, walking plural, select and tag sub-messages. */
export interface IcuNode {
  readonly type: number
  readonly value?: string | undefined
  readonly options?: Readonly<Record<string, { readonly value?: readonly IcuNode[] } | undefined>> | undefined
  readonly children?: readonly IcuNode[] | undefined
}

export function icuPlaceholders(ast: readonly IcuNode[]): string[] {
  const names = new Set<string>()
  const visit = (nodes: readonly IcuNode[] | undefined): void => {
    for (const node of nodes ?? []) {
      // 0 literal, 7 pound, 8 tag. 1 argument, 2 number, 3 date, 4 time, 5 select, 6 plural.
      if (node.type >= 1 && node.type <= 6 && typeof node.value === 'string')
        names.add(node.value)
      if (node.options) {
        for (const option of Object.values(node.options))
          visit(option?.value)
      }
      if (node.children)
        visit(node.children)
    }
  }
  visit(ast)
  return [...names].sort()
}
