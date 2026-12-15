/**
 * The action-grant verifier `register` takes as its fourth argument (contract §8, §13).
 *
 * A host that supports preview-then-commit publishes its Ed25519 public key on `globalThis` at `Symbol.for("metal.action-key")`
 * (or `opencode.action-key` on an older host), and keeps durable storage in `ctx.storage`. This module reads that key and
 * backs the single-use `jti` ledger with that storage, so a commit carrying a host-signed grant is verified here and
 * nowhere else: `register` does the checking, and this module only supplies the key, the audience and the ledger.
 *
 * A host that publishes no key, or has no storage, gets no verifier. The plugin still starts, and every non-read method
 * over RPC stays behind a permission ask, which an unattended app cannot answer. That is a refusal, never an allow: a
 * missing verifier must not widen what the plugin accepts.
 */
import { createPublicKey, type KeyObject } from "node:crypto"
import type { GrantClaims, GrantKeys, GrantStore } from "@we-the-rebel-alliance/plugin-contract/grant"
import type { GrantWiring } from "@we-the-rebel-alliance/plugin-contract/register"

/** Where a host publishes its active Ed25519 action key. The contract's name is `metal.action-key`. */
export const ACTION_KEY = Symbol.for("metal.action-key")
/** The name an older host publishes its key under. */
export const LEGACY_ACTION_KEY = Symbol.for("opencode.action-key")

/** The storage prefix for one grant's receipt: the grant's `jti`, so a second call with it is `GRANT_REPLAYED`. */
export const RECEIPT_PREFIX = "grant:jti:"

const KID = /^[A-Za-z0-9._:-]{1,64}$/
const PRIVATE_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/

type Plain = Record<string, unknown>

const plain = (value: unknown): value is Plain => typeof value === "object" && value !== null && !Array.isArray(value)

/** The public key as a host publishes it: an Ed25519 JWK, a PEM public key, or a public `KeyObject`. */
function publicKeyOf(value: unknown): KeyObject | undefined {
  if (typeof value === "object" && value !== null && !(value instanceof Uint8Array)) {
    const held = value as { type?: unknown; asymmetricKeyType?: unknown; export?: unknown; kty?: unknown; crv?: unknown; x?: unknown; d?: unknown }
    if (held.type === "public" && held.asymmetricKeyType === "ed25519" && typeof held.export === "function") return value as KeyObject
    if (held.kty === "OKP" && held.crv === "Ed25519" && typeof held.x === "string" && held.x !== "" && held["d"] === undefined) {
      try {
        const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: held.x }, format: "jwk" })
        return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : undefined
      } catch {
        return undefined
      }
    }
  }
  if (typeof value === "string" && !PRIVATE_PEM.test(value)) {
    try {
      const key = createPublicKey(value)
      return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}

/** One published entry as the verifier's keys, or undefined when it is not a usable public key. */
export function keysOf(value: unknown): GrantKeys | undefined {
  if (!plain(value) || typeof value["kid"] !== "string" || !KID.test(value["kid"])) return undefined
  const key = publicKeyOf(value["jwk"] ?? value["publicKey"])
  if (key === undefined) return undefined
  const revoked = Array.isArray(value["revoked"]) && value["revoked"].every((id): id is string => typeof id === "string") ? [...value["revoked"]] : undefined
  return { keys: { [value["kid"]]: key }, ...(revoked === undefined ? {} : { revoked }) }
}

/** The host's published key, read once at setup, or undefined when there is none. */
export function hostKeys(scope: object = globalThis): GrantKeys | undefined {
  const globals = scope as Record<PropertyKey, unknown>
  return keysOf(globals[ACTION_KEY] ?? globals[LEGACY_ACTION_KEY])
}

/** The durable single-use ledger over OpenCode's storage. A storage that fails makes the verifier refuse, never allow. */
export function grantStore(storage: { readonly get: (key: string) => Promise<unknown>; readonly set: (key: string, value: unknown) => Promise<unknown> }): GrantStore {
  const inFlight = new Set<string>()
  return {
    async consume(claims: GrantClaims): Promise<boolean> {
      const key = `${RECEIPT_PREFIX}${claims.jti}`
      if (inFlight.has(key)) return false
      inFlight.add(key)
      try {
        if ((await storage.get(key)) !== undefined) return false
        await storage.set(key, { act: claims.act, digest: claims.digest, exp: claims.exp, cfm: claims.cfm === true })
        return true
      } finally {
        inFlight.delete(key)
      }
    },
  }
}

/** What a test may pin: the clock a grant's window is checked against, in whole seconds. */
export interface GrantWiringOptions {
  readonly now?: (() => number) | undefined
}

/** The grant wiring `register` takes, or undefined when the host publishes no key or has no durable storage. */
export function grantWiring(
  context: { readonly storage?: { readonly get?: unknown; readonly set?: unknown } | undefined },
  audience: string,
  scope: object = globalThis,
  options: GrantWiringOptions = {},
): GrantWiring | undefined {
  const keys = hostKeys(scope)
  if (keys === undefined) return undefined
  const storage = context.storage
  if (typeof storage?.get !== "function" || typeof storage?.set !== "function") return undefined
  return {
    keys,
    audience,
    ...(options.now === undefined ? {} : { now: options.now }),
    store: grantStore(storage as { readonly get: (key: string) => Promise<unknown>; readonly set: (key: string, value: unknown) => Promise<unknown> }),
  }
}
