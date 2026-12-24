# Would this plugin benefit from gograph for Go?

Reviewed: 2026-12-24

**Question.** Should `bb-plugin-ripwire` consume [`ozgurcd/gograph`](https://github.com/ozgurcd/gograph) (AST + optional type-checked CHA/SSA call graph, 70-tool MCP server) to get more precise or richer evidence for Go projects than ripwire alone provides?

**Answer.** No, not as an upgrade of the board it ships today. For the two Go
evidences the board is built on — the import graph and architecture conformance
— the plugin is already authoritative or contractually bound to ripwire, and
gograph adds a second rule dialect and a second graph rather than precision.
Its real advantage (type-checked call graphs, interface dispatch, HTTP routes,
test selection) is a new optional evidence surface, not a replacement.

## Where gograph changes nothing

| Evidence | How the plugin gets it today | Why gograph does not help |
|---|---|---|
| Go import edges | `go list -e -json ./...` plus per-file `go/parser` (`src/engine.ts:816-849`, helper `assets/go-imports.go.txt`) | Already the Go toolchain answering, not a heuristic. gograph uses the same `go`/`go/packages`; only build-context selection (`--tags`, `--exclude-dirs`) would differ, irrelevant to LOC/imports |
| Architecture conformance | `ripwire --arch=<rules>` (`loadArch`, `src/engine.ts:225-228`); ripwire's verdict is the authority, the plugin implements no rule dialect | gograph ships `boundaries`/`gate` with its own `.gograph.yml` — a second rule dialect competing for the same verdict, with no gain for the existing rules file |

## Where the precision gain is small

File/module metrics (`sym`, `cx`, `fan_in`/`fan_out`, `churn`,
`propagation_cost`, zones, pain modules) come from `ripwire --export=cc.json`
(tree-sitter, heuristic). On the board they surface as per-file cells and a
top-8 pain list (`assets/board-template.html:1577,1766,1915`) — presentation
numbers, not the verdict. Swapping in a type-checked graph would mean mapping
gograph's package/symbol model back onto ripwire's file-keyed model for a
visible difference of "CX 42 becomes CX 38".

## Where gograph would genuinely be better

- **Map tab** (`renderMap`, `src/engine.ts:1284` → `ripwire --html`): ripwire's
  call graph is tree-sitter. gograph's CHA/SSA plus `go/packages` gives
  type-checked callers/callees/impact, interface dispatch and `path`.
- **Capabilities ripwire does not have for Go at all**: interface
  implementations, HTTP route → handler, static SQL queries, flow
  source-to-sink, `tests --uncommitted` (change-scoped test selection),
  `uncovered`, `api --since`.

Both are new product surfaces (a "Go insight" tab), not accuracy improvements
to the current board. The plugin is multi-language (Go, TS/JS, Python, Rust);
making gograph a primary path would split it into "precise Go / heuristic
everything else" and add an external binary, `.gograph/graph.json` state and a
second source of truth that can disagree with ripwire's verdicts.

## Prior art

`gogogo-fullstack-template/docs/research/go-agent-tooling-2026-12.md` (rows for
gograph and ripwire, plus the in-repo dependency table) reaches the same
conclusion for the gogogo side: same jobs, second graph, second state dir —
rejected.

## Recommendation

Do not integrate gograph as a replacement. If real Go precision is wanted
without a second engine, the plugin already runs `go list` in-process and
ships the `go/parser` helper: count symbols/complexity per file there instead
of pulling another binary. Reserve gograph for an opt-in Go-impact/call-graph
tab, where CHA/SSA actually beats tree-sitter.

## Limits of this study

Read from the plugin source and gograph's upstream README only — gograph was
not installed or benchmarked on this host, and its numbers were not compared
against `cc.json` on a real Go repo. The "symbolic CX is not worth a swap"
judgement is architectural, not measured.
