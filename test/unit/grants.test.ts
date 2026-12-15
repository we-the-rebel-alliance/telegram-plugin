/** The grant verifier's wiring: the host's published key, the durable single-use ledger, and the honest fallback. */
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { test } from "node:test"
import { ACTION_KEY, grantStore, grantWiring, hostKeys, keysOf, LEGACY_ACTION_KEY, RECEIPT_PREFIX } from "../../src/grants.ts"

/** A durable store a test can read, standing in for OpenCode's `ctx.storage`. */
function memory(): { readonly read: Map<string, unknown>; readonly storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> } } {
  const read = new Map<string, unknown>()
  return {
    read,
    storage: {
      async get(key: string) {
        return read.get(key)
      },
      async set(key: string, value: unknown) {
        read.set(key, value)
      },
    },
  }
}

/** A grant claim, as the verifier hands the store: only the fields the receipt keeps. */
const claims = (jti: string, exp = 1_900_000_000) => ({ act: "telegram.messages.send", digest: "sha256:" + "a".repeat(64), exp, cfm: true, jti }) as never

test("the host's published key is read as one Ed25519 key, and a private one is refused", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString()
  const keys = keysOf({ kid: "host_test", publicKey: pem })
  assert.ok(keys !== undefined)
  assert.deepEqual(Object.keys(keys.keys), ["host_test"])
  // A JWK without `d` is a public key; one with `d` is private and refused.
  const jwk = publicKey.export({ format: "jwk" })
  assert.ok(keysOf({ kid: "host_test", jwk }) !== undefined)
  assert.equal(keysOf({ kid: "host_test", jwk: { ...jwk, d: "x" } }), undefined)
  // A private PEM never becomes a verifier key.
  assert.equal(keysOf({ kid: "host_test", publicKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString() }), undefined)
  // A key id outside the pattern, or no key at all, is no verifier.
  assert.equal(keysOf({ kid: "bad kid!", publicKey: pem }), undefined)
  assert.equal(keysOf({ kid: "host_test" }), undefined)
  assert.equal(keysOf(undefined), undefined)
})

test("hostKeys reads the contract's global, falls back to the older name, and prefers the newer one", () => {
  const first = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString()
  const second = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString()
  const published = (kid: string, publicKey: string) => ({ kid, publicKey })

  // The contract's own name.
  const newer: Record<PropertyKey, unknown> = {}
  Object.defineProperty(newer, ACTION_KEY, { value: published("host_new", first), configurable: true })
  const fromNewer = hostKeys(newer)
  assert.ok(fromNewer !== undefined)
  assert.deepEqual(Object.keys(fromNewer.keys), ["host_new"])

  // The older host publishes only under its own name: the fallback still finds it, so an older host gets a verifier.
  const older: Record<PropertyKey, unknown> = {}
  Object.defineProperty(older, LEGACY_ACTION_KEY, { value: published("host_old", second), configurable: true })
  const fromOlder = hostKeys(older)
  assert.ok(fromOlder !== undefined, "the older host's published key must be read")
  assert.deepEqual(Object.keys(fromOlder.keys), ["host_old"])

  // Both published: the contract's own name wins.
  const both: Record<PropertyKey, unknown> = {}
  Object.defineProperty(both, ACTION_KEY, { value: published("host_new", first), configurable: true })
  Object.defineProperty(both, LEGACY_ACTION_KEY, { value: published("host_old", second), configurable: true })
  const fromBoth = hostKeys(both)
  assert.ok(fromBoth !== undefined)
  assert.deepEqual(Object.keys(fromBoth.keys), ["host_new"], "the newer name must win when both are published")

  // Nothing published: no verifier, which is a refusal and never an allow.
  assert.equal(hostKeys({}), undefined)
})

test("grantWiring needs both a key and durable storage, and never widens what the plugin accepts", () => {
  const { publicKey } = generateKeyPairSync("ed25519")
  const published = { kid: "host_test", publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }
  const scope: Record<PropertyKey, unknown> = {}
  Object.defineProperty(scope, ACTION_KEY, { value: published, configurable: true })

  const { storage } = memory()
  const wired = grantWiring({ storage }, "@we-the-rebel-alliance/telegram-plugin", scope)
  assert.ok(wired !== undefined, "a key and storage must wire a verifier")
  assert.equal(wired.audience, "@we-the-rebel-alliance/telegram-plugin")

  // No storage: no verifier.
  assert.equal(grantWiring({}, "@we-the-rebel-alliance/telegram-plugin", scope), undefined)
  assert.equal(grantWiring({ storage: {} }, "@we-the-rebel-alliance/telegram-plugin", scope), undefined)
  // No key: no verifier.
  assert.equal(grantWiring({ storage }, "@we-the-rebel-alliance/telegram-plugin", {}), undefined)

  // An older host that publishes only under its own name still gets a verifier.
  const legacy: Record<PropertyKey, unknown> = {}
  Object.defineProperty(legacy, LEGACY_ACTION_KEY, { value: published, configurable: true })
  assert.ok(grantWiring({ storage }, "@we-the-rebel-alliance/telegram-plugin", legacy) !== undefined, "an older host must still wire a verifier")
})

test("the ledger spends a grant once, keys the receipt by jti, and refuses a second call", async () => {
  const { read, storage } = memory()
  const store = grantStore(storage)
  assert.equal(await store.consume(claims("jti_one")), true, "the first call must spend the grant")
  assert.ok(read.has(`${RECEIPT_PREFIX}jti_one`), "the receipt is written under the jti")
  assert.equal(await store.consume(claims("jti_one")), false, "a replay must be refused")
  assert.equal(await store.consume(claims("jti_two")), true, "another grant is its own receipt")
  // Two calls in flight at once: one spends, the other is refused.
  const [first, second] = await Promise.all([store.consume(claims("jti_three")), store.consume(claims("jti_three"))])
  assert.deepEqual([first, second].sort(), [false, true])
})

test("a store that throws makes the verifier refuse, never allow", async () => {
  const store = grantStore({
    async get() {
      throw new Error("storage is down")
    },
    async set() {
      throw new Error("storage is down")
    },
  })
  await assert.rejects(() => store.consume(claims("jti_offline")))
})
