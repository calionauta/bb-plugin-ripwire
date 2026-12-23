## What you get

Ripwire Board & Map is an unofficial companion plugin for [ripwire](https://github.com/redhat-et/ripwire). It adds a **Ripwire** sidebar page with two tabs:

- **Board** — a self-contained architecture conformance board: layer districts, files sized by lines of code, forbidden imports and baselined exceptions from `ripwire --arch`, lint warnings, off-map files, cycles, external imports, `propagation_cost` and pain metrics.
- **Map** — ripwire's own interactive call-graph map (`ripwire --html`) rendered in the same page with its default navigation (`#overview`, `#node/SYM/2`).

Select a local BB project, auto-detect `.ripwire.rules`, `ripwire.rules`, `ripwire.arch.rules` or `.ripwire/arch.rules`, and refresh the active tab on demand. Artifacts are cached per repository commit, rules file and ripwire binary; Refresh bypasses the cache.

## How it works

The plugin consumes ripwire's native outputs (`--export`, `--dump-graph --role=import`, `--arch`, `--deps`, `--lint`, `--html`) without a custom rule dialect. For Go files, per-file imports use the standard-library `go/parser` with `go list` package data; without Go it falls back to ripwire's package-expanded Go edges and says so. The same engine is available to agents through `bb ripwire board` and the bundled skill.

## Requirements

- BB 0.52+ with plugin SDK 0.6.255+.
- ripwire 0.7.2+ for the board; the Map tab needs `--html` support (tested on 0.7.3). `bb ripwire doctor` reports both; `bb ripwire install` downloads pinned 0.7.3 with SHA-256 verification on Linux x64/arm64 and macOS arm64, otherwise install manually or set `RIPWIRE_BIN`.
- Optional: Go toolchain for authoritative Go package and file edges.
- Paths resolve on the BB server host. No Python requirement and no server runtime npm dependency.
