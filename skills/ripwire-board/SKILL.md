---
name: ripwire-board
description: Scan a repository with ripwire and produce a self-contained HTML architecture conformance board with `bb ripwire board`. Use when the user asks to visualize architecture, dependency/layer conformance, forbidden imports, lint hotspots, cycles or Go package imports as a board.
---

# Ripwire Board

`bb ripwire board` runs the installed ripwire CLI, combines `--export=cc.json`,
`--dump-graph --role=import`, `--arch`, `--lint` and `--deps` (plus `go list` + `go/parser` for Go),
and writes one self-contained HTML file. No server or external assets are needed to view it. The board opens in flat 2D by default; its optional **2.5D** button adds an isometric Canvas 2D presentation view (layers as slabs, modules nested, files extruded by Height/LOC, curved wires, PNG poster export) backed by the same data, Inspect panel and tables. Large repositories open as a viewport-fitting module overview in both modes: click a layer to focus, click a module to open its files and wires, and use the chips to go back. The sidebar page adds **Board** and **Map** tabs plus project switching with an animated loading state.
The same plugin also adds a **Ripwire** sidebar page with **Board** and **Map** tabs: the Map tab
renders ripwire's own `--html` call graph, and the board auto-detects a repository rules file
(`.ripwire.rules`, `ripwire.rules`, `ripwire.arch.rules`, `.ripwire/arch.rules`) with on-demand refresh.

## Requirements

- ripwire **>= 0.7.2** (`--dump-graph --role=import` is the edge authority for non-Go languages).
- Go files additionally use the local `go` toolchain (`go list -e -json ./...`, authoritative
  package edges, and the official `go/parser` for per-file imports via a bundled stdlib-only
  helper). If `go` or the helper is unavailable, the board falls back to ripwire's dump-graph Go
  edges and labels them package-expanded.
- Prefer the cached, sha256-verified release when no system binary is installed:

| Command | Effect |
| --- | --- |
| `bb ripwire doctor [--json] [--bin FILE]` | Show binary path/source, version, `--dump-graph`, baseline and `--html` support. |
| `bb ripwire install [--version X.Y.Z] [--force]` | Download, verify sha256 and cache a pinned ripwire release in plugin storage. |
| `bb ripwire board [root] [--rules FILE] [--out FILE] [--no-lint] [--json]` | Build the board (default root `.`; default out `./ripwire-board-<name>.html`). |
| `bb ripwire baseline [root] --rules FILE [--update]` | Write/update `.ripwire_arch_baseline` next to the repo (explicit action only). |

Optional lint pass-through to `ripwire --lint`: `--lint-select LIST`, `--lint-ignore LIST`,
`--lint-rules DIR`. Optional binary override: `--bin FILE` or `RIPWIRE_BIN`.

## Procedure

1. Run `bb ripwire doctor`; if it reports a missing or unsupported ripwire, ask before running
   `bb ripwire install` (it downloads ~15 MB from GitHub Releases).
2. If the repository has a rules file, pass it with `--rules`; otherwise build a lint/overview board
   or ask the user for their layer/allow/deny rules. Do not invent rules silently.
3. Write the artifact inside the thread workspace or thread storage, e.g.
   `bb ripwire board . --rules path/to/rules --out artifacts/ripwire-board.html`.
4. Show the board in BB with an `inline-vis` directive for that HTML file, and summarize the
   printed totals (score, errors, warnings, exceptions, warnings/notes from the engine).
5. To accept current violations as baseline only when the user asks:
   `bb ripwire baseline . --rules path/to/rules` (use `--update` to refresh an existing baseline).

## Reliability contract

- Edges for TS/JS, Python, Rust and other non-Go languages come from ripwire `--dump-graph`; the
  plugin no longer parses source imports itself, so it cannot conflict with ripwire's resolver.
- Go edges use `go list` + official `go/parser`; arch rows are folded per file without
  multiplying by package size. No regex import lexer is used. Without `go` (or if the helper
  fails), dump-graph Go edges are used and the board labels the method as package-expanded.
- External/unresolved counters for non-Go languages are heuristics from raw `--deps` specifiers
  (tsconfig alias prefixes and project module names are recognized). Go counters come from `go list`.
- If ripwire lacks `--dump-graph` the board still renders file metrics, arch and lint, but prints a
  warning on stdout and in the Methods tab that non-Go edges are missing.
