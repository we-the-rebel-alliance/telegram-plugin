/**
 * The docs against the files that decide them, so a bump or a rename cannot leave a page behind. Every assertion here
 * reads its truth from `package.json`, `package-lock.json`, the recorded fixture or the tree itself, never from a
 * number restated in prose.
 */
import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

const read = (path: string): string => readFileSync(join(root, path), "utf8")

/** Every page a person reads: the README, the working guides and the docs site. */
function pages(): string[] {
  const docs = readdirSync(join(root, "docs"), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => `docs/${path}`)
  return ["README.md", "AGENTS.md", "CONTRIBUTING.md", ...docs]
}

interface Manifest {
  readonly version?: string
  readonly devDependencies?: Record<string, string>
  readonly capabilities?: { readonly plugin?: { readonly host?: { readonly opencode?: string; readonly tested?: readonly string[] } } }
}

const manifest = JSON.parse(read("package.json")) as Manifest

test("every page names the supported OpenCode release the manifest lists, and no older one", () => {
  const host = manifest.capabilities?.plugin?.host
  assert.equal(host?.opencode, "2.6.7", "the beta supports OpenCode 2.6.7 exactly")
  const tested = host?.tested ?? []
  assert.ok(tested.every((release) => release === "2.6.7"), "tested lists only verified stock 2.6.7 releases")
  // The pinned host packages are the supported release: a bump that moves one and not the other is drift.
  for (const name of ["@opencode/plugin", "@opencode/sdk"]) {
    assert.equal(String(manifest.devDependencies?.[name]), "2.6.7", `package.json pins ${name} to 2.6.7`)
  }
  const pagesText = pages().map((page) => ({ page, text: read(page) }))
  // Every shape a page names one release in: what it was tested on, the two host packages, the install smoke test and
  // a "real OpenCode X host". A range such as `>=2.4.1 <2.5.0` carries a `>=` or `<` before the number, so it is not
  // read as a single release, and `CHANGELOG.md` is not a page.
  const shapes = [
    /tested on `?(\d+\.\d+\.\d+)`?/g,
    /@opencode\/(?:plugin|sdk)`? (\d+\.\d+\.\d+)/g,
    /(?:installs?|real) OpenCode `?(\d+\.\d+\.\d+)`?/g,
  ]
  for (const { page, text } of pagesText) {
    for (const shape of shapes) {
      for (const match of text.matchAll(shape)) {
        const release = match[1] ?? ""
        assert.ok(
          release === "2.6.7" || tested.some((entry) => String(entry) === release),
          `${page} names OpenCode ${release}, and the manifest supports 2.6.7 with tested ${tested.join(", ") || "empty"}`,
        )
      }
    }
  }
})

test("every page names the contract release and commit the lockfile resolves", () => {
  const lock = JSON.parse(read("package-lock.json")) as {
    readonly packages?: Record<string, { readonly version?: string; readonly resolved?: string }>
  }
  const contract = lock.packages?.["node_modules/@we-the-rebel-alliance/plugin-contract"]
  assert.ok(contract?.version !== undefined, "the lockfile carries no contract version")
  assert.ok(contract.resolved !== undefined, "the lockfile carries no contract resolution")
  const commit = /#([0-9a-f]{40})$/.exec(contract.resolved)?.[1]
  assert.ok(commit !== undefined, `the lockfile's contract resolution ${contract.resolved} names no commit`)
  assert.match(String(manifest.devDependencies?.["@we-the-rebel-alliance/plugin-contract"]), new RegExp(`#v${contract.version.replace(/\./g, "\\.")}$`))
  for (const { page, text } of pages().map((page) => ({ page, text: read(page) }))) {
    for (const match of text.matchAll(/plugin-contract` v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)) {
      assert.equal(match[1], contract.version, `${page} names plugin-contract v${match[1]}, and the lockfile resolves ${contract.version}`)
    }
    for (const match of text.matchAll(/\[plugin-contract\]\([^)]+\)\s+v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)) {
      assert.equal(match[1], contract.version, `${page} links plugin-contract v${match[1]}, and the lockfile resolves ${contract.version}`)
    }
    for (const match of text.matchAll(/plugin-contract\/blob\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)\//g)) {
      assert.equal(match[1], contract.version, `${page} links plugin-contract blob v${match[1]}, and the lockfile resolves ${contract.version}`)
    }
    for (const match of text.matchAll(/@we-the-rebel-alliance\/plugin-contract`\s+(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)) {
      assert.equal(match[1], contract.version, `${page} names @we-the-rebel-alliance/plugin-contract ${match[1]}, and the lockfile resolves ${contract.version}`)
    }
    for (const match of text.matchAll(/\|\s*`@we-the-rebel-alliance\/plugin-contract`\s*\|\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)\s*\|/g)) {
      assert.equal(match[1], contract.version, `${page} table lists @we-the-rebel-alliance/plugin-contract ${match[1]}, and the lockfile resolves ${contract.version}`)
    }
    for (const match of text.matchAll(/plugin-contract\.git#v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)/g)) {
      assert.equal(match[1], contract.version, `${page} pins plugin-contract #v${match[1]}, and the lockfile resolves ${contract.version}`)
    }
    for (const match of text.matchAll(/`([0-9a-f]{40})`/g)) {
      assert.equal(match[1], commit, `${page} names the contract commit ${match[1]}, and the lockfile resolves ${commit}`)
    }
  }
})

test("the release docs show a version placeholder, not a release the repository has moved past", () => {
  const page = read("docs/development/release.md")
  assert.match(page, /plugin-kit release <version>/, "docs/development/release.md shows no plugin-kit release command")
  assert.doesNotMatch(
    page,
    /plugin-kit release \d+\.\d+\.\d+/,
    "docs/development/release.md names a concrete release, which the next bump leaves behind",
  )
})

test("every page reads the page it links to, and the docs site names every page", () => {
  for (const file of pages()) {
    const text = read(file).replace(/```[\s\S]*?```/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/`[^`\n]*`/g, "")
    for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const link = match[1] ?? ""
      if (/^(?:https?:|mailto:|#)/.test(link)) continue
      const path = link.split("#")[0] ?? ""
      if (path === "") continue
      assert.ok(existsSync(join(dirname(join(root, file)), path)), `${file} links to ${link}, which does not exist`)
    }
  }

  // The nav names every page a reader is meant to find. `docs/fonts/*/ATTRIBUTION.md` is deliberate: it is the face's
  // own licence record, beside the face, not a page the site sends a reader to.
  const nav = [...read("mkdocs.yml").matchAll(/:\s*([\w./-]+\.md)\s*$/gm)].map((match) => match[1] ?? "")
  assert.ok(nav.length > 0, "mkdocs.yml names no page in its nav")
  const navved = new Set(nav)
  const unnavved = readdirSync(join(root, "docs"), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .filter((path) => !/^fonts\/.+\/ATTRIBUTION\.md$/.test(path))
    .filter((path) => !navved.has(path))
  assert.deepEqual(unnavved, [], "docs/ holds a page mkdocs.yml's nav does not name")
  for (const page of navved) assert.ok(existsSync(join(root, "docs", page)), `mkdocs.yml's nav names docs/${page}, which does not exist`)
})

test("every suite under test/ is named on the testing page, and in AGENTS.md", () => {
  const suites = readdirSync(join(root, "test"), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".test.ts"))
    .map((path) => `test/${path}`)
  assert.ok(suites.length > 0, "test/ holds no suite")
  for (const page of ["docs/development/testing.md", "AGENTS.md"]) {
    const text = read(page)
    for (const suite of suites) assert.ok(text.includes(suite), `${page} does not name ${suite}`)
  }
})

test("the errors page says what the generated errors table says", () => {
  const generated = /<!-- generated:errors -->([\s\S]*?)<!-- \/generated:errors -->/.exec(read("README.md"))?.[1] ?? ""
  const rows = (block: string): Map<string, string> =>
    new Map([...block.matchAll(/^\| `([A-Z_]+)` \| (.+?) \|$/gm)].map((match) => [match[1] ?? "", match[2] ?? ""]))
  const table = rows(generated)
  assert.ok(table.size > 0, "README.md has no generated errors table")
  const page = rows(read("docs/reference/errors.md"))
  for (const [code, meaning] of table) {
    assert.equal(page.get(code), meaning, `docs/reference/errors.md's ${code} does not say what the contract's table says`)
  }
  assert.equal(page.size, table.size, "docs/reference/errors.md names a code the contract's table does not")
})

test("the quick start shows the accounts_list answer with its untrusted mark", () => {
  const page = read("docs/getting-started/quick-start.md")
  assert.ok(page.includes('{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }'))
  assert.ok(page.includes('{ "accounts": [], "trust": "untrusted" }'))
})

test("the Pages caller grants the shared checkout read access and only the publication rights it needs", () => {
  const file = new URL("../../.github/workflows/docs.yml", import.meta.url)
  const workflow = parse(readFileSync(file, "utf8")) as {
    jobs: { pages: { uses: string; permissions: Record<string, string> } }
  }
  const pages = workflow.jobs.pages
  assert.match(pages.uses, /^we-the-rebel-alliance\/\.github\/\.github\/workflows\/reusable-docs-publish\.yml@[a-f0-9]{40}$/)
  assert.deepEqual(pages.permissions, { contents: "read", pages: "write", "id-token": "write" })
})
