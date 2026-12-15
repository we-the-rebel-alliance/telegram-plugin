# Changelog

## 0.0.3 (2026-12-08)

Moves the template to OpenCode 2.4.5 and plugin-contract v0.4.3, and makes its version assertions follow `package.json`
so a bump cannot leave a test behind.

- **OpenCode 2.4.5:** `@opencode/plugin` and `@opencode/sdk` move from 2.4.1 to 2.4.5, and `capabilities.plugin.host.tested`
  names `2.4.5`. The host range stays `>=2.4.1 <2.5.0`, so a 2.4.1 install still starts. The CI install smoke test
  installs 2.4.5, and `.github/workflows/ci.yml` sets `NODE_EXTRA_CA_CERTS` to the runner's CA bundle because the
  `boxd-public` runner intercepts TLS.
- **plugin-contract v0.4.3:** the pin moves from v0.1.1 to v0.4.3 over `git+https://`, the wave that trusts RPC output
  schemas, makes a declined change final (P0-4), names a commit `commit_<action>` (P1-3), keeps a `share_*` method that
  only previews as class `read`, and adds `AutomationApi.run` for 2.4.5. `NOTICE` names the new contract version with its
  verbatim licence, and the regenerated `fixtures/conformance.json` records the new manifest hash and host.
- **The docs tables say `none`:** the generated method, configuration and automation tables now write `none` in an empty
  cell instead of an em dash, which is what `plugin-kit docs` produces from v0.4.1 on.
- **The version is read, not restated:** the manifest, status and fixture tests read `package.json` or the recorded
  answer, so the next bump changes one line. `test/host/*` and `test/support/handlers.ts` name 2.4.5 as the tested host.
- **The workflows keep their pins:** the reusable workflows and the release stay as they are, and `.github` itself is not
  called here.
- `package.json`, `package-lock.json`, the built `dist/index.js` and this changelog name version 0.0.3.

## 0.0.0 (2026-12-06)

The template ships one declared action, self-hosted typefaces and version 0.0.0.

- **One real action:** `example.messages.send` is declared in `capabilities.actions` with `effect: "notify"`, a titled
  input JSON Schema and a `plan_send` preview that writes nothing, then a `send_message` commit that takes only the
  plan id, posts exactly the previewed words, emits `changed` and answers `trust: "untrusted"`. The conformance fixture
  records the preview, the commit and the five grant cases the contract's verifier is proved with.
- **Bare-filename `SHA256SUMS`:** `release.yml` writes it from inside `release/`, so every line names a bare file, and
  checks it with `sha256sum -c` before the Release. The job stays the repository's own until the contract's package-name
  rule lets `plugin-kit check` pass on this tree, which is when it can move to the organisation's reusable release.
- **Zero npm:** the package stays `"private": true`, and nothing publishes it.
- **Zero brand words:** no runtime file names a product of ours, and `scripts/brand-guard.mjs` proves it, with a
  `--self-test` and an empty `scripts/brand-allowlist.json`. `.plugin-kit/forbidden-allow` holds no exception.
- **OpenMono:** code is set in OpenMono 1.001 and text in Inter 4.1, both self-hosted in `docs/fonts/` with their
  `OFL.txt` and a pinned `ATTRIBUTION.md`; `theme.font: false` keeps the theme's loader off, and the `docs` job proves
  the built site carries the faces and asks no font host.
- **One skill for the whole surface:** the `example` skill says when to read, when to preview a send, and what each
  refusal means.

### The template

- The template: `Plugin.define`, `assertHost`, one `register` call, the `mcp` account mechanism with `work` and
  `personal`, a fake provider, one events source, `status` through `statusAnswer`, `probe`, generated docs and the
  conformance fixture.
- The shared `STATUS_SCHEMA`, `PAGE_SCHEMA`, `PROBE_SCHEMA`, `LIST_OPTIONS_SCHEMA` and `EVENTS_LIST_INPUT_SCHEMA`, and
  a page bounded by the source's `maxBytes`.
- Skills: `src/skills.ts` reads `skills/<name>/SKILL.md` and registers each one through `ctx.skill.transform`, so every
  plugin copied from this repository ships skills OpenCode actually loads.
- Skills: the YAML frontmatter is parsed with `yaml`, so `description: >` and `description: |` register the folded or
  literal text instead of the marker; an empty description or a bare `>`/`|` is refused with a schema error.
- NOTICE carries the verbatim licences of every package bundled into `dist/`: the contract, `yaml`, and the `zod`
  that the contract's prebundled dist carries. `npm pack` ships NOTICE and the pack check lists it. The NOTICE test
  shares the bundle options, follows the contract's own resolution for `zod`, accepts `LICENSE.md`/`LICENCE*` spellings,
  and rejects unversioned or extra blocks.
- The fake provider orders its feed by `(occurred_at, external_id)` and keeps that pair in its cursor, so two messages
  at the same time are paged without a skip or a repeat.
- Tests under `test/unit/`, `test/conformance/` and `test/host/`, a biome lint gate and a pack check.
- The repository style: the README has the standard's title, what it does, highlights, 30-second start, documentation,
  development, release and licence sections, with links that resolve and the generated capability and error tables.
- The docs site: MkDocs on the Material theme, `docs/index.md`, getting started, guides, reference and development
  pages, the CSS and JavaScript the theme loads, and a pinned `docs/requirements.txt`. The `docs` job builds it with
  `mkdocs build --strict` on the public runner and the required `ci` job needs it; `docs.yml` publishes it to GitHub
  Pages, with the deploy held to a push to master.
- `test/unit/repository.test.ts` keeps the README, the site, the workflows and the legacy words in place, and proves a
  renamed copy keeps them too.

## 0.0.2 (2026-12-01)

- The plugin runs on plugin-contract v0.1.1 and records the contract's event envelope: a ready account writes
  `account.signed_in` once, and a repeated state writes nothing.
- A development install resolves `cross-spawn` 7.1.2, past GHSA-ghv9-86vm-4v8m, so a vulnerable copy is no longer
  installed.

## 0.0.1 (2026-12-01)

- The Release reports the conformance of a copy renamed by `scripts/new-plugin.sh`, so `conformance.json` is a passing
  report instead of the template's own `names.package` failure. `scripts/check-copy.mjs --json <path>` writes it.
- `SHA256SUMS` names each release file by its bare name, so `sha256sum -c SHA256SUMS` passes in a download folder.
