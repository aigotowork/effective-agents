# Effective Agents Design System — Obsidian Telemetry Instrument

## Visual Direction

**Obsidian Telemetry Instrument** pairs Linear/Raycast-grade dark surface craft with real-time execution telemetry instrumentation. Every surface is built on deep carbon layers (`#07090D` → `#0D1117` → `#131923`), 1px hairline borders with subtle top specular highlights, a restrained micro dot-grid field, and tight typographic hierarchy.

## Color Palette

| Token | Dark (Default) | Light (Paper Precision) | Role |
| --- | --- | --- | --- |
| `--ea-bg` | `#07090D` | `#F7F8FA` | Root canvas with micro dot-grid |
| `--ea-surface` | `#0D1117` | `#FFFFFF` | Primary instrument panels |
| `--ea-surface-2` | `#131923` | `#F1F3F7` | Nested console & table rows |
| `--ea-ink` | `#F3F5F8` | `#0E1116` | Primary text & headlines |
| `--ea-ink-muted` | `#9AA4B2` | `#4E5968` | Body copy & descriptions |
| `--ea-ink-subtle` | `#7A8596` | `#5C6776` | Metadata, axis labels, table headers |
| `--ea-emerald` | `#22D399` | `#0D8A63` | High-density batching & KV-Cache hit |
| `--ea-amber` | `#FF6B3D` | `#C93B18` | Circuit breaker trigger & anti-pattern alert |
| `--ea-cyan` | `#56A8FF` | `#1769C8` | Parallel write rails & active selection |
| `--ea-border` | `rgba(255, 255, 255, 0.08)` | `rgba(14, 17, 22, 0.10)` | Structural 1px hairlines |

## Typography

- **UI & Display**: `Inter` (self-hosted variable WOFF2) + system CJK sans (`PingFang SC`, `Noto Sans SC`). Display H1 restrained to `clamp(2.35rem, 4.1vw, 3.5rem)` with `-0.03em` tracking.
- **Telemetry & Code**: `JetBrains Mono` (self-hosted variable WOFF2) with `font-variant-numeric: tabular-nums`.

## Brand Mark

Three precision angled parallel rails converging through a crisp optical gate into a single forward vector (`site/brand/mark.svg`), accented by an emerald cache node and a vermilion-orange breaker cut. Frameless, optically balanced, legible from `16×16` favicon to presentation scale.
