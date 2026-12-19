# Effective Agents Design System — Loom × Trace Monograph

## Visual Direction

**Loom × Trace Monograph** fuses Bauhaus Jacquard textile constructivism with surgical live-session telemetry:
- **Editorial Ground (Loom Weave)**: Warm unbleached linen (`#F2ECE0`), deep indigo architectural bands (`#162149`), signal vermilion (`#D94426`), ochre gold (`#D99B26`), and forest viridian (`#1B6B49`), threaded by crisp parallel horizontal rails that visually express synchronized batch execution (zero skeuomorphic screws, gears, or fabric noise).
- **Live Telemetry Anchor (Terminal Monograph)**: A deep-indigo (`#111833`) interactive OpenCode session trace inspector with collapsible parallel-tool bursts (`7 parallel reads`, `9 parallel writes`), `KV Cache: Friendly` indicator, ephemeral `messages-tail` reminder, and tabular sparkline metrics.
- **Theme Support**: Light (Linen & Indigo, default) and Dark (Indigo Nocturne `#0E1428`).

## Color Palette

| Token | Light (Linen & Indigo) | Dark (Indigo Nocturne) | Role |
| --- | --- | --- | --- |
| `--ea-bg` | `#F2ECE0` | `#0E1428` | Root canvas |
| `--ea-surface` | `#FAF7F0` | `#151D38` | Primary content cards & panels |
| `--ea-surface-2` | `#E8E0CF` | `#1C2647` | Recessed frames & table headers |
| `--ea-indigo` | `#162149` | `#111833` | Header bar, dark trace console, strong anchors |
| `--ea-ink` | `#162149` | `#F2EFE9` | Primary headlines & copy |
| `--ea-ink-muted` | `#464E66` | `#A5B0C7` | Body descriptions |
| `--ea-vermilion` | `#D94426` | `#F26444` | Primary CTA, highlight accent, L2 breaker |
| `--ea-ochre` | `#D99B26` | `#E8B243` | Secondary metric block, GitHub accent |
| `--ea-forest` | `#1B6B49` | `#34D399` | Parallel batch pass, KV-friendly badge |

## Typography

- **Display & Body**: `IBM Plex Sans` (self-hosted WOFF2) + `PingFang SC` / `Noto Sans SC`.
- **Condensed Figures**: `Barlow Condensed` (700/800, self-hosted WOFF2) with `tabular-nums`.
- **Code & Trace**: `JetBrains Mono` / `IBM Plex Mono` (self-hosted WOFF2) with `font-variant-numeric: tabular-nums`.
