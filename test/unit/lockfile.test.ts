import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

/** GHSA-ghv9-86vm-4v8m covers `cross-spawn` >=7.0.0 <7.1.0, so 7.1.0 is the floor. */
const FLOOR = "7.1.0"

interface Package {
  readonly name?: unknown
  readonly version?: unknown
}

interface Lockfile {
  readonly packages?: Readonly<Record<string, Package>>
}

interface Manifest {
  readonly overrides?: Readonly<Record<string, string>>
}

const read = (path: string): string => readFileSync(join(root, path), "utf8")

/** Each installed copy of cross-spawn in the lockfile, by its path and its version. */
function copies(): Array<{ readonly at: string; readonly version: string }> {
  const lock = JSON.parse(read("package-lock.json")) as Lockfile
  const found: Array<{ readonly at: string; readonly version: string }> = []
  for (const [at, entry] of Object.entries(lock.packages ?? {})) {
    if (at !== "node_modules/cross-spawn" && !at.endsWith("/node_modules/cross-spawn") && entry.name !== "cross-spawn") continue
    found.push({ at, version: String(entry.version) })
  }
  return found
}

/** Whether a release is below a floor, compared number by number so 7.1.10 sorts above 7.1.2. */
function below(version: string, floor: string): boolean {
  const parts = (value: string): number[] =>
    (value.split("-")[0] ?? "").split(".").map((part) => Number.parseInt(part, 10) || 0)
  const left = parts(version)
  const right = parts(floor)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a < b
  }
  return false
}

test("the lockfile resolves no cross-spawn below 7.1.0", () => {
  const found = copies()
  assert.ok(found.length > 0, "package-lock.json carries no cross-spawn")
  for (const copy of found) assert.ok(!below(copy.version, FLOOR), `${copy.at} resolves ${copy.version}, below ${FLOOR}`)
})

test("the manifest overrides cross-spawn to 7.1.0 or later", () => {
  const manifest = JSON.parse(read("package.json")) as Manifest
  const override = manifest.overrides?.["cross-spawn"]
  assert.ok(override !== undefined, "package.json carries no overrides entry for cross-spawn")
  const lowest = /(\d+\.\d+\.\d+)/.exec(override)?.[1]
  assert.ok(lowest !== undefined, `the cross-spawn override ${override} names no release`)
  assert.ok(!below(lowest, FLOOR), `the cross-spawn override ${override} allows below ${FLOOR}`)
})

test("the lockfile records no git+ssh URL", () => {
  assert.doesNotMatch(read("package-lock.json"), /git\+ssh:/, "package-lock.json records a git+ssh URL")
})
