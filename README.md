# Buridan

A mobile app for couples who both answer "I don't know, what do you want?"
Keep one shared list of things to eat, do, watch or get done, and narrow it to
one choice in under a minute, fairly, without either partner having to be the
decider. End-to-end encrypted: nobody but the couple can read their data.

The name comes from Buridan's donkey, which starved between two equally good
haystacks because it could not choose.

**Status:** design approved. The repository skeleton (workspace, strict
TypeScript, lint, tests and CI) is in place; no product features exist yet.

- [Design](docs/superpowers/specs/2026-12-09-buridan-design.md)
- [Research](docs/research/00-synthesis.md)

## Develop

Prerequisites: Node 22 (see `.nvmrc`) and pnpm (the version is pinned in
`package.json` under `packageManager`; `corepack enable` picks it up).

```sh
pnpm install --frozen-lockfile
pnpm check          # typecheck, lint, format:check and test
```

Single steps: `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`.
Each also runs inside one package with `pnpm --filter @buridan/core test`
(and so on), or in all of them with `pnpm -r <script>`. `pnpm format` rewrites
files with Prettier.

The relay has no build step. Its tests run in the Workers runtime and need no
Cloudflare account: `pnpm --filter @buridan/relay test`. To run it locally, use
`pnpm --filter @buridan/relay exec wrangler dev --local --persist-to <dir>`
(local state only; the relay is never deployed from a development checkout).
Its limits are in `relay/src/limits.ts` and its measured free-plan cost is in
`docs/research/05-relay-cost-probe.md`.

Sync test vectors: `core/src/sync/` is the only crypto and wire code. Rewrite
the vector file with `UPDATE_VECTORS=1 pnpm --filter @buridan/core test`, then
check it with the independent Python implementation:

```sh
pip install --require-hashes -r core/vectors-check/requirements.txt
python core/vectors-check/verify.py --check core/test/vectors/sync-1a.json
```

The Python check runs in CI in its own workflow (`vectors-check.yml`), outside
`pnpm check`.

Layout:

- `core/`: pure TypeScript (no React Native), tested with Vitest and fast-check.
- `app/`: Expo (React Native New Architecture) with Expo Router, tested with
  Jest and React Native Testing Library. Native `ios/` and `android/` folders
  are generated and never committed.
- `relay/`: Cloudflare Worker, tested with Vitest in the Workers runtime.
- `docs/`: research and design.

Licensed under the [GNU Affero General Public License v3.0](LICENSE).

**Brand.** The code, including the mascot generator script, is AGPL-3.0. The name "Buridan" and the donkey
mascot artwork are not licensed with the code: the project owner reserves them as the project's brand
wherever they appear, and forks should use their own name and artwork. Projects such as Signal and Firefox
also keep their names and logos out of the code license. This is a plain statement, not legal advice and not
a claim of a registered trademark; a trademark search is planned before launch. See [NOTICE](NOTICE).
