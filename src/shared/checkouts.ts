/** "another checkout (out/lib)", "2 other checkouts (.build/a, .build/b) and another checkout with uncommitted
 *  changes (node_modules/c)". Every path is named: a person confirms that they are deleted. */
export function checkoutsText(paths: readonly string[], changed: readonly string[] = []): string {
  const named = (of: readonly string[], what: string) => (of.length ? [`${of.length === 1 ? 'another checkout' : `${of.length} other checkouts`}${what} (${of.join(', ')})`] : [])
  return [...named(paths, ''), ...named(changed, ' with uncommitted changes')].join(' and ')
}
