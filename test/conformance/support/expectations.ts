import { isDeepStrictEqual } from 'node:util'
import { expect } from 'vitest'
import { divergenceFor } from './divergences'

export interface ConformanceObservation {
  readonly capability: string
  readonly runtime: string
  readonly version?: string | undefined
  readonly caseId?: string | undefined
  readonly detail?: string | undefined
  readonly expected: unknown
  readonly x18n: unknown
  readonly runtimeValue: unknown
}

function describeFailure(observation: ConformanceObservation, message: string): string {
  return [
    message,
    `  capability: ${observation.capability}`,
    `  runtime: ${observation.runtime}${observation.version
      ? `@${observation.version}`
      : ''}`,
    ...observation.caseId
      ? [`  case: ${observation.caseId}`]
      : [],
    ...observation.detail
      ? [`  detail: ${observation.detail}`]
      : [],
  ].join('\n')
}

/**
 * Checks both conformance layers independently:
 * 1. x18n equals the normative expected result.
 * 2. x18n equals the real runtime observation.
 */
export function expectConformance(observation: ConformanceObservation): void {
  const { capability, runtime, caseId, expected, x18n, runtimeValue } = observation
  const divergence = caseId
    ? divergenceFor(capability, runtime, caseId)
    : undefined
  if (divergence) {
    expect(x18n, describeFailure(observation, `known divergence no longer differs (${divergence.reason}); remove ${caseId} from knownDivergences`)).not.toEqual(runtimeValue)
    const expectedValue = divergence.expectedMatches === 'x18n'
      ? x18n
      : runtimeValue
    expect(expectedValue, describeFailure(observation, `known divergence: ${divergence.expectedMatches} no longer matches the expected result (${divergence.reason})`)).toEqual(expected)
    return
  }

  const x18nMatchesExpected = isDeepStrictEqual(x18n, expected)
  const x18nMatchesRuntime = isDeepStrictEqual(x18n, runtimeValue)
  if (x18nMatchesExpected && x18nMatchesRuntime)
    return

  if (!x18nMatchesExpected) {
    const message = x18nMatchesRuntime
      ? 'x18n bug or stale expectation: x18n matches the runtime, but both differ from the expected result'
      : isDeepStrictEqual(runtimeValue, expected)
        ? 'x18n bug: x18n differs from the expected result'
        : 'x18n bug: x18n differs from both the expected result and the runtime'
    expect(x18n, describeFailure(observation, message)).toEqual(expected)
    return
  }

  expect(runtimeValue, describeFailure(observation, 'runtime drift or bug: x18n matches the expected result, but the runtime differs')).toEqual(expected)
}
