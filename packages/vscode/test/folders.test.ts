import type { Uri } from 'vscode'
import { describe, expect, it } from 'vitest'
import { loadFolders } from '../src/model/folders'

const uri = (path: string): Uri => ({ fsPath: path }) as Uri

function foldersOf(paths: readonly string[]): { readonly uri: Uri }[] {
  return paths.map(path => ({
    uri: uri(path),
  }))
}

describe('loadFolders', () => {
  it('loads every folder when each one is enabled', () => {
    expect(loadFolders(foldersOf(['/work/web', '/work/docs']), () => true)).toEqual(['/work/web', '/work/docs'])
  })

  it('drops a folder that disabled x18n', () => {
    const folders = foldersOf(['/work/web', '/work/other'])
    expect(loadFolders(folders, target => target.fsPath !== '/work/other')).toEqual(['/work/web'])
  })

  it('loads nothing when every folder disabled x18n', () => {
    expect(loadFolders(foldersOf(['/work/other']), () => false)).toEqual([])
  })

  it('loads nothing when no folder is open', () => {
    expect(loadFolders(undefined, () => true)).toEqual([])
  })
})
