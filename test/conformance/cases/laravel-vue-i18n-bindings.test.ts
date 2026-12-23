import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { I18n } from 'laravel-vue-i18n'
import laravelI18n from 'laravel-vue-i18n/vite'
import { describe, expect, it } from 'vitest'
import { effectScope } from 'vue'

function hook<T>(value: unknown): T {
  return (typeof value === 'function'
    ? value
    : (value as { handler: unknown }).handler) as T
}

describe('laravel-vue-i18n bindings', () => {
  it('generates php locale files through the Vite plugin', () => {
    const root = mkdtempSync(join(tmpdir(), 'x18n-laravel-vite-'))
    try {
      mkdirSync(join(root, 'lang', 'en'), { recursive: true })
      writeFileSync(join(root, 'lang', 'en', 'messages.php'), [
        '<?php',
        'return [',
        '  \'greeting\' => \'Hello\',',
        '  \'nested\' => [\'key\' => \'Nested\'],',
        '];',
        '',
      ].join('\n'))

      const plugin = laravelI18n('lang')
      const config = hook<() => { define?: Record<string, boolean> }>(plugin.config)
      expect(config()).toEqual({
        define: {
          'process.env.LARAVEL_VUE_I18N_HAS_PHP': true,
          'import.meta.env.VITE_LARAVEL_VUE_I18N_HAS_PHP': true,
        },
      })
      const configResolved = hook<(config: { root: string, command: string, build: { watch: boolean } }) => void>(plugin.configResolved)
      configResolved({
        root,
        command: 'build',
        build: { watch: false },
      })
      const buildStart = hook<() => void>(plugin.buildStart)
      buildStart()
      const generated = join(root, 'lang', 'php_en.json')
      expect(existsSync(generated)).toBe(true)
      expect(JSON.parse(readFileSync(generated, 'utf8'))).toEqual({
        'messages.greeting': 'Hello',
        'messages.nested.key': 'Nested',
      })

      const closeBundle = hook<() => void>(plugin.closeBundle)
      closeBundle()
      expect(existsSync(generated)).toBe(false)
    }
    finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('updates reactive wTrans and wTransChoice values after loading a locale', async () => {
    I18n.loaded = []
    const maps: Record<string, Record<string, string>> = {
      en: {
        greeting: 'Hello :name',
        choice: 'one item|many items',
      },
      fr: {
        greeting: 'Bonjour :name',
        choice: 'un article|plusieurs articles',
      },
    }
    const instance = new I18n({
      lang: 'en',
      fallbackLang: 'en',
      resolve: (lang: string) => maps[lang] ?? {},
    })
    const scope = effectScope()
    const greeting = scope.run(() => instance.wTrans('greeting', { name: 'Ada' }))
    const choice = scope.run(() => instance.wTransChoice('choice', 2))
    expect(greeting?.value).toBe('Hello Ada')
    expect(choice?.value).toBe('many items')

    await expect(instance.loadLanguageAsync('fr')).resolves.toBe('fr')
    expect(instance.getCurrentLanguage().value).toBe('fr')
    expect(greeting?.value).toBe('Bonjour Ada')
    expect(choice?.value).toBe('plusieurs articles')
    scope.stop()
    I18n.loaded = []
  })
})
