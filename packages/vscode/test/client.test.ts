import { describe, expect, it } from 'vitest'
import { isKeyRef } from '../src/model/client'

describe('isKeyRef', () => {
  it('accepts a host file only as a string', () => {
    expect(isKeyRef({ project: 'app', key: 'title', file: 'src/Banner.vue' })).toBe(true)
    expect(isKeyRef({ project: 'app', key: 'title' })).toBe(true)
    expect(isKeyRef({ project: 'app', key: 'title', file: 1 })).toBe(false)
    expect(isKeyRef({ project: 'app', key: 'title', file: null })).toBe(false)
  })
})
