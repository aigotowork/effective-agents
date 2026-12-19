# Effective Agents Design System — Loom × Trace Monograph

## Core System Principles

**Loom × Trace Monograph** applies five consistent structural rules across every section and subpage:

1. **Bipolar Canvas (Warm Linen × Deep Indigo Console)**
   - Editorial narrative, headings, and specifications live on warm unbleached linen (`#F2ECE0`) with deep indigo ink (`#162149`).
   - Illustrative traces, comparisons, code frames, and runtime guard consoles live inside deep indigo (`#0C1226` / `#101733`) with semantic emerald (`#34D399`), ochre (`#E8B243`), and vermilion (`#F26444`) signals.
2. **Architectural Spine & Geometric Blocks**
   - A continuous left-edge architectural spine (`12px` color band alternating ochre, indigo, vermilion, forest) runs down every major band.
   - Primary structural blocks use crisp square corners (`0px`) and bold solid color anchors; subtle radii (`4–6px`) are reserved strictly for interactive controls and terminal frames.
3. **Parallel Warp & Weft Threads**
   - Three-color parallel hairlines (vermilion + ochre + emerald) act as the recurring visual motif for parallel batching across the header, install slot, section dividers, and Flow rails.
4. **Alternating Section Cadence**
   - Hero (Split Linen × Indigo) → Loom Status Band → Architecture (3-Color Bauhaus Ledger) → Execution Compare (Full-Bleed Deep Indigo Stage) → Flow Rail (Linen × Indigo Split) → Runtime Guards (Deep Indigo Console) → Benchmarks (Paired Linen Ledgers).
5. **Shuttle-Weave Monogram (`site/brand/mark.svg`)**
   - Three parallel batch rails and a diagonal shuttle form an italic E. Use the full-color mark on indigo and the matching light- or dark-background wordmark for the product name.
   - The documentation and asset library share a split masthead. Three threads continue through section rules and code panels. On narrow screens the navigation sits on a second row, with the terminal below the editorial panel.

## Color Palette

| Token | Light (Linen & Indigo) | Dark (Indigo Nocturne) | Role |
| --- | --- | --- | --- |
| `--ea-bg` | `#F2ECE0` | `#0E1428` | Root editorial canvas |
| `--ea-surface` | `#FAF7F0` | `#151D38` | Elevated editorial surface |
| `--ea-surface-2` | `#E7DFD0` | `#1C2647` | Recessed frames & controls |
| `--ea-indigo` | `#162149` | `#0A1021` | Header, solid blocks, dark tables |
| `--ea-indigo-deep` | `#101733` | `#0B1124` | Full-bleed dark console stages |
| `--ea-vermilion` | `#D94426` | `#F26444` | L2 breaker, highlight |
| `--ea-action` | `#BD381E` | `#BD381E` | White-text actions and status band |
| `--ea-ochre` | `#D99B26` | `#E8B243` | Secondary anchor, L1 pacing, GitHub |
| `--ea-forest` | `#1B6B49` | `#34D399` | Parallel batch pass, KV-friendly |
