# CI

Three workflows run on the organisation's own runners. Every job asks for `boxd-public` by name; a pull request from a
fork waits for approval before it runs there.

## `ci.yml`

| Job | Does |
|---|---|
| `check` | `npm ci --ignore-scripts`, then `npm run check`, which is lint, typecheck, the bundle diff, the tests, the pack check, the docs check and the conformance check |
| `install` | installs OpenCode 2.5.1 in an isolated `HOME` and the pushed commit as a plugin, then proves the package carries `dist/index.js` |
| `docs` | calls `reusable-docs.yml@master` to build the site with `mkdocs build --strict` |
| `actionlint` | calls `reusable-actionlint.yml@master` to check every workflow |
| `repo-check` | calls `reusable-repository-check.yml@master` (`kind: plugin`) for repository standards |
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
`package.json`'s version, runs the gate, writes the renamed copy's conformance report, packs the package, writes
bare-filename `SHA256SUMS`, checks the files against it and creates the non-draft Release. Nothing is published to npm.

## What the bundle proves

`check` runs `npm run bundle && git diff --exit-code dist/`, so the committed bundle is exactly the one the sources
produce. A source change without a fresh bundle fails there, not at install time.

## Template

The template's own package is named for its repository, `@we-the-rebel-alliance/plugin-template`, while its plugin id is
`example`. `plugin-contract` derives a plugin package from the plugin id, so `npm run check` ends with
`scripts/check-copy.mjs`: it copies the repository, renames the copy with `scripts/new-plugin.sh acme`, and runs
`plugin-kit check` there. The copy is the `<name>-plugin` the contract checks.

That same name rule is why the release job is this repository's own and not the organisation's reusable plugin release
yet: the reusable workflow runs `plugin-kit check` on the tagged tree, which exits 1 here on `names.package`. A copy
passes, so `release.yml` keeps writing the copy's report. The workflow moves to the reusable one once the contract's
name rule admits this repository.
