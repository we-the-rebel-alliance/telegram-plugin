/**
 * The fake sign-in port, integration door and signed-in port wrapper for the sign-in tests.
 *
 * Telegram facts this fake follows, read on 16 December 2026; nothing here was checked against a live account:
 *
 * - Sign-in is two calls. `auth.sendCode` takes `phone_number` ("Phone number in international format"), `api_id` and
 *   `api_hash`, and answers `auth.sentCode` with a `type` and a `phone_code_hash`. `auth.signIn` takes `phone_number`,
 *   `phone_code_hash` and `phone_code`, and answers `auth.authorization` with the `user`:
 *   https://core.telegram.org/api/auth, https://core.telegram.org/method/auth.sendCode,
 *   https://core.telegram.org/method/auth.signIn.
 * - Where the code goes is the `type`: `auth.sentCodeTypeApp` ("the code was sent as a Telegram service notification to
 *   all other logged-in sessions"), `auth.sentCodeTypeSms` ("the code was sent via SMS"), `auth.sentCodeTypeCall` (a
 *   phone call), `auth.sentCodeTypeEmailCode` ("the code was sent to the configured login email"), and others, some
 *   marked only for official clients in the page's words. `auth.sentCodeTypeSetUpEmailRequired` asks the person to set
 *   up a login email first: https://core.telegram.org/api/auth.
 * - `auth.signIn` may answer `auth.authorizationSignUpRequired`: "it means that account with this phone number doesn't
 *   exist yet". This plugin never signs anyone up.
 * - Two-step password: "an error 400 SESSION_PASSWORD_NEEDED may be returned, if the user has two-factor authentication
 *   enabled." The client then calls `account.getPassword` and `auth.checkPassword` with an SRP proof made from the
 *   password; the password itself is never sent: https://core.telegram.org/api/auth,
 *   https://core.telegram.org/api/srp.
 * - Listed errors of `auth.sendCode`: `API_ID_INVALID` ("API ID invalid."), `API_ID_PUBLISHED_FLOOD`,
 *   `PHONE_NUMBER_INVALID` ("The phone number is invalid."), `PHONE_NUMBER_BANNED` ("The provided phone number is banned
 *   from telegram."), `PHONE_NUMBER_FLOOD` ("You asked for the code too many times."), `PHONE_PASSWORD_FLOOD` ("You have
 *   tried logging in too many times."), `AUTH_RESTART`.
 * - Listed errors of `auth.signIn`: `PHONE_CODE_INVALID` ("The provided phone code is invalid."),
 *   `PHONE_CODE_EXPIRED` ("The phone code you provided has expired."), `PHONE_CODE_EMPTY`,
 *   `PHONE_NUMBER_UNOCCUPIED` ("The phone number is not yet being used."), `PHONE_NUMBER_INVALID`.
 * - Listed errors of `auth.checkPassword`: `PASSWORD_HASH_INVALID` ("The provided password hash is invalid."),
 *   `SRP_ID_INVALID`, `SRP_PASSWORD_CHANGED`: https://core.telegram.org/method/auth.checkPassword.
 * - A wait is error 420: "FLOOD_WAIT_X: A wait of X seconds is required": https://core.telegram.org/api/errors.
 * - A session Telegram no longer accepts answers 401: `AUTH_KEY_UNREGISTERED`, `SESSION_REVOKED` ("The authorization
 *   has been invalidated, because of the user terminating all sessions"), `SESSION_EXPIRED`, `USER_DEACTIVATED`:
 *   https://core.telegram.org/api/errors.
 * - `auth.logOut` "Logs out the user." and takes no parameters. The page lists no errors:
 *   https://core.telegram.org/method/auth.logOut.
 * - The pages do not say how long a login code stays valid or how many wrong tries Telegram allows.
 * - Test phone numbers have the reserved prefix `99966` and exist only on Telegram's test servers; that is why the
 *   tests use them.
 *
 * The fake knows two people and two registrations, invents sessions and never touches a network. `signedInOnly` stands
 * where part 2's real connection will stand: it asks the stored session and the fake's live set before every port call.
 */
import type { Credential, Plugin } from "@opencode/plugin"
import type { AccountsContext } from "../../src/accounts.ts"
import type { TelegramPort, TelegramUser } from "../../src/provider/port.ts"
import {
  attemptExpired,
  badRegistration,
  isWrongCode,
  needsSignIn,
  noTelegramAccount,
  passwordNeeded,
  wrongCode,
  wrongPassword,
} from "../../src/provider/telegram.ts"
import {
  phoneOf,
  registrationOf,
  type CodeDelivery,
  type StoredSession,
  type TelegramRegistration,
  type TelegramSignIn,
} from "../../src/provider/sign-in.ts"
import type { SharedRegistrationAnswer, SharedRegistrationSource } from "../../src/registration.ts"
import { PERSONAL_USER, WORK_USER } from "./fake.ts"

export const FAKE_PERSONAL_PHONE = "+9996610001"
export const FAKE_WORK_PHONE = "+9996620002"
export const FAKE_CODE = "00000"
export const FAKE_WRONG_CODE = "11111"
export const TWO_STEP = "not-a-real-password"
export const WRONG_TWO_STEP = "also-not-real"
export const FAKE_REGISTRATION_ONE: TelegramRegistration = { id: 1, hash: "0".repeat(32) }
export const FAKE_REGISTRATION_TWO: TelegramRegistration = { id: 2, hash: "f".repeat(32) }

/** A fixed shared registration source for tests that passed a registration directly before the broker route. */
export function fixedShared(registration: TelegramRegistration): SharedRegistrationSource {
  return {
    async resolve(): Promise<SharedRegistrationAnswer> {
      return { registration, route: "environment" }
    },
    expected: () => true,
    problems: () => [],
    dispose: () => undefined,
  }
}

/** Answer with the optional two-step field set. */
export function withTwoStep<T extends Readonly<Record<string, unknown>>>(answer: T, value: string) {
  return { ...answer, password: value }
}

/** What a test can plant in the fake sign-in: a delivery, a shared id and failures. */
export interface FakeSignInOptions {
  readonly delivery?: CodeDelivery
  readonly sharedId?: number
  readonly beginFailures?: Readonly<Record<string, Error>>
  readonly finishFailures?: Readonly<Record<string, Error>>
  readonly signOutFailures?: Readonly<Record<string, Error>>
  /**
   * Gate a successful finish until `release()`: `"gate"` rejects a pending finish when cancel is called and records one
   * sign-out for the session it had won, while `"hold"` keeps it waiting until `release()` even after cancel.
   */
  readonly finish?: "gate" | "hold"
}

/** One call the fake sign-in received. A registration is recorded by id only, never by hash. */
export interface FakeSignInCall {
  readonly method: "begin" | "finish" | "signOut"
  readonly phone?: string
  readonly registrationId?: number
  readonly code?: string
  readonly password?: string
  readonly session?: string
}

/** The fake sign-in port, with its calls, live sessions and open attempts. */
export interface FakeSignIn extends TelegramSignIn {
  readonly calls: readonly FakeSignInCall[]
  /** Release every finish held by the `"gate"` or `"hold"` option. */
  release(): void
  /** How many finishes are waiting at the gate now. */
  waiting(): number
  live(session: string): boolean
  end(session: string): void
  openAttempts(): number
}

interface Person {
  readonly user: TelegramUser
  readonly twoStep?: string
}

const PEOPLE: Readonly<Record<string, Person>> = {
  [FAKE_PERSONAL_PHONE]: { user: PERSONAL_USER },
  [FAKE_WORK_PHONE]: { user: WORK_USER, twoStep: TWO_STEP },
}

function accepted(registration: TelegramRegistration): boolean {
  return (
    (registration.id === FAKE_REGISTRATION_ONE.id && registration.hash === FAKE_REGISTRATION_ONE.hash) ||
    (registration.id === FAKE_REGISTRATION_TWO.id && registration.hash === FAKE_REGISTRATION_TWO.hash)
  )
}

interface OpenAttempt {
  readonly phone: string
  readonly person: Person
  readonly delivery: CodeDelivery
  readonly registrationId: number
  open: boolean
  cancelGate?: ((error: unknown) => void) | undefined
}

interface GateWaiter {
  resolve(): void
}

/** A deterministic sign-in port for tests: two people, two registrations, invented sessions and no network. */
export function fakeSignIn(options: FakeSignInOptions = {}): FakeSignIn {
  const calls: FakeSignInCall[] = []
  const liveSessions = new Set<string>()
  const open = new Set<OpenAttempt>()
  const beginFailures = new Map(Object.entries(options.beginFailures ?? {}))
  const finishFailures = new Map(Object.entries(options.finishFailures ?? {}))
  const signOutFailures = new Map(Object.entries(options.signOutFailures ?? {}))
  const gateWaiters = new Set<GateWaiter>()
  let gateReleased = false
  let nextSession = 0

  const close = (attempt: OpenAttempt): void => {
    attempt.open = false
    open.delete(attempt)
  }

  const finishAttempt = async (
    attempt: OpenAttempt,
    input: { readonly code: string; readonly password?: string },
  ): Promise<{ readonly session: string; readonly user: TelegramUser }> => {
    const record = { method: "finish" as const, phone: attempt.phone, code: input.code }
    calls.push(input.password === undefined ? record : withTwoStep(record, input.password))
    if (!attempt.open) throw attemptExpired()
    await Promise.resolve()
    if (!attempt.open) throw attemptExpired()
    const planted = finishFailures.get(attempt.phone)
    if (planted !== undefined) {
      finishFailures.delete(attempt.phone)
      if (!isWrongCode(planted)) close(attempt)
      throw planted
    }
    if (input.code !== FAKE_CODE) throw wrongCode()
    if (attempt.person.twoStep !== undefined) {
      if (input.password === undefined) {
        close(attempt)
        throw passwordNeeded()
      }
      if (input.password !== attempt.person.twoStep) {
        close(attempt)
        throw wrongPassword()
      }
    }
    close(attempt)
    nextSession += 1
    const session = `fake-session-${nextSession}`
    liveSessions.add(session)
    const result = { session, user: attempt.person.user }
    if (options.finish === undefined || gateReleased) return result
    try {
      await new Promise<void>((resolve, reject) => {
        const finishWait = (): void => {
          gateWaiters.delete(waiter)
          if (attempt.cancelGate === rejectWait) attempt.cancelGate = undefined
          resolve()
        }
        const rejectWait = (error: unknown): void => {
          gateWaiters.delete(waiter)
          if (attempt.cancelGate === rejectWait) attempt.cancelGate = undefined
          reject(error)
        }
        const waiter: GateWaiter = { resolve: finishWait }
        gateWaiters.add(waiter)
        if (options.finish === "gate") attempt.cancelGate = rejectWait
      })
    } catch (error) {
      liveSessions.delete(result.session)
      calls.push({ method: "signOut", session: result.session, registrationId: attempt.registrationId })
      throw error
    }
    return result
  }

  return {
    calls,
    async begin(input) {
      const phone = phoneOf(input.phone)
      const registration = registrationOf(input.registration)
      calls.push({ method: "begin", phone, registrationId: registration.id })
      if (!accepted(registration)) {
        if (options.sharedId !== undefined && options.sharedId === registration.id) {
          throw badRegistration("shared")
        }
        throw badRegistration("own")
      }
      const person = PEOPLE[phone]
      if (person === undefined) throw noTelegramAccount()
      const planted = beginFailures.get(phone) ?? (typeof input.phone === "string" ? beginFailures.get(input.phone) : undefined)
      if (planted !== undefined) throw planted
      const attempt: OpenAttempt = {
        phone,
        person,
        delivery: options.delivery ?? "telegram",
        registrationId: registration.id,
        open: true,
      }
      open.add(attempt)
      return {
        delivery: attempt.delivery,
        finish: (value, _signal) => finishAttempt(attempt, value),
        cancel: async () => {
          close(attempt)
          const rejectGate = attempt.cancelGate
          attempt.cancelGate = undefined
          if (options.finish === "gate" && rejectGate !== undefined) rejectGate(attemptExpired())
        },
      }
    },
    async signOut(input) {
      calls.push({
        method: "signOut",
        session: input.session,
        ...(typeof input.registration?.id === "number" ? { registrationId: input.registration.id } : {}),
      })
      const planted = signOutFailures.get(input.session)
      if (planted !== undefined) throw planted
      liveSessions.delete(input.session)
    },
    release() {
      gateReleased = true
      for (const waiter of [...gateWaiters]) waiter.resolve()
    },
    waiting() {
      return gateWaiters.size
    },
    live(session) {
      return liveSessions.has(session)
    },
    end(session) {
      liveSessions.delete(session)
    },
    openAttempts() {
      return open.size
    },
  }
}

type IntegrationEditor = Parameters<Parameters<Plugin.Context["integration"]["transform"]>[0]>[0]
type MethodRegistration = Parameters<IntegrationEditor["method"]["update"]>[0]
type OAuthRegistration = Extract<MethodRegistration, { readonly authorize: unknown }>
type OAuthReply = Awaited<ReturnType<OAuthRegistration["authorize"]>>
type CodeReply = Extract<OAuthReply, { readonly mode: "code" }>

/** The fake integration door and credential store, enough for the sign-in tests. */
export interface FakeIntegrations {
  readonly context: AccountsContext
  readonly connection: Plugin.Context["integration"]["connection"]
  /** Every auth method registered, in order. */
  readonly methods: readonly OAuthRegistration[]
  /** Every integration id the editor updated. */
  readonly updates: readonly string[]
  mcpTouched(): boolean
  methodOf(integrationID: string): OAuthRegistration | undefined
  start(integrationID: string, answer: Parameters<OAuthRegistration["authorize"]>[0]): Promise<CodeReply>
  complete(integrationID: string, heldGrant: CodeReply, code: string): Promise<Credential.OAuth>
  disconnect(integrationID: string): Promise<void>
  stored(integrationID: string): Credential.Value | undefined
  /** Run every registered integration transform callback again, as a host reload does. */
  reload(): Promise<void>
}

/** A small stand-in for the host's integration door and credential store. */
export function fakeIntegrations(): FakeIntegrations {
  const integrations = new Map<string, { id: string; name: string }>()
  const methods: OAuthRegistration[] = []
  const callbacks: Array<(value: unknown) => void> = []
  const updates: string[] = []
  const store = new Map<string, Credential.OAuth>()
  const connectionToIntegration = new Map<string, string>()
  let mcpWasTouched = false

  const connectionOf = (integrationID: string) => ({
    type: "credential" as const,
    id: `cred_${integrationID}` as never,
    label: integrationID,
    method: "oauth" as const,
  })

  const connection = {
    async active(integrationID: string) {
      if (!store.has(integrationID)) return undefined
      const info = connectionOf(integrationID)
      connectionToIntegration.set(info.id, integrationID)
      return info
    },
    async resolve(info: { readonly type?: string; readonly id?: string }) {
      if (info.type !== "credential" || typeof info.id !== "string") return undefined
      const integrationID = connectionToIntegration.get(info.id)
      if (integrationID === undefined) return undefined
      return store.get(integrationID)
    },
    async status() {
      return undefined
    },
  }

  const editor = {
    list: () => [...integrations.values()],
    get: (id: string) => integrations.get(id),
    update(id: string, change: (integration: { id: string; name: string }) => void) {
      const integration = { id, name: "" }
      change(integration)
      integrations.set(id, integration)
      updates.push(id)
    },
    remove(id: string) {
      integrations.delete(id)
    },
    method: {
      list: (integrationID: string) => methods.filter((method) => method.integrationID === integrationID),
      update(registration: unknown) {
        const method = registration as OAuthRegistration
        const index = methods.findIndex(
          (entry) => entry.integrationID === method.integrationID && entry.method.id === method.method.id,
        )
        if (index === -1) methods.push(method)
        else methods[index] = method
      },
      remove(integrationID: string, method: { readonly method?: unknown }) {
        const index = methods.findIndex((entry) => entry.integrationID === integrationID && entry.method === method.method)
        if (index !== -1) methods.splice(index, 1)
      },
    },
  }

  const context = {
    integration: {
      transform: async (callback: (value: unknown) => void) => {
        callbacks.push(callback)
        callback(editor)
        return {
          dispose: async () => {
            const index = callbacks.indexOf(callback)
            if (index !== -1) callbacks.splice(index, 1)
          },
        }
      },
      connection,
    },
    mcp: {
      transform: async (callback: (editor: unknown) => void) => {
        mcpWasTouched = true
        callback({ set: () => undefined })
        return { dispose: async () => undefined }
      },
    },
  } as unknown as AccountsContext

  const methodOf = (integrationID: string): OAuthRegistration | undefined =>
    methods.find((method) => method.integrationID === integrationID)

  return {
    context,
    connection: context.integration.connection,
    methods,
    updates,
    mcpTouched: () => mcpWasTouched,
    methodOf,
    async start(integrationID, answer) {
      const method = methodOf(integrationID)
      if (method === undefined) throw new Error(`no sign-in method is registered for ${integrationID}`)
      const reply = await method.authorize(answer)
      if (reply.mode !== "code") throw new Error("the fake only starts code attempts")
      return reply
    },
    async complete(integrationID, heldGrant, code) {
      const held = await heldGrant.callback(code)
      store.set(integrationID, held)
      return held
    },
    async disconnect(integrationID) {
      const held = store.get(integrationID)
      store.delete(integrationID)
      if (held === undefined) return
      const method = methodOf(integrationID)
      if (method?.revoke === undefined) return
      await method.revoke(held)
    },
    stored(integrationID) {
      return store.get(integrationID)
    },
    async reload() {
      for (const callback of [...callbacks]) callback(editor)
    },
  }
}

/**
 * A port whose every member first reads the alias's stored session and refuses with NEEDS_SIGN_IN when there is none
 * or the sign-in service says the session is no longer live. This stands where part 2's real connection will stand.
 */
export function signedInOnly(
  port: TelegramPort,
  sessions: (alias: string) => Promise<StoredSession | undefined>,
  service: { readonly live: (session: string) => boolean },
): TelegramPort {
  const wrapped: Record<string, unknown> = {}
  for (const key of Object.keys(port)) {
    const value = (port as unknown as Record<string, unknown>)[key]
    if (typeof value !== "function") {
      wrapped[key] = value
      continue
    }
    if (key === "withSession") {
      wrapped[key] = async (
        alias: string,
        signal: AbortSignal | undefined,
        action: (bound: TelegramPort) => Promise<unknown>,
      ) => {
        const stored = await sessions(alias)
        if (stored === undefined || !service.live(stored.session)) throw needsSignIn(alias)
        return port.withSession(alias, signal, (bound) => action(signedInOnly(bound, sessions, service)))
      }
      continue
    }
    wrapped[key] = async (alias: string, ...args: unknown[]) => {
      const stored = await sessions(alias)
      if (stored === undefined || !service.live(stored.session)) throw needsSignIn(alias)
      return (value as (...params: unknown[]) => unknown).apply(port, [alias, ...args])
    }
  }
  return wrapped as unknown as TelegramPort
}
