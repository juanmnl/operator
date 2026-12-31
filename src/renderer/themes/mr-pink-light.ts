import type { ITheme } from '@xterm/xterm'

// Mr Pink (Light) — the orchid/magenta identity on a near-white field. The pink
// is deepened (#a21caf) for legibility on light bg; running = green, waiting
// keeps the pink accent, compacting = amber.
export const mrPinkLightXterm: ITheme = {
  background: '#F8F6F8',
  foreground: '#2c2c2c',
  cursor: '#a21caf',
  cursorAccent: '#F8F6F8',
  selectionBackground: '#a21caf22',
  selectionForeground: undefined,
  black: '#2c2c2c',
  red: '#c0392b',
  green: '#27ae60',
  yellow: '#b8860b',
  blue: '#2563eb',
  magenta: '#be185d',
  cyan: '#0e7490',
  white: '#F8F6F8',
  brightBlack: '#6f6f78',
  brightRed: '#e74c3c',
  brightGreen: '#2ecc71',
  brightYellow: '#d4a017',
  brightBlue: '#3b82f6',
  brightMagenta: '#d6249f',
  brightCyan: '#0891b2',
  brightWhite: '#2c2c2c',
}

export const mrPinkLightVars = {
  '--bg-terminal': '#F8F6F8',
  '--bg-sidebar': '#EFEBEF',
  '--bg-surface': '#E7E1E7',
  '--fg': '#2c2c2c',
  '--fg-muted': '#777777',
  '--accent': '#a21caf',
  // Lane accents are user data (Project roster), all picked against the DARK canvas —
  // undimmed they collapse here (code #7ee787 = 1.44:1). Mixing 60% --fg into an
  // accent before drawing it as TEXT clears 4.5:1 for every default lane accent on the
  // DARKEST surface a title sits on (--bg-surface, and the sidebar's running-row tint —
  // once mixed toward --fg the dark backdrops are the hard case, not the light ones),
  // and keeps its hue. See lib/lane-color.
  '--lane-ink-blend': '70%',
  '--btn-bg': '#E1DBE1',
  '--red': '#c0392b',
  '--green': '#27ae60',
  '--yellow': '#b8860b',
  '--blue': '#2563eb',
  '--magenta': '#be185d',
  '--cyan': '#0e7490',
  // The Preview's layout-grid overlay: a hue from this palette's ANSI set, clear of its accent.
  '--grid': 'var(--yellow)',
  // Redline lines and chips over the Preview's page; the ink is checked in themes/index.test.ts.
  '--measure': 'var(--blue)',
  '--measure-ink': 'color-mix(in srgb, var(--measure) 70%, var(--fg))',
  // The Work tab's marks and chain (WorkPanel): each clears 3:1 on --bg-terminal and on
  // --bg-surface (themes/index.test.ts). A mix toward --fg where the token alone does not.
  '--work-chain': 'var(--accent)',
  '--work-warn': 'color-mix(in srgb, var(--color-warning) 80%, var(--fg))',
  '--work-error': 'var(--color-error)',
  '--work-run': 'color-mix(in srgb, var(--status-running) 75%, var(--fg))',
  /* SYNTAX INK — the code viewer's six roles, per palette.
     They exist because the ANSI tokens they used to borrow FAIL as small text on the light
     palettes. Measured against each palette's own `--bg-terminal` before the change:
     green 2.92 / 2.67 / 2.32:1, yellow 3.05 / 3.03 / 1.86:1, and on 1984-light every role
     failed — keyword 2.63, type 2.44, attr 2.07, and `--fg-muted` for comments 4.30.
     Every value below clears 4.5:1 on its own ground; the dark palettes' are the ANSI tokens
     unchanged, because those already did.
     Hue and saturation are held and only lightness moves, so a palette still reads as itself.
     NOT opacity on `--fg-muted` for comments — the token IS the recede, and stacking is the
     documented way this ink has failed before. */
  '--syn-keyword': '#be185d',
  '--syn-string': '#1c7e46',
  '--syn-number': '#8f6809',
  '--syn-type': '#2563eb',
  '--syn-attr': '#0e7490',
  '--syn-comment': '#6e6e6e',
  '--selection': '#a21caf22',
  '--border': '#d3ccd3',
  '--color-success': '#27ae60',
  '--color-error': '#c0392b',
  '--color-warning': '#b8860b',
  // Per-session status-dot bloom hues.
  '--status-running': '#27ae60',
  '--status-compacting': '#b8860b',
  '--status-waiting': '#a21caf',
  '--mcp-stdio': '#27ae60',
  '--mcp-http': '#2563eb',
  '--mcp-cloud': '#a21caf',
  '--fg-on-accent': '#F8F6F8',
  /* Panel elevation — see the dark themes. Light palettes take a SHORTER, softer shadow:
     the landing's 0.24 black at 34px blur reads as dirt on a white field, where the same
     depth cue only needs a hint. */
  '--shadow-panel': '0 6px 18px rgba(0,0,0,0.10)',
  '--panel-edge': 'color-mix(in srgb, var(--border) 85%, transparent)',
  '--overlay-subtle': 'rgba(0,0,0,0.05)',
  '--overlay-medium': 'rgba(0,0,0,0.10)',
  /* Diff ink, tuned for this light palette (see move 04). Dark greens/reds rather than the old
     shared dark-tuned pair, which drew at 1.3–1.5:1 here — a diff whose +/- lines were the least
     legible thing on screen. The row tint is 12% (not the dark palettes' 15%): the ink is dark,
     so the same alpha would wash the row grey instead of tinting it. */
  '--add-fg': '#046434',
  '--del-fg': '#aa071d',
  '--add-bg': 'color-mix(in srgb, #046434 12%, transparent)',
  '--del-bg': 'color-mix(in srgb, #aa071d 12%, transparent)',
} as const
