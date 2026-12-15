import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

const TELEGRAM = "tele" + "gram"

/** The Telegram client libraries and addresses, assembled from fragments so this file carries none whole. */
const LIBRARIES = ["gram" + "js", "mt" + "cute", "teleg" + "raf", `node-${TELEGRAM}-bot-api`, "mt" + "proto"]
const ADDRESSES = [new RegExp(`${TELEGRAM}\\.org`, "i"), new RegExp(`${TELEGRAM}\\.me\\b`, "i"), /\bt\.me\b/i]
const TELEGRAM_IMPORT = new RegExp(`\\bfrom\\s+["']${TELEGRAM}["']`, "i")

test("no file under src outside src/provider names a Telegram address or a client library", () => {
  const files = readdirSync(join(root, "src"), { recursive: true, encoding: "utf8" })
    .filter((path) => !path.startsWith("provider/") && !path.startsWith("provider\\"))
    .filter((path) => /\.(?:ts|js)$/.test(path))
  assert.ok(files.length > 0, "src holds no source file outside provider")
  for (const path of files) {
    const relative = `src/${path.replaceAll("\\", "/")}`
    const text = readFileSync(join(root, relative), "utf8")
    const lower = text.toLowerCase()
    for (const library of LIBRARIES) {
      assert.equal(lower.includes(library), false, `${relative} names the Telegram library ${library}`)
    }
    for (const address of ADDRESSES) {
      assert.equal(address.test(text), false, `${relative} names a Telegram address`)
    }
    assert.equal(TELEGRAM_IMPORT.test(text), false, `${relative} imports a Telegram client library`)
  }
})
