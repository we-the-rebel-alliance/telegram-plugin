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
import {
  createDynamicAccountsManager,
  registerAccounts,
  type AccountProfile,
  type AccountStorage,
  type AccountsRegistration,
  type DynamicAccountsManager,
} from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { RefusalError, failure } from "./errors.ts"
import { connectionFailure } from "./provider/failures.ts"
import type { SharedRegistrationSource } from "./registration.ts"
import {
  ATTEMPT_MS,
  SIGN_IN_HELP_URL,
  SIGN_IN_LABEL,
  SIGN_IN_METHOD_ID,
  credentialOf,
  hasControl,
  labelOf,
  phoneOf,
  signInForm,
  storedOf,
  type CodeDelivery,
  type SignInAttempt,
  type TelegramRegistration,
  type TelegramSignIn,
} from "./provider/sign-in.ts"
import {
  attemptExpired,
  badPassword,
  badRegistration,
  isWrongCode,
  sharedRegistrationUnavailable,
  signInUnavailable,
  wrongCode,
} from "./provider/telegram.ts"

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
  /** The deployment's shared Telegram registration source, when there is one. */
  readonly shared?: SharedRegistrationSource
  /** The clock in milliseconds; `Date.now` when absent. */
  readonly now?: () => number
  /** Runs `fn` once after `ms`; answers a function that cancels it. The default uses an unref'd timer. */
  readonly later?: (fn: () => void, ms: number) => () => void
}

/** What account registration answers: the contract's result and a dispose that cancels every open attempt. */
export interface TelegramAccountsRegistration extends AccountsRegistration {
  dispose(): Promise<void>
}

/** A dynamic accounts manager with per-alias sign-in cancellation and dispose. */
export interface TelegramAccountsManager extends DynamicAccountsManager {
  /** End any open or pending sign-in attempt for `alias` without touching sibling aliases. */
  cancelAlias(alias: string): void
  /** End every open sign-in attempt and wait up to `DISPOSE_WAIT_MS` for in-flight callbacks. */
  dispose(): Promise<void>
}

interface AttemptState {
  readonly attempt: SignInAttempt
  readonly endsAt: number
  readonly own: boolean
  readonly registration: TelegramRegistration
  readonly generation: number
  password: string | undefined
  timer: (() => void) | undefined
  finishing: boolean
  closed: boolean
}

/** How long `dispose` waits for sign-in callbacks in flight before it answers anyway, in milliseconds. */
export const DISPOSE_WAIT_MS = 5000

const API_ID_PATTERN = /^[0-9]{1,12}$/
const API_HASH_PATTERN = /^[0-9a-fA-F]{32}$/

const INSTRUCTIONS: Readonly<Record<CodeDelivery, string>> = {
  telegram: "Telegram sent a login code to your other signed-in Telegram devices. Enter it here.",
  sms: "Telegram sent a login code by SMS. Enter it here.",
  call: "Telegram is calling with a login code. Enter it here.",
  email: "Telegram sent a login code to your login email. Enter it here.",
  other: "Telegram sent a login code. Enter it here.",
}

/** The cancel function `defaultLater` returns, with its timer handle for tests. */
interface LaterTimerCancel {
  (): void
  readonly handle: ReturnType<typeof setTimeout>
}

/** The default timer: one unref'd timer, with a cancel function that clears it. */
export function defaultLater(fn: () => void, ms: number): LaterTimerCancel {
  const timer = setTimeout(fn, ms)
  timer.unref()
  const cancel = (): void => {
    clearTimeout(timer)
  }
  return Object.assign(cancel, { handle: timer })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function validAttempt(value: unknown): value is SignInAttempt {
  if (!isRecord(value)) return false
  const delivery = value["delivery"]
  if (delivery !== "telegram" && delivery !== "sms" && delivery !== "call" && delivery !== "email" && delivery !== "other") {
    return false
  }
  return typeof value["finish"] === "function" && typeof value["cancel"] === "function"
}

function refusalFor(error: unknown): RefusalError {
  return error instanceof RefusalError ? error : signInUnavailable()
}

function createSignInRuntime(signIn: SignInWiring) {
  const now = signIn.now ?? Date.now
  const later: (fn: () => void, ms: number) => () => void = signIn.later ?? defaultLater
  const attempts = new Map<string, AttemptState>()
  const generations = new Map<string, number>()
  const removals = new Map<string, number>()
  const inFlight = new Set<Promise<unknown>>()
  let nextGeneration = 0
  let disposed = false
  let disposal: Promise<void> | undefined

  const track = <T>(promise: Promise<T>): Promise<T> => {
    inFlight.add(promise)
    const clear = (): void => {
      inFlight.delete(promise)
    }
    promise.then(clear, clear)
    return promise
  }

  const forget = (alias: string, state: AttemptState): void => {
    state.closed = true
    const cancelTimer = state.timer
    state.timer = undefined
    if (cancelTimer !== undefined) cancelTimer()
    state.password = undefined
    if (attempts.get(alias) === state) attempts.delete(alias)
  }

  const cancelAttempt = (attempt: SignInAttempt): void => {
    let cancelling: Promise<void>
    try {
      cancelling = Promise.resolve(attempt.cancel())
    } catch {
      // A synchronous throw from cancel is swallowed; the attempt is already ended.
      return
    }
    track(
      cancelling.then(
        () => undefined,
        () => undefined,
      ),
    )
  }

  const signOutFresh = async (
    registration: TelegramRegistration,
    session: string,
    kind: "own" | "shared",
  ): Promise<void> => {
    try {
      await signIn.port.signOut({ session, registration, kind })
    } catch {
      // The fresh session could not be signed out; the refusal still stands.
    }
  }

  const endAttempt = (alias: string, state: AttemptState): void => {
    if (state.closed) return
    state.closed = true
    const cancelTimer = state.timer
    state.timer = undefined
    if (cancelTimer !== undefined) cancelTimer()
    state.password = undefined
    if (attempts.get(alias) === state) attempts.delete(alias)
    cancelAttempt(state.attempt)
  }

  const authorizeFor = (alias: string) => {
    const authorize = async (answer: unknown): Promise<CodeAuthorization> => {
      if (disposed) throw attemptExpired()
      const input = isRecord(answer) ? answer : {}
      const phone = phoneOf(input.phone)
      const rawPassword = input.password
      const password = typeof rawPassword === "string" && rawPassword !== "" ? rawPassword : undefined
      if (password !== undefined && hasControl(password)) throw badPassword()

      const removedBefore = removals.get(alias) ?? 0
      let registration: TelegramRegistration
      let own: boolean
      const source = signIn.shared
      const expectedBefore = source?.expected() === true
      const resolved = source === undefined ? undefined : await source.resolve()
      if (disposed || (removals.get(alias) ?? 0) !== removedBefore) throw attemptExpired()
      if (resolved?.registration !== undefined) {
        registration = resolved.registration
        own = false
      } else {
        const apiId = input.api_id
        const apiHash = input.api_hash
        const absentField = (value: unknown): boolean => value === undefined || value === ""
        const reason = resolved !== undefined && "reason" in resolved ? resolved.reason : undefined
        if (
          absentField(apiId) &&
          absentField(apiHash) &&
          (expectedBefore || reason === "unavailable" || reason === "malformed")
        ) {
          throw sharedRegistrationUnavailable()
        }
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
      }

      const generation = nextGeneration + 1
      nextGeneration = generation
      generations.set(alias, generation)
      const previous = attempts.get(alias)
      if (previous !== undefined) endAttempt(alias, previous)

      const beginning = track(
        Promise.resolve().then(() =>
          signIn.port.begin({ phone, registration, kind: own ? "own" : "shared" }),
        ),
      )
      const attempt = await beginning
      if (disposed || generations.get(alias) !== generation) {
        cancelAttempt(attempt)
        throw attemptExpired()
      }

      const state: AttemptState = {
        attempt,
        endsAt: now() + ATTEMPT_MS,
        own,
        registration,
        generation,
        password,
        timer: undefined,
        finishing: false,
        closed: false,
      }
      attempts.set(alias, state)
      state.timer = later(() => {
        endAttempt(alias, state)
      }, ATTEMPT_MS)
      if (!validAttempt(attempt)) {
        endAttempt(alias, state)
        throw signInUnavailable()
      }

      const runCallback = async (rawCode: string): Promise<ReturnType<typeof credentialOf>> => {
        if (state.closed || attempts.get(alias) !== state || generations.get(alias) !== state.generation || disposed) {
          endAttempt(alias, state)
          throw attemptExpired()
        }
        if (now() >= state.endsAt) {
          endAttempt(alias, state)
          throw attemptExpired()
        }
        if (state.finishing) {
          throw failure("INPUT_INVALID", "a login code is already being checked for this sign-in", "Wait for it to finish.")
        }
        const code = typeof rawCode === "string" ? rawCode.trim() : ""
        if (code.length < 1 || code.length > 64 || hasControl(code)) throw wrongCode()

        state.finishing = true
        let result: Awaited<ReturnType<SignInAttempt["finish"]>>
        try {
          result = await state.attempt.finish({
            code,
            ...(state.password === undefined ? {} : { password: state.password }),
          })
        } catch (error) {
          state.finishing = false
          const stale =
            state.closed || attempts.get(alias) !== state || generations.get(alias) !== state.generation || disposed
          endAttempt(alias, state)
          if (isWrongCode(error) && stale) {
            throw attemptExpired()
          }
          throw error
        }
        state.finishing = false

        if (state.closed || attempts.get(alias) !== state || generations.get(alias) !== state.generation || disposed) {
          endAttempt(alias, state)
          await signOutFresh(state.registration, result.session, state.own ? "own" : "shared")
          throw attemptExpired()
        }

        let reply: ReturnType<typeof credentialOf>
        try {
          reply = credentialOf({
            session: result.session,
            user: result.user,
            ...(state.own ? { registration: state.registration } : {}),
          })
        } catch (error) {
          endAttempt(alias, state)
          await signOutFresh(state.registration, result.session, state.own ? "own" : "shared")
          throw error
        }
        forget(alias, state)
        return reply
      }
      const callback = (rawCode: string): Promise<ReturnType<typeof credentialOf>> => {
        const running = runCallback(rawCode).catch((error: unknown) => {
          throw refusalFor(error)
        })
        return track(running)
      }

      return {
        url: SIGN_IN_HELP_URL,
        instructions: INSTRUCTIONS[attempt.delivery] ?? INSTRUCTIONS.other,
        mode: "code",
        expiresAt: state.endsAt,
        callback,
      }
    }
    return (answer: unknown): Promise<CodeAuthorization> => {
      return authorize(answer).catch((error: unknown) => {
        throw refusalFor(error)
      })
    }
  }

  const revoke = async (credential: unknown): Promise<void> => {
    try {
      const stored = storedOf(credential)
      if (stored === undefined) return
      let registration: TelegramRegistration | undefined = stored.registration
      let kind: "own" | "shared" = "own"
      if (registration === undefined) {
        const resolved = await signIn.shared?.resolve()
        if (resolved === undefined) return
        if (resolved.registration === undefined) {
          if (resolved.reason === "unavailable" || resolved.reason === "malformed") throw connectionFailure()
          return
        }
        registration = resolved.registration
        kind = "shared"
      }
      const task = track(
        Promise.resolve().then(() => signIn.port.signOut({ session: stored.session, registration, kind })),
      )
      let timedOut = false
      let fireTimeout: (() => void) | undefined
      const timeout = new Promise<void>((resolve) => {
        fireTimeout = resolve
      })
      const cancelTimer = later(() => {
        timedOut = true
        fireTimeout?.()
      }, DISPOSE_WAIT_MS)
      try {
        await Promise.race([task, timeout])
      } finally {
        cancelTimer()
      }
      if (timedOut) {
        // The host logs this refusal and still removes the credential; the background sign-out goes on.
        throw connectionFailure()
      }
    } catch (error) {
      throw refusalFor(error)
    }
  }

  const authFor = (account: AccountProfile, integrationID: string) => [
    {
      integrationID,
      method: {
        id: SIGN_IN_METHOD_ID,
        type: "oauth" as const,
        label: SIGN_IN_LABEL,
        form: signInForm(signIn.shared?.expected() === true),
      },
      authorize: authorizeFor(account.alias),
      revoke,
      label: labelOf,
    },
  ]

  const cancelAlias = (alias: string): void => {
    removals.set(alias, (removals.get(alias) ?? 0) + 1)
    const generation = nextGeneration + 1
    nextGeneration = generation
    generations.set(alias, generation)
    const state = attempts.get(alias)
    if (state !== undefined) endAttempt(alias, state)
  }

  const waitForInFlight = async (): Promise<void> => {
    if (inFlight.size === 0) return
    let timedOut = false
    let fireTimeout: (() => void) | undefined
    const timeout = new Promise<void>((resolve) => {
      fireTimeout = resolve
    })
    const cancelTimer = later(() => {
      timedOut = true
      fireTimeout?.()
    }, DISPOSE_WAIT_MS)
    try {
      while (!timedOut && inFlight.size > 0) {
        const pending = [...inFlight]
        await Promise.race([
          Promise.all(pending.map((promise) => promise.catch(() => undefined))).then(() => undefined),
          timeout,
        ])
      }
    } finally {
      cancelTimer()
    }
  }

  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal
    disposed = true
    disposal = (async () => {
      for (const [alias, state] of [...attempts.entries()]) endAttempt(alias, state)
      await waitForInFlight()
    })()
    return disposal
  }

  return {
    authFor,
    cancelAlias,
    dispose,
  }
}

/** Register one integration per alias, with its sign-in method, and return what was registered. */
export async function registerTelegramAccounts(
  context: AccountsContext,
  manifest: Manifest,
  options: Readonly<Record<string, unknown>>,
  signIn: SignInWiring,
): Promise<TelegramAccountsRegistration> {
  const runtime = createSignInRuntime(signIn)
  const registration = await registerAccounts(context, {
    manifest,
    options,
    auth: runtime.authFor,
  })
  return {
    ...registration,
    dispose: runtime.dispose,
  }
}

/**
 * Create a dynamic accounts manager backed by persistent host storage (`accounts.dynamic.v1`) so aliases added or
 * removed at runtime update OpenCode's integrations without restarting the plugin.
 */
export function createTelegramAccountsManager(
  context: AccountsContext & { readonly storage: AccountStorage },
  manifest: Manifest,
  options: Readonly<Record<string, unknown>>,
  signIn: SignInWiring,
): TelegramAccountsManager {
  const runtime = createSignInRuntime(signIn)
  const manager = createDynamicAccountsManager(context, {
    manifest,
    options,
    auth: runtime.authFor,
  })
  return {
    add: (input) => manager.add(input),
    remove: (input) => manager.remove(input),
    list: () => manager.list(),
    profiles: () => manager.profiles(),
    sync: () => manager.sync(),
    cancelAlias: runtime.cancelAlias,
    dispose: runtime.dispose,
  }
}
