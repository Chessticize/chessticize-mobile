# Core Package

`packages/core` is also published as `@chessticize/core` so the online
product can run the same puzzle and game-analysis rules on its servers.
Mobile owns the rules. The online glue lives in `chessticize-worker`: task
loop, API client, and the Stockfish and Maia adapters. Do not add server, HTTP
or process code to this repository for that purpose.

## Contents

- Compiled ESM JavaScript and type declarations from `packages/core/src`
  (`dist/`). Node does not strip types inside `node_modules`, so the package
  ships JavaScript.
- `@chessticize/core/maia2-parity-vectors.json`, for consumers to verify their
  Maia-2 `HumanPolicyModel` adapter.
- Engines and human-policy models remain injected interfaces
  (`PuzzleExtractionEngine`, `HumanPolicyModel`). The Maia-2 ONNX model is
  distributed separately by the `maia2-rapid-int8-v1` release.

## Versioning

The package version in `packages/core/package.json` is independent of the app
version. Use semver on the exported API, and treat a change to puzzle
extraction, difficulty or review-recommendation results as at least a minor
bump, because consumers regenerate or re-rate data by version.

## Publishing

1. Merge the version bump to `main`.
2. Push a `core-v<version>` tag on that commit.
3. `.github/workflows/core-package-release.yml` runs the core tests and the
   package smoke test, then attaches `chessticize-core-<version>.tgz` and its
   `.sha256` to a GitHub Release.

Consumers install the tarball by its release URL and pin its SHA-256.

To build locally: `node scripts/core-package.mjs pack --out scratch/core-package`.
