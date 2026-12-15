# Testing

The tests are the plugin's evidence: every answer, every refusal and the host gate. They need no network, no credential
and no sign-in, because the Telegram port is a fake in tests.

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
| `test/unit/accounts.test.ts` | one OpenCode integration per alias, the default integration, no MCP server, and a bad alias refused |
| `test/unit/provider.test.ts` | `createTelegram` refuses every alias with `NEEDS_SIGN_IN` and names the right integration |
| `test/unit/handlers.test.ts` | `status`, `accounts_list` and `probe` through the fake with two accounts, including one without a session, redacted errors, malformed input and output schemas |
| `test/unit/manifest.test.ts` | the package name, integration accounts, profile fields, the three methods and the handler table matching `capabilities.methods` |
| `test/unit/notice.test.ts` | every package inlined into the bundle has its licence in `NOTICE` |
| `test/unit/lockfile.test.ts` | no installed `cross-spawn` below the advisory's floor, and the override that keeps it there |
| `test/unit/telemetry.test.ts` | one sign-in event for a ready account, and none when the state repeats |
| `test/unit/skills.test.ts` | every skill file parses, its frontmatter is folded or literal as YAML says, a malformed file is refused, and `registerSkills` adds each one |
| `test/unit/grants.test.ts` | the grant verifier's published key, its older-name fallback, and the single-use ledger |
| `test/unit/docs-drift.test.ts` | every page names the tested OpenCode release, the contract release and commit, and the version the release marks, links resolve, and each suite is on this page |
| `test/unit/names.test.ts` | `AGENTS.md` has the Names table with the three fixed terms, and no tracked text file uses the forbidden product word for Telegram |
| `test/unit/boundary.test.ts` | no file under `src/` outside `src/provider/` names a Telegram address or client library |
| `test/conformance/fixture.test.ts` | the recorded status and probe answers replay through the handlers, no bus event is declared, and the fixture holds nothing shaped like a phone number, session or registration value |
| `test/host/entry.test.ts` | `setup` from `src/index.ts` registers the integration accounts, answers through the real `register`, and refuses missing and unknown aliases |
| `test/host/host.test.ts` | the host gate: a tested host starts, an untested one is refused, `allowUntestedHost` starts it |
| `test/host/skills.test.ts` | every skill loads in a real OpenCode 2.5.1 host, with the description it wrote |

`test/support/` holds the fake Telegram port and the runtime and call a handler test drives, so a test builds one call
and not a whole plugin.

## The recorded fixture

`fixtures/conformance.json` is the plugin's evidence to the conformance kit. This repository records the fake port;
`npm run fixtures` rebuilds the recording, and `test/conformance/fixture.test.ts` replays it. Once a real provider
replaces the fake one, record from two accounts instead:

```sh
npx plugin-kit record --account work
npx plugin-kit record --account personal
```

`npx plugin-kit record` redacts credentials, emails, phone numbers and home directories before it writes.

## The real host

`test/host/skills.test.ts` registers every skill with the real `@opencode/plugin` 2.5.1 host, not a stub, so a skill
OpenCode would reject fails the test. CI's `install` job goes further: it installs OpenCode 2.5.1 and the pushed commit
with OpenCode's own installer, then proves the installed package carries `dist/index.js`.
