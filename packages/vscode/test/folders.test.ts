import type { Uri } from 'vscode'
import { describe, expect, it } from 'vitest'
import { folderEnabled, loadFolders } from '../src/model/folders'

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

function configuration(value: boolean): { get: (section: string, defaultValue: boolean) => boolean } {
  return {
    get: () => value,
  }
}

function configs(byFolder: Record<string, boolean>, window: boolean): (target: Uri | null) => { get: (section: string, defaultValue: boolean) => boolean } {
  return (target) => {
    const value = target === null
      ? window
      : byFolder[target.fsPath] ?? window
    return configuration(value)
  }
}

describe('folderEnabled', () => {
  it('reads the folder value', () => {
    const config = configs({ '/work/other': false }, true)
    expect(folderEnabled(config, uri('/work/other'))).toBe(false)
    expect(folderEnabled(config, uri('/work/web'))).toBe(true)
  })

  it('reads the window value when no folder is given', () => {
    expect(folderEnabled(configs({}, false), null)).toBe(false)
  })
})
