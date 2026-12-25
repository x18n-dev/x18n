import type { LocaleFinder, ResolvedConfig, ResourceCandidate } from '@x18n/core'
import type { Node, ObjectExpression, Program } from 'oxc-parser'
import { loadParser } from '../../scanners/shared/js'
import { loadVueParser, parseSfc } from '../../scanners/shared/vue-compiler'

export interface LegacyProjectState {
  readonly legacy: boolean
  readonly rootPaths: ReadonlySet<string>
}

function unwrapNode(node: Node): Node {
  let current = node
  while (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression' || current.type === 'TSNonNullExpression' || current.type === 'ParenthesizedExpression') {
    if (!('expression' in current))
      break
    current = current.expression
  }
  return current
}

function propertyKey(property: Node): string | undefined {
  if (property.type !== 'Property' || property.computed)
    return undefined
  const key = property.key
  if (key.type === 'Identifier')
    return key.name
  if (key.type === 'Literal' && typeof key.value === 'string')
    return key.value
  return undefined
}

function objectProperty(object: ObjectExpression, name: string): Node | undefined {
  for (const property of object.properties) {
    if (property.type === 'Property' && propertyKey(property) === name)
      return property.value
  }
  return undefined
}

function optionsObjectOf(program: Program): ObjectExpression | undefined {
  for (const statement of program.body) {
    if (statement.type !== 'ExportDefaultDeclaration')
      continue
    const declaration = unwrapNode(statement.declaration as Node)
    if (declaration.type === 'ObjectExpression')
      return declaration
    if (declaration.type === 'CallExpression') {
      const first = declaration.arguments[0] as Node | undefined
      const argument = first
        ? unwrapNode(first)
        : undefined
      if (argument?.type === 'ObjectExpression')
        return argument
    }
  }
  return undefined
}

function scriptFilename(lang: string | undefined): string {
  if (lang === 'tsx' || lang === 'jsx')
    return 'script.tsx'
  if (lang === 'ts')
    return 'script.ts'
  return 'script.js'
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

interface LegacyParseOptions {
  readonly parseJs: NonNullable<Awaited<ReturnType<typeof loadParser>>>
  readonly baseParse: Awaited<ReturnType<typeof loadVueParser>>
}

function scriptOptionCandidates(script: { readonly content: string, readonly offset: number, readonly lang: string | undefined, readonly setup: boolean }, options: LegacyParseOptions, path: string, global: boolean, startIndex: number): ResourceCandidate[] {
  if (script.setup)
    return []
  const parsed = options.parseJs(scriptFilename(script.lang), script.content, {
    sourceType: 'module',
    range: false,
  })
  const componentOptions = optionsObjectOf(parsed.program)
  if (!componentOptions)
    return []
  const i18n = objectProperty(componentOptions, 'i18n')
  if (!i18n)
    return []
  const i18nObject = unwrapNode(i18n)
  if (i18nObject.type !== 'ObjectExpression')
    return []
  const messages = objectProperty(i18nObject, 'messages')
  if (!messages)
    return []
  const messagesObject = unwrapNode(messages)
  if (messagesObject.type !== 'ObjectExpression')
    return []
  const out: ResourceCandidate[] = []
  let localeIndex = startIndex
  for (const property of messagesObject.properties) {
    if (property.type !== 'Property')
      continue
    const locale = propertyKey(property)
    if (locale === undefined)
      continue
    const value = unwrapNode(property.value)
    if (value.type !== 'ObjectExpression')
      continue
    out.push({
      path,
      locale,
      namespace: undefined,
      layer: global ? 'global' : 'file',
      file: global ? undefined : path,
      format: 'x18n:json5',
      block: {
        index: 100_000 + localeIndex++,
        range: {
          start: script.offset + value.start,
          end: script.offset + value.end,
        },
        lang: 'json5',
      },
    })
  }
  return out
}

function optionCandidates(path: string, text: string, options: LegacyParseOptions, global: boolean): ResourceCandidate[] {
  if (!text.includes('i18n'))
    return []
  const sfc = parseSfc(options.baseParse, text)
  const out: ResourceCandidate[] = []
  let localeIndex = 0
  for (const script of sfc.scripts) {
    const found = scriptOptionCandidates(script, options, path, global, localeIndex)
    localeIndex += found.length
    out.push(...found)
  }
  return out
}

/** Finds inline `i18n` option messages of legacy Options API components and indexes them as a component resource. */
export function vueI18nLegacyOptions(projectOf: (config: ResolvedConfig) => LegacyProjectState | undefined): LocaleFinder {
  return {
    id: 'x18n:vue-i18n-component-options',
    holdsBlock: text => /(?<![\w$])i18n['"]?\s*:/.test(text),
    async find(ctx) {
      const project = projectOf(ctx.config)
      if (!project?.legacy)
        return []
      const parseOptions: LegacyParseOptions = {
        parseJs: await loadParser(),
        baseParse: await loadVueParser(),
      }
      const cache = ctx.cache.get('vue-i18n-component-options:files', () => new Map<string, readonly ResourceCandidate[]>())
      const updateFile = async (cachePath: string): Promise<void> => {
        const text = await ctx.host.readFile(cachePath)
        if (text === undefined) {
          cache.delete(cachePath)
          return
        }
        cache.set(cachePath, optionCandidates(cachePath, text, parseOptions, project.rootPaths.has(cachePath)))
      }
      const changed = ctx.changed
      if (changed === undefined) {
        cache.clear()
        const paths = (await ctx.host.glob(['**/*.vue'], {
          ignore: ctx.config.usage.exclude,
          gitignore: true,
        })).sort()
        await forEachLimit(paths, 32, updateFile)
      }
      else {
        await forEachLimit(changed.filter(cachePath => cachePath.endsWith('.vue')), 32, updateFile)
      }
      return [
        ...cache.entries(),
      ]
        .sort(([a], [b]) => a < b
          ? -1
          : a > b
            ? 1
            : 0)
        .flatMap(([, candidates]) => candidates)
    },
  }
}
