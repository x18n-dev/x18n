import { defineConfig } from '@x18n/core'

export default defineConfig({
  projects: ['apps/*'],
  sourceLocale: 'en',
  checks: { 'x18n:unused-key': 'error' },
})
