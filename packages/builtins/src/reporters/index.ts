import type { ReporterLoader } from '@x18n/core'

/** Reporters by id. Each is also its own module, `@x18n/builtins/reporters/<id>`. */
export const reporters: { readonly [id: string]: ReporterLoader } = {
  'x18n:pretty': () => import('./pretty'),
  'x18n:json': () => import('./json'),
  'x18n:markdown': () => import('./markdown'),
  'x18n:github': () => import('./github'),
  'x18n:sarif': () => import('./sarif'),
}
