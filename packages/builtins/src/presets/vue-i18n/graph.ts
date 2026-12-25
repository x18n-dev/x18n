import type { ElementNode, TemplateChildNode } from '@vue/compiler-core'
import type { Node, ObjectExpression, Program } from 'oxc-parser'
import type { VueImportConfig } from './project-config'
import { loadedParser } from '../../scanners/shared/js'
import { loadedVueParser, parseSfc } from '../../scanners/shared/vue-compiler'
import { emptyVueImportConfig, importBases } from './project-config'

type ComposerScope = 'local' | 'global' | 'parent' | 'isolated' | 'unknown'

interface ComponentBehavior {
  readonly registersLocal: boolean
  readonly composerUnknown: boolean
  readonly activatesGlobalBlock: boolean
}

const globalAttribute = /^(?:true)?$/i
const vueBuiltins = new Set([
  'transition',
  'transition-group',
  'transitiongroup',
  'keep-alive',
  'keepalive',
  'teleport',
  'suspense',
  'i18n-t',
  'i18n',
])
const nativeElements = new Set(
  `html,body,base,head,link,meta,style,title,address,article,aside,footer,header,hgroup,h1,h2,h3,h4,h5,h6,nav,section,div,dd,dl,dt,figcaption,figure,picture,hr,img,li,main,ol,p,pre,ul,a,b,abbr,bdi,bdo,br,cite,code,data,dfn,em,i,kbd,mark,q,rp,rt,ruby,s,samp,small,span,strong,sub,sup,time,u,var,wbr,area,audio,map,track,video,embed,object,param,source,canvas,script,noscript,del,ins,caption,col,colgroup,table,thead,tbody,td,th,tr,button,datalist,fieldset,form,input,label,legend,meter,optgroup,option,output,progress,select,textarea,details,dialog,menu,summary,template,slot,blockquote,iframe,tfoot,
   svg,animate,animateMotion,animateTransform,circle,clipPath,color-profile,defs,desc,discard,ellipse,feBlend,feColorMatrix,feComponentTransfer,feComposite,feConvolveMatrix,feDiffuseLighting,feDisplacementMap,feDistantLight,feDropShadow,feFlood,feFuncA,feFuncB,feFuncG,feFuncR,feGaussianBlur,feImage,feMerge,feMergeNode,feMorphology,feOffset,fePointLight,feSpecularLighting,feSpotLight,feTile,feTurbulence,filter,foreignObject,g,hatch,hatchpath,image,line,linearGradient,marker,mask,mesh,meshgradient,meshpatch,meshrow,metadata,mpath,path,pattern,polygon,polyline,radialGradient,rect,set,solidcolor,stop,switch,symbol,text,textPath,title,tspan,unknown,use,view,
   annotation,annotation-xml,maction,maligngroup,malignmark,math,menclose,merror,mfenced,mfrac,mfraction,mglyph,mi,mlabeledtr,mlongdiv,mmultiscripts,mn,mo,mover,mpadded,mphantom,mprescripts,mroot,mrow,ms,mscarries,mscarry,msgroup,msline,mspace,msqrt,msrow,mstack,mstyle,msub,msubsup,msup,mtable,mtd,mtext,mtr,munder,munderover,none,semantics`.split(/[\s,]+/).filter(tag => tag.length > 0),
)

function isNode(value: unknown): value is Node {
  return value !== null && typeof value === 'object' && typeof (value as { readonly type?: unknown }).type === 'string'
}

function walkNode(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value)
      walkNode(item, visit)
    return
  }
  if (!isNode(value))
    return
  visit(value)
  for (const key in value) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end' || key === 'type')
      continue
    walkNode((value as Node & Record<string, unknown>)[key], visit)
  }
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

function stringValue(node: Node): string | undefined {
  const value = unwrapNode(node)
  if (value.type === 'Literal' && typeof value.value === 'string')
    return value.value
  return undefined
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

function hasDynamicKeys(object: ObjectExpression): boolean {
  return object.properties.some(property => property.type === 'SpreadElement' || (property.type === 'Property' && property.computed))
}

function scopeOfCall(args: readonly Node[], hasLocalBlock: boolean): ComposerScope {
  const first = args[0]
  if (!first)
    return hasLocalBlock ? 'local' : 'global'
  const arg = unwrapNode(first)
  if (arg.type !== 'ObjectExpression')
    return 'unknown'
  if (arg.properties.length === 0)
    return hasLocalBlock ? 'local' : 'global'
  const value = objectProperty(arg, 'useScope')
  if (value !== undefined) {
    const scope = stringValue(value)
    return scope === 'local' || scope === 'global' || scope === 'parent' || scope === 'isolated'
      ? scope
      : 'unknown'
  }
  return hasDynamicKeys(arg)
    ? 'unknown'
    : 'local'
}

function behaviorOfScopes(scopes: readonly ComposerScope[]): ComponentBehavior {
  const composerUnknown = scopes.includes('unknown')
  return {
    registersLocal: scopes.includes('local'),
    composerUnknown,
    activatesGlobalBlock: composerUnknown || scopes.includes('global'),
  }
}

interface UseI18nReferences {
  readonly callees: ReadonlySet<string>
  readonly namespaces: ReadonlySet<string>
}

function useI18nReferences(programs: readonly Program[]): UseI18nReferences {
  const callees = new Set(['useI18n'])
  const namespaces = new Set<string>()
  for (const program of programs) {
    for (const statement of program.body) {
      if (statement.type !== 'ImportDeclaration' || statement.source.value !== 'vue-i18n')
        continue
      for (const specifier of statement.specifiers) {
        if (specifier.type === 'ImportNamespaceSpecifier') {
          namespaces.add(specifier.local.name)
          continue
        }
        if (specifier.type !== 'ImportSpecifier')
          continue
        const imported = specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : specifier.imported.value
        if (imported === 'useI18n')
          callees.add(specifier.local.name)
      }
    }
  }
  return { callees, namespaces }
}

function isUseI18nCallee(callee: Node, references: UseI18nReferences): boolean {
  if (callee.type === 'Identifier')
    return references.callees.has(callee.name)
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || !references.namespaces.has(callee.object.name))
    return false
  const property = callee.property
  if (property.type === 'Identifier')
    return property.name === 'useI18n'
  return property.type === 'Literal' && property.value === 'useI18n'
}

function analyzePrograms(programs: readonly Program[], hasLocalBlock: boolean): ComponentBehavior {
  const references = useI18nReferences(programs)
  const scopes: ComposerScope[] = []
  for (const program of programs) {
    walkNode(program, (node) => {
      if (node.type !== 'CallExpression' || !isUseI18nCallee(node.callee, references))
        return
      scopes.push(scopeOfCall(node.arguments as readonly Node[], hasLocalBlock))
    })
  }
  return behaviorOfScopes(scopes)
}

const renderHelpers = new Set(['h', 'createVNode', 'jsx', 'jsxDEV'])

/** Scripts that create components outside a template cannot feed template edges into the static graph. */
function hasRenderComponentCreation(programs: readonly Program[]): boolean {
  let found = false
  for (const program of programs) {
    walkNode(program, (node) => {
      if (found)
        return
      if (node.type === 'JSXElement' || node.type === 'JSXFragment' || (node.type === 'CallExpression' && node.callee.type === 'Identifier' && renderHelpers.has(node.callee.name)))
        found = true
    })
  }
  return found
}

function parsePrograms(parseJs: NonNullable<ReturnType<typeof loadedParser>>, scripts: readonly { readonly content: string, readonly lang: string | undefined }[]): { readonly programs: Program[], readonly complete: boolean } {
  const programs: Program[] = []
  let complete = true
  for (const script of scripts) {
    const extension = script.lang === 'tsx' || script.lang === 'jsx'
      ? 'tsx'
      : script.lang === 'ts'
        ? 'ts'
        : 'js'
    const parsed = parseJs(`script.${extension}`, script.content, {
      sourceType: 'module',
      range: false,
    })
    if (parsed.errors.length > 0)
      complete = false
    programs.push(parsed.program)
  }
  return { programs, complete }
}

/** Whether a component's global SFC block is merged into the global composer under its static composer calls. */
export function globalBlockActive(scripts: readonly { readonly content: string, readonly lang: string | undefined }[], options: {
  readonly hasLocalBlock: boolean
  readonly legacy: boolean
}): boolean {
  if (options.legacy)
    return true
  const parseJs = loadedParser()
  if (!parseJs)
    return true
  const { programs, complete } = parsePrograms(parseJs, scripts)
  // A script that cannot be parsed could build a global composer; keep the block instead of dropping messages.
  if (!complete)
    return true
  return analyzePrograms(programs, options.hasLocalBlock).activatesGlobalBlock
}

/** Whether a component has a local SFC block, given the project's globalSFCScope setting. */
export function hasLocalBlock(blocks: readonly { readonly tag: string, readonly attrs: Readonly<Record<string, string | true>> }[], allBlocksGlobal: boolean): boolean {
  if (allBlocksGlobal)
    return false
  return blocks.some((block) => {
    if (block.tag !== 'i18n')
      return false
    const attr = block.attrs.global
    return !(attr !== undefined && (attr === true || globalAttribute.test(attr)))
  })
}

interface VueComponentNode {
  readonly registersLocal: boolean
  readonly composerUnknown: boolean
  readonly complete: boolean
}

export interface VueComponentGraph {
  readonly components: ReadonlyMap<string, VueComponentNode>
  readonly parents: ReadonlyMap<string, ReadonlySet<string>>
  readonly potentialTargets: ReadonlySet<string>
}

function resolveImport(from: string, source: string, paths: ReadonlySet<string>, importConfig: VueImportConfig): { readonly target?: string, readonly matched: boolean, readonly candidates: readonly string[] } {
  const { bases, matched } = importBases(from, source, importConfig)
  const candidates = new Set<string>()
  for (const base of bases) {
    candidates.add(base)
    if (!base.endsWith('.vue'))
      candidates.add(`${base}.vue`)
    candidates.add(`${base}/index.vue`)
    if (paths.has(base)) {
      return {
        target: base,
        matched,
        candidates: [...candidates],
      }
    }
    if (!base.endsWith('.vue') && paths.has(`${base}.vue`)) {
      return {
        target: `${base}.vue`,
        matched,
        candidates: [...candidates],
      }
    }
    if (paths.has(`${base}/index.vue`)) {
      return {
        target: `${base}/index.vue`,
        matched,
        candidates: [...candidates],
      }
    }
  }
  return {
    matched,
    candidates: [...candidates],
  }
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

function defaultImportsOf(program: Program, path: string, paths: ReadonlySet<string>, importConfig: VueImportConfig, complete: { value: boolean }, importDependencies: Set<string>): Map<string, string> {
  const imports = new Map<string, string>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || typeof statement.source.value !== 'string')
      continue
    const source = statement.source.value
    const resolved = resolveImport(path, source, paths, importConfig)
    const relative = source.startsWith('.') || source.startsWith('/')
    if (!relative && !resolved.matched)
      continue
    const component = resolved.target !== undefined || source.endsWith('.vue') || source.includes('.vue/')
    if (!component)
      continue
    for (const candidate of resolved.candidates)
      importDependencies.add(candidate)
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportDefaultSpecifier')
        continue
      if (!resolved.target) {
        complete.value = false
        continue
      }
      imports.set(specifier.local.name, resolved.target)
    }
  }
  return imports
}

function registerComponentOption(object: ObjectExpression, imports: ReadonlyMap<string, string>, registered: Map<string, string>, complete: { value: boolean }): void {
  for (const property of object.properties) {
    if (property.type !== 'Property')
      continue
    const name = propertyKey(property)
    const value = unwrapNode(property.value)
    const target = name === undefined || value.type !== 'Identifier'
      ? undefined
      : imports.get(value.name)
    if (name === undefined || target === undefined) {
      complete.value = false
      continue
    }
    registered.set(name, target)
  }
}

function registerOptions(program: Program, imports: ReadonlyMap<string, string>, registered: Map<string, string>, complete: { value: boolean }): void {
  const options = optionsObjectOf(program)
  if (!options)
    return
  if (objectProperty(options, 'mixins') !== undefined || objectProperty(options, 'extends') !== undefined)
    complete.value = false
  const components = objectProperty(options, 'components')
  if (components === undefined)
    return
  const object = unwrapNode(components)
  if (object.type !== 'ObjectExpression') {
    complete.value = false
    return
  }
  registerComponentOption(object, imports, registered, complete)
}

function registrationMap(programs: readonly Program[], setup: boolean, imports: ReadonlyMap<string, string>, complete: { value: boolean }): Map<string, string> {
  const registered = new Map<string, string>()
  if (setup) {
    for (const [name, target] of imports)
      registered.set(name, target)
  }
  for (const program of programs)
    registerOptions(program, imports, registered, complete)
  return registered
}

function kebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

function matchTag(tag: string, registered: ReadonlyMap<string, string>): string | undefined {
  const exact = registered.get(tag)
  if (exact)
    return exact
  for (const [name, target] of registered) {
    if (name.toLowerCase() === tag.toLowerCase() || kebab(name) === tag)
      return target
  }
  return undefined
}

interface TemplateVisit {
  readonly children: readonly TemplateChildNode[] | undefined
  readonly owner: string
}

function visitTemplate(children: readonly TemplateChildNode[] | undefined, owner: string, visit: (node: ElementNode, owner: string) => TemplateVisit | undefined): void {
  if (!children)
    return
  for (const child of children) {
    if (typeof child !== 'object' || child.type !== 1)
      continue
    const next = visit(child, owner)
    if (next)
      visitTemplate(next.children, next.owner, visit)
  }
}

interface GraphBuildState {
  readonly parseJs: NonNullable<ReturnType<typeof loadedParser>>
  readonly baseParse: NonNullable<ReturnType<typeof loadedVueParser>>
  readonly paths: ReadonlySet<string>
  readonly allBlocksGlobal: boolean
  readonly importConfig: VueImportConfig
  readonly globalComponents: ReadonlyMap<string, string>
}

interface CachedComponent {
  readonly text: string
  readonly node: VueComponentNode
  readonly edges: readonly (readonly [parent: string, child: string])[]
  readonly complete: boolean
  readonly potentialTargets: readonly string[] | 'all'
  readonly importDependencies: readonly string[]
}

interface GraphCache {
  readonly paths: readonly string[]
  readonly allBlocksGlobal: boolean
  readonly importConfig: VueImportConfig
  readonly globalComponents: ReadonlyMap<string, string>
  readonly globalRegistryComplete: boolean
  readonly entries: ReadonlyMap<string, CachedComponent>
}

const graphCaches = new WeakMap<VueComponentGraph, GraphCache>()

function templateOwner(element: ElementNode, owner: string, state: { readonly registered: ReadonlyMap<string, string>, readonly addEdge: (parent: string, child: string) => void, readonly complete: { value: boolean }, readonly markDynamic: () => void }): string {
  const tag = element.tag
  if (tag === 'component') {
    state.markDynamic()
    state.complete.value = false
    return owner
  }
  const lower = tag.toLowerCase()
  if (vueBuiltins.has(lower) || nativeElements.has(tag))
    return owner
  const target = matchTag(tag, state.registered)
  if (target) {
    state.addEdge(owner, target)
    return target
  }
  state.complete.value = false
  return owner
}

function fastObjectFields(inner: string): string[] | undefined {
  if (inner.trim() === '')
    return []
  const fields: string[] = []
  let start = 0
  let depth = 0
  let quote: string | undefined
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!
    if (quote !== undefined) {
      if (char === '\\') {
        i++
        continue
      }
      if (char === quote)
        quote = undefined
      continue
    }
    if (char === '"' || char === '\'' || char === '`') {
      quote = char
      continue
    }
    if (char === '(' || char === '{' || char === '[') {
      depth++
      continue
    }
    if (char === ')' || char === '}' || char === ']') {
      if (depth === 0)
        return undefined
      depth--
      continue
    }
    if (char === ',' && depth === 0) {
      fields.push(inner.slice(start, i))
      start = i + 1
    }
  }
  if (quote !== undefined || depth !== 0)
    return undefined
  const tail = inner.slice(start)
  if (tail.trim() !== '')
    fields.push(tail)
  return fields
}

interface FastScopeField {
  readonly dynamic: boolean
  readonly scope?: ComposerScope
}

function fastScopeField(field: string): FastScopeField | undefined {
  const text = field.trim()
  if (text === '')
    return undefined
  if (text.startsWith('...') || text.startsWith('['))
    return { dynamic: true }
  if (/^(?:get|set|async)\s/.test(text))
    return undefined
  const match = /^(?:([a-z_$][\w$]*)|'([^']*)'|"([^"]*)")\s*(:|$|\()/i.exec(text)
  if (!match)
    return undefined
  const key = match[1] ?? match[2] ?? match[3]
  if (key !== 'useScope')
    return { dynamic: false }
  if (match[4] !== ':')
    return { dynamic: false, scope: 'unknown' }
  const value = text.slice(match[0].length).trim()
  const scope = /^(['"])(local|global|parent|isolated)\1$/.exec(value)
  if (scope)
    return { dynamic: false, scope: scope[2] as ComposerScope }
  if (value.startsWith('\'') || value.startsWith('"') || value.startsWith('('))
    return undefined
  return { dynamic: false, scope: 'unknown' }
}

function fastScope(arg: string, hasLocalBlock: boolean): ComposerScope | undefined {
  const trimmed = arg.trim()
  if (trimmed === '')
    return hasLocalBlock ? 'local' : 'global'
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}'))
    return undefined
  if (trimmed.includes('//') || trimmed.includes('/*') || /\bas\b/.test(trimmed))
    return undefined
  const fields = fastObjectFields(trimmed.slice(1, -1))
  if (!fields)
    return undefined
  if (fields.length === 0)
    return hasLocalBlock ? 'local' : 'global'
  let dynamic = false
  for (const field of fields) {
    const parsed = fastScopeField(field)
    if (!parsed)
      return undefined
    if (parsed.dynamic)
      dynamic = true
    if (parsed.scope !== undefined)
      return parsed.scope
  }
  return dynamic ? 'unknown' : 'local'
}

interface FastAttributes {
  readonly global: boolean
  readonly selfClosing: boolean
}

function skipFastSpaces(text: string, index: number): number {
  while (index < text.length && /\s/.test(text.charAt(index)))
    index++
  return index
}

function fastAttrName(attrs: string, start: number): { readonly name: string, readonly end: number } | undefined {
  let index = start
  while (index < attrs.length && !/[\s=/>]/.test(attrs.charAt(index)))
    index++
  return index === start
    ? undefined
    : {
        name: attrs.slice(start, index),
        end: index,
      }
}

function fastAttrValue(attrs: string, start: number): { readonly value: string | true, readonly end: number } | undefined {
  if (attrs.charAt(start) !== '=')
    return { value: true, end: start }
  let index = skipFastSpaces(attrs, start + 1)
  const quote = attrs.charAt(index)
  if (quote === '"' || quote === '\'') {
    const close = attrs.indexOf(quote, index + 1)
    return close < 0
      ? undefined
      : {
          value: attrs.slice(index + 1, close),
          end: close + 1,
        }
  }
  const valueStart = index
  while (index < attrs.length && !/\s/.test(attrs.charAt(index)))
    index++
  if (index === valueStart)
    return undefined
  const value = attrs.slice(valueStart, index)
  return value.includes('<')
    ? undefined
    : { value, end: index }
}

function fastAttributes(attrs: string): FastAttributes | undefined {
  let index = 0
  let global: string | true | undefined
  let selfClosing = false
  while (index < attrs.length) {
    index = skipFastSpaces(attrs, index)
    if (index >= attrs.length)
      break
    const char = attrs.charAt(index)
    if (char === '/') {
      if (attrs.slice(index).trim() !== '/')
        return undefined
      selfClosing = true
      break
    }
    if (char === '<' || char === '"' || char === '\'')
      return undefined
    const name = fastAttrName(attrs, index)
    if (!name)
      return undefined
    const value = fastAttrValue(attrs, skipFastSpaces(attrs, name.end))
    if (!value)
      return undefined
    if (name.name === 'global')
      global = value.value
    index = value.end
  }
  return {
    global: global !== undefined && (global === true || globalAttribute.test(global)),
    selfClosing,
  }
}

function tagEnd(content: string, start: number): number | undefined {
  let cursor = start + 1
  let quote: string | undefined
  while (cursor < content.length) {
    const char = content[cursor]!
    if (quote !== undefined) {
      if (char === quote)
        quote = undefined
    }
    else if (char === '"' || char === '\'') {
      quote = char
    }
    else if (char === '<') {
      return undefined
    }
    else if (char === '>') {
      return cursor
    }
    cursor++
  }
  return undefined
}

interface FastTemplateTag {
  readonly closing: boolean
  readonly selfClosing: boolean
  readonly tag: string
}

function fastTemplateTag(body: string): FastTemplateTag | undefined {
  if (body.startsWith('/')) {
    const close = /^\/([A-Z][\w-]*)\s*$/i.exec(body)
    return close
      ? {
          closing: true,
          selfClosing: false,
          tag: close[1]!,
        }
      : undefined
  }
  const selfClosing = /\/\s*$/.test(body)
  const normalized = selfClosing
    ? body.replace(/\/\s*$/, '').trim()
    : body
  const match = /^([A-Z][\w-]*)(?:\s|$)/i.exec(normalized)
  return match
    ? {
        closing: false,
        selfClosing,
        tag: match[1]!,
      }
    : undefined
}

function fastTemplateOwner(
  tag: string,
  owner: string,
  registered: ReadonlyMap<string, string>,
  edges: Map<string, readonly [parent: string, child: string]>,
  complete: { value: boolean },
): string {
  if (tag === 'component') {
    complete.value = false
    return owner
  }
  const lower = tag.toLowerCase()
  if (vueBuiltins.has(lower) || nativeElements.has(tag))
    return owner
  const target = matchTag(tag, registered)
  if (target) {
    if (owner === target)
      complete.value = false
    else
      edges.set(`${owner}\u0000${target}`, [owner, target])
    return target
  }
  complete.value = false
  return owner
}

function fastTemplateScan(content: string, path: string, registered: ReadonlyMap<string, string>): { readonly edges: readonly (readonly [parent: string, child: string])[], readonly complete: boolean } | undefined {
  if (content.includes('<template') || content.includes('<!--'))
    return undefined
  const edges = new Map<string, readonly [parent: string, child: string]>()
  const complete = { value: true }
  const stack: { readonly tag: string, readonly owner: string }[] = []
  let owner = path
  let index = 0
  while (index < content.length) {
    const start = content.indexOf('<', index)
    if (start < 0)
      break
    const end = tagEnd(content, start)
    if (end === undefined)
      return undefined
    const body = content.slice(start + 1, end).trim()
    index = end + 1
    const tag = fastTemplateTag(body)
    if (!tag)
      return undefined
    if (tag.tag.toLowerCase() === 'component')
      return undefined
    if (tag.closing) {
      const top = stack.pop()
      if (!top || top.tag !== tag.tag)
        return undefined
      owner = top.owner
      continue
    }
    const nextOwner = fastTemplateOwner(tag.tag, owner, registered, edges, complete)
    if (!tag.selfClosing) {
      stack.push({ tag: tag.tag, owner })
      owner = nextOwner
    }
  }
  return stack.length > 0
    ? undefined
    : {
        edges: [
          ...edges.values(),
        ],
        complete: complete.value,
      }
}

function fastHasLocalBlock(text: string, allBlocksGlobal: boolean): boolean | undefined {
  if (allBlocksGlobal)
    return false
  let hasLocal = false
  let index = 0
  while (index < text.length) {
    while (index < text.length && /\s/.test(text.charAt(index)))
      index++
    if (index >= text.length)
      break
    if (text.charAt(index) !== '<')
      return undefined
    if (text.startsWith('<!--', index))
      return undefined
    const end = tagEnd(text, index)
    if (end === undefined)
      return undefined
    const body = text.slice(index + 1, end)
    const nameMatch = /^([a-z][\w-]*)/i.exec(body)
    if (!nameMatch)
      return undefined
    const tag = nameMatch[1]!
    const attrs = fastAttributes(body.slice(nameMatch[0].length))
    if (!attrs)
      return undefined
    if (tag.toLowerCase() === 'i18n' && !attrs.global)
      hasLocal = true
    if (attrs.selfClosing) {
      index = end + 1
      continue
    }
    const close = new RegExp(`</${tag}\\s*>`, 'gi')
    close.lastIndex = end + 1
    const match = close.exec(text)
    if (!match)
      return undefined
    index = match.index + match[0].length
  }
  return hasLocal
}

interface FastScript {
  readonly scopes: readonly ComposerScope[]
  readonly imports: ReadonlyMap<string, string>
  readonly importDependencies: readonly string[]
}

interface FastScriptState {
  readonly scopes: ComposerScope[]
  readonly imports: Map<string, string>
  readonly importDependencies: Set<string>
  readonly callees: Set<string>
  readonly namespaces: Set<string>
}

interface FastMaskState {
  blockComment: boolean
}

interface FastSpecifiers {
  readonly defaultName: string | undefined
  readonly callees: readonly string[]
  readonly namespaces: readonly string[]
}

function fastNamedSpecifiers(inner: string): readonly string[] | undefined {
  const text = inner.trim()
  if (text === '')
    return []
  const entries = text.split(',')
  const callees: string[] = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!.trim()
    if (entry === '') {
      if (i === entries.length - 1)
        continue
      return undefined
    }
    const spec = /^([a-z_$][\w$]*)(?:\s+as\s+([a-z_$][\w$]*))?$/i.exec(entry)
    if (!spec)
      return undefined
    if (spec[1] === 'useI18n')
      callees.push(spec[2] ?? spec[1]!)
  }
  return callees
}

function fastBraceSpecifiers(text: string): FastSpecifiers | undefined {
  if (!text.endsWith('}'))
    return undefined
  const callees = fastNamedSpecifiers(text.slice(1, -1))
  return callees
    ? {
        defaultName: undefined,
        callees,
        namespaces: [],
      }
    : undefined
}

function fastNamespaceSpecifiers(text: string): FastSpecifiers | undefined {
  const namespace = /^\*\s+as\s+([a-z_$][\w$]*)$/i.exec(text)
  return namespace
    ? {
        defaultName: undefined,
        callees: [],
        namespaces: [namespace[1]!],
      }
    : undefined
}

function fastDefaultSpecifiers(text: string): FastSpecifiers | undefined {
  if (/^[a-z_$][\w$]*$/i.test(text)) {
    return {
      defaultName: text,
      callees: [],
      namespaces: [],
    }
  }
  const comma = text.indexOf(',')
  if (comma < 0)
    return undefined
  const name = text.slice(0, comma).trim()
  if (!/^[a-z_$][\w$]*$/i.test(name))
    return undefined
  const rest = fastSpecifierList(text.slice(comma + 1))
  return rest && rest.defaultName === undefined
    ? {
        defaultName: name,
        callees: rest.callees,
        namespaces: rest.namespaces,
      }
    : undefined
}

function fastSpecifierList(clause: string): FastSpecifiers | undefined {
  const text = clause.trim()
  if (text.startsWith('{'))
    return fastBraceSpecifiers(text)
  if (text.startsWith('*'))
    return fastNamespaceSpecifiers(text)
  return fastDefaultSpecifiers(text)
}

function fastComponentImport(
  path: string,
  source: string,
  defaultName: string | undefined,
  paths: ReadonlySet<string>,
  importConfig: VueImportConfig,
  state: FastScriptState,
): boolean {
  const relative = source.startsWith('.') || source.startsWith('/')
  const resolved = resolveImport(path, source, paths, importConfig)
  if (!relative && !resolved.matched)
    return true
  const component = resolved.target !== undefined || source.endsWith('.vue') || source.includes('.vue/')
  if (!component)
    return true
  for (const candidate of resolved.candidates)
    state.importDependencies.add(candidate)
  if (defaultName === undefined)
    return true
  if (resolved.target === undefined)
    return false
  state.imports.set(defaultName, resolved.target)
  return true
}

function fastImportLine(
  line: string,
  path: string,
  paths: ReadonlySet<string>,
  importConfig: VueImportConfig,
  state: FastScriptState,
): boolean {
  const trimmed = line.endsWith(';')
    ? line.slice(0, -1).trimEnd()
    : line
  if (!trimmed.startsWith('import '))
    return false
  const rest = trimmed.slice(7).trim()
  if (rest.startsWith('\'') || rest.startsWith('"')) {
    const quote = rest[0]!
    if (rest.length < 2 || !rest.endsWith(quote))
      return false
    return fastComponentImport(path, rest.slice(1, -1), undefined, paths, importConfig, state)
  }
  if (/^type\b/.test(rest))
    return false
  const fromIndex = trimmed.lastIndexOf(' from ')
  if (fromIndex < 0)
    return false
  const clause = trimmed.slice(7, fromIndex).trim()
  const sourcePart = trimmed.slice(fromIndex + 6).trim()
  if (clause === '' || clause.includes('"') || clause.includes('\''))
    return false
  const quote = sourcePart[0]
  if ((quote !== '\'' && quote !== '"') || sourcePart.length < 3 || !sourcePart.endsWith(quote))
    return false
  const specs = fastSpecifierList(clause)
  if (!specs)
    return false
  const source = sourcePart.slice(1, -1)
  if (source === 'vue-i18n') {
    for (const callee of specs.callees)
      state.callees.add(callee)
    for (const namespace of specs.namespaces)
      state.namespaces.add(namespace)
    return true
  }
  return fastComponentImport(path, source, specs.defaultName, paths, importConfig, state)
}

function fastMaskQuoted(line: string, start: number): { readonly text: string, readonly next: number } | undefined {
  const quote = line[start]!
  if (quote === '`' && line.includes('${', start))
    return undefined
  let text = ' '
  let index = start + 1
  while (index < line.length) {
    const current = line[index]!
    if (current === '\\') {
      if (index + 1 < line.length) {
        text += '  '
        index += 2
      }
      else {
        text += ' '
        index++
      }
      continue
    }
    text += ' '
    index++
    if (current === quote)
      return { text, next: index }
  }
  return undefined
}

function fastMaskLine(line: string, state: FastMaskState): string | undefined {
  let out = ''
  let index = 0
  while (index < line.length) {
    if (state.blockComment) {
      const end = line.indexOf('*/', index)
      if (end < 0)
        return out + ' '.repeat(line.length - index)
      out += ' '.repeat(end + 2 - index)
      index = end + 2
      state.blockComment = false
      continue
    }
    const char = line[index]!
    const next = line[index + 1]
    if (char === '/') {
      if (next === '/')
        return out + ' '.repeat(line.length - index)
      if (next === '*') {
        state.blockComment = true
        out += '  '
        index += 2
        continue
      }
      return undefined
    }
    if (char === '"' || char === '\'' || char === '`') {
      const masked = fastMaskQuoted(line, index)
      if (!masked)
        return undefined
      out += masked.text
      index = masked.next
      continue
    }
    out += char
    index++
  }
  return out
}

function fastClosingParen(line: string, open: number): number {
  let depth = 0
  for (let index = open; index < line.length; index++) {
    const char = line[index]!
    if (char === '(') {
      depth++
    }
    else if (char === ')') {
      depth--
      if (depth === 0)
        return index
    }
  }
  return -1
}

const fastCallPattern = /(?<![\w$.])([a-z_$][\w$]*)(?:\s*\.\s*([a-z_$][\w$]*))?\s*\(/gi

function fastIsCallee(name: string, property: string | undefined, state: FastScriptState): boolean {
  if (property === undefined)
    return state.callees.has(name)
  return property === 'useI18n' && state.namespaces.has(name)
}

function fastRecordCall(match: RegExpExecArray, masked: string, original: string, state: FastScriptState, hasLocalBlock: boolean): boolean {
  const open = match.index + match[0].length - 1
  if (/\bnew\s+$/.test(masked.slice(0, match.index)))
    return false
  const close = fastClosingParen(masked, open)
  if (close < 0)
    return false
  const scope = fastScope(original.slice(open + 1, close), hasLocalBlock)
  if (!scope)
    return false
  state.scopes.push(scope)
  return true
}

function fastHasNamespaceBracket(masked: string, namespaces: ReadonlySet<string>): boolean {
  for (const namespace of namespaces) {
    let from = 0
    while (true) {
      const at = masked.indexOf(namespace, from)
      if (at < 0)
        break
      let index = at + namespace.length
      while (/\s/.test(masked[index] ?? ''))
        index++
      if (masked[index] === '[')
        return true
      from = at + namespace.length
    }
  }
  return false
}

function fastMentionsAny(masked: string, state: FastScriptState): boolean {
  for (const name of state.callees) {
    if (masked.includes(name))
      return true
  }
  for (const name of state.namespaces) {
    if (masked.includes(name))
      return true
  }
  return false
}

function fastUnsupportedCallSyntax(masked: string, state: FastScriptState): boolean {
  if ((masked.includes('?.') || masked.includes('<')) && fastMentionsAny(masked, state))
    return true
  return fastHasNamespaceBracket(masked, state.namespaces)
}

function fastBalancedCode(lines: readonly string[]): boolean {
  const stack: string[] = []
  for (const line of lines) {
    for (const char of line) {
      if (char === '(' || char === '[' || char === '{') {
        stack.push(char)
        continue
      }
      if (char !== ')' && char !== ']' && char !== '}')
        continue
      const open = stack.pop()
      if ((char === ')' && open !== '(') || (char === ']' && open !== '[') || (char === '}' && open !== '{'))
        return false
    }
  }
  return stack.length === 0
}

function fastScanCalls(original: string, masked: string, state: FastScriptState, hasLocalBlock: boolean): boolean {
  for (const match of masked.matchAll(fastCallPattern)) {
    if (!fastIsCallee(match[1]!, match[2], state))
      continue
    if (!fastRecordCall(match, masked, original, state, hasLocalBlock))
      return false
  }
  return !fastUnsupportedCallSyntax(masked, state)
}

function fastScript(path: string, content: string, hasLocalBlock: boolean, paths: ReadonlySet<string>, importConfig: VueImportConfig): FastScript | undefined {
  if (/\b(?:export|function|class|render|createVNode|jsx|jsxDEV)\b/.test(content) || /\b(?:h|createVNode|jsx|jsxDEV)\s*\(/.test(content))
    return undefined
  const mask: FastMaskState = { blockComment: false }
  const lines = content.split('\n')
  const maskedLines: string[] = []
  for (const line of lines) {
    const masked = fastMaskLine(line, mask)
    if (masked === undefined)
      return undefined
    maskedLines.push(masked)
  }
  if (mask.blockComment || !fastBalancedCode(maskedLines))
    return undefined
  const state: FastScriptState = {
    scopes: [],
    imports: new Map(),
    importDependencies: new Set(),
    callees: new Set(['useI18n']),
    namespaces: new Set(),
  }
  for (let i = 0; i < lines.length; i++) {
    if (!maskedLines[i]!.trim().startsWith('import'))
      continue
    if (!fastImportLine(lines[i]!.trim(), path, paths, importConfig, state))
      return undefined
  }
  for (let i = 0; i < lines.length; i++) {
    const masked = maskedLines[i]!
    const trimmed = masked.trim()
    if (!trimmed || trimmed.startsWith('import'))
      continue
    if (!fastScanCalls(lines[i]!, masked, state, hasLocalBlock))
      return undefined
  }
  return {
    scopes: state.scopes,
    imports: state.imports,
    importDependencies: [...state.importDependencies],
  }
}

/** Fast path for simple SFCs without complex scripts, render helpers or unsupported template syntax. */
function fastComponent(path: string, text: string, state: GraphBuildState): CachedComponent | undefined {
  const scripts = [
    ...text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g),
  ]
  if (scripts.length > 1)
    return undefined
  const script = scripts[0]
  if (script && (/\bsrc\s*=/.test(script[1]!) || /\blang\s*=\s*['"](?:jsx|tsx)['"]/.test(script[1]!)))
    return undefined
  const templates = [
    ...text.matchAll(/<template\b([^>]*)>([\s\S]*?)<\/template>/g),
  ]
  if (templates.length > 1)
    return undefined
  const template = templates[0]
  if (template && /\b(?:lang|src)\b/.test(template[1]!))
    return undefined

  const withoutBlocks = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/g, '')
  const hasLocalBlock = fastHasLocalBlock(withoutBlocks, state.allBlocksGlobal)
  if (hasLocalBlock === undefined)
    return undefined
  const parsed = script
    ? fastScript(path, script[2]!, hasLocalBlock, state.paths, state.importConfig)
    : {
        scopes: [],
        imports: new Map<string, string>(),
        importDependencies: [],
      }
  if (!parsed)
    return undefined
  const setup = script !== undefined && /\bsetup\b/.test(script[1]!)
  if (!setup && parsed.imports.size > 0)
    return undefined
  const localRegistered = setup
    ? parsed.imports
    : new Map<string, string>()
  const registered = registrationWithGlobals(localRegistered, state.globalComponents)
  const templateScan = template
    ? fastTemplateScan(template[2]!, path, registered)
    : { edges: [], complete: true }
  if (!templateScan)
    return undefined
  const behavior = behaviorOfScopes(parsed.scopes)
  return {
    text,
    node: {
      registersLocal: behavior.registersLocal,
      composerUnknown: behavior.composerUnknown,
      complete: templateScan.complete,
    },
    edges: templateScan.edges,
    complete: templateScan.complete,
    potentialTargets: [],
    importDependencies: parsed.importDependencies,
  }
}

function registrationWithGlobals(local: ReadonlyMap<string, string>, globals: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  if (globals.size === 0)
    return local
  return new Map([
    ...globals,
    ...local,
  ])
}

function potentialTargetsFor(scriptsComplete: boolean, uncertain: boolean, imports: ReadonlyMap<string, string>, globals: ReadonlyMap<string, string>): readonly string[] | 'all' {
  if (!scriptsComplete)
    return 'all'
  if (!uncertain)
    return []
  return [
    ...new Set([
      ...imports.values(),
      ...globals.values(),
    ]),
  ]
}

function collectTemplateEdges(path: string, children: Parameters<typeof visitTemplate>[0], registered: ReadonlyMap<string, string>, complete: { value: boolean }): { readonly edges: readonly (readonly [string, string])[], readonly uncertain: boolean } {
  const edges = new Map<string, readonly [parent: string, child: string]>()
  let uncertain = false
  visitTemplate(children, path, (element, owner) => ({
    children: element.children,
    owner: templateOwner(element, owner, {
      registered,
      addEdge: (parent, child) => {
        if (parent === child)
          complete.value = false
        else
          edges.set(`${parent}\u0000${child}`, [parent, child])
      },
      complete,
      markDynamic: () => {
        uncertain = true
      },
    }),
  }))
  return {
    edges: [
      ...edges.values(),
    ],
    uncertain,
  }
}

function parseComponent(path: string, text: string, state: GraphBuildState): CachedComponent {
  const complete = { value: true }
  const sfc = parseSfc(state.baseParse, text, { consume: true })
  const { programs, complete: scriptsComplete } = parsePrograms(state.parseJs, sfc.scripts)
  const renderCreation = hasRenderComponentCreation(programs)
  const uncertain = Boolean(sfc.templateUnsupported || renderCreation)
  if (!scriptsComplete || sfc.templateUnsupported || renderCreation)
    complete.value = false
  const localBlock = hasLocalBlock(sfc.customBlocks.map(block => ({
    tag: block.type,
    attrs: block.attrs,
  })), state.allBlocksGlobal)
  const behavior = analyzePrograms(programs, localBlock)
  const imports = new Map<string, string>()
  const importDependencies = new Set<string>()
  for (const program of programs) {
    for (const [name, target] of defaultImportsOf(program, path, state.paths, state.importConfig, complete, importDependencies))
      imports.set(name, target)
  }
  const localRegistered = registrationMap(programs, sfc.scripts.some(script => script.setup), imports, complete)
  const registered = registrationWithGlobals(localRegistered, state.globalComponents)
  const collected = collectTemplateEdges(path, sfc.templateChildren, registered, complete)
  const potentialTargets = potentialTargetsFor(scriptsComplete, uncertain || collected.uncertain, imports, state.globalComponents)
  return {
    text,
    node: {
      registersLocal: behavior.registersLocal,
      composerUnknown: behavior.composerUnknown,
      complete: complete.value,
    },
    edges: collected.edges,
    complete: complete.value,
    potentialTargets,
    importDependencies: [...importDependencies],
  }
}

function buildGraphIndex(entries: ReadonlyMap<string, CachedComponent>): { readonly components: Map<string, VueComponentNode>, readonly parents: Map<string, Set<string>> } {
  const components = new Map<string, VueComponentNode>()
  const parents = new Map<string, Set<string>>()
  for (const [path, entry] of entries)
    components.set(path, entry.node)
  for (const entry of entries.values()) {
    for (const [parent, child] of entry.edges) {
      let set = parents.get(child)
      if (!set) {
        set = new Set()
        parents.set(child, set)
      }
      set.add(parent)
    }
  }
  return { components, parents }
}

function collectPotentialTargets(entries: ReadonlyMap<string, CachedComponent>, potentialAll: boolean): Set<string> {
  const targets = new Set<string>()
  let all = potentialAll
  for (const entry of entries.values()) {
    if (entry.potentialTargets === 'all') {
      all = true
    }
    else {
      for (const target of entry.potentialTargets)
        targets.add(target)
    }
  }
  if (all) {
    for (const path of entries.keys())
      targets.add(path)
  }
  return targets
}

function graphCacheReusable(previous: GraphCache | undefined, input: {
  readonly paths: readonly string[]
  readonly allBlocksGlobal: boolean
  readonly importConfig: VueImportConfig
  readonly globalComponents: ReadonlyMap<string, string>
  readonly globalRegistryComplete: boolean
}): boolean {
  return previous !== undefined
    && previous.allBlocksGlobal === input.allBlocksGlobal
    && previous.importConfig === input.importConfig
    && previous.globalComponents === input.globalComponents
    && previous.globalRegistryComplete === input.globalRegistryComplete
    && previous.paths.length === input.paths.length
    && previous.paths.every((path, index) => path === input.paths[index])
}

/** Builds the static Vue component graph from SFC imports and template component usage. */
export function buildVueComponentGraph(input: {
  readonly paths: readonly string[]
  readonly text: (path: string) => string | undefined
  readonly allBlocksGlobal: boolean
  readonly importConfig?: VueImportConfig | undefined
  readonly globalComponents?: ReadonlyMap<string, string> | undefined
  readonly globalRegistryComplete?: boolean | undefined
  readonly previous?: VueComponentGraph | undefined
}): VueComponentGraph | undefined {
  const parseJs = loadedParser()
  const baseParse = loadedVueParser()
  if (!parseJs || !baseParse)
    return undefined
  const paths = [
    ...new Set(input.paths.filter(path => path.endsWith('.vue'))),
  ].sort()
  const previous = input.previous
    ? graphCaches.get(input.previous)
    : undefined
  const importConfig = input.importConfig ?? emptyVueImportConfig
  const globalComponents = input.globalComponents ?? new Map<string, string>()
  const globalRegistryComplete = input.globalRegistryComplete ?? true
  const reusable = graphCacheReusable(previous, {
    paths,
    allBlocksGlobal: input.allBlocksGlobal,
    importConfig,
    globalComponents,
    globalRegistryComplete,
  })
  const pathSet = new Set(paths)
  const entries = new Map<string, CachedComponent>()
  const state: GraphBuildState = {
    parseJs,
    baseParse,
    paths: pathSet,
    allBlocksGlobal: input.allBlocksGlobal,
    importConfig,
    globalComponents,
  }
  let potentialAll = !globalRegistryComplete
  for (const path of paths) {
    const text = input.text(path)
    if (text === undefined) {
      potentialAll = true
      continue
    }
    const cached = reusable && previous !== undefined
      ? previous.entries.get(path)
      : undefined
    const entry = cached !== undefined && cached.text === text
      ? cached
      : fastComponent(path, text, state) ?? parseComponent(path, text, state)
    entries.set(path, entry)
  }
  const { components, parents } = buildGraphIndex(entries)
  const potentialTargets = collectPotentialTargets(entries, potentialAll)
  const graph: VueComponentGraph = {
    components,
    parents,
    potentialTargets,
  }
  graphCaches.set(graph, {
    paths,
    allBlocksGlobal: input.allBlocksGlobal,
    importConfig,
    globalComponents,
    globalRegistryComplete,
    entries,
  })
  return graph
}

/** Whether the cached graph still matches every `.vue` text and the global block mode. */
export function canReuseVueComponentGraph(
  graph: VueComponentGraph,
  paths: readonly string[],
  text: (path: string) => string | undefined,
  allBlocksGlobal: boolean,
  importConfig: VueImportConfig,
  globalComponents: ReadonlyMap<string, string>,
  globalRegistryComplete: boolean,
): boolean {
  const cache = graphCaches.get(graph)
  if (!cache
    || cache.allBlocksGlobal !== allBlocksGlobal
    || cache.importConfig !== importConfig
    || cache.globalComponents !== globalComponents
    || cache.globalRegistryComplete !== globalRegistryComplete) {
    return false
  }
  const vuePaths = [
    ...new Set(paths.filter(path => path.endsWith('.vue'))),
  ].sort()
  if (cache.paths.length !== vuePaths.length || !cache.paths.every((path, index) => path === vuePaths[index]))
    return false
  for (const path of vuePaths) {
    const entry = cache.entries.get(path)
    const value = text(path)
    if (entry === undefined) {
      if (value !== undefined)
        return false
      continue
    }
    if (entry.text !== value)
      return false
  }
  return true
}

interface ParentScopeResolution {
  readonly target: string | undefined
  readonly dependencies: readonly string[]
}

function addImportDependencies(graph: VueComponentGraph, path: string, dependencies: Set<string>): void {
  for (const dependency of graphCaches.get(graph)?.entries.get(path)?.importDependencies ?? [])
    dependencies.add(dependency)
}

function ancestorTargets(graph: VueComponentGraph, path: string, visited: ReadonlySet<string>, dependencies: Set<string>): Set<string | null> | undefined {
  dependencies.add(path)
  addImportDependencies(graph, path, dependencies)
  if (visited.has(path))
    return undefined
  const component = graph.components.get(path)
  if (!component || !component.complete || component.composerUnknown)
    return undefined
  if (component.registersLocal)
    return new Set([path])
  const parents = graph.parents.get(path)
  if (!parents || parents.size === 0)
    return new Set([null])
  const nextVisited = new Set(visited)
  nextVisited.add(path)
  const out = new Set<string | null>()
  for (const parent of parents) {
    const targets = ancestorTargets(graph, parent, nextVisited, dependencies)
    if (!targets)
      return undefined
    for (const target of targets)
      out.add(target)
  }
  return out
}

const parentScopeCache = new WeakMap<VueComponentGraph, Map<string, ParentScopeResolution>>()
const ownerScopeCache = new WeakMap<VueComponentGraph, Map<string, ParentScopeResolution>>()

/** The file layer host a `useScope: 'parent'` call in `path` reads, and the component files whose graph entries the lookup consulted. */
export function resolveParentScopeWithDependencies(graph: VueComponentGraph, path: string): ParentScopeResolution {
  let cache = parentScopeCache.get(graph)
  if (!cache) {
    cache = new Map()
    parentScopeCache.set(graph, cache)
  }
  const cached = cache.get(path)
  if (cached)
    return cached
  const result = resolveParentScopeUncached(graph, path)
  cache.set(path, result)
  return result
}

/**
 * The file layer host a template key attribute in `path` reads, such as `<i18n-t keypath>`. vue-i18n resolves it
 * through its lexical owner's composer first (the component whose template holds the tag), then that owner's parents.
 */
export function resolveOwnerScopeWithDependencies(graph: VueComponentGraph, path: string): ParentScopeResolution {
  let cache = ownerScopeCache.get(graph)
  if (!cache) {
    cache = new Map()
    ownerScopeCache.set(graph, cache)
  }
  const cached = cache.get(path)
  if (cached)
    return cached
  const result = resolveOwnerScopeUncached(graph, path)
  cache.set(path, result)
  return result
}

function resolveOwnerScopeUncached(graph: VueComponentGraph, path: string): ParentScopeResolution {
  const dependencies = new Set<string>()
  addImportDependencies(graph, path, dependencies)
  const component = graph.components.get(path)
  if (!component || component.composerUnknown) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  if (component.registersLocal) {
    return {
      target: path,
      dependencies: [...dependencies].sort(),
    }
  }
  if (!component.complete || graph.potentialTargets.has(path)) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  const parents = graph.parents.get(path)
  if (!parents || parents.size === 0) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  const visited = new Set([path])
  const targets = new Set<string | null>()
  for (const parent of parents) {
    const result = ancestorTargets(graph, parent, visited, dependencies)
    if (!result) {
      return {
        target: undefined,
        dependencies: [...dependencies].sort(),
      }
    }
    for (const target of result)
      targets.add(target)
  }
  if (targets.size !== 1) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  const [target] = targets
  return {
    target: target ?? undefined,
    dependencies: [...dependencies].sort(),
  }
}

function resolveParentScopeUncached(graph: VueComponentGraph, path: string): ParentScopeResolution {
  const dependencies = new Set<string>()
  if (graph.potentialTargets.has(path))
    return { target: undefined, dependencies: [] }
  addImportDependencies(graph, path, dependencies)
  const component = graph.components.get(path)
  if (!component || !component.complete || component.composerUnknown) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  const parents = graph.parents.get(path)
  if (!parents || parents.size === 0) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  const visited = new Set([path])
  const targets = new Set<string | null>()
  for (const parent of parents) {
    const result = ancestorTargets(graph, parent, visited, dependencies)
    if (!result) {
      return {
        target: undefined,
        dependencies: [...dependencies].sort(),
      }
    }
    for (const target of result)
      targets.add(target)
  }
  if (targets.size !== 1) {
    return {
      target: undefined,
      dependencies: [...dependencies].sort(),
    }
  }
  const [target] = targets
  return {
    target: target ?? undefined,
    dependencies: [...dependencies].sort(),
  }
}
