/** Single-quote for a POSIX shell, mirroring `shell_quote` in lib.rs. */
export function shellQuote(a: string): string {
  return `'${a.replace(/'/g, `'\\''`)}'`
}
