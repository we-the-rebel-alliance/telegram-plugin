# Testing

The tests are the plugin's evidence: every answer, every refusal and the host gate. They need no network, no credential
and no sign-in, because the provider is a fake.

## Run them

```sh
npm ci --ignore-scripts
npm test
```

`npm test` runs every file under `test/` with Node's own test runner. `npm run check` adds lint, typecheck, the bundle,
the pack check, the docs check and the conformance check.

## What each test proves

| Suite | Proves |
|---|---|
| `test/unit/accounts.test.ts` | one MCP server per alias, the default server, and a bad alias refused |
| `test/unit/provider.test.ts` | the provider's pages, cursors, scope, `maxBytes` fit, refusals, and the send that writes into its feed |
| `test/unit/handlers.test.ts` | every handler, its answer checked by the contract's own consumer check, and the preview-then-commit pair with the `changed` nudge |
| `test/unit/manifest.test.ts` | the package name, the aliases, and the handler table matching `capabilities.methods` |
| `test/unit/notice.test.ts` | every package inlined into the bundle has its licence in `NOTICE` |
| `test/unit/lockfile.test.ts` | no installed `cross-spawn` below the advisory's floor, and the override that keeps it there |
| `test/unit/telemetry.test.ts` | one sign-in event for a ready account, and none when the state repeats |
| `test/unit/skills.test.ts` | every skill file parses, its frontmatter is folded or literal as YAML says, a malformed file is refused, and `registerSkills` adds each one |
| `test/unit/grants.test.ts` | the grant verifier's published key, its older-name fallback, and the single-use ledger |
| `test/unit/docs-drift.test.ts` | every page names the tested OpenCode release, the contract release and commit, and the version the release marks, links resolve, and each suite is on this page |
| `test/conformance/fixture.test.ts` | the recorded answers, the action's preview and commit, and the emitted events replay through the handlers, so an answer cannot drift |
| `test/host/act.test.ts` | the action through `act` and the real `register`: a preview that writes nothing, a granted commit answering `{ output, trust }`, the write in the feed, and a spent plan refused |
| `test/host/entry.test.ts` | `setup` from `src/index.ts`: the entry point passes the grant verifier, so a commit without it is `GRANT_INVALID` |
| `test/host/host.test.ts` | the host gate: a tested host starts, an untested one is refused, `allowUntestedHost` starts it |
| `test/host/skills.test.ts` | every skill loads in a real OpenCode 2.5.1 host, with the description it wrote |

`test/support/` holds the runtime and the call a handler test drives, so a test builds one call and not a whole plugin.

## The recorded fixture

`fixtures/conformance.json` is the plugin's evidence to the conformance kit. This repository records the fake provider;
`npm run fixtures` rebuilds the recording, and `test/conformance/fixture.test.ts` replays it. Once a real provider
replaces the fake one, record from two accounts instead:

```sh
npx plugin-kit record --account work
npx plugin-kit record --account personal
```

## The real host

`test/host/skills.test.ts` registers every skill with the real `@opencode/plugin` 2.5.1 host, not a stub, so a skill
OpenCode would reject fails the test. CI's `install` job goes further: it installs OpenCode 2.5.1 and the pushed commit
with OpenCode's own installer, then proves the installed package carries `dist/index.js`.
