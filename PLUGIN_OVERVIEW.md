## What you get

Unofficial companion plugin for [ripwire](https://github.com/redhat-et/ripwire): a **Ripwire** sidebar page with two tabs. It covers **Go, TypeScript/JavaScript, Python and Rust**: Go package/file edges use the Go toolchain when available; TS/JS, Python and Rust imports come from ripwire's resolved import graph.

- **Board** — self-contained architecture conformance board: layer districts, LOC-sized files, forbidden imports, baselined exceptions from `ripwire --arch`, lint warnings, off-map files, cycles, external imports and pain metrics. Large repositories open in a viewport-fitting **module overview** (click a layer to focus, click a module to open its files and wires; small scopes stay file-level). Includes an optional **2.5D isometric presentation** on Canvas 2D (no WebGL or library; compact module overview for large repos; PNG poster export); **Flat 2D** stays the working default, with a **Flat 2D / 2.5D** toggle and zoom controls in both modes.
- **Map** — ripwire's native interactive call-graph map (`ripwire --html`).

Select a local BB project, auto-detect `.ripwire.rules`, `ripwire.rules`, `ripwire.arch.rules` or `.ripwire/arch.rules`, and refresh the active tab. Changing projects shows an animated loading veil and only regenerates the active view. Artifacts are cached per commit, rules file and ripwire binary; Refresh bypasses the cache.

## How it works

Consumes ripwire's native outputs (`--export`, `--dump-graph --role=import`, `--arch`, `--deps`, `--lint`, `--html`) without a custom rule dialect. For Go files, per-file imports use the standard-library `go/parser` with `go list` package data; without Go it falls back to ripwire's package-expanded Go edges. The same engine is available through `bb ripwire board` and the bundled skill.

## Inspiration

The board's concept and visual language — modules as districts, files as
buildings and forbidden imports as curved wires — were inspired by
[Tomography](https://github.com/F-ONE-Group/tomography) (MIT, F-ONE Group).
Tomography is an independent project and does not endorse this plugin; the
board here reads ripwire evidence instead.

## Requirements

- BB 0.52+ with plugin SDK 0.6.255+.
- ripwire 0.7.2+ for the board; the Map tab needs `--html` support (tested on 0.7.3). `bb ripwire doctor` reports both; `bb ripwire install` fetches pinned 0.7.3 with SHA-256 verification on Linux x64/arm64 and macOS arm64, or set `RIPWIRE_BIN`.
- Optional: Go toolchain for authoritative Go package and file edges.
- Paths resolve on the BB server host; no Python or server runtime npm dependency.
