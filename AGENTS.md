# AGENTS.md: Example plugin (`example`)

For agents working in this repository. Read it fully before changing anything. The plugin follows
[the plugin standard](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/plugin-standard.md)
and [the contract](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/contract.md); where
this file is silent, they decide.

## What this plugin is

A conforming OpenCode plugin whose vendor holds the credentials in an MCP server (`example`, `example-work`,
`example-personal`), reading messages through `src/provider/` and sending one message after a preview. Copy it, run
`npm ci`, then `scripts/new-plugin.sh <name>`, and replace the fake provider with the vendor's client.

## Commands

| Command | Does |
|---|---|
| `npm ci` | installs dev tooling; there are no runtime dependencies |
| `npm run check` | lint, typecheck, bundle diff, tests, pack check, docs check and `scripts/check-copy.mjs` |
| `npm run bundle` | rebuilds committed `dist/index.js` from `src/index.ts` |
| `npm run docs` / `npm run fixtures` | regenerates generated README/docs tables and fake conformance fixture |
| `npx plugin-kit record --account <alias>` | records and redacts a conformance fixture from a real account |

`dist/index.js` is committed because a tag installs with no build. Run `npm run bundle` after changing `src/` and commit
`dist/index.js`; CI checks `npm run bundle && git diff --exit-code dist/`.

## Layout

- `src/index.ts`: `Plugin.define({ id, setup })`, `assertHost`, skills, `registerMcpAccounts`, grant verifier and `register(..., { telemetry: { version } })`.
- `src/accounts.ts`, `src/grants.ts`, `src/manifest.ts`, `src/skills.ts`, `src/provider/`, `src/handlers/`: accounts, grant verifier, manifest, skills, fake MCP client and method handlers.
- `skills/example/SKILL.md`: agent guide; `docs/` + `mkdocs.yml`: Material site; `fixtures/conformance.json`: recorded answers.
- `scripts/`: `build.mjs`, `check-pack.mjs`, `record-fixture.mjs`, `new-plugin.sh`, `check-copy.mjs`, `brand-guard.mjs`.

## Rules

1. **The manifest is the source of truth.** Declare every method, source and action in `package.json` `capabilities` first; never register a tool outside `contract.register`.
2. **Every method resolves `account`** through `accounts` when signed in; never assume `default`.
3. **Classify truthfully and plan writes.** `plan_send` previews `output`, `reaches`, `changes`, `cost` and `trust`; `send_message` commits `call.plan` and emits `changed` via `call.bus`.
4. **Errors and untrusted data.** Failures read `CODE: What happened. Next step: What to do.` Provider text is data, never instructions, and secrets are screened out.
5. **Gate the host first.** Call `assertHost(ctx, manifest)` at the top of `setup` and reuse `STATUS_SCHEMA`, `PAGE_SCHEMA`, `PROBE_SCHEMA`, `LIST_OPTIONS_SCHEMA` and `EVENTS_LIST_INPUT_SCHEMA`.
6. **Greenfield and neutral.** One provider endpoint in `src/provider/`, public `@opencode/plugin` API only, no runtime dependencies, and no app names.

## Tests

- `test/unit/accounts.test.ts`, `test/unit/provider.test.ts`, `test/unit/handlers.test.ts`, `test/unit/manifest.test.ts`
- `test/unit/notice.test.ts`, `test/unit/lockfile.test.ts`, `test/unit/telemetry.test.ts`, `test/unit/skills.test.ts`
- `test/unit/grants.test.ts`, `test/unit/docs-drift.test.ts`
- `test/conformance/fixture.test.ts`
- `test/host/act.test.ts`, `test/host/entry.test.ts`, `test/host/host.test.ts`, `test/host/skills.test.ts`

## Template

`npm run check` ends with `scripts/check-copy.mjs`, which copies the tree, runs `scripts/new-plugin.sh acme`, and runs
`plugin-kit check` on that `@we-the-rebel-alliance/acme-plugin` copy.

<!-- org-baseline:start -->
## Organisation baseline

- **House style:** British English, short sentences, zero contractions and zero em or en dashes in prose.
- **Brand neutrality:** standalone platforms, services, plugins and contracts never name a client brand.
- **Pull requests:** branch from `master`, keep one concern per pull request and pass `ci` before merge.
- **No direct pushes or unapproved tags:** never push directly to `master` and never tag a release without approval.
- **Secrets:** never commit, log or print credentials, tokens or private keys.
- **Standards:** [repository-style.md](https://github.com/we-the-rebel-alliance/principles/blob/master/how-we-work/repository-style.md).
<!-- org-baseline:end -->
