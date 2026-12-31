/** "another checkout (out/lib)", "2 other checkouts (.build/checkouts/a, .build/checkouts/b)". Every path
 *  is named: a person confirms that they are deleted. */
export function checkoutsText(paths: readonly string[]): string {
  return `${paths.length === 1 ? 'another checkout' : `${paths.length} other checkouts`} (${paths.join(', ')})`
}
