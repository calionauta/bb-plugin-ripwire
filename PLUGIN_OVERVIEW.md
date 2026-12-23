# Ripwire Board

An architecture conformance board for BB, built on evidence from the installed
[ripwire](https://github.com/redhat-et/ripwire) CLI.

Run a repo through ripwire and get one self-contained interactive HTML board:

- layer districts and file buildings sized by LOC, coloured by conformance;
- errors, baselined exceptions, lint warnings and off-map files;
- per-file imports/importers, external imports, module metrics;
- `ripwire --arch` verdicts, layer instability and ripwire module metrics
  (`propagation_cost`, zones, pain modules).

The plugin is a consumer, not a fork: it uses ripwire's `--arch` rule format
and verdicts, `--dump-graph` edges, `--export` metrics, `--deps` and `--lint`.
No import resolver or custom architecture rule dialect is added. Go edges use
`go list` + Go's official parser (`go/parser`) when the toolchain is present,
with `--dump-graph` labelled fallback; no regex import scanning.
No Python requirement and no runtime npm dependencies.

Commands:

```sh
bb ripwire doctor
bb ripwire install          # pinned v0.7.3 release, sha256 verified
bb ripwire board . --rules ripwire.rules --out docs/board.html
bb ripwire baseline . --rules ripwire.rules
```

Requires ripwire >= 0.7.2 (`--dump-graph` and baseline support). The board is
self-contained HTML; attach it with inline-vis in a thread or open the file in
a browser. Paths are server-local to the BB host.

The screenshot in this listing is the real board generated from this
repository's own source (layers declared in `ripwire.rules`).
