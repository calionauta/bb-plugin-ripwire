# bb-plugin-ripwire

Architecture conformance board for BB, built on **ripwire** evidence.

![Ripwire Board screenshot — real board of this repository](docs/board.png)

The screenshot above is the live board generated from this repository itself:
[open `docs/board.html`](docs/board.html) in a browser to inspect the interactive graph and tabs.

## What it does

`bb ripwire board <root>` reads a repository through the installed `ripwire`
binary and writes one self-contained HTML file:

- **Overview** — conformance score, errors/exceptions/warnings, layer districts,
  external imports, module table (`I`, errors, warnings) and ripwire module
  metrics (`propagation_cost`, zones, top pain modules).
- **Interactive board** — layer districts and file buildings, sized by LOC and
  coloured by conformance status; filter by file or wire.
- **Deviations / Inspect / Modules** — forbidden edges, baselined exceptions,
  lint findings, per-file imports/importers/specifiers and the peeled
  `Method, definitions & limits` panel.

It is a **consumer of ripwire**, not a fork or replacement:

| Evidence | Source |
|---|---|
| Files, LOC, symbols, complexity, fan-in/out | `ripwire --export=cc.json` |
| Architecture violations, layers, rules, exceptions, Martin metrics | `ripwire --arch=<rules>` (optional `--baseline`) |
| Non-Go resolved import edges | `ripwire --dump-graph --role=import` |
| Go import edges | `go list -e -json ./...` + official `go/parser` (bundled stdlib helper) when Go is installed; otherwise `--dump-graph` Go edges (package-expanded) |
| Raw import specifiers and external counts | `ripwire --deps` |
| Warnings | `ripwire --lint` (skip with `--no-lint`) |

The plugin implements **no import resolver and no architecture rule dialect**.
Rules stay in ripwire's own rule format; ripwire's verdicts are the authority.
For Go, the plugin uses the toolchain's `go list` and the official `go/parser`
(via a small stdlib-only helper, `assets/go-imports.go.txt`, copied to a temp `.go` file for `go run`) to attribute imports
to files. There is no regex import lexer.

## Requirements

- BB with plugin CLI commands (tested with BB 0.52 / plugin SDK 0.6.255).
- **ripwire >= 0.7.2** for `--dump-graph` and `--baseline` (tested on 0.7.3).
  Run `bb ripwire doctor`; if your `ripwire` is older:
  `bb ripwire install` downloads pinned **v0.7.3** from
  `redhat-et/ripwire` GitHub Releases into BB's plugin data directory and
  verifies the published `.sha256` before installing.
- Optional: Go toolchain (`go list` + `go/parser` helper) for authoritative Go package edges.
- Node 22 runtime comes with BB. No Python requirement, no runtime npm
  dependency of this plugin.

## Install

From the public GitHub repository (BB builds on install):

```sh
bb plugin install https://github.com/calionauta/bb-plugin-ripwire --yes
bb plugin reload ripwire
bb ripwire doctor
```

Or from a local checkout:

```sh
bb plugin build
bb plugin install --yes .
bb plugin reload ripwire
```

The repository is structured for the BB marketplace: public GitHub repo,
topic `bb-plugin`, semver tag `vX.Y.Z`, listing metadata in `package.json`
(`bbMarketplace`), `PLUGIN_OVERVIEW.md` and `docs/board.png`. The plugin is
server-local: paths passed to `bb ripwire` are resolved on the BB server host
(in the thread's working directory when the CLI runs there).

## Commands

```sh
bb ripwire doctor [--json] [--bin PATH]
bb ripwire install [--version 0.7.3] [--force]
bb ripwire board <root> [--rules FILE] [--out FILE] [--no-lint]
                       [--lint-select RULES] [--lint-ignore RULES]
                       [--lint-rules DIR] [--json] [--bin PATH]
bb ripwire baseline <root> --rules FILE [--update] [--bin PATH]
```

- `board` defaults to writing `ripwire-board-<root-basename>.html` in the invoking directory.
  With `--rules`, layers and `--arch` violations are evaluated; without it the
  board still shows file metrics, lint, graph and external imports.
- `baseline` is the only command that writes into the scanned repository
  (`.ripwire_arch_baseline`, ripwire's format). It is deliberately explicit:
  `--update` accepts new violations into the baseline. Without it, use
  `--baseline` semantics (accept current debt as baseline).
- `--json` on `board` returns the summary and output path instead of prose.
- The bundled `ripwire-board` skill tells BB agents when to run the command and
  to attach the resulting HTML with `::inline-vis` when the file is in the
  thread workspace or thread storage.

Example:

```sh
bb ripwire board . --rules ripwire.rules --out docs/board.html
```

## Reading the board

- Conformity is the share of **placed code files** with no new forbidden import.
  Lint warnings and off-map files do not change it; baselined violations are
  accepted exceptions.
- A wire is a resolved file pair, except Go where an edge is importing file →
  imported package (drawn to the package centroid and counted once per import).
- `I = Ce/(Ca+Ce)` in the layer table is computed over the layer graph and is
  labelled separately from ripwire's per-directory metrics.
- Off the map means no declared layer pattern matched.

## Reliability contract and known limits

- `--dump-graph` is validated as `schema=ripwire.graph/v1`, `role=import`.
  If it is unavailable, `board` still renders metrics/lint but emits an explicit
  warning and the Methods panel says non-Go edges are missing — no silent empty
  graph and no fallback resolver pretending to be ripwire.
- Go edges come from `go list` plus the official `go/parser` helper when the
  Go toolchain is available. When Go or the helper fails, the board uses
  `--dump-graph` Go edges and labels them as package-expanded (counts can exceed
  file-to-file imports). Run Go gates with Go available; no regex import parser
  is used.
- External/unresolved counters for TS/JS, Python and Rust are heuristics from
  raw `--deps` specifiers (tsconfig alias prefixes and project modules are
  recognized). They are not per-edge specifier labels and are not used for
  conformance.
- Dynamic imports, runtime loading, generated files absent from the export,
  implicit same-package Go coupling and `go.work`/local `replace` edge cases
  remain ripwire/Go limitations; the board reports them as limits rather than
  hiding them.
- `bb ripwire install` currently extracts the official `.tar.gz` assets for
  Linux x64/arm64 and macOS arm64 only; macOS x64, Windows and other platforms
  should install ripwire manually or set `RIPWIRE_BIN`.
- The plugin does not schedule background scans or upload code anywhere.

## Dependency strategy: why not vendor ripwire?

- **No vendored binary or source copy.** ripwire is a C++23 CLI with its own
  release cadence (Apache-2.0). Vendoring would freeze security/parser fixes and
  duplicate the authoritative engine.
- **Discovery order** in `src/engine.ts`: explicit `--bin` → `RIPWIRE_BIN` →
  plugin data cache (`<bb-plugin-data>/bin/ripwire-0.7.3`) → best system
  candidate on `PATH`, `/usr/local/bin`, `~/.local/bin`, `~/bin`, preferring a
  version with `--dump-graph` support.
- **Pinned self-install** (`bb ripwire install`) fetches the official release
  tarball for the detected OS/arch plus its `.sha256`, verifies the digest, and
  stores the binary under BB plugin storage; `doctor` shows what would be used
  and which capabilities are present.
- **Schema gates, not assumptions:** the board checks `ripwire.graph/v1` and
  `ripwire.arch/v1` attributes; tests cover parser rejection of wrong
  schema/role and e2e fixtures for TS and Go. `npm test` is the compatibility
  gate before raising the pinned version.

## If ripwire ships something overlapping

ripwire already ships `--html` (interactive **call graph** of the default ranked
symbol map), which is adjacent but not this board: the board visualizes
architecture conformance evidence (`--arch` layers/baseline + `--lint` +
`--deps` + graph). Possible future overlap:

- **Signals to watch:** [ripwire releases](https://github.com/redhat-et/ripwire/releases),
  `ripwire --help=--html`, `ripwire --help=--arch`, `--dump-graph` schema
  changes, and issues [#477](https://github.com/redhat-et/ripwire/issues/477)
  (machine-readable graph consumers), [#845](https://github.com/redhat-et/ripwire/issues/845),
  [#999](https://github.com/redhat-et/ripwire/issues/999) (Go workspace/replace).
  `bb ripwire doctor` tells you what the current binary supports; it does not
  auto-notify about new releases.
- **When a native architecture report appears:** compare feature-by-feature
  (rules + baseline exceptions + lint + conformance verdict). If it exports
  machine-readable data, replace any duplicated computation with that data; if
  it only renders HTML, keep this board as an alternate consumer and link to
  the native report instead of maintaining a second rule engine.
- **If ripwire adds a combined architecture JSON or `--dump-graph --role=arch`:**
  switch the board from multiple CLI calls to that single read, keep the
  existing renderer, and bump the minimum version.
- **If ripwire's native board fully covers rules, baselines and lint with the
  same guarantees:** retire this plugin's overlapping view (archive or thin
  launcher) rather than fork it. Never emit competing conformance verdicts;
  ripwire's `--arch` stays the single verdict source.

## This repository's own board

`ripwire.rules` declares this repo's layers and allowed dependencies.
`docs/board.png` is a headless-Chrome screenshot of `docs/board.html`, generated
from this repository by the plugin itself:

```sh
bb ripwire board . --rules ripwire.rules --out docs/board.html
```

## Development

```sh
npm test             # pure parser tests + e2e TS baseline and Go fixtures (uses ripwire >=0.7.2)
npm run typecheck
bb plugin build
bb plugin publish --check --offline .
```

For the e2e tests to run, a supported `ripwire` must be discoverable; otherwise
those two tests skip. Go e2e also requires `go` (it verifies `go list` +
`go/parser`, including a raw string with a fake import).

## Release (maintainer)

1. Ensure `npm test`, `npm run typecheck`, `bb plugin build` and
   `bb plugin publish --check --offline .` pass.
2. Bump `version` and `README`/`PLUGIN_OVERVIEW.md` if behavior changed.
3. Publish the public repo/tag or npm package only after explicit approval of
   the exact account/repo/tag/package. Marketplace listing is derived from
   `package.json` (`bbMarketplace` category, screenshot `docs/board.png`) and
   `PLUGIN_OVERVIEW.md`.

## License

MIT for this plugin. ripwire is a separate project licensed Apache-2.0; this
repository only invokes its released binary and does not redistribute it.
