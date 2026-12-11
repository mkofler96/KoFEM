# netgen-rs and solidcore in KoFEM's netgen-rs module

`kofem-netgen` meshes with two libraries KoFEM does not own. They are compiled
into the browser module `kofem_netgen_wasm_bg.wasm`, which only the dev-only
`netgenRs` feature flag loads (KOF-612). Each keeps its own license, and these
files accompany the module (`scripts/build-fem-wasm.sh` copies them beside it;
the web distribution serves them under `/licenses/`).

## netgen-rs

[netgen-rs](https://github.com/mkofler96/netgen-rs) is a port of the
[Netgen](https://github.com/NGSolve/netgen) mesh generator to Rust, licensed
under the GNU Lesser General Public License, version 2.1 only, like Netgen
itself; Netgen is developed by Joachim Schöberl and contributors.
The complete license text is in [LICENSE-NETGEN-RS](LICENSE-NETGEN-RS). KoFEM
pins netgen-rs by git revision in the workspace `Cargo.toml`; that revision's
source is the corresponding source of the library.

## solidcore

[solidcore](https://github.com/tangency-labs/solidcore), the B-rep kernel
netgen-rs reads STEP files with, is licensed under the Apache License,
Version 2.0. Its complete license is in
[LICENSE-SOLIDCORE](LICENSE-SOLIDCORE) and its notice, which Apache-2.0
asks redistributions to keep, in [NOTICE-SOLIDCORE](NOTICE-SOLIDCORE).
