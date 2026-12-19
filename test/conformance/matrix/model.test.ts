import { describe, expect, it } from 'vitest'
import { checkMatrix } from './model'

function noop(): void {}

function baseMatrix() {
  return {
    id: 'demo',
    axes: [
      {
        id: 'a',
        values: ['a1', 'a2'],
      },
      {
        id: 'b',
        values: ['b1', 'b2'],
      },
    ],
  }
}

describe('checkMatrix', () => {
  it('validates a catalog without requiring every combination', () => {
    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a1', b: 'b1' },
          run: noop,
        },
      ],
    })).not.toThrow()

    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'nope', b: 'b1' },
          run: noop,
        },
      ],
    })).toThrow(/unknown value "nope" to axis "a"/)
  })

  it('accepts a complete matrix with one case per cell', () => {
    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a1', b: 'b1' },
          run: noop,
        },
        {
          id: '2',
          at: { a: 'a1', b: 'b2' },
          run: noop,
        },
        {
          id: '3',
          at: { a: 'a2', b: 'b1' },
          run: noop,
        },
        {
          id: '4',
          at: { a: 'a2', b: 'b2' },
          run: noop,
        },
      ],
      coverage: 'complete',
    })).not.toThrow()
  })

  it('reports an uncovered cell', () => {
    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a1', b: 'b1' },
          run: noop,
        },
        {
          id: '2',
          at: { a: 'a1', b: 'b2' },
          run: noop,
        },
        {
          id: '3',
          at: { a: 'a2', b: 'b1' },
          run: noop,
        },
      ],
      coverage: 'complete',
    })).toThrow(/uncovered cell: a=a2, b=b2/)
  })

  it('accounts for cells with a partial exclusion and rejects a case that conflicts with it', () => {
    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a1', b: 'b1' },
          run: noop,
        },
        {
          id: '2',
          at: { a: 'a1', b: 'b2' },
          run: noop,
        },
      ],
      exclusions: [
        {
          when: { a: 'a2' },
          kind: 'unsupported',
          reason: 'not implemented',
        },
      ],
      coverage: 'complete',
    })).not.toThrow()

    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a2', b: 'b1' },
          run: noop,
        },
      ],
      exclusions: [
        {
          when: { a: 'a2' },
          kind: 'unsupported',
          reason: 'not implemented',
        },
      ],
      coverage: 'complete',
    })).toThrow(/conflicts with exclusion #1/)
  })

  it('checks only that every axis value appears when coverage is values', () => {
    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a1', b: 'b1' },
          run: noop,
        },
        {
          id: '2',
          at: { a: 'a2', b: 'b2' },
          run: noop,
        },
      ],
      coverage: 'values',
    })).not.toThrow()

    expect(() => checkMatrix({
      ...baseMatrix(),
      cases: [
        {
          id: '1',
          at: { a: 'a1', b: 'b1' },
          run: noop,
        },
      ],
      coverage: 'values',
    })).toThrow(/axis value "a=a2" appears in no case or exclusion/)
  })
})
