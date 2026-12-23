import type { ParseObservation, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { baseCompile } from '@intlify/message-compiler'
import { createI18n } from 'vue-i18n'
import { MISSING_VALUE } from './shared'
import { packageVersion } from './version'

interface VueNode {
  readonly type: number
  readonly key?: string
  readonly index?: number
  readonly body?: VueNode
  readonly items?: readonly VueNode[]
  readonly cases?: readonly VueNode[]
}

/** Named and list interpolations in vue-i18n's compiled AST. Linked references and literals are not placeholders. */
function vuePlaceholders(node: VueNode | undefined, found: Set<string>): void {
  if (!node)
    return
  switch (node.type) {
    // Named interpolation: {name}
    case 4:
      if (node.key)
        found.add(node.key)
      break
    // List interpolation: {0}
    case 5:
      if (node.index !== undefined)
        found.add(String(node.index))
      break
    // Resource (0), Plural (1), Message (2): recurse into children.
    case 0:
      vuePlaceholders(node.body, found)
      break
    case 1:
      for (const item of node.cases ?? [])
        vuePlaceholders(item, found)
      break
    case 2:
      for (const item of node.items ?? [])
        vuePlaceholders(item, found)
      break
  }
}

function parseMessage(message: string): ParseObservation {
  const errors: string[] = []
  try {
    const result = baseCompile(message, {
      mode: 'arrow',
      onError: error => errors.push(error.message),
    })
    const found = new Set<string>()
    vuePlaceholders(result.ast as VueNode, found)
    return {
      placeholders: [...found].sort(),
      valid: errors.length === 0,
    }
  }
  catch {
    return {
      placeholders: [],
      valid: false,
    }
  }
}

export const vueI18nAdapter: RuntimeAdapter = {
  id: 'vue-i18n',
  family: 'vue-i18n',
  packageName: 'vue-i18n',
  preset: 'vue-i18n',
  version: packageVersion('vue-i18n'),
  placeholderSyntaxIds: ['x18n:braces'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage: (message, _locale) => parseMessage(message),
  create(fixture): RuntimeInstance {
    const i18n = createI18n({
      legacy: false,
      locale: fixture.sourceLocale,
      fallbackLocale: fixture.fallbackLocale ?? false,
      messages: fixture.messages,
      missingWarn: false,
      fallbackWarn: false,
    })
    return {
      has(key, locale) {
        return i18n.global.te(key, locale)
      },
      render(query: RenderQuery): RenderResult {
        try {
          const text = String(i18n.global.t(query.key, (query.params ?? {}) as never, {
            locale: query.locale,
            default: MISSING_VALUE,
          }))
          return {
            text,
            missing: text === MISSING_VALUE,
          }
        }
        catch (error) {
          return {
            text: '',
            missing: true,
            ...(error instanceof Error
              ? { error: error.message }
              : {}),
          }
        }
      },
    }
  },
}
