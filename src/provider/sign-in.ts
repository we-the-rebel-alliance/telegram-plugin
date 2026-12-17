/**
 * The sign-in side of the Telegram port, its form fields and the stored-session codec.
 *
 * The plugin keeps no session itself. OpenCode stores the credential, and `credentialOf` and `storedOf` translate
 * between that credential and the plain session the port uses. Every value the plugin puts in metadata or a label is
 * safe to show: no phone number, login code, password, registration hash or session appears there.
 */
import type { Credential } from "@opencode/plugin"
import type { Form } from "@opencode/schema/form"
import { oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { badPhone, badRegistration } from "./telegram.ts"
import type { TelegramUser } from "./port.ts"

/** The pair of values Telegram issues at my.telegram.org. Shared when the deployment supplies it, own when the person does. */
export interface TelegramRegistration {
  readonly id: number
  readonly hash: string
}

/** Where Telegram sent the login code. */
export type CodeDelivery = "telegram" | "sms" | "call" | "email" | "other"

/** One sign-in in progress: Telegram has sent a login code and waits for it. */
export interface SignInAttempt {
  readonly delivery: CodeDelivery
  /** Give Telegram the code, and the two-step password when the account has one. Never retries. */
  finish(
    input: { readonly code: string; readonly password?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly session: string; readonly user: TelegramUser }>
  /**
   * Give the attempt up and close whatever it holds. After cancel, a pending finish rejects promptly and a later finish
   * rejects; an adapter signs out a session that was won after cancel. cancel settles promptly and callers do not wait
   * for it. Never throws; safe to call twice and after `finish`.
   */
  cancel(): Promise<void>
}

/** The sign-in side of the Telegram port. */
export interface TelegramSignIn {
  /** Ask Telegram to send a login code to the person. One call, never retried. */
  begin(
    input: {
      readonly phone: string
      readonly registration: TelegramRegistration
      readonly kind?: "own" | "shared"
    },
    signal?: AbortSignal,
  ): Promise<SignInAttempt>
  /** Sign a session out at Telegram, so it leaves the person's device list. One call, never retried. */
  signOut(
    input: {
      readonly session: string
      readonly registration: TelegramRegistration
      readonly kind?: "own" | "shared"
    },
    signal?: AbortSignal,
  ): Promise<void>
}

/** The OAuth method id for the phone and login code sign-in. */
export const SIGN_IN_METHOD_ID = "telegram-code"
/** The label a person reads for the phone and login code sign-in. */
export const SIGN_IN_LABEL = "Phone number and login code"
/** The help link the host's attempt carries, because this sign-in has no page of its own. */
export const SIGN_IN_HELP_URL = "https://telegram.org/faq#login-and-sms"
/** How long the plugin keeps a sign-in attempt, in milliseconds. */
export const ATTEMPT_MS = 10 * 60 * 1000

const PHONE_PATTERN = "^\\+?[0-9 ().-]{7,24}$"
const API_ID_PATTERN = "^[0-9]{1,12}$"
const API_HASH_PATTERN = "^[0-9a-fA-F]{32}$"

const PHONE_FIELD: Form.StringField = {
  key: "phone",
  type: "string",
  title: "Phone number",
  description: "The phone number of the Telegram account, in international format with the country code.",
  required: true,
  pattern: PHONE_PATTERN,
}

const PASSWORD_FIELD: Form.StringField = {
  key: "password",
  type: "string",
  title: "Two-step password",
  description: "Only when the account has a two-step password. The plugin uses it once for this sign-in and never stores it.",
  required: false,
}

const API_ID_FIELD: Form.StringField = {
  key: "api_id",
  type: "string",
  title: "Telegram registration: api_id",
  description: `Your own Telegram registration. Sign in at my.telegram.org, open "API development tools" and copy api_id.`,
  required: true,
  pattern: API_ID_PATTERN,
}

const API_HASH_FIELD: Form.StringField = {
  key: "api_hash",
  type: "string",
  title: "Telegram registration: api_hash",
  description: "The api_hash from the same page. It is kept with the sign-in in OpenCode's credential store.",
  required: true,
  pattern: API_HASH_PATTERN,
}

/** The sign-in form fields: phone and password always, and the person's own Telegram registration when the deployment sets none. */
export function signInForm(shared: boolean): Form.Fields {
  return shared ? [PHONE_FIELD, PASSWORD_FIELD] : [PHONE_FIELD, PASSWORD_FIELD, API_ID_FIELD, API_HASH_FIELD]
}

/** True for a control character, a line or paragraph separator, or a bidi control. */
export function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return true
    if (code === 0x200e || code === 0x200f) return true
    if (code >= 0x202a && code <= 0x202e) return true
    if (code >= 0x2066 && code <= 0x2069) return true
  }
  return false
}

/** A Telegram phone number in international form, or the bad-phone refusal. The refusal never echoes the value. */
export function phoneOf(value: unknown): string {
  if (typeof value !== "string") throw badPhone()
  const trimmed = value.trim()
  if (hasControl(trimmed)) throw badPhone()
  const cleaned = trimmed.replace(/[ ().-]/g, "")
  const digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned
  if (!/^[0-9]{7,15}$/.test(digits)) throw badPhone()
  return `+${digits}`
}

function registrationFrom(value: unknown): TelegramRegistration | undefined {
  if (!isRecord(value)) return undefined
  if (Object.keys(value).some((key) => key !== "id" && key !== "hash")) return undefined
  const id = value["id"]
  const hash = value["hash"]
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || String(id).length > 12) return undefined
  if (typeof hash !== "string" || !/^[0-9a-fA-F]{32}$/.test(hash)) return undefined
  return { id, hash: hash.toLowerCase() }
}

/** Check that a value is a Telegram registration, lower-casing its hash, or refuse with the own-registration refusal. */
export function registrationOf(value: unknown): TelegramRegistration {
  const registration = registrationFrom(value)
  if (registration === undefined) throw badRegistration("own")
  return registration
}

/** The session stored in OpenCode's credential store. `registration` is present only for an own registration. */
export interface StoredSession {
  readonly session: string
  readonly registration?: TelegramRegistration
  readonly user?: TelegramUser
}

function validSession(session: unknown): session is string {
  return typeof session === "string" && session.length > 0 && session.trim() !== "" && session.length <= 16384
}

function strippedOf(value: string): string {
  return value.normalize("NFKC").replace(/[\s().\-/+_]|\p{Cf}/gu, "")
}

const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu

function safeName(name: string): string {
  return /\p{Nd}{7,}/u.test(strippedOf(name)) ? "" : name
}

function safeUsername(username: string): string {
  const stripped = strippedOf(username)
  if (stripped === "" || /^\p{Nd}+$/u.test(stripped)) return ""
  return username
}

/** The host's OAuth credential for one stored session. */
export function credentialOf(stored: StoredSession): Credential.OAuth {
  const session = stored.session
  if (!validSession(session)) {
    throw failure(
      "SCHEMA_VIOLATION",
      "Telegram answered a session this plugin cannot store",
      "Try the sign-in again, and tell the person if it repeats.",
    )
  }
  let registration: TelegramRegistration | undefined
  if (stored.registration !== undefined) {
    registration = registrationFrom(stored.registration)
    if (registration === undefined) {
      throw failure(
        "SCHEMA_VIOLATION",
        "Telegram answered a session this plugin cannot store",
        "Try the sign-in again, and tell the person if it repeats.",
      )
    }
  }
  const access = JSON.stringify({
    v: 1,
    session,
    ...(registration === undefined ? {} : { registration: { id: registration.id, hash: registration.hash } }),
  })
  const user = stored.user
  const held = user !== undefined && typeof user.id === "string" && /^[0-9]{1,20}$/.test(user.id) ? user : undefined
  const name = held === undefined ? "" : typeof held.name === "string" ? safeName(oneLine(held.name, 80)) : ""
  let username: string | undefined
  if (held !== undefined && typeof held.username === "string") {
    const text = safeUsername(oneLine(held.username, 64))
    if (text !== "") username = text
  }
  const metadata: Record<string, unknown> = {
    registration: registration === undefined ? "shared" : "own",
    ...(held === undefined
      ? {}
      : {
          userId: held.id,
          name,
          ...(username === undefined ? {} : { username }),
        }),
  }
  return {
    type: "oauth",
    methodID: SIGN_IN_METHOD_ID as Credential.OAuth["methodID"],
    access,
    refresh: "",
    expires: 0,
    metadata,
  }
}

/** The stored session in a host OAuth credential, or undefined when the value is not this plugin's credential. */
export function storedOf(credential: unknown): StoredSession | undefined {
  try {
    if (!isRecord(credential)) return undefined
    if (credential["type"] !== "oauth" || credential["methodID"] !== SIGN_IN_METHOD_ID) return undefined
    const access = credential["access"]
    if (typeof access !== "string") return undefined
    const payload = JSON.parse(access) as unknown
    if (!isRecord(payload)) return undefined
    if (Object.keys(payload).some((key) => key !== "v" && key !== "session" && key !== "registration")) return undefined
    if (!Object.hasOwn(payload, "v") || !Object.hasOwn(payload, "session") || payload["v"] !== 1) return undefined
    const session = payload["session"]
    if (!validSession(session)) return undefined
    let registration: TelegramRegistration | undefined
    if (Object.hasOwn(payload, "registration")) {
      registration = registrationFrom(payload["registration"])
      if (registration === undefined) return undefined
    }
    const metadata = credential["metadata"]
    let user: TelegramUser | undefined
    if (isRecord(metadata)) {
      const userId = metadata["userId"]
      const name = metadata["name"]
      const username = metadata["username"]
      if (typeof userId === "string" && userId.trim() !== "" && typeof name === "string") {
        user = {
          id: userId,
          name,
          ...(typeof username === "string" ? { username } : {}),
        }
      }
    }
    return {
      session,
      ...(registration === undefined ? {} : { registration }),
      ...(user === undefined ? {} : { user }),
    }
  } catch {
    return undefined
  }
}

/** A one-line label for a credential: @username when it has one, else the name, else undefined. */
export function labelOf(credential: unknown): string | undefined {
  const user = storedOf(credential)?.user
  if (user === undefined) return undefined
  const usernameText = user.username === undefined ? "" : safeUsername(oneLine(user.username, 64))
  const username = usernameText !== "" ? `@${usernameText}` : undefined
  const name = safeName(oneLine(user.name.replace(BIDI, ""), 80))
  const candidate = username ?? name
  if (candidate === "") return undefined
  const text = oneLine(candidate, 80)
  return text === "" ? undefined : text
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
