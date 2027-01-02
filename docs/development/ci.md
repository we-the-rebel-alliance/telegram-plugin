# CI

The jobs run on the organisation's own runners. Every job asks for `boxd-public` by name; a pull request from a fork
waits for approval before it runs there.

## `ci.yml`

| Job | Does |
|---|---|
| `check` | `npm ci --ignore-scripts`, then lint, typecheck, the bundle diff, the tests, the pack check, `npx --no-install plugin-kit check` and the docs check |
| `install` | installs OpenCode 2.6.7 in an isolated `HOME` and the pushed commit as a plugin, then proves the package carries `dist/index.js` |
| `docs` | calls `reusable-docs.yml@master` to build the site with `mkdocs build --strict` |
| `actionlint` | calls `reusable-actionlint.yml@master` to check every workflow |
| `repo-check` | calls `reusable-repository-check-v2.yml` at the reviewed commit `1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1` with `kind: plugin`, `scripts_ref` on the same commit, `check_site_assets: true` and `check_llms: true` for repository standards and the built site's asset and `llms.txt` checks |
| `brand` | runs `scripts/brand-guard.mjs --self-test`, then the guard, so no runtime file names a product of ours |
| `ci` | passes only when the six jobs above passed |

`ci` is the one check the branch rule requires. It carries `if: always()` and fails when any job in its `needs` did not
succeed, so a red `docs` job fails the required check and not only a side workflow. The workflow also runs on
`merge_group`, so a merge queue waits for the same gate, and its concurrency group cancels a superseded pull request
run but never a push to `master`.

## `docs.yml`

A push to `master` builds the site and deploys it to GitHub Pages:

```sh
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

The deploy job carries `if: github.event_name == 'push' && github.ref == 'refs/heads/master'`, so a manual run on another
branch builds and stops. Pages itself is a repository setting.

## `release.yml`

A `v*` tag on a `master` commit whose CI passed creates the GitHub Release. The workflow checks that the tag names
`package.json`'s version, runs the gate, writes the conformance report to `release/conformance.json`, packs the package,
writes bare-filename `SHA256SUMS`, checks the files against it and creates the non-draft Release. Nothing is published
to npm.

## What the bundle proves

`check` runs `npm run bundle && git diff --exit-code dist/`, so the committed bundle is exactly the one the sources
produce. A source change without a fresh bundle fails there, not at install time.
