import type { MessageCase } from './corpus/messages'
import { describe, expect, it } from 'vitest'
import { adapters } from './adapters'
import { messageCases } from './corpus/messages'
import { divergenceFor } from './support/divergences'
import { fixtureProject } from './support/project'

function supports(adapter: (typeof adapters)[number], messageCase: MessageCase): boolean {
  if (messageCase.family !== undefined && messageCase.family !== adapter.family)
    return false
  if (messageCase.capability === 'syntax' && !adapter.supportsSyntaxValidation)
    return false
  return true
}

const cases = adapters.flatMap(adapter => messageCases
  .filter(messageCase => supports(adapter, messageCase))
  .map(messageCase => ({
    adapter,
    messageCase,
    id: `${adapter.id} / ${messageCase.id}`,
  })))

describe.each(cases)('$id', ({ adapter, messageCase }) => {
  async function setup() {
    const locale = messageCase.locale ?? 'en'
    const fixture = {
      sourceLocale: locale,
      locales: [locale],
      fallbackLocale: false as const,
      messages: {
        [locale]: {
          message: messageCase.message,
        },
      },
    }
    const project = await fixtureProject(adapter, fixture)
    const runtime = await adapter.create(fixture)
    return { locale, project, runtime }
  }

  function describeFailure(message: string): string {
    return [
      message,
      `  runtime: ${adapter.id}@${adapter.version}`,
      `  case: ${messageCase.id}`,
      `  message: ${JSON.stringify(messageCase.message)}`,
    ].join('\n')
  }

  function expectConformance(x18nValue: unknown, runtimeValue: unknown, message: string): void {
    const divergence = divergenceFor(messageCase.capability, adapter.id, messageCase.id)
    if (divergence) {
      expect(x18nValue, describeFailure(`known divergence no longer differs (${divergence.reason}); remove it from knownDivergences`)).not.toEqual(runtimeValue)
      return
    }
    expect(x18nValue, describeFailure(message)).toEqual(runtimeValue)
  }

  it(`${messageCase.capability} matches the runtime`, async () => {
    const { locale, project, runtime } = await setup()
    const parsed = adapter.parseMessage(messageCase.message, locale)

    if (messageCase.capability === 'placeholders') {
      const names = [
        ...new Set(project.placeholderSyntaxes
          .filter(syntax => adapter.placeholderSyntaxIds.includes(syntax.id))
          .flatMap(syntax => syntax.find(messageCase.message))
          .map(placeholder => placeholder.name)),
      ].sort()
      expect(parsed.placeholders, describeFailure('runtime parser did not report placeholders')).toBeDefined()
      const runtimeNames = [
        ...new Set(parsed.placeholders ?? []),
      ].sort()
      expectConformance(names, runtimeNames, 'placeholder names differ')
      return
    }

    if (messageCase.capability === 'static') {
      const staticText = project.staticText('message', locale)
      expect(staticText, describeFailure('x18n could not resolve a static message')).toBeDefined()
      const rendered = runtime.render({ key: 'message', locale })
      expect(rendered.error, describeFailure('runtime failed to render')).toBeUndefined()
      expect(rendered.missing, describeFailure('runtime reported a missing message')).toBe(false)
      expectConformance(staticText?.value, rendered.text, 'static text differs')
      return
    }

    const invalid = project.analyze().diagnostics.some(diagnostic => diagnostic.code === 'invalid-syntax' && diagnostic.key === 'message')
    const x18nValid = !invalid
    expect(parsed.valid, describeFailure('runtime parser did not report syntax validity')).toBeDefined()
    expectConformance(x18nValid, Boolean(parsed.valid), 'syntax validity differs')
  })
})
