import { cp, rm } from 'node:fs/promises'
import { defineConfig } from 'tsdown'

const skills = new URL('./skills/', import.meta.url)

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/presets.ts',
    'src/cli.ts',
    'src/daemon-client.ts',
  ],
  platform: 'node',
  dts: true,
  exports: {
    exclude: ['cli', 'daemon-client'],
  },
  publint: true,
  hooks: {
    // The skills live at the repo root (so `skills add x18n-dev/x18n` finds them) and ship in this package.
    'build:done': async () => {
      await rm(skills, { recursive: true, force: true })
      await cp(new URL('../../skills/', import.meta.url), skills, { recursive: true })
    },
  },
})
