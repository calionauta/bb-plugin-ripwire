## What you get

Unofficial companion plugin for [ripwire](https://github.com/redhat-et/ripwire): a **Ripwire** sidebar page with two tabs.

- **Board** — a self-contained architecture conformance board: layer districts, files sized by lines of code, forbidden imports and baselined exceptions from `ripwire --arch`, lint warnings, off-map files, cycles, external imports and pain metrics. It includes an optional **2.5D isometric presentation** drawn on Canvas 2D (no WebGL or library; PNG poster export) while flat 2D stays the working default.
- **Map** — ripwire's native interactive call-graph map (`ripwire --html`) in the same page.

Select a local BB project, auto-detect `.ripwire.rules`, `ripwire.rules`, `ripwire.arch.rules` or `.ripwire/arch.rules`, and refresh the active tab. Changing projects shows an animated loading veil with the target project name. Artifacts are cached per repository commit, rules file and ripwire binary; Refresh bypasses the cache.

## How it works

The plugin consumes ripwire's native outputs (`--export`, `--dump-graph --role=import`, `--arch`, `--deps`, `--lint`, `--html`) without a custom rule dialect. For Go files, per-file imports use the standard-library `go/parser` with `go list` package data; without Go it falls back to ripwire's package-expanded Go edges and says so. The same engine is available to agents through `bb ripwire board` and the bundled skill.

## Requirements

- BB 0.52+ with plugin SDK 0.6.255+.
- ripwire 0.7.2+ for the board; the Map tab needs `--html` support (tested on 0.7.3). `bb ripwire doctor` reports both; `bb ripwire install` downloads pinned 0.7.3 with SHA-256 verification on Linux x64/arm64 and macOS arm64, otherwise install manually or set `RIPWIRE_BIN`.
- Optional: Go toolchain for authoritative Go package and file edges.
- Paths resolve on the BB server host. No Python requirement and no server runtime npm dependency.
