# Design: Clipmaid

The locked system. Every Hallmark run reads this first and screens share it. Change it on purpose; the file is the rule.

## System
- Genre: atmospheric
- Shape of the first page: app screen (studio dashboard, library, 4-lane editor, settings)
- Theme: Midnight (dealt 1/3, seed windows-desktop-game-clipping-486c·67ba6193·2026-12-05·r0)
- Axes: dark/grotesk-sans/cool · posture: committed

## Tokens
`src/tokens.css` (`@theme static`) is the source of truth. Never emit raw hex/rgba literals or Tailwind default palette classes (`zinc-*`, `violet-*`, `emerald-*`, `amber-*`, `sky-*`, `rose-*`, `indigo-*`, `slate-*`, `black/*`, `white/*`, `text-white`, `bg-black`).

Use ONLY these utility classes:
- Surfaces: `bg-paper`, `bg-paper-2`, `bg-paper-3`, `bg-frame`, `bg-scrim`, `bg-scrim-soft`, `shadow-card`
- Ink & Rules: `text-ink`, `text-ink-2`, `text-muted`, `text-overlay-ink`, `border-rule`, `border-rule-2`, `border-muted`
- Accent & Semantic: `bg-accent`, `text-accent`, `text-accent-ink`, `border-accent`, `bg-accent-soft`, `bg-error`, `bg-error-soft`, `text-error`, `border-error`, `bg-success`, `bg-success-soft`, `text-success`, `border-success`, `bg-warning`, `bg-warning-soft`, `text-warning`, `border-warning`
- Audio Tracks: `text-track-game`, `bg-track-game`, `bg-track-game-bg`, `text-track-chat`, `bg-track-chat`, `bg-track-chat-bg`, `text-track-mic`, `bg-track-mic`, `bg-track-mic-bg`
- Clip Categories: `text-clip-gaming`, `text-clip-desktop`
- Typography: `font-display`, `font-body`, `.display-head`, `tabular-nums` (never `font-mono`, never `uppercase tracking-*` on labels <= 15px)
- Geometry: square-cut `rounded-none` everywhere (no `rounded-*` cards/pills, no gradients, no `blur-3xl` orbs, no `backdrop-blur-*`, no neon glow shadows)

## Controls & Motion
- Primary: `bg-accent text-accent-ink` · square (`rounded-none`) · 32–40px height
- Secondary: `border border-rule-2 bg-paper text-ink hover:bg-paper-3` · square
- Focus & States: rely on global `:focus-visible` in `src/index.css` (never `outline-none`); explicit `transition-colors`/`transition-opacity`/`transition-transform` (never `transition-all`); `disabled:opacity-50 disabled:cursor-not-allowed`
- Punctuation: never use `–`, `—`, or middle-dot chains (`· ... ·`); separate metadata with flex gaps or `border-l border-rule pl-2`.
