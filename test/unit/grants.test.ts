/** The grant verifier's wiring: the host's published key, the durable single-use ledger, and the honest fallback. */
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { test } from "node:test"
import { ACTION_KEY, grantStore, grantWiring, hostKeys, keysOf, RECEIPT_PREFIX } from "../../src/grants.ts"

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

test("hostKeys reads the host's neutral global action key", () => {
  const first = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString()
  const published = (kid: string, publicKey: string) => ({ kid, publicKey })

  const scope: Record<PropertyKey, unknown> = {}
  Object.defineProperty(scope, ACTION_KEY, { value: published("host_new", first), configurable: true })
  const fromScope = hostKeys(scope)
  assert.ok(fromScope !== undefined)
  assert.deepEqual(Object.keys(fromScope.keys), ["host_new"])

  // Nothing published: no verifier, which is a refusal and never an allow.
  assert.equal(hostKeys({}), undefined)
})

test("grantWiring ignores plugin and user configuration and takes keys only from the host scope", () => {
  const { publicKey } = generateKeyPairSync("ed25519")
  const published = { kid: "host_test", publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }
  const scope: Record<PropertyKey, unknown> = {}
  Object.defineProperty(scope, ACTION_KEY, { value: published, configurable: true })
  const { storage } = memory()
  const configured = {
    storage,
    options: { grants: ["not-authority"], grant: "not-authority" },
    grant: "not-authority",
    actionKey: published,
  }
  const wired = grantWiring(configured as never, "@we-the-rebel-alliance/telegram-plugin", scope)
  assert.ok(wired !== undefined)
  assert.deepEqual(Object.keys(wired.keys.keys), ["host_test"])
  assert.equal(grantWiring(configured as never, "@we-the-rebel-alliance/telegram-plugin", {}), undefined)
  assert.equal(
    grantWiring({ storage, options: { actionKey: published } } as never, "@we-the-rebel-alliance/telegram-plugin", {}),
    undefined,
  )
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

test("the host-owned receipt survives a new verifier instance and refuses replay after restart", async () => {
  const { storage } = memory()
  const before = grantStore(storage)
  assert.equal(await before.consume(claims("jti_restart")), true, "the first plugin instance spends the grant")
  const after = grantStore(storage)
  assert.equal(await after.consume(claims("jti_restart")), false, "a restarted plugin over the same host storage refuses the spent grant")
  assert.equal(await after.consume(claims("jti_after_restart")), true, "a fresh grant still verifies")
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
