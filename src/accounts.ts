/**
 * The account wiring for the `integration` mechanism: one OpenCode integration per alias, through the contract's
 * `accounts` module.
 *
 * OpenCode holds each account's credential. This module registers one integration per alias, named `telegram` for
 * `default` and `telegram-<alias>` for every other alias, with one OAuth-type sign-in method for the phone number and
 * login code. The method's form asks for the phone number, an optional two-step password and, when the deployment sets
 * none, the person's own Telegram registration. OpenCode runs the attempt and stores the credential; this module keeps
 * only one live attempt per alias in memory and never writes a session itself.
 */
import type { Plugin } from "@opencode/plugin"
import { registerAccounts, type AccountsRegistration } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import {
  ATTEMPT_MS,
  SIGN_IN_HELP_URL,
  SIGN_IN_LABEL,
  SIGN_IN_METHOD_ID,
  credentialOf,
  labelOf,
  phoneOf,
  signInForm,
  storedOf,
  type CodeDelivery,
  type SignInAttempt,
  type TelegramRegistration,
  type TelegramSignIn,
} from "./provider/sign-in.ts"
import { attemptExpired, badRegistration, isWrongCode, wrongCode } from "./provider/telegram.ts"

/** The context part registration needs: the two transforms a plugin's setup context has. */
export type AccountsContext = Pick<Plugin.Context, "integration" | "mcp">

type IntegrationEditor = Parameters<Parameters<Plugin.Context["integration"]["transform"]>[0]>[0]
type MethodRegistration = Parameters<IntegrationEditor["method"]["update"]>[0]
type OAuthRegistration = Extract<MethodRegistration, { authorize: unknown }>
type OAuthAuthorization = Awaited<ReturnType<OAuthRegistration["authorize"]>>
type CodeAuthorization = Extract<OAuthAuthorization, { readonly mode: "code" }>

/** How the plugin signs in and out through the Telegram port, and its clock and timer seams. */
export interface SignInWiring {
  readonly port: TelegramSignIn
  /** The deployment's shared Telegram registration, when it sets one. */
  readonly shared?: TelegramRegistration
  /** The clock in milliseconds; `Date.now` when absent. */
  readonly now?: () => number
  /** Runs `fn` once after `ms`; answers a function that cancels it. The default uses an unref'd timer. */
  readonly later?: (fn: () => void, ms: number) => () => void
}

/** What account registration answers: the contract's result and a dispose that cancels every open attempt. */
export interface TelegramAccountsRegistration extends AccountsRegistration {
  dispose(): Promise<void>
}

interface AttemptState {
  readonly attempt: SignInAttempt
  readonly endsAt: number
  readonly own: boolean
  readonly registration: TelegramRegistration
  password: string | undefined
  timer: (() => void) | undefined
  closed: boolean
}

const API_ID_PATTERN = /^[0-9]{1,12}$/
const API_HASH_PATTERN = /^[0-9a-fA-F]{32}$/

function hasControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true
  }
  return false
}

const INSTRUCTIONS: Readonly<Record<CodeDelivery, string>> = {
  telegram: "Telegram sent a login code to your other signed-in Telegram devices. Enter it here.",
  sms: "Telegram sent a login code by SMS. Enter it here.",
  call: "Telegram is calling with a login code. Enter it here.",
  email: "Telegram sent a login code to your login email. Enter it here.",
  other: "Telegram sent a login code. Enter it here.",
}

function defaultLater(fn: () => void, ms: number): () => void {
  const timer = setTimeout(fn, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Register one integration per alias, with its sign-in method, and return what was registered. */
export async function registerTelegramAccounts(
  context: AccountsContext,
  manifest: Manifest,
  options: Readonly<Record<string, unknown>>,
  signIn: SignInWiring,
): Promise<TelegramAccountsRegistration> {
  const now = signIn.now ?? Date.now
  const later = signIn.later ?? defaultLater
  const attempts = new Map<string, AttemptState>()

  const forget = (alias: string, state: AttemptState): void => {
    state.closed = true
    const cancelTimer = state.timer
    state.timer = undefined
    if (cancelTimer !== undefined) cancelTimer()
    state.password = undefined
    if (attempts.get(alias) === state) attempts.delete(alias)
  }

  const endAttempt = async (alias: string, state: AttemptState): Promise<void> => {
    if (state.closed) return
    state.closed = true
    const cancelTimer = state.timer
    state.timer = undefined
    if (cancelTimer !== undefined) cancelTimer()
    state.password = undefined
    if (attempts.get(alias) === state) attempts.delete(alias)
    try {
      await state.attempt.cancel()
    } catch {
      // The attempt is already ended; cancelling it is best effort.
    }
  }

  const authorizeFor = (alias: string) => {
    return async (answer: unknown): Promise<CodeAuthorization> => {
      const input = isRecord(answer) ? answer : {}
      const phone = phoneOf(input.phone)
      const rawPassword = input.password
      const password = typeof rawPassword === "string" && rawPassword !== "" ? rawPassword : undefined

      let registration: TelegramRegistration
      let own: boolean
      if (signIn.shared === undefined) {
        const apiId = input.api_id
        const apiHash = input.api_hash
        if (
          typeof apiId !== "string" ||
          !API_ID_PATTERN.test(apiId) ||
          Number(apiId) <= 0 ||
          typeof apiHash !== "string" ||
          !API_HASH_PATTERN.test(apiHash)
        ) {
          throw badRegistration("own")
        }
        registration = { id: Number(apiId), hash: apiHash.toLowerCase() }
        own = true
      } else {
        registration = signIn.shared
        own = false
      }

      const previous = attempts.get(alias)
      if (previous !== undefined) await endAttempt(alias, previous)

      const attempt = await signIn.port.begin({ phone, registration })
      const state: AttemptState = {
        attempt,
        endsAt: now() + ATTEMPT_MS,
        own,
        registration,
        password,
        timer: undefined,
        closed: false,
      }
      attempts.set(alias, state)
      state.timer = later(() => {
        void endAttempt(alias, state)
      }, ATTEMPT_MS)

      const callback = async (rawCode: string): Promise<ReturnType<typeof credentialOf>> => {
        if (state.closed || attempts.get(alias) !== state) throw attemptExpired()
        if (now() >= state.endsAt) {
          await endAttempt(alias, state)
          throw attemptExpired()
        }
        if (typeof rawCode !== "string" || hasControl(rawCode)) throw wrongCode()
        const code = rawCode.trim()
        if (code.length < 1 || code.length > 64 || hasControl(code)) throw wrongCode()

        let result: { readonly session: string; readonly user: Parameters<typeof credentialOf>[0]["user"] }
        try {
          result = await state.attempt.finish({
            code,
            ...(state.password === undefined ? {} : { password: state.password }),
          })
        } catch (error) {
          if (isWrongCode(error)) throw error
          await endAttempt(alias, state)
          throw error
        }

        const ownRegistration = state.own ? state.registration : undefined
        const session = result.session
        const user = result.user
        forget(alias, state)
        return credentialOf({
          session,
          ...(user === undefined ? {} : { user }),
          ...(ownRegistration === undefined ? {} : { registration: ownRegistration }),
        })
      }

      return {
        url: SIGN_IN_HELP_URL,
        instructions: INSTRUCTIONS[attempt.delivery] ?? INSTRUCTIONS.other,
        mode: "code",
        expiresAt: state.endsAt,
        callback,
      }
    }
  }

  const revoke = async (credential: unknown): Promise<void> => {
    const stored = storedOf(credential)
    if (stored === undefined) return
    const registration = stored.registration ?? signIn.shared
    if (registration === undefined) return
    await signIn.port.signOut({ session: stored.session, registration })
  }

  const form = signInForm(signIn.shared !== undefined)
  const registration = await registerAccounts(context, {
    manifest,
    options,
    auth: (account, integrationID) => [
      {
        integrationID,
        method: { id: SIGN_IN_METHOD_ID, type: "oauth" as const, label: SIGN_IN_LABEL, form },
        authorize: authorizeFor(account.alias),
        revoke,
        label: labelOf,
      },
    ],
  })

  return {
    ...registration,
    async dispose(): Promise<void> {
      const open = [...attempts.entries()]
      await Promise.all(open.map(([alias, state]) => endAttempt(alias, state)))
    },
  }
}
