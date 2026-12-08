import type { Host } from '@x18n/core'
import type { ExportSpecifier, Node, Program } from 'oxc-parser'

/** A name a wrapper module exports while holding another one: `export { _ as i18n } from 'svelte-i18n'`. */
export interface StoreAlias {
  /** The name the wrapper exports, which the project imports. */
  readonly exported: string
  /** The name it holds, a callee of this preset. */
  readonly callee: string
}

/** The modules of the preset: a wrapper re-exports a store from one of them. */
const libraries = new Set(['svelte-i18n', 'sveltekit-i18n', '@sveltekit-i18n/base'])

/**
 * Files that can hold the project's i18n module. Reading every source file at config resolution would mean a walk
 * over the project, so the name decides: a SvelteKit project keeps the SSR-safe wrapper in `src/lib/i18n.ts` or in a
 * folder, and names it after what it does.
 */
const wrapperFiles = [
  '**/*i18n*.{js,mjs,cjs,ts,mts,cts}',
  '**/i18n/index.{js,mjs,cjs,ts,mts,cts}',
  '**/{translate,translation,translations,locale,locales}.{js,mjs,cjs,ts,mts,cts}',
]

/** Bounds one config resolution: past this many names, the wrapper is not where the project keeps it. */
const maxFiles = 40

function moduleName(node: Node | null | undefined): string | undefined {
  return node?.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : undefined
}

function nameOf(node: Node): string | undefined {
  if (node.type === 'Identifier')
    return node.name
  return node.type === 'Literal' && typeof node.value === 'string'
    ? node.value
    : undefined
}

function isLibrary(source: string | undefined): boolean {
  return source !== undefined && libraries.has(source)
}

/** The names a module imports from the library, keyed by the local name it gives them. */
function importedNames(program: Program): Map<string, string> {
  const imported = new Map<string, string>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || !isLibrary(moduleName(statement.source)))
      continue
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier')
        continue
      const name = nameOf(specifier.imported)
      if (name !== undefined)
        imported.set(specifier.local.name, name)
    }
  }
  return imported
}

/** One renamed export: the library name it holds, and the name the module exports it under. */
function aliasOf(specifier: ExportSpecifier, source: string | undefined, imported: Map<string, string>): StoreAlias | undefined {
  const exported = nameOf(specifier.exported)
  const local = nameOf(specifier.local)
  if (exported === undefined || local === undefined)
    return undefined
  // Without a source, the exported name is the module's own, and the import says what it holds.
  const callee = source !== undefined
    ? local
    : imported.get(local)
  if (callee === undefined || callee === exported)
    return undefined
  return { exported, callee }
}

/** The renames of one module: `export { _ as i18n } from 'svelte-i18n'`, and the same in two statements. */
function aliasesOf(program: Program): StoreAlias[] {
  const imported = importedNames(program)
  const aliases: StoreAlias[] = []
  for (const statement of program.body) {
    if (statement.type !== 'ExportNamedDeclaration')
      continue
    const source = statement.source
      ? moduleName(statement.source)
      : undefined
    if (source !== undefined && !isLibrary(source))
      continue
    for (const specifier of statement.specifiers ?? []) {
      if (specifier.type !== 'ExportSpecifier')
        continue
      const alias = aliasOf(specifier, source, imported)
      if (alias)
        aliases.push(alias)
    }
  }
  return aliases
}

/**
 * The stores a local module re-exports under another name. A project imports one of them from the wrapper, and the
 * scanner binds a callee by name, so the alias has to be declared as a callee of its own.
 */
export async function findStoreAliases(host: Host): Promise<readonly StoreAlias[]> {
  const paths = (await host.glob(wrapperFiles, {
    ignore: ['**/*.d.ts', '**/node_modules/**', '**/dist/**'],
    gitignore: true,
  })).slice(0, maxFiles)
  if (paths.length === 0)
    return []
  const aliases: StoreAlias[] = []
  const seen = new Set<string>()
  let parse: typeof import('oxc-parser').parseSync | undefined
  for (const path of paths) {
    const text = await host.readFile(path)
    // Cheaper than a parse, and a module that never names the library holds no alias of it.
    if (!text?.includes('i18n'))
      continue
    if (!parse) {
      const mod = await import('oxc-parser')
      parse = mod.parseSync
    }
    let program: Program
    try {
      program = parse(path, text, { sourceType: 'module' }).program
    }
    catch {
      continue
    }
    for (const alias of aliasesOf(program)) {
      // Two modules may re-export the same name.
      const id = `${alias.exported}\0${alias.callee}`
      if (seen.has(id))
        continue
      seen.add(id)
      aliases.push(alias)
    }
  }
  return aliases
}
