// Rewrites fixtures/conformance.json from the plugin's fake Telegram port.
//
//   npm run fixtures
//
// This script records this plugin's fake port: it is deterministic, so every recorded answer can be rebuilt after a
// change to the fake port, the handlers or the manifest. Recording from real accounts comes with a later change.
import { generateKeyPairSync } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { manifest, packageName } from "../src/manifest.ts"
import { fakeTelegram } from "../test/support/fake.ts"
import { run, runtimeFor } from "../test/support/handlers.ts"

const runtime = runtimeFor()
const aliases = ["work", "personal"]
const account = "work"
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

// The one action: a real `notify` write, previewed and then committed. The recorded preview is what a person sees, so
// it carries the preview fields and not the private user id the commit reads from the stored plan.
const sendInput = { to: "-1000000700000001", text: "A message from the telegram plugin." }
const planned = await run(runtime, "plan_send", sendInput, account)
const preview = {
  output: planned.output,
  reaches: planned.reaches,
  changes: planned.changes,
  cost: planned.cost,
  trust: planned.trust,
}
const commit = await run(
  runtime,
  "commit_send",
  { planId: "plan_fixture_send_1" },
  account,
  { ok: true, agents: [] },
  { plan: planned },
)

// The grants the action's host signs: one that verifies, and the four refusals #40 asks every adopter to prove.
const keyPair = generateKeyPairSync("ed25519")
const publicKey = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString()
const nowSeconds = 1_800_000_000
const audience = packageName
const consumer = "consumer:fixture"
const act = "telegram.send"
const capability = "telegram.commit_send"
const manifestDigest = manifestHash(manifest)
const commitInput = { planId: "plan_fixture_send_1" }
let minted = 0

/** One signed grant, for the fixture's own host key. */
function token(overrides = {}) {
  minted += 1
  return signGrant({
    key: keyPair.privateKey,
    kid: "host_2026_12",
    audience,
    consumer,
    capability,
    account,
    scope: {},
    act,
    input: commitInput,
    manifest: manifestDigest,
    iat: nowSeconds - 5,
    exp: nowSeconds + 55,
    jti: `telegram_send_${minted}`,
    cfm: true,
    ...overrides,
  })
}

const request = { act, actions: { [act]: "required" }, audience, consumer, capability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const valid = token()
const wrongaud = token({ audience: "@we-the-rebel-alliance/other-plugin" })
const expiredtoken = token({ iat: nowSeconds - 120, exp: nowSeconds - 60 })
const replayed = token()
const replayedJti = JSON.parse(Buffer.from(replayed.split(".")[1], "base64url").toString("utf8")).jti

const grants = {
  publicKey,
  cases: [
    { name: "valid", token: valid, input: commitInput, request, store: { used: [] }, expect: { ok: true } },
    { name: "wrong-audience", token: wrongaud, input: commitInput, request, store: { used: [] }, expect: { ok: false, code: "GRANT_AUDIENCE_MISMATCH" } },
    { name: "digest-mismatch", token: valid, input: { planId: "plan_fixture_other" }, request, store: { used: [] }, expect: { ok: false, code: "GRANT_DIGEST_MISMATCH" } },
    { name: "expired", token: expiredtoken, input: commitInput, request, store: { used: [] }, expect: { ok: false, code: "GRANT_EXPIRED" } },
    { name: "replayed", token: replayed, input: commitInput, request, store: { used: [replayedJti] }, expect: { ok: false, code: "GRANT_REPLAYED" } },
  ],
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
  events: { emitted: ["changed"], status },
  actions: [
    {
      id: "telegram.send",
      preview: { answer: preview },
      commit: { answer: commit },
    },
  ],
  grants,
  rpc: { inputs: { plan_send: sendInput } },
  namespace: manifest.plugin.summary,
}

mkdirSync("fixtures", { recursive: true })
writeFileSync("fixtures/conformance.json", `${JSON.stringify(fixture, null, 2)}\n`)
console.log(`recorded fixtures/conformance.json for ${packageName}`)
