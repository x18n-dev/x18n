import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

/** The installed version of a runtime package, read from the package.json next to its entry. */
export function packageVersion(name: string): string {
  const resolved = require.resolve(name)
  let dir = dirname(resolved)
  while (true) {
    const file = join(dir, 'package.json')
    if (existsSync(file)) {
      const pkg: { name?: string, version?: string } = JSON.parse(readFileSync(file, 'utf8'))
      if (pkg.name === name && pkg.version)
        return pkg.version
    }
    const parent = dirname(dir)
    if (parent === dir)
      throw new Error(`Cannot find package.json for ${name}`)
    dir = parent
  }
}
