## What you get

Ripwire Board turns the evidence already produced by [ripwire](https://github.com/redhat-et/ripwire) into one self-contained interactive HTML board. See which files break your layer rules, which imports cross the lines you declared, where lint warnings cluster, and what is already accepted by a baseline.

The board shows layer districts and file buildings sized by lines of code and coloured by conformance, including errors and baselined exceptions from `ripwire --arch`:

- lint warnings and off-map files;
- per-file imports and importers, cycles and external imports;
- module size, complexity, instability and `ripwire --arch` metrics such as `propagation_cost` and pain modules.

## How it works

The plugin runs the ripwire CLI on the named repository and consumes its native outputs: `--export`, `--dump-graph --role=import`, `--arch`, `--deps` and `--lint`. There is no custom architecture rule dialect: layer rules and forbidden imports stay in your ripwire `.rules` file, and baselined rows remain ripwire's exceptions.

For Go files, per-file imports come from the official Go parser with `go list` package data; if the Go toolchain is unavailable the board falls back to ripwire's package-expanded Go edges and says so in the board.

## Requirements

- BB 0.52 or newer with plugin SDK 0.6.255 or newer.
- ripwire 0.7.2 or newer, installed separately. `bb ripwire install` downloads pinned ripwire 0.7.3 with SHA-256 verification on Linux x64/arm64 and macOS arm64; on other platforms install ripwire manually or set `RIPWIRE_BIN`.
- Optional: Go toolchain for authoritative Go package and file edges.
- Paths are resolved on the BB server host. There is no Python requirement and no runtime npm dependency.
