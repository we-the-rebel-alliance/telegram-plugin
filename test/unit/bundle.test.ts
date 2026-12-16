import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { bundleOptions } from "../../scripts/bundle-options.mjs"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  readonly name: string
  readonly version: string
}

/** Every package NOTICE names, from its `## <name> <version> (<SPDX>)` heading. */
function notifiedPackages(): Set<string> {
  const notice = readFileSync(join(root, "NOTICE"), "utf8")
  return new Set([...notice.matchAll(/^## ((?:@[^\s/]+\/)?\S+) \S+ \([^)]+\)$/gm)].map((match) => match[1] ?? ""))
}

/** The package a metafile input path under node_modules belongs to, or undefined for source and tooling. */
function packageOf(input: string): string | undefined {
  const at = input.lastIndexOf("node_modules/")
  if (at === -1) return undefined
  const parts = input.slice(at + "node_modules/".length).split("/")
  const name = parts[0]?.startsWith("@") === true ? `${parts[0]}/${parts[1]}` : parts[0]
  return name === undefined || name === "" ? undefined : name
}

test("the bundle inlines only notified packages and includes the real provider files", async () => {
  const result = await build(bundleOptions({ root, pkg, write: false, metafile: true }))
  assert.ok(result.metafile !== undefined)
  const inputs = Object.keys(result.metafile.inputs)
  const notified = notifiedPackages()
  const bundled = new Set(
    inputs
      .map((input) => packageOf(input))
      .filter((name): name is string => name !== undefined),
  )
  assert.deepEqual(
    [...bundled].sort(),
    [
      "@fuman/io",
      "@fuman/net",
      "@fuman/node",
      "@fuman/utils",
      "@mtcute/core",
      "@mtcute/file-id",
      "@mtcute/tl-runtime",
      "@we-the-rebel-alliance/plugin-contract",
      "long",
      "yaml",
    ],
  )
  for (const input of inputs) {
    const name = packageOf(input)
    if (name !== undefined) assert.ok(notified.has(name), `${input} inlines ${name}, which NOTICE does not name`)
    assert.equal(input.endsWith(".wasm"), false, `${input} inlines a wasm file`)
  }
  for (const file of [
    "src/provider/adapter.ts",
    "src/provider/client.ts",
    "src/provider/connections.ts",
    "src/provider/crypto.ts",
    "src/provider/failures.ts",
    "src/provider/sign-in-real.ts",
    "src/provider/telegram.ts",
  ]) {
    assert.ok(inputs.includes(file), `the bundle does not include ${file}`)
  }
  assert.ok(inputs.some((input) => input.endsWith(".ts") && input.startsWith("src/provider/")), "the bundle has no provider input")
})

test("the committed dist/index.js is the bundle of the current source", async () => {
  const result = await build(bundleOptions({ root, pkg, write: false }))
  const output = result.outputFiles
  assert.ok(output !== undefined && output.length > 0, "the build wrote no output")
  const built = output[0]?.text
  assert.ok(built !== undefined && built.length > 0, "the build wrote no output")
  const committed = readFileSync(join(root, "dist", "index.js"), "utf8")
  assert.equal(committed, built, "dist/index.js is stale; run npm run bundle")
})
