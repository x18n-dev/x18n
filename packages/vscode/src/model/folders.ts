import type { Uri } from 'vscode'

/** Workspace folders whose `x18n.enabled` is on. An empty list means the server loads nothing. */
export function loadFolders(folders: readonly { readonly uri: Uri }[] | undefined, enabled: (uri: Uri) => boolean): string[] {
  return (folders ?? []).filter(folder => enabled(folder.uri)).map(folder => folder.uri.fsPath)
}
