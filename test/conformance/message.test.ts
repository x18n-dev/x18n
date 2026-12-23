import type { MessageCase } from './corpus/messages'
import { describe, expect, it } from 'vitest'
import { adapters } from './adapters'
import { messageCases } from './corpus/messages'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'
import { createRuntime } from './support/runtime'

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
    const runtime = await createRuntime(adapter, fixture)
    return { locale, project, runtime }
  }

  const detail = `message: ${JSON.stringify(messageCase.message)}`
  const describeFailure = (message: string): string => [
    message,
    `  runtime: ${adapter.id}@${adapter.version}`,
    `  case: ${messageCase.id}`,
    `  ${detail}`,
  ].join('\n')

  it(`${messageCase.capability} matches expected and the runtime`, async () => {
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
      expectConformance({
        capability: 'placeholders',
        runtime: adapter.id,
        version: adapter.version,
        caseId: messageCase.id,
        detail,
        expected: messageCase.expected,
        x18n: names,
        runtimeValue: runtimeNames,
      })
      return
    }

    if (messageCase.capability === 'static') {
      const staticText = project.staticText('message', locale)
      expect(staticText, describeFailure('x18n could not resolve a static message')).toBeDefined()
      const rendered = await runtime.render({ key: 'message', locale })
      expect(rendered.error, describeFailure('runtime failed to render')).toBeUndefined()
      expect(rendered.missing, describeFailure('runtime reported a missing message')).toBe(false)
      expectConformance({
        capability: 'static',
        runtime: adapter.id,
        version: adapter.version,
        caseId: messageCase.id,
        detail,
        expected: messageCase.expected,
        x18n: staticText?.value,
        runtimeValue: rendered.text,
      })
      return
    }

    const invalid = project.analyze().diagnostics.some(diagnostic => diagnostic.code === 'x18n:invalid-syntax' && diagnostic.key === 'message')
    const x18nValid = !invalid
    expect(parsed.valid, describeFailure('runtime parser did not report syntax validity')).toBeDefined()
    expectConformance({
      capability: 'syntax',
      runtime: adapter.id,
      version: adapter.version,
      caseId: messageCase.id,
      detail,
      expected: messageCase.expected,
      x18n: x18nValid,
      runtimeValue: Boolean(parsed.valid),
    })
  })
})
