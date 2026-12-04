import type { Uri } from 'vscode'

/** The bit of a VS Code configuration `folderEnabled` reads. */
export interface EnabledConfiguration {
  get: (section: string, defaultValue: boolean) => boolean
}

/** `x18n.enabled` for one folder, or for the window when no folder is given. */
export function folderEnabled(config: (uri: Uri | null) => EnabledConfiguration, uri: Uri | null): boolean {
  return config(uri).get('enabled', true)
}

/** Workspace folders whose `x18n.enabled` is on. An empty list means the server loads nothing. */
export function loadFolders(folders: readonly { readonly uri: Uri }[] | undefined, enabled: (uri: Uri) => boolean): string[] {
  return (folders ?? []).filter(folder => enabled(folder.uri)).map(folder => folder.uri.fsPath)
}
