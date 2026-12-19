import { describe, expect, it } from 'vitest'
import { expectConformance } from './expectations'

const context = {
  capability: 'demo',
  runtime: 'demo-runtime',
  version: '1.0.0',
  detail: 'demo case',
}

describe('expectConformance', () => {
  it('passes when x18n matches both the expected result and the runtime', () => {
    expect(() => expectConformance({
      ...context,
      expected: 'value',
      x18n: 'value',
      runtimeValue: 'value',
    })).not.toThrow()
  })

  it('reports runtime drift when x18n matches expected but the runtime differs', () => {
    expect(() => expectConformance({
      ...context,
      expected: 'value',
      x18n: 'value',
      runtimeValue: 'changed',
    })).toThrow(/runtime drift or bug/)
  })

  it('reports an x18n bug when x18n matches the runtime but both differ from expected', () => {
    expect(() => expectConformance({
      ...context,
      expected: 'value',
      x18n: 'wrong',
      runtimeValue: 'wrong',
    })).toThrow(/x18n bug or stale expectation/)
  })

  it('reports an x18n bug when x18n differs from expected and the runtime matches expected', () => {
    expect(() => expectConformance({
      ...context,
      expected: 'value',
      x18n: 'wrong',
      runtimeValue: 'value',
    })).toThrow(/x18n bug: x18n differs from the expected result/)
  })

  it('reports an x18n bug when x18n differs from both expected and the runtime', () => {
    expect(() => expectConformance({
      ...context,
      expected: 'value',
      x18n: 'wrong',
      runtimeValue: 'other',
    })).toThrow(/x18n differs from both the expected result and the runtime/)
  })
})

describe('expectConformance with a known divergence', () => {
  const divergenceContext = {
    capability: 'plural',
    runtime: 'next-international',
    caseId: 'plural-next-international-zero',
  }

  it('passes when the sides still differ and the recorded expected side matches expected', () => {
    expect(() => expectConformance({
      ...divergenceContext,
      expected: ['one', 'other'],
      x18n: ['one', 'other'],
      runtimeValue: ['one', 'other', 'zero'],
    })).not.toThrow()
  })

  it('fails when the known divergence no longer differs', () => {
    expect(() => expectConformance({
      ...divergenceContext,
      expected: ['one', 'other'],
      x18n: ['one', 'other', 'zero'],
      runtimeValue: ['one', 'other', 'zero'],
    })).toThrow(/known divergence no longer differs/)
  })

  it('fails when the recorded expected side no longer matches expected', () => {
    expect(() => expectConformance({
      ...divergenceContext,
      expected: ['one', 'other'],
      x18n: ['one'],
      runtimeValue: ['one', 'other', 'zero'],
    })).toThrow(/known divergence: x18n no longer matches the expected result/)
  })
})
