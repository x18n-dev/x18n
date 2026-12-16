import { describe, expect, it } from 'vitest'
import { isComposing } from '../app/keyboard'

describe('isComposing', () => {
  it('treats the Enter that ends an IME composition as composition', () => {
    expect(isComposing({ isComposing: true, keyCode: 229 })).toBe(true)
  })

  it('treats the keyCode 229 keydown Safari sends after compositionend as composition', () => {
    expect(isComposing({ isComposing: false, keyCode: 229 })).toBe(true)
  })

  it('lets a plain Enter or Escape through', () => {
    expect(isComposing({ isComposing: false, keyCode: 13 })).toBe(false)
    expect(isComposing({ isComposing: false, keyCode: 27 })).toBe(false)
  })
})
