// Rewrites fixtures/conformance.json from the plugin's fake Telegram port.
//
//   npm run fixtures
//
// This script records this plugin's fake port: it is deterministic, so every recorded answer can be rebuilt after a
// change to the fake port, the handlers or the manifest. Recording from real accounts comes with a later change.
import { mkdirSync, writeFileSync } from "node:fs"
import { manifest, packageName } from "../src/manifest.ts"
import { fakeTelegram } from "../test/support/fake.ts"
import { run, runtimeFor } from "../test/support/handlers.ts"

const runtime = runtimeFor()
const aliases = ["work", "personal"]
const status = await run(runtime, "status", {})
const accountsList = await run(runtime, "accounts_list", {})
const probe = {}
for (const alias of aliases) probe[alias] = await run(runtime, "probe", {}, alias)

const signedOut = runtimeFor(undefined, { provider: fakeTelegram({ signedOut: ["work"] }) })
let refusal
try {
  await run(signedOut, "probe", {}, "work")
  throw new Error("expected the signed-out probe to refuse")
} catch (error) {
  refusal = error instanceof Error ? error.message : String(error)
}

const fixture = {
  plugin: packageName,
  accounts: {
    real: true,
    aliases,
    required: { method: "probe", code: "ACCOUNT_REQUIRED" },
    unknown: { method: "probe", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" },
  },
  probe,
  accounts_list: accountsList,
  probe_refusal: { account: "work", refuses: refusal },
  events: { emitted: [], status },
  namespace: manifest.plugin.summary,
}

mkdirSync("fixtures", { recursive: true })
writeFileSync("fixtures/conformance.json", `${JSON.stringify(fixture, null, 2)}\n`)
console.log(`recorded fixtures/conformance.json for ${packageName}`)
