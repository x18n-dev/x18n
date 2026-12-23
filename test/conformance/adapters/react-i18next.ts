import type { RuntimeAdapter } from './types'
import { i18nextAdapter } from './i18next'
import { packageVersion } from './version'

export const reactI18nextAdapter: RuntimeAdapter = {
  ...i18nextAdapter,
  id: 'react-i18next',
  packageName: 'react-i18next',
  preset: 'react-i18next',
  version: packageVersion('react-i18next'),
}
