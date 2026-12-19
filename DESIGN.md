# Effective Agents Design System — Swiss Technical Broadsheet

## Visual Direction

**Swiss Technical Broadsheet** replaces dark-mode neon dashboards with the tactile precision of an archival engineering specification sheet. Built on warm rag-paper ground (`#F5F2EB`) with deep ink (`#141618`), 1px structural hairlines, asymmetric 12-column editorial grids, and restrained technical print inks—Signal Vermilion (`#D14324`), Drafting Cobalt (`#1D4ED8`), and Viridian (`#157A57`). A toggleable **Graphite Plate** dark mode (`#111315`) preserves identical contrast ratios and structural clarity.

## Color Palette

| Token | Light (Default · Rag Paper) | Dark (Graphite Plate) | Role |
| --- | --- | --- | --- |
| `--ea-bg` | `#F5F2EB` | `#111315` | Root editorial canvas |
| `--ea-surface` | `#FBF9F4` | `#181B1F` | Primary interactive sheets & panels |
| `--ea-surface-2` | `#ECE7DC` | `#20242A` | Recessed rails, code frames, table headers |
| `--ea-ink` | `#141618` | `#EFECE4` | Primary headlines & body copy |
| `--ea-ink-muted` | `#4A4F55` | `#A7ADB5` | Secondary descriptions |
| `--ea-ink-subtle` | `#666C73` | `#838A93` | Axis labels, metadata, captions |
| `--ea-vermilion` | `#D14324` | `#F06444` | Primary CTA, L2 circuit breaker, active indicator |
| `--ea-cobalt` | `#1D4ED8` | `#6CA4FF` | Parallel batch rails, Flow active state, links |
| `--ea-viridian` | `#157A57` | `#34D399` | Verified pass, batch exemption, KV-friendly prefix |
| `--ea-border` | `rgba(20, 22, 24, 0.14)` | `rgba(239, 236, 228, 0.14)` | Structural 1px architectural hairlines |

## Typography

- **Display & Headings**: `IBM Plex Sans` (700, self-hosted WOFF2) + `PingFang SC` / `Noto Sans SC`, tight tracking (`-0.03em`), strong weight contrast.
- **Condensed Numerals & Indices**: `Barlow Condensed` (700/800, self-hosted WOFF2) with `tabular-nums` for benchmark figures and step counters.
- **Body**: `IBM Plex Sans` (self-hosted WOFF2) + CJK sans, 65–72ch comfortable reading measure.
- **Code & Commands**: `IBM Plex Mono` / `JetBrains Mono` (self-hosted WOFF2) with `font-variant-numeric: tabular-nums`.

## Layout & Craft Principles

- Structural hairlines and asymmetric columns instead of repetitive equal-sized card grids.
- Zero gradient text, zero eyebrow kickers above headings, zero decorative blur blobs.
- Every interactive panel demonstrates real plugin mechanics: orthogonal `Profile × Flow` stack composer, playable trace comparator, and runtime anti-pattern inspector.
