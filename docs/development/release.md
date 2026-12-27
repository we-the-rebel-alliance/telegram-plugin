# Release

A release is a tag, not an npm package. A consumer pins `github:<owner>/<name>-plugin#v<version>`, and the committed
`dist/` is what that tag installs, with no build.

## Prepare it

A release is prepared in one pull request, `chore(release): prepare vX.Y.Z`, which carries:

- the version in `package.json` and `package-lock.json`;
- the `CHANGELOG.md` section, headed `## X.Y.Z (YYYY-MM-DD)`;
- a fresh `dist/index.js`, from `npm run bundle`;
- `npm run docs`, if the manifest changed.

The release is a `0.0.x` version: `plugin-kit release` accepts nothing else while the contract is on v0.

## Cut the tag

An annotated tag `v<version>` on a green commit of `master` starts `release.yml`. You can also prepare a local tag with:

```sh
npx plugin-kit release <version>
```

It runs the whole gate, checks the version and the changelog section, and creates the annotated tag locally without pushing it.

## What the tag publishes

`release.yml` checks that the tag names `package.json`'s version and that the gate passes, then attaches to the GitHub
Release:

| File | Is |
|---|---|
| `<name>-plugin-<version>.tgz` | the packed tarball |
| `conformance.json` | the conformance report that `npx --no-install plugin-kit check --json` writes |
| `SHA256SUMS` | the two files' digests, each named by its bare file name so `sha256sum -c SHA256SUMS` passes in the download folder |

Releases are not published to npm. The version in the tarball's `package.json` is the tag without its `v`, and
`package.json` is the one a consumer reads. Releases are unsigned by default: no signing key is needed, and
`sha256sum -c SHA256SUMS` is the check a person runs.
