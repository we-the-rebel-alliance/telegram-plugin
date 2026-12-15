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

// The reply action records on a fresh fake, so its first message id is the same on every replay.
const replyRuntime = runtimeFor()
const replyInput = { chat: "-1000000700000001", message: 2, text: "A reply from the telegram plugin." }
const replyPlanned = await run(replyRuntime, "plan_reply", replyInput, account)
const replyPreview = {
  output: replyPlanned.output,
  reaches: replyPlanned.reaches,
  changes: replyPlanned.changes,
  cost: replyPlanned.cost,
  trust: replyPlanned.trust,
}
const replyCommit = await run(
  replyRuntime,
  "commit_reply",
  { planId: "plan_fixture_reply_1" },
  account,
  { ok: true, agents: [] },
  { plan: replyPlanned },
)

// The grants the action's host signs: one that verifies, and the four refusals #40 asks every adopter to prove.
const keyPair = generateKeyPairSync("ed25519")
const publicKey = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString()
const nowSeconds = 1_800_000_000
const audience = packageName
const consumer = "consumer:fixture"
const act = "telegram.send"
const capability = "telegram.commit_send"
const replyAct = "telegram.reply"
const replyCapability = "telegram.commit_reply"
const manifestDigest = manifestHash(manifest)
const commitInput = { planId: "plan_fixture_send_1" }
const replyCommitInput = { planId: "plan_fixture_reply_1" }
let minted = 0

/** One signer for an action, over the fixture's own host key. */
function signer(defaults) {
  return (overrides = {}) => {
    minted += 1
    return signGrant({
      key: keyPair.privateKey,
      kid: "host_2026_12",
      audience,
      consumer,
      account,
      scope: {},
      manifest: manifestDigest,
      iat: nowSeconds - 5,
      exp: nowSeconds + 55,
      jti: `telegram_send_${minted}`,
      cfm: true,
      ...defaults,
      ...overrides,
    })
  }
}

/** The five grant cases for one action, with the token always written as shorthand. */
function grantCases(prefix, sign, input, request) {
  const cases = []
  {
    const token = sign()
    cases.push({ name: `${prefix}valid`, token, input, request, store: { used: [] }, expect: { ok: true } })
  }
  {
    const token = sign({ audience: "@we-the-rebel-alliance/other-plugin" })
    cases.push({ name: `${prefix}wrong-audience`, token, input, request, store: { used: [] }, expect: { ok: false, code: "GRANT_AUDIENCE_MISMATCH" } })
  }
  {
    const token = sign()
    cases.push({ name: `${prefix}digest-mismatch`, token, input: { planId: "plan_fixture_other" }, request, store: { used: [] }, expect: { ok: false, code: "GRANT_DIGEST_MISMATCH" } })
  }
  {
    const token = sign({ iat: nowSeconds - 120, exp: nowSeconds - 60 })
    cases.push({ name: `${prefix}expired`, token, input, request, store: { used: [] }, expect: { ok: false, code: "GRANT_EXPIRED" } })
  }
  {
    const token = sign()
    const jti = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).jti
    cases.push({ name: `${prefix}replayed`, token, input, request, store: { used: [jti] }, expect: { ok: false, code: "GRANT_REPLAYED" } })
  }
  return cases
}

const request = { act, actions: { [act]: "required" }, audience, consumer, capability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const replyRequest = { act: replyAct, actions: { [replyAct]: "required" }, audience, consumer, capability: replyCapability, account, scope: {}, manifest: manifestDigest, now: nowSeconds }
const signSend = signer({ act, capability, input: commitInput })
const signReply = signer({ act: replyAct, capability: replyCapability, input: replyCommitInput })

const grants = {
  publicKey,
  cases: [
    ...grantCases("", signSend, commitInput, request),
    ...grantCases("reply-", signReply, replyCommitInput, replyRequest),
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
    {
      id: "telegram.reply",
      preview: { answer: replyPreview },
      commit: { answer: replyCommit },
    },
  ],
  grants,
  rpc: { inputs: { plan_send: sendInput, plan_reply: replyInput } },
  namespace: manifest.plugin.summary,
}

mkdirSync("fixtures", { recursive: true })
writeFileSync("fixtures/conformance.json", `${JSON.stringify(fixture, null, 2)}\n`)
console.log(`recorded fixtures/conformance.json for ${packageName}`)
