import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

const T = "tele" + "gram"

/** The Telegram client libraries and hosts, assembled from fragments so this file carries none whole. */
const LIBRARIES = [
  T,
  `@${T}`,
  "gram" + "js",
  `@${"gram"}js`,
  "mt" + "cute",
  `@mt${"cute"}`,
  "mt" + "proto",
  `@mt${"proto"}`,
  `${T}-mtproto`,
  "air" + "gram",
  `@${T}-org`,
  "td" + "l",
  `@td${"l"}`,
  "td" + "lib",
  `@td${"lib"}`,
  `node-td${"lib"}`,
  `${"td"}lib-native`,
  `${T}-tdlib`,
  "teleg" + "raf",
  `node-${T}-bot-api`,
  `${T}-bot-api`,
]

const WHOLE_WORD_NAMES = [
  "gram" + "js",
  "mt" + "cute",
  "mt" + "proto",
  "teleg" + "raf",
  "air" + "gram",
  "td" + "l",
  "td" + "lib",
  `${T}-mtproto`,
  `${T}-tdlib`,
  `${T}-bot-api`,
  `node-${T}-bot-api`,
]

const HOST_PATTERN = new RegExp(`\\b(?:${T}\\.org|${T}\\.me|${T}\\.dog|${T}-cdn\\.org|t\\.me|telegra\\.ph|tdesktop\\.com)\\b`, "i")
const IPV4_PATTERN = /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "0.0.0.0"])

const SPECIFIER_PATTERNS = [
  /\bfrom\s*["'`]([^"'`]+)["'`]/g,
  /\bimport\s*["'`]([^"'`]+)["'`]/g,
  /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
  /\brequire(?:\.resolve)?\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
]

/** The Telegram client library a module specifier names, if any. */
function libraryOf(specifier: string): string | undefined {
  const lower = specifier.toLowerCase()
  for (const library of LIBRARIES) {
    const name = library.toLowerCase()
    if (lower === name || lower.startsWith(`${name}/`)) return library
  }
  return undefined
}

/** Every Telegram client library, host or IPv4 address one source text names. */
export function boundaryFindings(source: string): string[] {
  const findings: string[] = []
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1] ?? ""
      const library = libraryOf(specifier)
      if (library !== undefined) findings.push(`imports the Telegram client library ${library} (${specifier})`)
    }
  }
  const wholeWordPattern = new RegExp(`\\b(?:${WHOLE_WORD_NAMES.join("|")})\\b`, "gi")
  for (const match of source.matchAll(wholeWordPattern)) {
    findings.push(`names the Telegram client library or protocol ${match[0]}`)
  }
  for (const match of source.matchAll(new RegExp(HOST_PATTERN.source, "gi"))) {
    findings.push(`names the Telegram host ${match[0]}`)
  }
  for (const match of source.matchAll(new RegExp(IPV4_PATTERN.source, "g"))) {
    if (LOOPBACK_ADDRESSES.has(match[0])) continue
    findings.push(`names an IPv4 address ${match[0]}`)
  }
  return findings
}

const DEPENDENCY_SECTIONS = ["dependencies", "peerDependencies", "optionalDependencies"] as const
const CORE_LIBRARY = `@${"mt" + "cute"}/core`

/** Every Telegram client library named in a package.json non-development dependency section. */
export function dependencyFindings(pkg: unknown): string[] {
  const findings: string[] = []
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) return findings
  const held = pkg as Record<string, unknown>
  for (const section of DEPENDENCY_SECTIONS) {
    const deps = held[section]
    if (typeof deps !== "object" || deps === null || Array.isArray(deps)) continue
    for (const name of Object.keys(deps)) {
      const library = libraryOf(name)
      if (library !== undefined) findings.push(`${section}.${name} names the Telegram client library ${library}`)
    }
  }
  return findings
}

/** Findings for devDependencies: exactly one Telegram client library, the bundled client, pinned exact. */
export function devDependencyFindings(pkg: unknown): string[] {
  const findings: string[] = []
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) return findings
  const deps = (pkg as Record<string, unknown>)["devDependencies"]
  if (typeof deps !== "object" || deps === null || Array.isArray(deps)) {
    findings.push("devDependencies holds no packages")
    return findings
  }
  const held = deps as Record<string, unknown>
  const libraries = Object.keys(held).filter((name) => libraryOf(name) !== undefined)
  if (libraries.length !== 1 || libraries[0] !== CORE_LIBRARY) {
    findings.push(`devDependencies names Telegram client libraries other than ${CORE_LIBRARY}: ${libraries.join(", ")}`)
  }
  const pin = held[CORE_LIBRARY]
  if (typeof pin !== "string" || !/^\d+\.\d+\.\d+$/.test(pin) || /[~^<>=*\s]/.test(pin)) {
    findings.push(`devDependencies.${CORE_LIBRARY} is not pinned exact: ${String(pin)}`)
  }
  return findings
}

test("no file under src outside src/provider names a Telegram library, host or IPv4 address", () => {
  const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => !path.startsWith("provider/"))
    .filter((path) => /\.(?:ts|tsx|js|jsx|mjs|cjs)$/.test(path))
  assert.ok(files.length > 0, "src holds no source file outside provider")
  for (const path of files) {
    const relative = `src/${path}`
    const text = readFileSync(join(root, relative), "utf8")
    assert.deepEqual(boundaryFindings(text), [], relative)
  }
})

test("package.json has no dependencies key and declares no Telegram client library outside devDependencies", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as unknown
  assert.equal(typeof pkg === "object" && pkg !== null && Object.hasOwn(pkg, "dependencies"), false)
  assert.deepEqual(dependencyFindings(pkg), [])
})

test("package.json names exactly one Telegram client library in devDependencies, pinned exact", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as unknown
  assert.deepEqual(devDependencyFindings(pkg), [])
  const held = pkg as { readonly devDependencies: Record<string, string> }
  assert.match(held.devDependencies[CORE_LIBRARY] ?? "", /^\d+\.\d+\.\d+$/)
})

test("the boundary scan reports each planted source form", () => {
  const t = T
  const mt = "mt" + "cute"
  const tdl = "td" + "l"
  const host = `api.${t}.org`
  const short = ["t", "me"].join(".")
  const ip = ["149", "154", "167", "50"].join(".")
  const gramjs = "gram" + "js"
  const mtproto = "mt" + "proto"
  const planted = [
    `import { sessions } from "${t}/sessions"`,
    `export { Client } from "${t}"`,
    `import "${mt}"`,
    `const client = await import("@${mt}/client")`,
    `const client = require("${t}")`,
    `const client = require("${mt}")`,
    `const tdlib = require("${tdl}")`,
    `const url = "https://${host}/"`,
    `const link = "https://${short}/example"`,
    `const address = "${ip}"`,
    `// the adapter uses ${gramjs} over ${mtproto}`,
    `const otherAddress = "${["192", "168", "1", "1"].join(".")}"`,
  ]
  for (const source of planted) assert.ok(boundaryFindings(source).length > 0, source)
  assert.deepEqual(boundaryFindings(`const loopback = "${["127", "0", "0", "1"].join(".")}"`), [])
  assert.deepEqual(boundaryFindings(`const any = "${["0", "0", "0", "0"].join(".")}"`), [])
  assert.deepEqual(boundaryFindings(`// the ${t} plugin`), [])
  assert.deepEqual(boundaryFindings('import { readFileSync } from "node:fs"'), [])
})

test("the dependency scan reports planted Telegram client libraries in non-development sections", () => {
  const t = T
  const mt = "mt" + "cute"
  const tdlib = "td" + "lib"
  assert.ok(dependencyFindings({ dependencies: { [t]: "1.0.0" } }).length > 0)
  assert.ok(dependencyFindings({ peerDependencies: { [`@${mt}/client`]: "1.0.0" } }).length > 0)
  assert.ok(dependencyFindings({ optionalDependencies: { [`node-${tdlib}`]: "1.0.0" } }).length > 0)
  assert.deepEqual(dependencyFindings({ dependencies: { typescript: "5.9.3" } }), [])
  assert.deepEqual(dependencyFindings({ devDependencies: { [CORE_LIBRARY]: "0.32.9" } }), [])
  assert.deepEqual(devDependencyFindings({ devDependencies: { [CORE_LIBRARY]: "0.32.9" } }), [])
  assert.ok(devDependencyFindings({ devDependencies: { [CORE_LIBRARY]: "^0.32.9" } }).length > 0)
  assert.ok(devDependencyFindings({ devDependencies: { [CORE_LIBRARY]: "0.32.9", [`node-${tdlib}`]: "1.0.0" } }).length > 0)
})
