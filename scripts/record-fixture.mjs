// Rewrites fixtures/conformance.json from the plugin's fake provider.
//
//   npm run fixtures
//
// This script is specific to the fake provider: it is deterministic, so every recorded answer can be rebuilt. A real
// plugin records from two real accounts with `npx plugin-kit record --account <alias>` instead, and deletes this
// script. A rename runs it once, because a cursor binds the plugin id and therefore changes with the name.
import { mkdirSync, writeFileSync } from "node:fs"
import { generateKeyPairSync } from "node:crypto"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifest, packageName } from "../src/manifest.ts"
import { run, runtimeFor } from "../test/support/handlers.ts"

const runtime = runtimeFor()
const source = manifest.sources[0]
if (source === undefined) throw new Error("the manifest declares no source")
const sourceName = typeof source.input?.source === "string" ? source.input.source : source.id
const account = "work"
const since = "2026-11-01T00:00:00.000Z"

const page = (input) => run(runtime, "events_list", input, input.account ?? account)
const workPage = await page({ source: sourceName, account: "work", since })
const personalPage = await page({ source: sourceName, account: "personal", since })
const scopedPage = await page({ source: sourceName, account: "work", since, scope: { channels: ["C1"] } })
const emptyPage = await page({ source: sourceName, account: "work", since: "2026-11-20T00:00:00.000Z" })
// Two messages share a timestamp: the first page lists one, and its cursor lists the other.
const tieFirst = await page({ source: sourceName, account: "work", since: "2026-11-05T00:00:00.000Z", limit: 1 })
const tieSecond = await page({ source: sourceName, account: "work", cursor: tieFirst.cursor })

async function refusal(input, chosen = account) {
  try {
    await run(runtime, "events_list", input, chosen)
  } catch (error) {
    if (error instanceof Error) return error.message
    throw error
  }
  throw new Error("expected a refusal")
}

const cursorRefusal = await refusal({ source: sourceName, cursor: workPage.cursor }, "personal")
const sourceRefusal = await refusal({ source: "other" })

const probe = await run(runtime, "probe", { source: sourceName }, account)
const suggest = await run(runtime, "list_channels", {}, account)
const status = await run(runtime, "status", {})

// The one action: a real `notify` write, previewed and then committed. The recorded preview is what a person sees, so
// it carries the preview fields and not the private channel and words that the commit reads from the stored plan.
const sendInput = { channel: "C1", text: "A message from the example plugin." }
const planned = await run(runtime, "plan_send", sendInput, account)
const preview = {
  output: planned.output,
  reaches: planned.reaches,
  changes: planned.changes,
  cost: planned.cost,
  trust: planned.trust,
}
// The commit answers `{ output, trust }`: what `act` checks, and what the action's own output describes.
const commit = await run(runtime, "send_message", { planId: "plan_fixture_send_1" }, account, { ok: true, agents: [] }, { plan: planned })

// The grants the action's host signs: one that verifies, and the four refusals #40 asks every adopter to prove.
const keyPair = generateKeyPairSync("ed25519")
const publicKey = keyPair.publicKey.export({ type: "spki", format: "pem" }).toString()
const nowSeconds = 1_800_000_000
const audience = packageName
const consumer = "consumer:fixture"
const act = "telegram.messages.send"
const capability = "telegram.send_message"
const manifestDigest = manifestHash(manifest)
const commitInput = { planId: "plan_fixture_send_1" }

/** One signed grant, for the fixture's own host key. */
function token(overrides = {}) {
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
    jti: `example_send_${Math.random().toString(36).slice(2, 10)}`,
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
    aliases: ["work", "personal"],
    required: { method: "events_list", code: "ACCOUNT_REQUIRED" },
    unknown: { method: "events_list", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" },
    cursors: [{ method: "events_list", account: "work", other: "personal", code: "CURSOR_INVALID" }],
  },
  sources: {
    [source.id]: {
      cases: [
        { name: "a work page", input: { source: sourceName, account: "work", since }, expect: "page", answer: workPage },
        { name: "a personal page", input: { source: sourceName, account: "personal", since }, expect: "page", answer: personalPage },
        { name: "only the confirmed channels", input: { source: sourceName, account: "work", since, scope: { channels: ["C1"] } }, expect: "page", answer: scopedPage },
        { name: "an empty window", input: { source: sourceName, account: "work", since: "2026-11-20T00:00:00.000Z" }, expect: "empty", answer: emptyPage },
        { name: "one event at a time, the first of a tie", input: { source: sourceName, account: "work", since: "2026-11-05T00:00:00.000Z", limit: 1 }, expect: "page", answer: tieFirst },
        { name: "the cursor after the first of a tie lists the second", input: { source: sourceName, account: "work", cursor: tieFirst.cursor }, expect: "page", answer: tieSecond },
        {
          name: "another account's cursor is refused",
          input: { source: sourceName, account: "personal", cursor: workPage.cursor },
          expect: "CURSOR_INVALID",
          refuses: cursorRefusal,
        },
        { name: "an unknown source is refused", input: { source: "other", account: "work" }, expect: "SOURCE_UNKNOWN", refuses: sourceRefusal },
      ],
      probe: { input: { source: sourceName, account }, answer: probe },
      suggest: { input: { source: sourceName, account }, answer: suggest },
    },
  },
  events: { emitted: ["changed"], status },
  actions: [
    {
      id: "telegram.messages.send",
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
