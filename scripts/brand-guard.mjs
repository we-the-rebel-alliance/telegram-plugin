#!/usr/bin/env node
/**
 * The brand guard: a plugin is host-neutral, so no tracked runtime file names a product of ours.
 *
 *   node scripts/brand-guard.mjs              check the tree
 *   node scripts/brand-guard.mjs --self-test  prove the guard catches a planted name and a stale allowlist
 *                                             entry, and passes a clean file
 *
 * A runtime file is source: not a test, a fixture, the docs, a script, CI config, history or build output. Each file is
 * read as its language writes it, so a name in a comment is not a name the product carries, while a name in a string, a
 * interpolated string or a regular expression is. The patterns are assembled from fragments, so this file carries no
 * banned name
 * itself and needs no exemption from its own check.
 *
 * The allowlist is `scripts/brand-allowlist.json`, `{ allowed, removeIn }`, and it can only fall: a name the allowlist
 * does not hold fails, an entry whose file carries no such name fails, and a group whose `removeIn` release has shipped
 * fails. `.plugin-kit/forbidden-allow` is the contract's file and is not this guard's.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(fileURLToPath(import.meta.url), "..", "..")

/** The names, assembled from fragments so this file never writes one whole. */
const NAMES = Object.freeze([
  "jel" + "ly",
  "to" + "qan",
  "ru" + "ne",
  "its" + "normal",
  "normal" + "apps",
  "met" + "al.identity",
  "met" + "al",
])

/** Substring names match anywhere, as the platform's guard does: a camelCase or compound identifier is a name too. */
const SUBSTRING_NAMES = Object.freeze([NAMES[0], NAMES[1], NAMES[3], NAMES[4], NAMES[5]])
/** Short words inside ordinary English words match only at a word edge, plural included. */
const EDGE_NAMES = Object.freeze([NAMES[2], NAMES[6]])

/** The directories a guard never reads: generated, installed, a tool's own state or history. */
const OUTSIDE = new Set([
  ".git",
  ".venv",
  "bench",
  "build",
  "coverage",
  "dist",
  "docs",
  "evals",
  "fixtures",
  "node_modules",
  "references",
  "release",
  "scripts",
  "site",
  "stub",
  "test",
  "tests",
  "vendor",
])

/** A runtime file is source a person runs. */
const RUNTIME = /\.(?:ts|tsx|js|jsx|mjs|cjs|rs|go|py|sql|html|sh|ya?ml|json|toml|tf)$/
/** History keeps the words it shipped with. */
const HISTORY = /(?:^|\/)(?:CHANGELOG[^/]*|package-lock\.json|pnpm-lock\.ya?ml|yarn\.lock|bun\.lockb?)$/
/** A test file sits beside the code it tests as well as under `test/`. */
const TEST_FILE = /(?:[._-](?:test|spec)\.[^/]+|_test\.[^/]+|test_[^/]*\.py)$/
/**
 * The pattern one name is found by.
 *
 * An app name matches anywhere, in any case, so a camelCase or compound identifier and a path carry it: the self-test
 * plants one of each. The renderer's shorter name is a four-letter word inside ordinary English (`prune`), so it matches
 * only at a word edge, where an edge is the line's start or end or a byte that is not a letter or a digit, and its plural
 * fails too (as the platform's guard specifies).
 */
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const namePattern = (name) => {
  const escaped = escapeRegExp(name)
  return EDGE_NAMES.includes(name)
    ? new RegExp(`(^|[^A-Za-z0-9])${escaped}s?([^A-Za-z0-9]|$)`, "i")
    : new RegExp(escaped, "i")
}

/** Each name with its pattern, in one place. */
const PATTERNS = NAMES.map((name) => ({ name, pattern: namePattern(name) }))

/** A file's code with its comments dropped. A string keeps its text; a `//` inside one is not a comment. */
function withoutComments(path, text) {
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(path)) return stripSlashComments(text)
  if (/\.(?:sh|ya?ml|toml|py)$/.test(path)) return stripHashComments(text)
  return text
}

/** C-like comments: line, block, and both kinds inside a string kept as text. */
function stripSlashComments(text) {
  let out = ""
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"' || char === "'" || char === "`") {
      const quote = char
      out += char
      index += 1
      for (; index < text.length; index += 1) {
        const inner = text[index]
        out += inner
        if (inner === "\\") {
          index += 1
          if (index < text.length) out += text[index]
        } else if (inner === quote) break
      }
      continue
    }
    if (text.startsWith("//", index)) {
      while (index < text.length && text[index] !== "\n") index += 1
      out += "\n"
      continue
    }
    if (text.startsWith("/*", index)) {
      index += 2
      while (index < text.length && !text.startsWith("*/", index)) index += 1
      index += 1
      continue
    }
    out += char
  }
  return out
}

/** Hash comments, outside a quoted string. */
function stripHashComments(text) {
  return text
    .split("\n")
    .map((line) => {
      let quote = ""
      for (let index = 0; index < line.length; index += 1) {
        const char = line[index]
        if (quote === "") {
          if (char === '"' || char === "'") quote = char
          else if (char === "#") return line.slice(0, index)
        } else if (char === "\\") index += 1
        else if (char === quote) quote = ""
      }
      return line
    })
    .join("\n")
}

/** Every tracked runtime file, relative and sorted. */
function runtimeFiles(scanRoot) {
  const found = []
  const walk = (directory) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry)
      const stat = statSync(path)
      if (stat.isDirectory()) {
        if (OUTSIDE.has(entry) || entry.startsWith(".")) continue
        walk(path)
        continue
      }
      const rel = relative(scanRoot, path).split(sep).join("/")
      if (!RUNTIME.test(entry) || HISTORY.test(rel) || TEST_FILE.test(entry)) continue
      if (rel.split("/").some((part) => OUTSIDE.has(part))) continue
      found.push(rel)
    }
  }
  walk(scanRoot)
  return found.sort()
}

/**
 * Every name a file carries, in its path and in its code, before the allowlist subtracts anything.
 *
 * The allowlist is subtracted by `unpermitted`, never here: a caller that needs to know which names a file really
 * carries (the stale-entry check) must see them all, or a name an allowlist permits would look absent.
 */
function presence(scanRoot) {
  const found = []
  for (const path of runtimeFiles(scanRoot)) {
    const text = readFileSync(join(scanRoot, path), "utf8")
    // A NUL byte is a byte the shell cannot hold, never a place a name may hide: read it as a space, so two tokens
    // either side of it are not joined into one word that matches nothing.
    const lines = withoutComments(path, text.replaceAll("\u0000", " ")).split("\n")
    for (const { name, pattern } of PATTERNS) {
      const lower = name.toLowerCase()
      if (pattern.test(path)) found.push({ path, name: lower, where: "its path" })
      lines.forEach((line, index) => {
        if (pattern.test(line)) found.push({ path, name: lower, where: `line ${index + 1}` })
      })
    }
  }
  return found
}

/** The names a file carries, whatever the allowlist permits: the set a stale entry is judged against. */
function carried(found) {
  const byPath = new Map()
  for (const item of found) {
    const names = byPath.get(item.path) ?? new Set()
    names.add(item.name)
    byPath.set(item.path, names)
  }
  return byPath
}

/** The names the tree carries that the allowlist does not permit: the findings a reader acts on. */
function unpermitted(found, allowed) {
  return found.filter((item) => !(allowed.get(item.path) ?? new Set()).has(item.name))
}

/** Whether a release is at or before a tree's own version. */
function released(removal, version) {
  const parts = (value) => value.split(".").map(Number)
  const left = parts(removal)
  const right = parts(version)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const one = left[index] ?? 0
    const two = right[index] ?? 0
    if (one !== two) return one < two
  }
  return true
}

/** The allowlist and what is wrong with the file itself. */
function allowlist(text, version) {
  const problems = []
  let document
  try {
    document = JSON.parse(text)
  } catch {
    return { allowed: new Map(), problems: ["scripts/brand-allowlist.json: not JSON"] }
  }
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return { allowed: new Map(), problems: ["scripts/brand-allowlist.json: not a JSON object"] }
  }
  const removals = document.removeIn ?? {}
  const groups = document.allowed ?? {}
  const allowed = new Map()
  if (typeof removals !== "object" || removals === null || Array.isArray(removals)) {
    return { allowed, problems: ["scripts/brand-allowlist.json: `removeIn` is not an object"] }
  }
  if (typeof groups !== "object" || groups === null || Array.isArray(groups)) {
    return { allowed, problems: ["scripts/brand-allowlist.json: `allowed` is not an object"] }
  }
  for (const [task, files] of Object.entries(groups)) {
    const removal = removals[task]
    if (typeof removal !== "string" || removal.trim() === "") {
      problems.push(`scripts/brand-allowlist.json: \`${task}\` has no \`removeIn\`, so its names never leave`)
    } else if (/^\d+\.\d+\.\d+$/.test(removal) && released(removal, version)) {
      problems.push(`scripts/brand-allowlist.json: \`${task}\` is removed in ${removal}, which is already released (this tree is ${version})`)
    }
    if (typeof files !== "object" || files === null || Array.isArray(files)) {
      problems.push(`scripts/brand-allowlist.json: \`${task}\` is not an object`)
      continue
    }
    for (const [path, names] of Object.entries(files)) {
      if (!Array.isArray(names) || names.some((name) => typeof name !== "string" || !NAMES.includes(name.toLowerCase()))) {
        problems.push(`scripts/brand-allowlist.json: \`${path}\` in \`${task}\` holds a name that is not a brand token`)
        continue
      }
      const permit = allowed.get(path) ?? new Set()
      for (const name of names) permit.add(name.toLowerCase())
      allowed.set(path, permit)
    }
  }
  return { allowed, problems }
}

/**
 * What the allowlist names but the tree no longer carries: a file that is gone, or a name that file no longer writes.
 *
 * Each allowed name is judged on its own against every name the file really carries, so an active entry passes even
 * while another entry on the same file has gone stale.
 */
function staleEntries(allowed, files, present) {
  const problems = []
  const written = carried(present)
  for (const [path, names] of allowed) {
    if (!files.includes(path)) {
      problems.push(`scripts/brand-allowlist.json: \`${path}\` is named, but the tree has no such runtime file`)
      continue
    }
    for (const name of names) {
      if (!(written.get(path) ?? new Set()).has(name)) {
        problems.push(`scripts/brand-allowlist.json: \`${path}\` allows \`${name}\`, which the file no longer writes`)
      }
    }
  }
  return problems
}

/** Print each finding and answer the count. */
function report(found, problems) {
  for (const problem of problems) console.error(problem)
  for (const item of found) console.error(`${item.path}: \`${item.name}\`, a product name this repository carries in ${item.where}`)
  const total = found.length + problems.length
  if (total === 0) console.log("brand-guard: no product name in the runtime files")
  else console.error(`brand-guard: ${total} finding${total === 1 ? "" : "s"}`)
  return total
}

/**
 * Prove the guard: a planted name fails, a name in a comment passes, an active allowlist entry passes, a stale one
 * fails, and a clean file passes.
 */
function selfTest() {
  const base = join(root, ".brand-guard-self-test")
  const src = join(base, "src")
  const permit = (allowed) => allowlist(JSON.stringify({ allowed: { task: allowed }, removeIn: { task: "9.9.9" } }), "0.0.0").allowed
  let failures = 0
  try {
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, "clean.ts"), "export const note = 'a clean line'\n")
    if (unpermitted(presence(base), new Map()).length !== 0) {
      console.error("brand-guard --self-test: a clean file was reported")
      failures += 1
    }
    for (const name of NAMES) {
      writeFileSync(join(src, "planted.ts"), `export const name = "${name}"\n`)
      if (!unpermitted(presence(base), new Map()).some((item) => item.path === "src/planted.ts")) {
        console.error(`brand-guard --self-test: the planted fragment ${name} was not caught`)
        failures += 1
      }
    }
    rmSync(join(src, "planted.ts"))

    // Each shape a name really takes: a plural, a camelCase compound, a compound with underscores, a path, and an
    // ordinary English word that merely contains the renderer's four letters, which must pass. The labels are neutral
    // words a reader understands; every planted token is built from the fragments, so this file writes no whole name.
    const shapes = [
      { label: "a plural", text: `export const all = ["${EDGE_NAMES[0]}s"]\n`, file: "plural.ts" },
      { label: "a camelCase compound", text: `export const holder = prefix${SUBSTRING_NAMES[1].slice(0, 1).toUpperCase()}${SUBSTRING_NAMES[1].slice(1)}\n`, file: "camel.ts" },
      { label: "a compound with underscores", text: `export const helper = prefix_${SUBSTRING_NAMES[0]}_suffix\n`, file: "compound.ts" },
    ]
    for (const shape of shapes) {
      writeFileSync(join(src, shape.file), shape.text)
      const caught = unpermitted(presence(base), new Map()).some((item) => item.path === `src/${shape.file}`)
      if (!caught) {
        console.error(`brand-guard --self-test: the planted shape, ${shape.label}, was not caught`)
        failures += 1
      }
      rmSync(join(src, shape.file))
    }
    // A path carries the name just as plainly as a line of code.
    writeFileSync(join(src, `${SUBSTRING_NAMES[1]}Helper.ts`), "export const same = 1\n")
    if (!unpermitted(presence(base), new Map()).some((item) => item.where === "its path")) {
      console.error("brand-guard --self-test: a brand-named path was not caught")
      failures += 1
    }
    rmSync(join(src, `${SUBSTRING_NAMES[1]}Helper.ts`))
    // A NUL byte is a byte the shell cannot hold, never a hiding place: a name beside one is still a name.
    writeFileSync(join(src, "nul.ts"), `export const held = "${SUBSTRING_NAMES[1]}\u0000"\n`)
    if (!unpermitted(presence(base), new Map()).some((item) => item.path === "src/nul.ts")) {
      console.error("brand-guard --self-test: a name beside a NUL byte was not caught")
      failures += 1
    }
    rmSync(join(src, "nul.ts"))

    // An ordinary English word that holds the renderer's letters at no word edge stays clean.
    writeFileSync(join(src, "ordinary.ts"), 'export const trim = (list) => list["prune"]()\n')
    if (unpermitted(presence(base), new Map()).some((item) => item.path === "src/ordinary.ts")) {
      console.error("brand-guard --self-test: an ordinary English word was reported")
      failures += 1
    }
    rmSync(join(src, "ordinary.ts"))
    writeFileSync(join(src, "commented.ts"), `// a comment about ${NAMES[0]} is not a name the product carries\nexport const note = 1\n`)
    if (unpermitted(presence(base), new Map()).length !== 0) {
      console.error("brand-guard --self-test: a name in a comment was reported")
      failures += 1
    }

    // An active entry: the file carries the name the allowlist permits, so nothing is reported and nothing is stale.
    writeFileSync(join(src, "permitted.ts"), `export const name = "${NAMES[1]}"\n`)
    const active = permit({ "src/permitted.ts": [NAMES[1]] })
    const activeFound = unpermitted(presence(base), active)
    if (activeFound.length !== 0) {
      console.error("brand-guard --self-test: a permitted name was still reported")
      failures += 1
    }
    if (staleEntries(active, runtimeFiles(base), presence(base)).length !== 0) {
      console.error("brand-guard --self-test: an active allowlist entry was reported stale")
      failures += 1
    }

    // A stale entry beside an active one: the permitted name stays, the gone one fails.
    const mixed = permit({ "src/permitted.ts": [NAMES[1], NAMES[2]] })
    const mixedStale = staleEntries(mixed, runtimeFiles(base), presence(base))
    if (mixedStale.length !== 1 || !mixedStale[0].includes(NAMES[2])) {
      console.error("brand-guard --self-test: a stale entry beside an active one was not caught on its own")
      failures += 1
    }

    // A file that is gone entirely.
    const gone = permit({ "src/absent.ts": [NAMES[0]] })
    if (staleEntries(gone, runtimeFiles(base), presence(base)).length !== 1) {
      console.error("brand-guard --self-test: an entry for a missing file was not caught")
      failures += 1
    }
    rmSync(join(src, "permitted.ts"))

    if (failures === 0) {
      console.log("brand-guard --self-test: planted names are caught in every shape, a path, a compound and a NUL byte included, an ordinary word passes, a comment passes, an active entry passes, a stale entry fails, and a clean file passes")
    }
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

/** The guard's own entry. */
function main() {
  if (process.argv.includes("--self-test")) {
    process.exitCode = selfTest()
    return
  }
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
  let text = "{}"
  try {
    text = readFileSync(join(root, "scripts", "brand-allowlist.json"), "utf8")
  } catch {
    // No allowlist: the guard allows nothing, which is the goal.
  }
  const { allowed, problems } = allowlist(text, version)
  const present = presence(root)
  const found = unpermitted(present, allowed)
  problems.push(...staleEntries(allowed, runtimeFiles(root), present))
  process.exitCode = report(found, problems) === 0 ? 0 : 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
