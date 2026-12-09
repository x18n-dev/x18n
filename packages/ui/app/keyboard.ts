/** The parts of a `KeyboardEvent` that tell an IME composition apart. */
interface KeyEvent {
  readonly isComposing: boolean
  readonly keyCode: number
}

/**
 * Whether a key event belongs to an IME composition, for example of Chinese, Japanese or
 * Korean text.
 *
 * On macOS, the Enter that commits the composed text and the Escape that drops it reach
 * `keydown` with `key` set to `Enter` and `Escape`, so they would save or cancel the edit.
 * On Windows the same keys arrive as `key === 'Process'` and match no handler.
 *
 * In Chromium (the VS Code webview) `isComposing` is true for that keydown. The same UI also runs
 * in any browser through `x18n ui` and `@x18n/devtools` (Vite DevTools, Nuxt DevTools, devframe
 * hubs), and Safari fires that keydown after `compositionend`, with `isComposing` false: only
 * `keyCode` 229 marks it.
 */
export function isComposing(event: KeyEvent): boolean {
  return event.isComposing || event.keyCode === 229
}
