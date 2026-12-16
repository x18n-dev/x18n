/** The address of a key's detail page. A component's own message carries the file that owns it. */
export function keyRoute(key: string, file?: string | undefined): string {
  return `/keys/${encodeURIComponent(key)}${file === undefined
    ? ''
    : `?file=${encodeURIComponent(file)}`}`
}

/** One identity per message: the file that owns it and the key, so two layers stay two rows. */
export function keyIdentity(key: string, file?: string | undefined): string {
  return file === undefined
    ? key
    : `${file}\u0000${key}`
}
