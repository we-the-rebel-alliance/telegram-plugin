import assert from "node:assert/strict"
import { test } from "node:test"
import type { Credential } from "@opencode/plugin"
import type { ConnectorTokenResult } from "@we-the-rebel-alliance/plugin-contract/credentials"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { DISPOSE_WAIT_MS, defaultLater, registerTelegramAccounts, type TelegramAccountsRegistration } from "../../src/accounts.ts"
import { RefusalError, failure } from "../../src/errors.ts"
import { manifest } from "../../src/manifest.ts"
import { connectionFailure } from "../../src/provider/failures.ts"
import {
  createSharedRegistration,
  type SharedRegistrationAnswer,
  type SharedRegistrationSource,
} from "../../src/registration.ts"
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
  type StoredSession,
  type TelegramRegistration,
  type TelegramSignIn,
} from "../../src/provider/sign-in.ts"
import {
  attemptExpired,
  badPassword,
  badPhone,
  badRegistration,
  codeExpired,
  isWrongCode,
  needsSignIn,
  noTelegramAccount,
  passwordNeeded,
  phoneRefused,
  sharedRegistrationUnavailable,
  signInWait,
  wrongCode,
  wrongPassword,
} from "../../src/provider/telegram.ts"
import { sessionReader } from "../../src/sessions.ts"
import { fakeTelegram, PERSONAL_USER, WORK_USER } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"
import {
  FAKE_CODE,
  FAKE_PERSONAL_PHONE,
  FAKE_REGISTRATION_ONE,
  FAKE_REGISTRATION_TWO,
  FAKE_WORK_PHONE,
  FAKE_WRONG_CODE,
  TWO_STEP,
  WRONG_TWO_STEP,
  fakeIntegrations,
  fakeSignIn,
  fixedShared,
  signedInOnly,
  withTwoStep,
  type FakeIntegrations,
  type FakeSignIn,
  type FakeSignInOptions,
} from "../support/sign-in.ts"
import { manualTiming, type ManualTiming } from "../support/timing.ts"

const SHARED = FAKE_REGISTRATION_ONE
const OTHER_REGISTRATION: TelegramRegistration = { id: 3, hash: "0".repeat(32) }
const UNKNOWN_PHONE = ["+99966", "99999"].join("")
const OPTIONS = { accounts: { personal: {}, work: {} } } as const
const BROKER_MALFORMED =
  "the shared Telegram registration from the host's connector broker is not valid, so no shared Telegram registration is used"
const HOST_TEXT = "host-text-must-not-leak"
const NOT_A_PAIR = "not a pair"

function seams(timing: ManualTiming) {
  return {
    now: timing.now,
    later: (fn: () => void, ms: number) => {
      const handle = timing.timing.setTimeout?.(fn, ms)
      return () => {
        timing.timing.clearTimeout?.(handle)
      }
    },
  }
}

function hostToken(registration: TelegramRegistration, expiresIn?: number): ConnectorTokenResult {
  return {
    ok: true,
    value: {
      accessToken: JSON.stringify({ id: registration.id, hash: registration.hash }),
      tokenType: "Bearer",
      kind: "telegram",
      source: "host",
      ...(expiresIn === undefined ? {} : { expiresIn }),
      scope: "registration:read",
    },
  }
}

function hostFailure(code: "NEEDS_SIGN_IN" | "PERMISSION_DENIED" | "INPUT_INVALID" | "UNAVAILABLE"): ConnectorTokenResult {
  return { ok: false, code, what: HOST_TEXT, next: HOST_TEXT, message: HOST_TEXT }
}

interface Harness {
  readonly integrations: FakeIntegrations
  readonly service: FakeSignIn
  readonly timing: ManualTiming
  readonly registration: TelegramAccountsRegistration
}

interface HarnessOptions {
  readonly shared?: SharedRegistrationSource
  readonly signIn?: FakeSignInOptions
  readonly accounts?: Readonly<Record<string, Record<string, unknown>>>
  readonly port?: (service: FakeSignIn) => TelegramSignIn
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const integrations = fakeIntegrations()
  const service = fakeSignIn(options.signIn)
  const port = options.port === undefined ? service : options.port(service)
  const timing = manualTiming()
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: options.accounts ?? { personal: {}, work: {} } },
    {
      port,
      ...(options.shared === undefined ? {} : { shared: options.shared }),
      now: timing.now,
      later: (fn, ms) => {
        const handle = timing.timing.setTimeout?.(fn, ms)
        return () => {
          timing.timing.clearTimeout?.(handle)
        }
      },
    },
  )
  return { integrations, service, timing, registration }
}

function assertRefusal(error: unknown, expected: SourceError): void {
  assert.ok(error instanceof SourceError, `expected ${expected.message}, got ${String(error)}`)
  assert.equal(error.code, expected.code)
  assert.equal(error.what, expected.what)
  assert.equal(error.next, expected.next)
  assert.equal(error.message, expected.message)
  assert.equal(error.retryAfterSec, expected.retryAfterSec)
}

async function refusalFor(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

async function expectRefusal(action: () => Promise<unknown>, expected: SourceError): Promise<SourceError> {
  const error = await refusalFor(action)
  assertRefusal(error, expected)
  return error
}

function start(h: Harness, integrationID: string, answer: Readonly<Record<string, unknown>>) {
  return h.integrations.start(integrationID, answer as never)
}

function callsOf(h: Harness, method: "begin" | "finish" | "signOut") {
  return h.service.calls.filter((call) => call.method === method)
}

function authorizationWithoutCallback(authorization: {
  readonly url: string
  readonly instructions: string
  readonly mode: "auto" | "code"
  readonly expiresAt?: number
  readonly callback?: unknown
}) {
  const { callback, ...rest } = authorization
  return rest
}

function gatedBegin(
  service: FakeSignIn,
  count: number,
): {
  readonly port: TelegramSignIn
  readonly arrived: Promise<void>
  readonly release: (index: number) => void
  readonly cancelled: () => number
} {
  const releases: Array<() => void> = []
  let cancels = 0
  let notify: (() => void) | undefined
  const arrived = new Promise<void>((resolve) => {
    notify = resolve
  })
  const port: TelegramSignIn = {
    async begin(input, signal) {
      const attempt = await service.begin(input, signal)
      await new Promise<void>((resolve) => {
        releases.push(resolve)
        if (releases.length === count) notify?.()
      })
      const wrapped: SignInAttempt = {
        delivery: attempt.delivery,
        finish: (value, finishSignal) => attempt.finish(value, finishSignal),
        cancel: async () => {
          cancels += 1
          await attempt.cancel()
        },
      }
      return wrapped
    },
    signOut(input, signal) {
      return service.signOut(input, signal)
    },
  }
  return {
    port,
    arrived,
    release(index: number) {
      releases[index]?.()
    },
    cancelled() {
      return cancels
    },
  }
}

async function waitForGate(service: FakeSignIn): Promise<void> {
  for (let turn = 0; turn < 50 && service.waiting() === 0; turn += 1) await Promise.resolve()
  assert.ok(service.waiting() > 0, "the finish did not reach its gate")
}

function cancellingPort(service: FakeSignIn, cancel: () => Promise<void>): TelegramSignIn {
  return {
    async begin(input, signal) {
      const attempt = await service.begin(input, signal)
      const wrapped: SignInAttempt = {
        delivery: attempt.delivery,
        finish: (value, finishSignal) => attempt.finish(value, finishSignal),
        cancel,
      }
      return wrapped
    },
    signOut(input, signal) {
      return service.signOut(input, signal)
    },
  }
}

async function finishRace(trigger: "dispose" | "timer" | "replace"): Promise<void> {
  const h = await harness({
    shared: fixedShared(SHARED),
    accounts: OPTIONS.accounts,
    signIn: { finish: "hold" },
  })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", authorization, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    assert.equal(h.service.live("fake-session-1"), true)
    let disposing: Promise<void> | undefined
    if (trigger === "dispose") {
      disposing = h.registration.dispose()
      h.service.release()
      await disposing
    } else {
      if (trigger === "timer") h.timing.tick(ATTEMPT_MS)
      else await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
      h.service.release()
    }
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
    assert.equal(h.integrations.stored("telegram-personal"), undefined)
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
}

test("each alias has one oauth method with authorize, revoke and label, and no refresh", async () => {
  const h = await harness()
  try {
    assert.equal(h.integrations.methods.length, 2)
    for (const alias of ["personal", "work"] as const) {
      const integrationID = `telegram-${alias}`
      const registered = h.integrations.methodOf(integrationID)
      assert.ok(registered !== undefined)
      assert.deepEqual(Object.keys(registered).sort(), ["authorize", "integrationID", "label", "method", "revoke"])
      assert.equal(registered.integrationID, integrationID)
      assert.equal(registered.method.id, SIGN_IN_METHOD_ID)
      assert.equal(registered.method.type, "oauth")
      assert.equal(registered.method.label, SIGN_IN_LABEL)
      assert.equal(typeof registered.authorize, "function")
      assert.equal(typeof registered.revoke, "function")
      assert.equal(typeof registered.label, "function")
      assert.equal("refresh" in registered, false)
    }
    assert.equal(h.integrations.mcpTouched(), false)
    assert.deepEqual(h.integrations.updates.slice().sort(), ["telegram-personal", "telegram-work"])
  } finally {
    await h.registration.dispose()
  }
})

test("with no shared registration the form is exactly phone, password, api_id and api_hash", async () => {
  const h = await harness()
  try {
    const expected = [
      {
        key: "phone",
        type: "string",
        title: "Phone number",
        description: "The phone number of the Telegram account, in international format with the country code.",
        required: true,
        pattern: "^\\+?[0-9 ().-]{7,24}$",
      },
      {
        key: "password",
        type: "string",
        title: "Two-step password",
        description: "Only when the account has a two-step password. The plugin uses it once for this sign-in and never stores it.",
        required: false,
      },
      {
        key: "api_id",
        type: "string",
        title: "Telegram registration: api_id",
        description: `Your own Telegram registration. Sign in at my.telegram.org, open "API development tools" and copy api_id.`,
        required: true,
        pattern: "^[0-9]{1,12}$",
      },
      {
        key: "api_hash",
        type: "string",
        title: "Telegram registration: api_hash",
        description: "The api_hash from the same page. It is kept with the sign-in in OpenCode's credential store.",
        required: true,
        pattern: "^[0-9a-fA-F]{32}$",
      },
    ]
    assert.deepEqual(signInForm(false), expected)
    assert.deepEqual(h.integrations.methodOf("telegram-work")?.method.form, expected)
    assert.deepEqual(h.integrations.methodOf("telegram-personal")?.method.form, expected)
  } finally {
    await h.registration.dispose()
  }
})

test("with a shared registration the form is exactly phone and password, with no registration field", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const expected = [
      {
        key: "phone",
        type: "string",
        title: "Phone number",
        description: "The phone number of the Telegram account, in international format with the country code.",
        required: true,
        pattern: "^\\+?[0-9 ().-]{7,24}$",
      },
      {
        key: "password",
        type: "string",
        title: "Two-step password",
        description: "Only when the account has a two-step password. The plugin uses it once for this sign-in and never stores it.",
        required: false,
      },
    ]
    assert.deepEqual(signInForm(true), expected)
    for (const integrationID of ["telegram-personal", "telegram-work"]) {
      const registered = h.integrations.methodOf(integrationID)
      assert.ok(registered !== undefined)
      assert.deepEqual(registered.method.form, expected)
      for (const field of registered.method.form ?? []) {
        assert.equal("hidden" in field, false)
        assert.equal("default" in field, false)
      }
      assert.equal(JSON.stringify(registered).includes(SHARED.hash), false)
    }
  } finally {
    await h.registration.dispose()
  }
})

test("sign-in without a two-step password pins the authorization and the whole credential", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    assert.equal(typeof authorization.callback, "function")
    assert.deepEqual(authorizationWithoutCallback(authorization), {
      url: SIGN_IN_HELP_URL,
      instructions: "Telegram sent a login code to your other signed-in Telegram devices. Enter it here.",
      mode: "code",
      expiresAt: ATTEMPT_MS,
    })
    assert.equal(h.timing.pending(), 1)
    const credential = await h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(credential, {
      type: "oauth",
      methodID: SIGN_IN_METHOD_ID,
      access: JSON.stringify({ v: 1, session: "fake-session-1" }),
      refresh: "",
      expires: 0,
      metadata: {
        registration: "shared",
        userId: PERSONAL_USER.id,
        name: PERSONAL_USER.name,
        username: PERSONAL_USER.username,
      },
    })
    assert.deepEqual(callsOf(h, "begin"), [{ method: "begin", phone: FAKE_PERSONAL_PHONE, registrationId: 1 }])
    assert.deepEqual(callsOf(h, "finish"), [{ method: "finish", phone: FAKE_PERSONAL_PHONE, code: FAKE_CODE }])
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.service.live("fake-session-1"), true)
    assert.equal(h.timing.pending(), 0)
    assert.deepEqual(storedOf(credential), { session: "fake-session-1", user: PERSONAL_USER })
    assert.deepEqual(h.integrations.stored("telegram-personal"), credential)
  } finally {
    await h.registration.dispose()
  }
})

test("the instructions name where the code went for every delivery", async () => {
  const expected: Readonly<Record<CodeDelivery, string>> = {
    telegram: "Telegram sent a login code to your other signed-in Telegram devices. Enter it here.",
    sms: "Telegram sent a login code by SMS. Enter it here.",
    call: "Telegram is calling with a login code. Enter it here.",
    email: "Telegram sent a login code to your login email. Enter it here.",
    other: "Telegram sent a login code. Enter it here.",
  }
  for (const delivery of Object.keys(expected) as CodeDelivery[]) {
    const h = await harness({ shared: fixedShared(SHARED), signIn: { delivery } })
    try {
      const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
      assert.equal(authorization.instructions, expected[delivery])
    } finally {
      await h.registration.dispose()
    }
  }
})

test("sign-in with a two-step password sends it to finish and the plugin never stores it", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    const credential = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    assert.deepEqual(callsOf(h, "finish"), [
      withTwoStep({ method: "finish", phone: FAKE_WORK_PHONE, code: FAKE_CODE }, TWO_STEP),
    ])
    assert.deepEqual(credential.metadata, {
      registration: "shared",
      userId: WORK_USER.id,
      name: WORK_USER.name,
    })
    assert.equal(JSON.stringify(credential).includes(TWO_STEP), false)
    assert.deepEqual(storedOf(credential), { session: "fake-session-1", user: WORK_USER })
    assert.equal(h.service.openAttempts(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a two-step account with no password in the form is passwordNeeded and the attempt closes", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE })
    await expectRefusal(() => h.integrations.complete("telegram-work", authorization, FAKE_CODE), passwordNeeded())
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("a wrong two-step password is wrongPassword and the attempt closes", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, WRONG_TWO_STEP))
    await expectRefusal(() => h.integrations.complete("telegram-work", authorization, FAKE_CODE), wrongPassword())
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("a two-step value with a control character is refused without asking Telegram", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    for (const separator of ["\u0000", "\n", "\u2028", "\u0085", "\u007f"]) {
      const error = await expectRefusal(
        () => start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, `bad${separator}value`)),
        badPassword(),
      )
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(error.what, "the two-step password holds a character that cannot be sent")
      assert.equal(error.next, "Type it again on one line.")
    }
    assert.equal(callsOf(h, "begin").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a code or two-step value with a bidi control is refused with no port call", async () => {
  const control = "\u202e"
  for (const char of ["\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"]) {
    assert.equal(hasControl(`a${char}b`), true)
  }
  const twoStep = await harness({ shared: fixedShared(SHARED) })
  try {
    await expectRefusal(
      () => start(twoStep, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, `bad${control}value`)),
      badPassword(),
    )
    assert.equal(callsOf(twoStep, "begin").length, 0)
  } finally {
    await twoStep.registration.dispose()
  }
  const code = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(code, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const before = code.service.calls.length
    await expectRefusal(() => authorization.callback(`000${control}00`), wrongCode())
    assert.equal(code.service.calls.length, before)
    assert.equal(callsOf(code, "finish").length, 0)
  } finally {
    await code.registration.dispose()
  }
})

test("phoneOf trims before checking for control characters", () => {
  assert.equal(phoneOf("\t+999 661 0001\n"), "+9996610001")
  assert.throws(() => phoneOf("+999\n6610001"), (error: unknown) => error instanceof SourceError && error.code === "INPUT_INVALID")
})

test("a plain SourceError wrong-code refusal is wrapped and ends the attempt", async () => {
  const plain = new SourceError({
    code: "INPUT_INVALID",
    what: "Telegram did not accept that login code",
    next: "Start the sign-in again and enter the new code Telegram sends. Do not guess: Telegram limits wrong tries.",
  })
  assert.equal(isWrongCode(plain), false)
  const expected = failure(
    "UNAVAILABLE",
    "the sign-in could not be completed",
    "Try the sign-in again, and tell the person if it repeats.",
  )
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      async begin(input, signal) {
        const attempt = await service.begin(input, signal)
        return {
          delivery: attempt.delivery,
          async finish() {
            throw plain
          },
          cancel: () => attempt.cancel(),
        }
      },
      signOut(input, signal) {
        return service.signOut(input, signal)
      },
    }),
  })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const error = await expectRefusal(
      () => h.integrations.complete("telegram-personal", authorization, FAKE_CODE),
      expected,
    )
    assert.equal(error instanceof RefusalError, true)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(callsOf(h, "finish").length, 0)
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a wrong-code refusal closes the attempt immediately, clears the two-step password, and refuses a second try", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    await expectRefusal(() => h.integrations.complete("telegram-work", authorization, FAKE_WRONG_CODE), wrongCode())
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
    assert.equal(h.service.openAttempts(), 0)
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("an expired code closes the attempt and stores nothing", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    signIn: { finishFailures: { [FAKE_PERSONAL_PHONE]: codeExpired() } },
  })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await expectRefusal(() => h.integrations.complete("telegram-personal", authorization, FAKE_CODE), codeExpired())
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.integrations.stored("telegram-personal"), undefined)
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("a Telegram wait at begin is reported once and never retried", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    signIn: { beginFailures: { [FAKE_PERSONAL_PHONE]: signInWait(30) } },
  })
  try {
    const error = await expectRefusal(
      () => start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE }),
      signInWait(30),
    )
    assert.equal(error.code, "RATE_LIMITED")
    assert.equal(error.retryAfterSec, 30)
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(h.service.openAttempts(), 0)
    h.timing.tick(ATTEMPT_MS * 2)
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(callsOf(h, "finish").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a Telegram wait at finish is reported once and never retried", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    signIn: { finishFailures: { [FAKE_PERSONAL_PHONE]: signInWait(30) } },
  })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const error = await expectRefusal(
      () => h.integrations.complete("telegram-personal", authorization, FAKE_CODE),
      signInWait(30),
    )
    assert.equal(error.code, "RATE_LIMITED")
    assert.equal(error.retryAfterSec, 30)
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.service.openAttempts(), 0)
    h.timing.tick(ATTEMPT_MS * 2)
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(callsOf(h, "finish").length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("an attempt that ends with time cancels the port attempt and its callback is attemptExpired", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    assert.equal(h.service.openAttempts(), 1)
    h.timing.tick(ATTEMPT_MS + 1)
    assert.equal(h.service.openAttempts(), 0)
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a callback at exactly the end time is attemptExpired without waiting for the timer", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  let current = 0
  let scheduled: (() => void) | undefined
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    {
      port: service,
      shared: fixedShared(SHARED),
      now: () => current,
      later: (fn) => {
        scheduled = fn
        return () => {
          if (scheduled === fn) scheduled = undefined
        }
      },
    },
  )
  try {
    const authorization = await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    current = ATTEMPT_MS
    await expectRefusal(() => authorization.callback(FAKE_CODE), attemptExpired())
    assert.equal(service.openAttempts(), 0)
    assert.equal(service.calls.filter((call) => call.method === "finish").length, 0)
  } finally {
    await registration.dispose()
  }
})

test("a second start for the same alias cancels the first attempt and the second completes", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const first = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const second = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    assert.equal(h.service.openAttempts(), 1)
    await expectRefusal(() => first.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 0)
    const credential = await h.integrations.complete("telegram-personal", second, FAKE_CODE)
    assert.equal(h.integrations.stored("telegram-personal"), credential)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(callsOf(h, "finish").length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("two authorize calls at once leave one open attempt and dispose cancels it", async () => {
  let gate: ReturnType<typeof gatedBegin> | undefined
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => {
      gate = gatedBegin(service, 2)
      return gate.port
    },
  })
  assert.ok(gate !== undefined)
  const held = gate
  try {
    const first = start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const second = start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await held.arrived
    held.release(0)
    held.release(1)
    const results = await Promise.allSettled([first, second])
    assert.equal(results[0]?.status, "rejected")
    if (results[0]?.status === "rejected") assertRefusal(results[0].reason, attemptExpired())
    assert.equal(results[1]?.status, "fulfilled")
    assert.equal(h.service.openAttempts(), 1)
    assert.equal(h.timing.pending(), 1)
    await h.registration.dispose()
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.timing.pending(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("dispose while begin is in flight waits for the gate, cancels the returned attempt and refuses the authorize", async () => {
  let gate: ReturnType<typeof gatedBegin> | undefined
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => {
      gate = gatedBegin(service, 1)
      return gate.port
    },
  })
  assert.ok(gate !== undefined)
  const held = gate
  try {
    const pending = start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await held.arrived
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(callsOf(h, "begin").length, 1)
    held.release(0)
    await disposing
    assert.equal(resolved, true)
    const error = await refusalFor(() => pending)
    assertRefusal(error, attemptExpired())
    assert.equal(held.cancelled(), 1)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.timing.pending(), 0)
    const after = await refusalFor(() => start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE }))
    assertRefusal(after, attemptExpired())
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(h.service.openAttempts(), 0)
  } finally {
    held.release(0)
    await h.registration.dispose()
  }
})

test("a refused bad-phone authorize leaves the open attempt working", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    await expectRefusal(() => start(h, "telegram-work", { phone: "hello" }), badPhone())
    const stored = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(stored), { session: "fake-session-1", user: WORK_USER })
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.timing.pending(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a refused own registration authorize leaves the open attempt working", async () => {
  const h = await harness()
  try {
    const authorization = await start(
      h,
      "telegram-work",
      withTwoStep(
        {
          phone: FAKE_WORK_PHONE,
          api_id: String(FAKE_REGISTRATION_ONE.id),
          api_hash: FAKE_REGISTRATION_ONE.hash,
        },
        TWO_STEP,
      ),
    )
    await expectRefusal(
      () =>
        start(h, "telegram-work", {
          phone: FAKE_WORK_PHONE,
          api_id: "abc",
          api_hash: FAKE_REGISTRATION_ONE.hash,
        }),
      badRegistration("own"),
    )
    const stored = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(stored), {
      session: "fake-session-1",
      registration: FAKE_REGISTRATION_ONE,
      user: WORK_USER,
    })
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.timing.pending(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a refused bad-phone authorize leaves a begin in flight working", async () => {
  let gate: ReturnType<typeof gatedBegin> | undefined
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => {
      gate = gatedBegin(service, 1)
      return gate.port
    },
  })
  assert.ok(gate !== undefined)
  const held = gate
  try {
    const pending = start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await held.arrived
    await expectRefusal(
      () => start(h, "telegram-personal", { phone: "hello" }),
      badPhone(),
    )
    assert.equal(callsOf(h, "begin").length, 1)
    held.release(0)
    const authorization = await pending
    const stored = await h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(stored), { session: "fake-session-1", user: PERSONAL_USER })
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.timing.pending(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("the default later unrefs its timer and its cancel function clears it", async () => {
  let fired = false
  const cancel = defaultLater(() => {
    fired = true
  }, 60_000)
  try {
    const handle = cancel.handle
    assert.equal(handle.hasRef(), false)
    cancel()
    assert.equal(fired, false)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
    assert.equal(fired, false)
  } finally {
    cancel()
  }
  let short = false
  const cancelShort = defaultLater(() => {
    short = true
  }, 1)
  cancelShort()
  await new Promise<void>((resolve) => setTimeout(resolve, 5))
  assert.equal(short, false)
})

test("an attempt with the default clock and timer finishes and disposes with no timer left", async () => {
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const handles: Array<ReturnType<typeof setTimeout>> = []
  const cleared: unknown[] = []
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...args: unknown[]) => {
    const handle = (originalSetTimeout as unknown as (...params: unknown[]) => ReturnType<typeof setTimeout>)(
      callback,
      delay,
      ...args,
    )
    if (delay === ATTEMPT_MS) handles.push(handle)
    return handle
  }) as typeof setTimeout
  globalThis.clearTimeout = ((handle: unknown) => {
    cleared.push(handle)
    ;(originalClearTimeout as unknown as (value: unknown) => void)(handle)
  }) as typeof clearTimeout
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  let registration: TelegramAccountsRegistration | undefined
  try {
    registration = await registerTelegramAccounts(
      integrations.context,
      manifest,
      { accounts: { personal: {} } },
      { port: service, shared: fixedShared(SHARED) },
    )
    const authorization = await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const stored = await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(stored), { session: "fake-session-1", user: PERSONAL_USER })
    assert.equal(handles.length, 1)
    assert.equal(handles[0]?.hasRef(), false)
    assert.equal(cleared.includes(handles[0]), true)
    const second = await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    assert.ok(second.callback !== undefined)
    assert.equal(handles.length, 2)
    await registration.dispose()
    assert.equal(handles[1]?.hasRef(), false)
    assert.equal(cleared.includes(handles[1]), true)
    assert.equal(service.openAttempts(), 0)
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
    await registration?.dispose()
  }
})

test("a finish that resolves after dispose signs the fresh session out and rejects", () => finishRace("dispose"))

test("a finish that resolves after the expiry timer signs the fresh session out and rejects", () => finishRace("timer"))

test("dispose resolves after DISPOSE_WAIT_MS when a cancel never settles", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => cancellingPort(service, () => new Promise<void>(() => undefined)),
  })
  try {
    await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(h.timing.pending(), 1)
    h.timing.tick(DISPOSE_WAIT_MS)
    await disposing
    assert.equal(resolved, true)
    assert.equal(h.timing.pending(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("dispose resolves without its timer firing when a cancel settles first", async () => {
  let releaseCancel: (() => void) | undefined
  const cancelGate = new Promise<void>((resolve) => {
    releaseCancel = resolve
  })
  let cancelled = 0
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) =>
      cancellingPort(service, async () => {
        cancelled += 1
        await cancelGate
      }),
  })
  try {
    await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(cancelled, 1)
    assert.equal(h.timing.pending(), 1)
    releaseCancel?.()
    await disposing
    assert.equal(resolved, true)
    assert.equal(h.timing.pending(), 0)
  } finally {
    releaseCancel?.()
    await h.registration.dispose()
  }
})

test("a second authorize does not wait for an earlier cancel that never settles", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => cancellingPort(service, () => new Promise<void>(() => undefined)),
  })
  try {
    await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const second = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const credential = await h.integrations.complete("telegram-personal", second, FAKE_CODE)
    assert.deepEqual(storedOf(credential), { session: "fake-session-1", user: PERSONAL_USER })
    assert.equal(h.service.live("fake-session-1"), true)
  } finally {
    const disposing = h.registration.dispose()
    h.timing.tick(DISPOSE_WAIT_MS)
    await disposing
  }
})

test("a finish that resolves after a second authorize signs the fresh session out and rejects", () => finishRace("replace"))

test("dispose waits for a finish in flight after a second authorize replaced its attempt", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts, signIn: { finish: "hold" } })
  try {
    const first = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", first, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    const replaced = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(callsOf(h, "signOut").length, 0)
    h.service.release()
    await disposing
    assert.equal(resolved, true)
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
    await expectRefusal(() => replaced.callback(FAKE_CODE), attemptExpired())
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("dispose waits for a finish in flight after the expiry timer ended its attempt", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts, signIn: { finish: "hold" } })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", authorization, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    h.timing.tick(ATTEMPT_MS)
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(callsOf(h, "signOut").length, 0)
    h.service.release()
    await disposing
    assert.equal(resolved, true)
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("dispose waits for the second of two callbacks started in the same tick", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts, signIn: { finish: "hold" } })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const first = authorization.callback("").then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    const second = authorization.callback(FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    const firstOutcome = await first
    assert.equal(firstOutcome.ok, false)
    if (!firstOutcome.ok) assertRefusal(firstOutcome.error, wrongCode())
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    h.service.release()
    await disposing
    assert.equal(resolved, true)
    const secondOutcome = await second
    assert.equal(secondOutcome.ok, false)
    if (!secondOutcome.ok) assertRefusal(secondOutcome.error, attemptExpired())
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("a wrong-code refusal that arrives after a replace answers attempt expired", async () => {
  let releaseGate: (() => void) | undefined
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve
  })
  let markArrived: (() => void) | undefined
  const arrived = new Promise<void>((resolve) => {
    markArrived = resolve
  })
  let arrivedOnce = false
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      async begin(input, signal) {
        const attempt = await service.begin(input, signal)
        return {
          delivery: attempt.delivery,
          async finish() {
            if (!arrivedOnce) {
              arrivedOnce = true
              markArrived?.()
            }
            await gate
            throw wrongCode()
          },
          cancel: () => attempt.cancel(),
        }
      },
      signOut(input, signal) {
        return service.signOut(input, signal)
      },
    }),
  })
  try {
    const first = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", first, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await arrived
    await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    releaseGate?.()
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
  } finally {
    releaseGate?.()
    await h.registration.dispose()
  }
})

test("dispose answers after DISPOSE_WAIT_MS when a finish never settles", async () => {
  const h = await harness({ shared: fixedShared(SHARED), signIn: { finish: "hold" } })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", authorization, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(h.timing.pending(), 1)
    h.timing.tick(DISPOSE_WAIT_MS - 1)
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    h.timing.tick(1)
    await disposing
    assert.equal(resolved, true)
    assert.equal(h.timing.pending(), 0)
    await h.registration.dispose()
    assert.equal(h.timing.pending(), 0)
    h.service.release()
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("dispose cancels its wait timer when the callbacks in flight settle first", async () => {
  const h = await harness({ shared: fixedShared(SHARED), signIn: { finish: "hold" } })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", authorization, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(h.timing.pending(), 1)
    h.service.release()
    await disposing
    assert.equal(resolved, true)
    assert.equal(h.timing.pending(), 0)
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("a marker and its extra properties on a port error never leave authorize, callback or revoke", async () => {
  const marker = "sign-in-port-failure-marker"
  const leaky = (): Error => {
    const error = new Error(marker) as Error & Record<string, unknown>
    error["phone"] = FAKE_PERSONAL_PHONE
    error["code"] = FAKE_CODE
    error["marker"] = marker
    return error
  }
  const expected = failure(
    "UNAVAILABLE",
    "the sign-in could not be completed",
    "Try the sign-in again, and tell the person if it repeats.",
  )
  const assertFixed = (error: unknown): void => {
    assert.ok(error instanceof RefusalError, `expected a RefusalError, got ${String(error)}`)
    assert.equal(error.code, expected.code)
    assert.equal(error.what, expected.what)
    assert.equal(error.next, expected.next)
    assert.equal(error.message, expected.message)
    assert.ok(error instanceof Error)
    assert.equal((error as { readonly cause?: unknown }).cause, undefined)
    const text = [
      error.message,
      String(error.stack ?? ""),
      JSON.stringify({ ...(error as object) }),
      JSON.stringify({ ...(error as object), cause: (error as { readonly cause?: unknown }).cause }),
    ].join("\n")
    for (const needle of [marker, FAKE_PERSONAL_PHONE, FAKE_PERSONAL_PHONE.slice(1), FAKE_CODE]) {
      assert.equal(text.includes(needle), false, `the refusal carried ${needle}`)
    }
  }

  const beginHarness = await harness({
    shared: fixedShared(SHARED),
    port: () => ({
      async begin() {
        throw leaky()
      },
      async signOut() {
        return undefined
      },
    }),
  })
  try {
    const error = await refusalFor(() => start(beginHarness, "telegram-personal", { phone: FAKE_PERSONAL_PHONE }))
    assertFixed(error)
  } finally {
    await beginHarness.registration.dispose()
  }

  const finishHarness = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      async begin(input, signal) {
        const attempt = await service.begin(input, signal)
        return {
          delivery: attempt.delivery,
          async finish() {
            throw leaky()
          },
          cancel: () => attempt.cancel(),
        }
      },
      signOut(input, signal) {
        return service.signOut(input, signal)
      },
    }),
  })
  try {
    const authorization = await start(finishHarness, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const error = await refusalFor(() => finishHarness.integrations.complete("telegram-personal", authorization, FAKE_CODE))
    assertFixed(error)
  } finally {
    await finishHarness.registration.dispose()
  }

  const revokeHarness = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      begin(input, signal) {
        return service.begin(input, signal)
      },
      async signOut() {
        throw leaky()
      },
    }),
  })
  try {
    const method = revokeHarness.integrations.methodOf("telegram-work")
    const revoke = method?.revoke
    assert.ok(revoke !== undefined)
    const credential = credentialOf({ session: "fake-session-1", user: WORK_USER })
    const error = await refusalFor(() => revoke(credential))
    assertFixed(error)
  } finally {
    await revokeHarness.registration.dispose()
  }
})

test("a RefusalError from the port passes through authorize, callback and revoke unchanged", async () => {
  const beginRefusal = new RefusalError("PERMISSION_DENIED", "the port refused to begin", "Do not retry.")
  const finishRefusal = new RefusalError("INPUT_INVALID", "the port refused the finish", "Try another way.")
  const signOutRefusal = new RefusalError(
    "RATE_LIMITED",
    "the port asked for a wait",
    "Wait before trying again.",
    { retryAfterSec: 7 },
  )
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      async begin(input, signal) {
        if (input.phone === FAKE_WORK_PHONE) throw beginRefusal
        const attempt = await service.begin(input, signal)
        return {
          delivery: attempt.delivery,
          async finish() {
            throw finishRefusal
          },
          cancel: () => attempt.cancel(),
        }
      },
      async signOut() {
        throw signOutRefusal
      },
    }),
  })
  try {
    const fromBegin = await refusalFor(() => start(h, "telegram-work", { phone: FAKE_WORK_PHONE }))
    assert.equal(fromBegin, beginRefusal)
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const fromFinish = await refusalFor(() => h.integrations.complete("telegram-personal", authorization, FAKE_CODE))
    assert.equal(fromFinish, finishRefusal)
    const method = h.integrations.methodOf("telegram-work")
    const revoke = method?.revoke
    assert.ok(revoke !== undefined)
    const credential = credentialOf({ session: "fake-session-1", user: WORK_USER })
    const fromRevoke = await refusalFor(() => revoke(credential))
    assert.equal(fromRevoke, signOutRefusal)
  } finally {
    await h.registration.dispose()
  }
})

test("a signOut rejection while discarding a fresh session is swallowed", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    accounts: OPTIONS.accounts,
    signIn: { finish: "hold", signOutFailures: { "fake-session-1": signInWait(30) } },
  })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", authorization, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    const disposing = h.registration.dispose()
    h.service.release()
    await disposing
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
    assert.equal(callsOf(h, "signOut").length, 1)
    assert.equal(h.integrations.stored("telegram-personal"), undefined)
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("dispose waits for a finish in flight and signs the fresh session out before it resolves", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts, signIn: { finish: "hold" } })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const completion = h.integrations.complete("telegram-personal", authorization, FAKE_CODE).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    await waitForGate(h.service)
    let resolved = false
    const disposing = h.registration.dispose().then(() => {
      resolved = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(resolved, false)
    assert.equal(callsOf(h, "signOut").length, 0)
    h.service.release()
    await disposing
    assert.equal(resolved, true)
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
    const outcome = await completion
    assert.equal(outcome.ok, false)
    if (!outcome.ok) assertRefusal(outcome.error, attemptExpired())
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("a second callback while finish is in flight is refused without a finish call or ending the attempt", async () => {
  const h = await harness({ shared: fixedShared(SHARED), signIn: { finish: "gate" } })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const first = h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    await waitForGate(h.service)
    await expectRefusal(
      () => authorization.callback(FAKE_CODE),
      failure("INPUT_INVALID", "a login code is already being checked for this sign-in", "Wait for it to finish."),
    )
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.timing.pending(), 1)
    h.service.release()
    const credential = await first
    assert.equal(storedOf(credential)?.session, "fake-session-1")
    assert.equal(h.service.live("fake-session-1"), true)
    assert.equal(callsOf(h, "signOut").length, 0)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.integrations.stored("telegram-personal"), credential)
  } finally {
    h.service.release()
    await h.registration.dispose()
  }
})

test("two aliases have independent attempts", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const personal = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const work = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    assert.equal(h.service.openAttempts(), 2)
    const personalCredential = await h.integrations.complete("telegram-personal", personal, FAKE_CODE)
    assert.equal(h.service.openAttempts(), 1)
    assert.deepEqual(storedOf(personalCredential), { session: "fake-session-1", user: PERSONAL_USER })
    const workCredential = await h.integrations.complete("telegram-work", work, FAKE_CODE)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.service.live("fake-session-1"), true)
    assert.equal(h.service.live("fake-session-2"), true)
    assert.deepEqual(storedOf(workCredential), { session: "fake-session-2", user: WORK_USER })
  } finally {
    await h.registration.dispose()
  }
})

test("dispose cancels every open attempt and a callback afterwards is attemptExpired", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const personal = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const work = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    assert.equal(h.service.openAttempts(), 2)
    await h.registration.dispose()
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.timing.pending(), 0)
    await expectRefusal(() => personal.callback(FAKE_CODE), attemptExpired())
    await expectRefusal(() => work.callback(FAKE_CODE), attemptExpired())
    assert.equal(callsOf(h, "finish").length, 0)
    await h.registration.dispose()
  } finally {
    await h.registration.dispose()
  }
})

test("with an own registration the form values reach begin and the credential keeps them with own metadata", async () => {
  const h = await harness()
  try {
    const authorization = await start(h, "telegram-personal", {
      phone: FAKE_PERSONAL_PHONE,
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    })
    assert.deepEqual(callsOf(h, "begin"), [{ method: "begin", phone: FAKE_PERSONAL_PHONE, registrationId: 1 }])
    const credential = await h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(credential, {
      type: "oauth",
      methodID: SIGN_IN_METHOD_ID,
      access: JSON.stringify({
        v: 1,
        session: "fake-session-1",
        registration: { id: FAKE_REGISTRATION_ONE.id, hash: FAKE_REGISTRATION_ONE.hash },
      }),
      refresh: "",
      expires: 0,
      metadata: {
        registration: "own",
        userId: PERSONAL_USER.id,
        name: PERSONAL_USER.name,
        username: PERSONAL_USER.username,
      },
    })
    assert.deepEqual(storedOf(credential), {
      session: "fake-session-1",
      registration: FAKE_REGISTRATION_ONE,
      user: PERSONAL_USER,
    })
    assert.equal(JSON.stringify(credential.metadata).includes(FAKE_REGISTRATION_ONE.hash), false)
    assert.deepEqual(Object.keys(credential.metadata ?? {}).sort(), ["name", "registration", "userId", "username"])
  } finally {
    await h.registration.dispose()
  }
})

test("an own registration's upper-case hash is stored in lower case", async () => {
  const h = await harness()
  try {
    const authorization = await start(
      h,
      "telegram-work",
      withTwoStep(
        {
          phone: FAKE_WORK_PHONE,
          api_id: String(FAKE_REGISTRATION_TWO.id),
          api_hash: "F".repeat(32),
        },
        TWO_STEP,
      ),
    )
    assert.equal(callsOf(h, "begin")[0]?.registrationId, 2)
    const credential = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(credential), {
      session: "fake-session-1",
      registration: FAKE_REGISTRATION_TWO,
      user: WORK_USER,
    })
  } finally {
    await h.registration.dispose()
  }
})

test("a malformed api_id or api_hash is badRegistration own and begin is not called", async () => {
  const h = await harness()
  try {
    const cases: ReadonlyArray<Readonly<Record<string, string>>> = [
      { phone: FAKE_PERSONAL_PHONE, api_id: "abc", api_hash: FAKE_REGISTRATION_ONE.hash },
      { phone: FAKE_PERSONAL_PHONE, api_id: "0", api_hash: FAKE_REGISTRATION_ONE.hash },
      { phone: FAKE_PERSONAL_PHONE, api_id: "1", api_hash: "0".repeat(31) },
      { phone: FAKE_PERSONAL_PHONE, api_id: "1", api_hash: "g".repeat(32) },
      { phone: FAKE_PERSONAL_PHONE, api_id: "1" },
      { phone: FAKE_PERSONAL_PHONE, api_hash: FAKE_REGISTRATION_ONE.hash },
    ]
    for (const answer of cases) {
      await expectRefusal(() => start(h, "telegram-personal", answer), badRegistration("own"))
    }
    assert.equal(callsOf(h, "begin").length, 0)
    assert.equal(h.service.openAttempts(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a registration the fake does not know is badRegistration own", async () => {
  const h = await harness()
  try {
    await expectRefusal(
      () =>
        start(h, "telegram-personal", {
          phone: FAKE_PERSONAL_PHONE,
          api_id: "3",
          api_hash: "0".repeat(32),
        }),
      badRegistration("own"),
    )
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(h.service.openAttempts(), 0)
    assert.equal(h.integrations.stored("telegram-personal"), undefined)
  } finally {
    await h.registration.dispose()
  }
})

test("a shared registration wins over the answer's api_id and api_hash and stores no registration", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-personal", {
      phone: FAKE_PERSONAL_PHONE,
      api_id: String(FAKE_REGISTRATION_TWO.id),
      api_hash: "F".repeat(32),
    })
    assert.deepEqual(callsOf(h, "begin"), [{ method: "begin", phone: FAKE_PERSONAL_PHONE, registrationId: 1 }])
    const credential = await h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(credential, {
      type: "oauth",
      methodID: SIGN_IN_METHOD_ID,
      access: JSON.stringify({ v: 1, session: "fake-session-1" }),
      refresh: "",
      expires: 0,
      metadata: {
        registration: "shared",
        userId: PERSONAL_USER.id,
        name: PERSONAL_USER.name,
        username: PERSONAL_USER.username,
      },
    })
    assert.equal(Object.hasOwn(JSON.parse(credential.access) as object, "registration"), false)
    assert.equal(credential.metadata?.["registration"], "shared")
  } finally {
    await h.registration.dispose()
  }
})

test("a shared registration the fake refuses is badRegistration shared with UNAVAILABLE", async () => {
  const h = await harness({ shared: fixedShared(OTHER_REGISTRATION), signIn: { sharedId: OTHER_REGISTRATION.id } })
  try {
    const error = await expectRefusal(
      () => start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE }),
      badRegistration("shared"),
    )
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(callsOf(h, "begin").length, 1)
    assert.equal(h.service.openAttempts(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("an unknown phone is noTelegramAccount, a malformed phone is badPhone and phoneRefused passes through", async () => {
  const unknown = await harness({ shared: fixedShared(SHARED) })
  try {
    await expectRefusal(() => start(unknown, "telegram-personal", { phone: UNKNOWN_PHONE }), noTelegramAccount())
    assert.equal(callsOf(unknown, "begin").length, 1)
    assert.equal(unknown.service.openAttempts(), 0)
  } finally {
    await unknown.registration.dispose()
  }

  const malformed = await harness({ shared: fixedShared(SHARED) })
  try {
    await expectRefusal(() => start(malformed, "telegram-personal", { phone: "hello" }), badPhone())
    await expectRefusal(() => start(malformed, "telegram-personal", {}), badPhone())
    assert.equal(callsOf(malformed, "begin").length, 0)
  } finally {
    await malformed.registration.dispose()
  }

  const planted = phoneRefused()
  const refused = await harness({
    shared: fixedShared(SHARED),
    signIn: { beginFailures: { [FAKE_PERSONAL_PHONE]: planted } },
  })
  try {
    const error = await refusalFor(() => start(refused, "telegram-personal", { phone: FAKE_PERSONAL_PHONE }))
    assertRefusal(error, planted)
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(error, planted)
    assert.equal(callsOf(refused, "begin").length, 1)
    assert.equal(refused.service.openAttempts(), 0)
  } finally {
    await refused.registration.dispose()
  }
})

test("bad codes never reach the port and keep the attempt for a good code", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const badCodes = ["", "   ", "0".repeat(65), "00000\n11111", "000\n00"]
    for (const code of badCodes) {
      await expectRefusal(() => authorization.callback(code), wrongCode())
      assert.equal(callsOf(h, "finish").length, 0)
      assert.equal(h.service.openAttempts(), 1)
    }
    const credential = await h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.integrations.stored("telegram-personal"), credential)
  } finally {
    await h.registration.dispose()
  }
})

test("a code is trimmed before its length and control checks", async () => {
  for (const code of ["00000\n", "00000\r\n", " 00000 "]) {
    const h = await harness({ shared: fixedShared(SHARED) })
    try {
      const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
      const credential = await h.integrations.complete("telegram-personal", authorization, code)
      assert.equal(storedOf(credential)?.session, "fake-session-1")
      assert.deepEqual(callsOf(h, "finish"), [
        { method: "finish", phone: FAKE_PERSONAL_PHONE, code: FAKE_CODE },
      ])
      assert.equal(h.service.live("fake-session-1"), true)
    } finally {
      await h.registration.dispose()
    }
  }
})

test("a code or two-step value with a line or paragraph separator is refused", async () => {
  for (const separator of ["\u2028", "\u2029", "\u0085"]) {
    const h = await harness({ shared: fixedShared(SHARED) })
    try {
      const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
      await expectRefusal(() => authorization.callback(`000${separator}00`), wrongCode())
      assert.equal(callsOf(h, "finish").length, 0)
      const begins = callsOf(h, "begin").length
      await expectRefusal(
        () => start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, `bad${separator}value`)),
        badPassword(),
      )
      assert.equal(callsOf(h, "begin").length, begins)
    } finally {
      await h.registration.dispose()
    }
  }
})

test("label is @username when there is one, else the name, else undefined", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const personalCredential = await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const workAuthorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    const workCredential = await h.integrations.complete("telegram-work", workAuthorization, FAKE_CODE)
    const personalMethod = h.integrations.methodOf("telegram-personal")
    const workMethod = h.integrations.methodOf("telegram-work")
    assert.ok(personalMethod !== undefined)
    assert.ok(workMethod !== undefined)
    assert.equal(personalMethod.label?.(personalCredential), "@anaexample")
    assert.equal(workMethod.label?.(workCredential), WORK_USER.name)
    assert.equal(personalMethod.label?.({} as never), undefined)
    assert.equal(labelOf(null), undefined)
  } finally {
    await h.registration.dispose()
  }
})

test("the codec round-trips shared and own sessions and refuses every malformed shape", () => {
  const shared: StoredSession = { session: "fake-session-1", user: PERSONAL_USER }
  const own: StoredSession = { session: "fake-session-2", registration: FAKE_REGISTRATION_TWO, user: WORK_USER }
  const ownWithoutUser: StoredSession = { session: "fake-session-3", registration: FAKE_REGISTRATION_ONE }
  assert.deepEqual(storedOf(credentialOf(shared)), shared)
  assert.deepEqual(storedOf(credentialOf(own)), own)
  assert.deepEqual(storedOf(credentialOf(ownWithoutUser)), ownWithoutUser)

  const base = credentialOf(shared)
  const ownBase = credentialOf(own)
  assert.deepEqual(storedOf({ ...base, id: "cred_1", label: "Telegram", time: 123 }), shared)
  assert.deepEqual(storedOf({ ...base, expires: 1 }), shared)
  assert.deepEqual(storedOf({ ...base, refresh: "x" }), shared)
  assert.deepEqual(storedOf({ ...base, refresh: "x", expires: 1, id: "cred_1", label: "Telegram", time: 123 }), shared)
  assert.deepEqual(storedOf({ type: "oauth", methodID: SIGN_IN_METHOD_ID, access: base.access }), {
    session: "fake-session-1",
  })
  assert.deepEqual(storedOf({ type: "oauth", methodID: SIGN_IN_METHOD_ID, access: ownBase.access }), {
    session: "fake-session-2",
    registration: FAKE_REGISTRATION_TWO,
  })
  assert.deepEqual(
    storedOf({ ...base, metadata: { registration: "own", extra: "no", userId: 123 } }),
    { session: "fake-session-1" },
  )
  assert.deepEqual(storedOf({ ...ownBase, metadata: { registration: "shared" } }), {
    session: "fake-session-2",
    registration: FAKE_REGISTRATION_TWO,
  })
  assert.deepEqual(
    storedOf({ ...base, metadata: { userId: "7", name: "Name", username: 5, extra: "x" } }),
    { session: "fake-session-1", user: { id: "7", name: "Name" } },
  )

  const malformed: readonly unknown[] = [
    null,
    "not-a-credential",
    { type: "key", key: "not-a-key", metadata: {} },
    { ...base, type: "key" },
    { ...base, methodID: "other-method" },
    { ...base, access: "not-json" },
    { ...base, access: JSON.stringify({ v: 2, session: "fake-session-1" }) },
    { ...base, access: JSON.stringify({ v: 1, session: "fake-session-1", extra: true }) },
    { ...base, access: JSON.stringify({ v: 1, session: "" }) },
    { ...base, access: JSON.stringify({ v: 1, session: "s".repeat(16385) }) },
    {
      ...base,
      access: JSON.stringify({
        v: 1,
        session: "fake-session-1",
        registration: { id: 0, hash: FAKE_REGISTRATION_ONE.hash },
      }),
    },
    {
      ...base,
      access: JSON.stringify({
        v: 1,
        session: "fake-session-1",
        registration: { id: 1, hash: "0".repeat(31) },
      }),
    },
  ]
  for (const value of malformed) {
    assert.equal(storedOf(value), undefined, JSON.stringify(value))
  }
})

test("credentialOf refuses a session it cannot store without echoing it", () => {
  const expected = failure(
    "SCHEMA_VIOLATION",
    "Telegram answered a session this plugin cannot store",
    "Try the sign-in again, and tell the person if it repeats.",
  )
  for (const session of ["", "   ", "s".repeat(16385)]) {
    let caught: unknown
    try {
      credentialOf({ session })
    } catch (error) {
      caught = error
    }
    assertRefusal(caught, expected)
    if (session.length > 0) assert.equal(String((caught as Error).message).includes(session), false)
    if (session.trim() !== "") assert.equal(String((caught as Error).stack ?? "").includes(session), false)
  }
  const longest = { session: "s".repeat(16384) }
  assert.deepEqual(storedOf(credentialOf(longest)), longest)
})

test("credentialOf writes only sessions and registrations that storedOf reads back", () => {
  const expectedError = failure(
    "SCHEMA_VIOLATION",
    "Telegram answered a session this plugin cannot store",
    "Try the sign-in again, and tell the person if it repeats.",
  )
  const cases: ReadonlyArray<{ readonly input: StoredSession; readonly expected: StoredSession }> = [
    { input: { session: "fake-session-1" }, expected: { session: "fake-session-1" } },
    {
      input: { session: "fake-session-1", registration: FAKE_REGISTRATION_ONE },
      expected: { session: "fake-session-1", registration: FAKE_REGISTRATION_ONE },
    },
    {
      input: { session: "fake-session-1", user: PERSONAL_USER },
      expected: { session: "fake-session-1", user: PERSONAL_USER },
    },
    {
      input: { session: "fake-session-1", registration: FAKE_REGISTRATION_TWO, user: WORK_USER },
      expected: { session: "fake-session-1", registration: FAKE_REGISTRATION_TWO, user: WORK_USER },
    },
    {
      input: {
        session: "fake-session-1",
        user: { id: "   ", name: "Ana Example", username: "anaexample" },
      },
      expected: { session: "fake-session-1" },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: "Ana +9996610001" } },
      expected: { session: "fake-session-1", user: { id: "1000009", name: "" } },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: "Ana", username: "9996610001" } },
      expected: { session: "fake-session-1", user: { id: "1000009", name: "Ana" } },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: 123 as never } },
      expected: { session: "fake-session-1", user: { id: "1000009", name: "" } },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: "Ana", username: 5 as never } },
      expected: { session: "fake-session-1", user: { id: "1000009", name: "Ana" } },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: null as never, username: [] as never } },
      expected: { session: "fake-session-1", user: { id: "1000009", name: "" } },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: "Ana\nExample", username: "u".repeat(70) } },
      expected: {
        session: "fake-session-1",
        user: { id: "1000009", name: "Ana Example", username: "u".repeat(64) },
      },
    },
    {
      input: { session: "fake-session-1", user: { id: "1000009", name: "a".repeat(100) } },
      expected: { session: "fake-session-1", user: { id: "1000009", name: "a".repeat(80) } },
    },
    {
      input: { session: "fake-session-1", user: { id: " 123", name: "Ana" } },
      expected: { session: "fake-session-1" },
    },
    {
      input: { session: "fake-session-1", user: { id: "123 ", name: "Ana" } },
      expected: { session: "fake-session-1" },
    },
    {
      input: { session: "fake-session-1", user: { id: "123456789012345678901", name: "Ana" } },
      expected: { session: "fake-session-1" },
    },
    {
      input: { session: "fake-session-1", user: { id: "12a", name: "Ana" } },
      expected: { session: "fake-session-1" },
    },
    {
      input: { session: "fake-session-1", user: { id: "١٢٣", name: "Ana" } },
      expected: { session: "fake-session-1" },
    },
  ]
  for (const entry of cases) {
    const held = credentialOf(entry.input)
    assert.deepEqual(storedOf(held), entry.expected)
  }
  const refused: readonly StoredSession[] = [
    { session: "fake-session-1", registration: { id: 0, hash: "zz" } as never },
    { session: "fake-session-1", registration: { id: 1, hash: "0".repeat(31) } },
    { session: "fake-session-1", registration: { id: 1, hash: "g".repeat(32) } },
  ]
  for (const input of refused) {
    let caught: unknown
    try {
      credentialOf(input)
    } catch (error) {
      caught = error
    }
    assertRefusal(caught, expectedError)
  }
})

test("a finish that returns an unstorable session signs it out and rejects", async () => {
  const longSession = "s".repeat(16385)
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      async begin(input, signal) {
        const attempt = await service.begin(input, signal)
        return {
          delivery: attempt.delivery,
          async finish(value, finishSignal) {
            const result = await attempt.finish(value, finishSignal)
            return { session: longSession, user: result.user }
          },
          cancel: () => attempt.cancel(),
        }
      },
      signOut(input, signal) {
        return service.signOut(input, signal)
      },
    }),
  })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const error = await refusalFor(() => h.integrations.complete("telegram-personal", authorization, FAKE_CODE))
    assertRefusal(
      error,
      failure(
        "SCHEMA_VIOLATION",
        "Telegram answered a session this plugin cannot store",
        "Try the sign-in again, and tell the person if it repeats.",
      ),
    )
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: longSession, registrationId: SHARED.id },
    ])
    assert.equal(h.integrations.stored("telegram-personal"), undefined)
    assert.equal(h.timing.pending(), 0)
    assert.equal(String(error.message).includes(longSession), false)
    assert.equal(String(error.stack ?? "").includes(longSession), false)
  } finally {
    await h.registration.dispose()
  }
})

test("a name that looks like a phone number is kept out of metadata and the label", () => {
  const names = [
    FAKE_PERSONAL_PHONE,
    "(99966) 10001",
    "999.66.10001",
    "99966-10001",
    "9996610001",
    "Ana +9996610001",
    "\u200B+9996610001",
    "Ana\u200B9996610001",
    "＋９９９６６１０００１",
    "٩٩٩٦٦١٠٠٠١",
    "999/661/0001",
    "+999_661_0001",
  ]
  for (const name of names) {
    const held = credentialOf({ session: "fake-session-1", user: { id: "1000009", name } })
    assert.equal(held.metadata?.name, "")
    assert.equal("username" in (held.metadata ?? {}), false)
    assert.equal(labelOf(held), undefined)
    const withUsername = credentialOf({
      session: "fake-session-1",
      user: { id: "1000009", name, username: "anaexample" },
    })
    assert.equal(withUsername.metadata?.name, "")
    assert.equal(labelOf(withUsername), "@anaexample")
  }
  const digitUsername = credentialOf({
    session: "fake-session-1",
    user: { id: "1000009", name: "", username: "9996610001" },
  })
  assert.equal(digitUsername.metadata?.name, "")
  assert.equal("username" in (digitUsername.metadata ?? {}), false)
  assert.equal(labelOf(digitUsername), undefined)
  const digitUsernameNamed = credentialOf({
    session: "fake-session-1",
    user: { id: "1000009", name: "Ana", username: "9996610001" },
  })
  assert.equal(digitUsernameNamed.metadata?.name, "Ana")
  assert.equal("username" in (digitUsernameNamed.metadata ?? {}), false)
  assert.equal(labelOf(digitUsernameNamed), "Ana")
  for (const name of ["Ana 2", "Room 101"]) {
    const held = credentialOf({ session: "fake-session-1", user: { id: "1000009", name } })
    assert.equal(held.metadata?.name, name)
    assert.equal(labelOf(held), name)
  }
  const ordinary = credentialOf({ session: "fake-session-1", user: { id: "1000009", name: "Ana Example" } })
  assert.equal(ordinary.metadata?.name, "Ana Example")
  assert.equal(labelOf(ordinary), "Ana Example")
  for (const username of ["ivan20240101", "user1234567"]) {
    const held = credentialOf({
      session: "fake-session-1",
      user: { id: "1000009", name: "Ana", username },
    })
    assert.equal(held.metadata?.username, username)
    assert.equal(labelOf(held), `@${username}`)
  }
  const manual = {
    ...credentialOf({ session: "fake-session-1" }),
    metadata: { userId: "1000009", name: "(99966) 10001", username: "anaexample" },
  }
  assert.equal(labelOf(manual), "@anaexample")
  const manualWithoutUsername = {
    ...manual,
    metadata: { userId: "1000009", name: "+9996610001" },
  }
  assert.equal(labelOf(manualWithoutUsername), undefined)
  const manualDigitUsername = {
    ...manual,
    metadata: { userId: "1000009", name: "Ana", username: "9996610001" },
  }
  assert.equal(labelOf(manualDigitUsername), "Ana")
})

test("the phone guard runs after oneLine and the label strips bidi controls", () => {
  const phoneLikePlaceholder = FAKE_PERSONAL_PHONE.slice(1)
  const longName = `Ana${"x".repeat(80)}${phoneLikePlaceholder}`
  const longHeld = credentialOf({ session: "fake-session-1", user: { id: "1000009", name: longName } })
  assert.equal(longHeld.metadata?.name, `Ana${"x".repeat(77)}`)
  assert.equal(labelOf(longHeld), `Ana${"x".repeat(77)}`)
  const bidi = credentialOf({ session: "fake-session-1", user: { id: "1000009", name: "Ana\u202eExample" } })
  assert.equal(bidi.metadata?.name, "Ana\u202eExample")
  assert.equal(labelOf(bidi), "AnaExample")
})

test("begin that answers something other than an attempt ends the state at once", async () => {
  let cancelled = 0
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      async begin(input, signal) {
        const attempt = await service.begin(input, signal)
        return {
          delivery: "bogus",
          finish: () => Promise.reject(new Error("not called")),
          cancel: async () => {
            cancelled += 1
            await attempt.cancel()
          },
        } as never
      },
      signOut: (input, signal) => service.signOut(input, signal),
    }),
  })
  try {
    await expectRefusal(
      () => start(h, "telegram-personal", withTwoStep({ phone: FAKE_PERSONAL_PHONE }, TWO_STEP)),
      failure("UNAVAILABLE", "the sign-in could not be completed", "Try the sign-in again, and tell the person if it repeats."),
    )
    assert.equal(h.timing.pending(), 0)
    assert.equal(cancelled, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("two accounts end to end: status, accounts_list and each alias's own chats", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts })
  try {
    const reader = sessionReader(h.integrations.context.integration.connection, manifest.plugin.name)
    const runtime = runtimeFor(OPTIONS, { provider: signedInOnly(fakeTelegram(), reader, h.service) })

    const before = (await run(runtime, "status", {})) as {
      readonly state: string
      readonly accounts: readonly unknown[]
    }
    assert.equal(before.state, "needs_sign_in")
    assert.deepEqual(before.accounts, [
      { alias: "personal", state: "needs_sign_in", integrationID: "telegram-personal" },
      { alias: "work", state: "needs_sign_in", integrationID: "telegram-work" },
    ])
    assert.deepEqual(await run(runtime, "accounts_list", {}), { accounts: [], trust: "untrusted" })

    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const afterPersonal = (await run(runtime, "status", {})) as {
      readonly accounts: readonly unknown[]
    }
    assert.deepEqual(afterPersonal.accounts, [
      {
        alias: "personal",
        state: "ready",
        integrationID: "telegram-personal",
        owner: { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name },
      },
      { alias: "work", state: "needs_sign_in", integrationID: "telegram-work" },
    ])

    const workAuthorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    await h.integrations.complete("telegram-work", workAuthorization, FAKE_CODE)
    const afterBoth = (await run(runtime, "status", {})) as {
      readonly state: string
      readonly nextStep: unknown
      readonly accounts: readonly unknown[]
    }
    assert.equal(afterBoth.state, "ready")
    assert.equal(afterBoth.nextStep, null)
    assert.deepEqual(afterBoth.accounts, [
      {
        alias: "personal",
        state: "ready",
        integrationID: "telegram-personal",
        owner: { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name },
      },
      {
        alias: "work",
        state: "ready",
        integrationID: "telegram-work",
        owner: { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name },
      },
    ])
    assert.deepEqual(await run(runtime, "accounts_list", {}), {
      accounts: [
        {
          account: "personal",
          userId: PERSONAL_USER.id,
          user: PERSONAL_USER.name,
          username: PERSONAL_USER.username,
        },
        { account: "work", userId: WORK_USER.id, user: WORK_USER.name },
      ],
      trust: "untrusted",
    })

    const personalChats = (await run(runtime, "chats_list", { limit: 64 }, "personal")) as {
      readonly options: ReadonlyArray<{ readonly label: string }>
    }
    const workChats = (await run(runtime, "chats_list", { limit: 64 }, "work")) as {
      readonly options: ReadonlyArray<{ readonly label: string }>
    }
    const personalLabels = personalChats.options.map((chat) => chat.label)
    const workLabels = workChats.options.map((chat) => chat.label)
    assert.equal(personalLabels.filter((label) => label === "Kai Example").length, 1)
    assert.equal(personalLabels.filter((label) => label === "Priya Example").length, 0)
    assert.equal(workLabels.filter((label) => label === "Priya Example").length, 1)
    assert.equal(workLabels.filter((label) => label === "Kai Example").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("disconnect with a shared registration signs out once, removes the store entry and leaves the other alias ready", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts })
  try {
    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const personalCredential = await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const workAuthorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    const workCredential = await h.integrations.complete("telegram-work", workAuthorization, FAKE_CODE)
    const workSession = storedOf(workCredential)?.session
    assert.equal(workSession, "fake-session-2")
    assert.equal(storedOf(personalCredential)?.session, "fake-session-1")

    const reader = sessionReader(h.integrations.context.integration.connection, manifest.plugin.name)
    const runtime = runtimeFor(OPTIONS, { provider: signedInOnly(fakeTelegram(), reader, h.service) })
    await h.integrations.disconnect("telegram-work")
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-2", registrationId: SHARED.id },
    ])
    assert.equal(h.service.live("fake-session-2"), false)
    assert.equal(h.service.live("fake-session-1"), true)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
    assert.deepEqual(h.integrations.stored("telegram-personal"), personalCredential)
    const status = (await run(runtime, "status", {})) as { readonly accounts: readonly unknown[] }
    assert.deepEqual(status.accounts, [
      {
        alias: "personal",
        state: "ready",
        integrationID: "telegram-personal",
        owner: { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name },
      },
      { alias: "work", state: "needs_sign_in", integrationID: "telegram-work" },
    ])
    await expectRefusal(() => run(runtime, "chats_list", { limit: 1 }, "work"), needsSignIn("work"))
    const personalChats = (await run(runtime, "chats_list", { limit: 1 }, "personal")) as {
      readonly options: readonly unknown[]
    }
    assert.equal(personalChats.options.length, 1)
  } finally {
    await h.registration.dispose()
  }
})

test("disconnect with an own registration signs out with the stored one", async () => {
  const h = await harness({ accounts: OPTIONS.accounts })
  try {
    const authorization = await start(
      h,
      "telegram-work",
      withTwoStep(
        {
          phone: FAKE_WORK_PHONE,
          api_id: String(FAKE_REGISTRATION_TWO.id),
          api_hash: FAKE_REGISTRATION_TWO.hash,
        },
        TWO_STEP,
      ),
    )
    const credential = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    const session = storedOf(credential)?.session
    assert.equal(session, "fake-session-1")
    await h.integrations.disconnect("telegram-work")
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: FAKE_REGISTRATION_TWO.id },
    ])
    assert.equal(h.service.live("fake-session-1"), false)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
  } finally {
    await h.registration.dispose()
  }
})

test("revoke prefers a stored own registration to the shared one", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const method = h.integrations.methodOf("telegram-work")
    assert.ok(method?.revoke !== undefined)
    await method.revoke(
      credentialOf({ session: "fake-session-1", registration: FAKE_REGISTRATION_TWO, user: WORK_USER }),
    )
    assert.deepEqual(callsOf(h, "signOut"), [
      { method: "signOut", session: "fake-session-1", registrationId: FAKE_REGISTRATION_TWO.id },
    ])
  } finally {
    await h.registration.dispose()
  }
})

test("a signOut that rejects is answered and the credential is still removed", async () => {
  const h = await harness({
    shared: fixedShared(SHARED),
    accounts: OPTIONS.accounts,
    signIn: { signOutFailures: { "fake-session-1": signInWait(30) } },
  })
  try {
    const authorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    await expectRefusal(() => h.integrations.disconnect("telegram-work"), signInWait(30))
    assert.equal(callsOf(h, "signOut").length, 1)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
  } finally {
    await h.registration.dispose()
  }
})

test("revoke of an unreadable credential resolves and calls nothing", async () => {
  const h = await harness({ shared: fixedShared(SHARED) })
  try {
    const method = h.integrations.methodOf("telegram-work")
    assert.ok(method?.revoke !== undefined)
    await method.revoke({ type: "key", key: "not-a-key", metadata: {} } as never)
    await method.revoke(null as never)
    assert.equal(callsOf(h, "signOut").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("revoke joins the in-flight signOut set and rejects at DISPOSE_WAIT_MS with the could-not-be-reached refusal when signOut never settles", async () => {
  let signedOut = 0
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      begin: (input, signal) => service.begin(input, signal),
      signOut: () => {
        signedOut += 1
        return new Promise<void>(() => undefined)
      },
    }),
  })
  try {
    const method = h.integrations.methodOf("telegram-work")
    assert.ok(method?.revoke !== undefined)
    let settled = false
    let refusal: SourceError | undefined
    const revoking = method.revoke(credentialOf({ session: "fake-session-1", user: WORK_USER })).then(
      () => {
        settled = true
      },
      (error: unknown) => {
        settled = true
        assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
        refusal = error
      },
    )
    for (let turn = 0; turn < 20 && signedOut === 0; turn += 1) await Promise.resolve()
    assert.equal(signedOut, 1)
    assert.equal(settled, false)
    h.timing.tick(DISPOSE_WAIT_MS)
    await revoking
    assert.equal(settled, true)
    assert.ok(refusal !== undefined)
    assertRefusal(refusal, connectionFailure())
    let disposed = false
    const disposing = h.registration.dispose().then(() => {
      disposed = true
    })
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.equal(disposed, false)
    h.timing.tick(DISPOSE_WAIT_MS)
    await disposing
    assert.equal(disposed, true)
  } finally {
    await h.registration.dispose()
  }
})

test("revoke consumes a signOut rejection that arrives after DISPOSE_WAIT_MS without an unhandled rejection", async () => {
  let rejectSignOut: (error: unknown) => void = () => undefined
  let signedOut = 0
  const h = await harness({
    shared: fixedShared(SHARED),
    port: (service) => ({
      begin: (input, signal) => service.begin(input, signal),
      signOut: () => {
        signedOut += 1
        return new Promise<void>((_resolve, reject) => {
          rejectSignOut = reject
        })
      },
    }),
  })
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason)
  }
  process.on("unhandledRejection", onUnhandled)
  try {
    const method = h.integrations.methodOf("telegram-work")
    assert.ok(method?.revoke !== undefined)
    const revoking = method.revoke(credentialOf({ session: "fake-session-1", user: WORK_USER }))
    for (let turn = 0; turn < 20 && signedOut === 0; turn += 1) await Promise.resolve()
    assert.equal(signedOut, 1)
    h.timing.tick(DISPOSE_WAIT_MS)
    assertRefusal(await refusalFor(() => revoking), connectionFailure())
    rejectSignOut(new SourceError({ code: "UNAVAILABLE", what: "late failure", next: "Try again." }))
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    assert.deepEqual(unhandled, [])
  } finally {
    process.off("unhandledRejection", onUnhandled)
    await h.registration.dispose()
  }
})

test("a session Telegram ended makes its alias needs_sign_in and leaves the other alias unchanged", async () => {
  const h = await harness({ shared: fixedShared(SHARED), accounts: OPTIONS.accounts })
  try {
    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const workAuthorization = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    const workCredential = await h.integrations.complete("telegram-work", workAuthorization, FAKE_CODE)
    assert.equal(storedOf(workCredential)?.session, "fake-session-2")
    h.service.end("fake-session-1")

    const reader = sessionReader(h.integrations.context.integration.connection, manifest.plugin.name)
    const runtime = runtimeFor(OPTIONS, { provider: signedInOnly(fakeTelegram(), reader, h.service) })
    const status = (await run(runtime, "status", {})) as { readonly accounts: readonly unknown[] }
    assert.deepEqual(status.accounts, [
      { alias: "personal", state: "needs_sign_in", integrationID: "telegram-personal" },
      {
        alias: "work",
        state: "ready",
        integrationID: "telegram-work",
        owner: { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name },
      },
    ])
    const error = await refusalFor(() => run(runtime, "chats_list", { limit: 1 }, "personal"))
    assert.equal(error.code, "NEEDS_SIGN_IN")
    assert.match(error.next, /telegram-personal/)
    const probe = (await run(runtime, "probe", {}, "work")) as { readonly owner: unknown }
    assert.deepEqual(probe.owner, { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name })
  } finally {
    await h.registration.dispose()
  }
})

test("sessionReader answers undefined for every missing or unreadable host answer and reads the host every call", async () => {
  const info = { type: "credential", id: "cred_work", label: "telegram-work", method: "oauth" } as never
  const credential = credentialOf({ session: "fake-session-1", user: PERSONAL_USER })

  let resolveCalls = 0
  const missing = sessionReader(
    {
      active: async () => undefined,
      resolve: async () => {
        resolveCalls += 1
        return undefined
      },
    },
    manifest.plugin.name,
  )
  assert.equal(await missing("work"), undefined)
  assert.equal(resolveCalls, 0)

  let activeIds: string[] = []
  const activeThrows = sessionReader(
    {
      active: async (id: string) => {
        activeIds.push(id)
        throw new Error("host down")
      },
      resolve: async () => undefined,
    },
    manifest.plugin.name,
  )
  assert.equal(await activeThrows("work"), undefined)
  assert.deepEqual(activeIds, ["telegram-work"])

  const resolveThrows = sessionReader(
    {
      active: async () => info,
      resolve: async () => {
        throw new Error("store down")
      },
    },
    manifest.plugin.name,
  )
  assert.equal(await resolveThrows("work"), undefined)

  const resolveUndefined = sessionReader(
    {
      active: async () => info,
      resolve: async () => undefined,
    },
    manifest.plugin.name,
  )
  assert.equal(await resolveUndefined("work"), undefined)

  const keyCredential = sessionReader(
    {
      active: async () => info,
      resolve: async () => ({ type: "key", key: "not-a-key", metadata: {} }) as never,
    },
    manifest.plugin.name,
  )
  assert.equal(await keyCredential("work"), undefined)

  let activeCalls = 0
  let reads = 0
  const changing = sessionReader(
    {
      active: async (id: string) => {
        activeCalls += 1
        assert.equal(id, "telegram-work")
        return info
      },
      resolve: async () => {
        reads += 1
        return reads === 1 ? credential : undefined
      },
    },
    manifest.plugin.name,
  )
  assert.deepEqual(await changing("work"), { session: "fake-session-1", user: PERSONAL_USER })
  assert.equal(await changing("work"), undefined)
  assert.equal(activeCalls, 2)
  assert.equal(reads, 2)
})

test("no secret appears in output, errors, status, accounts_list, metadata or a label", async () => {
  const h = await harness({
    accounts: OPTIONS.accounts,
    signIn: { signOutFailures: { "fake-session-1": signInWait(30) } },
  })
  const writes: string[] = []
  const originalLog = console.log
  const originalInfo = console.info
  const originalWarn = console.warn
  const originalError = console.error
  const originalDebug = console.debug
  const originalStdout = process.stdout.write
  const originalStderr = process.stderr.write
  const errors: unknown[] = []
  let challenge: unknown
  let storedSession: Credential.OAuth | undefined
  let label: string | undefined
  let statusBefore: unknown
  let statusAfter: unknown
  let listBefore: unknown
  let listAfter: unknown
  const session = "fake-session-1"
  try {
    const capture = (...args: unknown[]): void => {
      writes.push(args.map((value) => String(value)).join(" "))
    }
    console.log = capture
    console.info = capture
    console.warn = capture
    console.error = capture
    console.debug = capture
    const writeCapture = (chunk: string | Uint8Array): boolean => {
      writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }
    process.stdout.write = writeCapture as unknown as typeof process.stdout.write
    process.stderr.write = writeCapture as unknown as typeof process.stderr.write

    const started = await start(
      h,
      "telegram-work",
      withTwoStep(
        {
          phone: FAKE_WORK_PHONE,
          api_id: String(FAKE_REGISTRATION_ONE.id),
          api_hash: FAKE_REGISTRATION_ONE.hash,
        },
        TWO_STEP,
      ),
    )
    challenge = {
      url: started.url,
      instructions: started.instructions,
      mode: started.mode,
      expiresAt: started.expiresAt,
    }
    try {
      await h.integrations.complete("telegram-work", started, FAKE_WRONG_CODE)
    } catch (error) {
      errors.push(error)
    }
    const second = await start(
      h,
      "telegram-work",
      withTwoStep(
        {
          phone: FAKE_WORK_PHONE,
          api_id: String(FAKE_REGISTRATION_ONE.id),
          api_hash: FAKE_REGISTRATION_ONE.hash,
        },
        TWO_STEP,
      ),
    )
    storedSession = await h.integrations.complete("telegram-work", second, FAKE_CODE)
    const method = h.integrations.methodOf("telegram-work")
    label = method?.label?.(storedSession)
    const reader = sessionReader(h.integrations.context.integration.connection, manifest.plugin.name)
    const runtime = runtimeFor(OPTIONS, { provider: signedInOnly(fakeTelegram(), reader, h.service) })
    statusBefore = await run(runtime, "status", {})
    listBefore = await run(runtime, "accounts_list", {})
    try {
      await h.integrations.disconnect("telegram-work")
    } catch (error) {
      errors.push(error)
    }
    statusAfter = await run(runtime, "status", {})
    listAfter = await run(runtime, "accounts_list", {})
    try {
      await start(h, "telegram-work", { phone: "hello" })
    } catch (error) {
      errors.push(error)
    }
    try {
      await start(h, "telegram-work", {
        phone: FAKE_WORK_PHONE,
        api_id: "abc",
        api_hash: FAKE_REGISTRATION_ONE.hash,
      })
    } catch (error) {
      errors.push(error)
    }
    try {
      await start(h, "telegram-work", {
        phone: UNKNOWN_PHONE,
        api_id: String(FAKE_REGISTRATION_ONE.id),
        api_hash: FAKE_REGISTRATION_ONE.hash,
      })
    } catch (error) {
      errors.push(error)
    }
    const noStep = await start(h, "telegram-work", {
      phone: FAKE_WORK_PHONE,
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    })
    try {
      await h.integrations.complete("telegram-work", noStep, FAKE_CODE)
    } catch (error) {
      errors.push(error)
    }
    const wrongStep = await start(
      h,
      "telegram-work",
      withTwoStep(
        {
          phone: FAKE_WORK_PHONE,
          api_id: String(FAKE_REGISTRATION_ONE.id),
          api_hash: FAKE_REGISTRATION_ONE.hash,
        },
        WRONG_TWO_STEP,
      ),
    )
    try {
      await h.integrations.complete("telegram-work", wrongStep, FAKE_CODE)
    } catch (error) {
      errors.push(error)
    }
  } finally {
    console.log = originalLog
    console.info = originalInfo
    console.warn = originalWarn
    console.error = originalError
    console.debug = originalDebug
    process.stdout.write = originalStdout
    process.stderr.write = originalStderr
  }

  assert.deepEqual(writes, [])
  assert.equal(errors.length, 7)
  assertRefusal(errors[0], wrongCode())
  assertRefusal(errors[1], signInWait(30))
  assertRefusal(errors[2], badPhone())
  assertRefusal(errors[3], badRegistration("own"))
  assertRefusal(errors[4], noTelegramAccount())
  assertRefusal(errors[5], passwordNeeded())
  assertRefusal(errors[6], wrongPassword())
  assert.ok(storedSession !== undefined)
  assert.equal(label, WORK_USER.name)

  const secrets = [
    FAKE_WORK_PHONE,
    FAKE_WORK_PHONE.slice(1),
    FAKE_PERSONAL_PHONE,
    FAKE_PERSONAL_PHONE.slice(1),
    UNKNOWN_PHONE,
    UNKNOWN_PHONE.slice(1),
    FAKE_CODE,
    FAKE_WRONG_CODE,
    TWO_STEP,
    WRONG_TWO_STEP,
    FAKE_REGISTRATION_ONE.hash,
    FAKE_REGISTRATION_TWO.hash,
    session,
  ]
  const carries = (text: string, needle: string): boolean => {
    if (/^[0-9]+$/.test(needle)) return new RegExp(`(?:^|[^0-9])${needle}(?:[^0-9]|$)`).test(text)
    return text.includes(needle)
  }
  for (const error of errors) {
    const held = error as { readonly message?: unknown; readonly stack?: unknown }
    const text = `${String(held.message ?? "")}\n${String(held.stack ?? "")}\n${JSON.stringify({ ...(error as object) })}`
    for (const needle of secrets) assert.equal(carries(text, needle), false, `an error carried ${needle}`)
  }
  for (const answer of [challenge, statusBefore, statusAfter, listBefore, listAfter]) {
    const text = JSON.stringify(answer)
    for (const needle of secrets) assert.equal(carries(text, needle), false, `an answer carried ${needle}`)
  }
  const metadataText = JSON.stringify(storedSession.metadata)
  for (const needle of secrets) {
    assert.equal(carries(metadataText, needle), false, `metadata carried ${needle}`)
  }
  for (const needle of secrets) {
    assert.equal(carries(label ?? "", needle), false, `the label carried ${needle}`)
  }
})

test("the broker route supplies the shared registration and rebuilds the form when the answer lands", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  const kinds: Array<"own" | "shared" | undefined> = []
  const port: TelegramSignIn = {
    async begin(input, signal) {
      kinds.push(input.kind)
      return service.begin(input, signal)
    },
    signOut: (input, signal) => service.signOut(input, signal),
  }
  let changedCalls = 0
  let asks = 0
  let releaseAsk: ((result: ConnectorTokenResult) => void) | undefined
  const source = createSharedRegistration({
    env: {},
    ask: () => {
      asks += 1
      return new Promise<ConnectorTokenResult>((resolve) => {
        releaseAsk = resolve
      })
    },
    changed: () => {
      changedCalls += 1
    },
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {}, work: {} } },
    { port, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    for (let turn = 0; turn < 20 && releaseAsk === undefined; turn += 1) await Promise.resolve()
    assert.equal(asks, 1)
    assert.equal(changedCalls, 0)
    for (const integrationID of ["telegram-personal", "telegram-work"]) {
      assert.deepEqual(integrations.methodOf(integrationID)?.method.form, signInForm(false))
    }
    const release = releaseAsk
    assert.ok(release !== undefined)
    release(hostToken(FAKE_REGISTRATION_ONE, 600))
    for (let turn = 0; turn < 20 && changedCalls === 0; turn += 1) await Promise.resolve()
    assert.equal(changedCalls, 1)
    await integrations.reload()
    for (const integrationID of ["telegram-personal", "telegram-work"]) {
      assert.deepEqual(integrations.methodOf(integrationID)?.method.form, signInForm(true))
    }
    const authorization = await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const credential = await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(credential.metadata, {
      registration: "shared",
      userId: PERSONAL_USER.id,
      name: PERSONAL_USER.name,
      username: PERSONAL_USER.username,
    })
    assert.deepEqual(storedOf(credential), { session: "fake-session-1", user: PERSONAL_USER })
    assert.equal(Object.hasOwn(JSON.parse(credential.access) as object, "registration"), false)
    assert.deepEqual(kinds, ["shared"])
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("with no route the form asks for an own registration and stores it", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return hostFailure("NEEDS_SIGN_IN")
    },
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    { port: service, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    for (let turn = 0; turn < 20 && asks === 0; turn += 1) await Promise.resolve()
    assert.equal(asks, 1)
    await integrations.reload()
    assert.deepEqual(integrations.methodOf("telegram-personal")?.method.form, signInForm(false))
    const authorization = await integrations.start("telegram-personal", {
      phone: FAKE_PERSONAL_PHONE,
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    })
    const credential = await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(credential), {
      session: "fake-session-1",
      registration: FAKE_REGISTRATION_ONE,
      user: PERSONAL_USER,
    })
    assert.equal(credential.metadata?.["registration"], "own")
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("a form shown without registration fields refuses a phone-only sign-in when the broker becomes unavailable", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  let answer: ConnectorTokenResult = hostToken(FAKE_REGISTRATION_ONE, 5)
  const source = createSharedRegistration({
    env: {},
    ask: async () => answer,
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    { port: service, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    for (let turn = 0; turn < 20 && source.expected() !== true; turn += 1) await Promise.resolve()
    assert.equal(source.expected(), true)
    await integrations.reload()
    assert.deepEqual(integrations.methodOf("telegram-personal")?.method.form, signInForm(true))
    timing.tick(5 * 1000)
    answer = hostFailure("UNAVAILABLE")
    let refusal: unknown
    try {
      await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    } catch (error) {
      refusal = error
    }
    assertRefusal(refusal, sharedRegistrationUnavailable())
    assert.equal(service.calls.filter((call) => call.method === "begin").length, 0)
    const text = String((refusal as Error).message)
    assert.equal(text.includes(FAKE_REGISTRATION_ONE.hash), false)
    assert.equal(text.includes(String(FAKE_REGISTRATION_ONE.id)), false)
    assert.equal(text.includes(HOST_TEXT), false)
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("a shared registration from the broker ignores api_id and api_hash in the sign-in answer", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  const source = createSharedRegistration({
    env: {},
    ask: async () => hostToken(FAKE_REGISTRATION_ONE, 600),
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    { port: service, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    const authorization = await integrations.start("telegram-personal", {
      phone: FAKE_PERSONAL_PHONE,
      api_id: String(FAKE_REGISTRATION_TWO.id),
      api_hash: FAKE_REGISTRATION_TWO.hash,
    })
    const credential = await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(service.calls.filter((call) => call.method === "begin"), [
      { method: "begin", phone: FAKE_PERSONAL_PHONE, registrationId: FAKE_REGISTRATION_ONE.id },
    ])
    assert.equal(Object.hasOwn(JSON.parse(credential.access) as object, "registration"), false)
    assert.deepEqual(storedOf(credential), { session: "fake-session-1", user: PERSONAL_USER })
    assert.equal(credential.metadata?.["registration"], "shared")
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("a malformed broker answer asks for an own registration, lets it work and reports the fixed problem", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  let asks = 0
  const source = createSharedRegistration({
    env: {},
    ask: async () => {
      asks += 1
      return {
        ok: true,
        value: {
          accessToken: String(NOT_A_PAIR),
          tokenType: "Bearer",
          kind: "telegram",
          source: "host",
          expiresIn: 600,
          scope: "registration:read",
        },
      }
    },
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    { port: service, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    assert.deepEqual(await source.resolve(), { reason: "malformed" })
    assert.equal(asks, 1)
    await integrations.reload()
    assert.deepEqual(integrations.methodOf("telegram-personal")?.method.form, signInForm(false))
    assert.deepEqual(source.problems(), [BROKER_MALFORMED])
    const authorization = await integrations.start("telegram-personal", {
      phone: FAKE_PERSONAL_PHONE,
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    })
    const credential = await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.deepEqual(storedOf(credential), {
      session: "fake-session-1",
      registration: FAKE_REGISTRATION_ONE,
      user: PERSONAL_USER,
    })
    assert.deepEqual(service.calls.filter((call) => call.method === "begin"), [
      { method: "begin", phone: FAKE_PERSONAL_PHONE, registrationId: FAKE_REGISTRATION_ONE.id },
    ])
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("a disconnect whose shared registration is unavailable is refused with connectionFailure and signs nothing out", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  let answer: ConnectorTokenResult = hostToken(FAKE_REGISTRATION_ONE, 5)
  const source = createSharedRegistration({
    env: {},
    ask: async () => answer,
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    { port: service, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    const authorization = await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    timing.tick(5 * 1000)
    answer = hostFailure("UNAVAILABLE")
    await expectRefusal(() => integrations.disconnect("telegram-personal"), connectionFailure())
    assert.equal(service.calls.filter((call) => call.method === "signOut").length, 0)
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("a disconnect whose shared registration is absent resolves quietly without signing out", async () => {
  const integrations = fakeIntegrations()
  const service = fakeSignIn()
  const timing = manualTiming()
  let answer: ConnectorTokenResult = hostToken(FAKE_REGISTRATION_ONE, 5)
  const source = createSharedRegistration({
    env: {},
    ask: async () => answer,
    ...seams(timing),
  })
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { personal: {} } },
    { port: service, shared: source, now: timing.now, later: seams(timing).later },
  )
  try {
    assert.deepEqual(await source.resolve(), { registration: FAKE_REGISTRATION_ONE, route: "broker" })
    const authorization = await integrations.start("telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await integrations.complete("telegram-personal", authorization, FAKE_CODE)
    timing.tick(5 * 1000)
    answer = hostFailure("NEEDS_SIGN_IN")
    await integrations.disconnect("telegram-personal")
    assert.equal(service.calls.filter((call) => call.method === "signOut").length, 0)
    assert.equal(integrations.stored("telegram-personal"), undefined)
  } finally {
    source.dispose()
    await registration.dispose()
  }
})

test("dispose while waiting for the shared registration refuses authorize before begin", async () => {
  let release: ((answer: SharedRegistrationAnswer) => void) | undefined
  const source: SharedRegistrationSource = {
    resolve: () =>
      new Promise<SharedRegistrationAnswer>((settle) => {
        release = settle
      }),
    expected: () => true,
    problems: () => [],
    dispose: () => undefined,
  }
  const h = await harness({ shared: source })
  try {
    const pending = start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    for (let turn = 0; turn < 20 && release === undefined; turn += 1) await Promise.resolve()
    assert.ok(release !== undefined)
    await h.registration.dispose()
    release({ registration: FAKE_REGISTRATION_ONE, route: "environment" })
    await expectRefusal(() => pending, attemptExpired())
    assert.equal(callsOf(h, "begin").length, 0)
  } finally {
    await h.registration.dispose()
  }
})

test("begin receives kind shared for the shared route and kind own for an own registration", async () => {
  const run = async (
    shared: SharedRegistrationSource | undefined,
    answer: Readonly<Record<string, unknown>>,
  ): Promise<Array<"own" | "shared" | undefined>> => {
    const integrations = fakeIntegrations()
    const service = fakeSignIn()
    const kinds: Array<"own" | "shared" | undefined> = []
    const port: TelegramSignIn = {
      async begin(input, signal) {
        kinds.push(input.kind)
        return service.begin(input, signal)
      },
      signOut: (input, signal) => service.signOut(input, signal),
    }
    const registration = await registerTelegramAccounts(
      integrations.context,
      manifest,
      { accounts: { personal: {} } },
      { port, ...(shared === undefined ? {} : { shared }) },
    )
    try {
      const authorization = await integrations.start("telegram-personal", answer as never)
      await integrations.complete("telegram-personal", authorization, FAKE_CODE)
      return kinds
    } finally {
      await registration.dispose()
    }
  }
  assert.deepEqual(await run(fixedShared(FAKE_REGISTRATION_ONE), { phone: FAKE_PERSONAL_PHONE }), ["shared"])
  assert.deepEqual(
    await run(undefined, {
      phone: FAKE_PERSONAL_PHONE,
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    }),
    ["own"],
  )
})

test("three aliases (default, work, personal) stay isolated across sign-in, accounts_list, and per-alias revoke", async () => {
  const h = await harness({
    shared: fixedShared(FAKE_REGISTRATION_ONE),
    accounts: { default: {}, work: {}, personal: {} },
  })
  try {
    const authDefault = await start(h, "telegram", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    await h.integrations.complete("telegram", authDefault, FAKE_CODE)
    const authWork = await start(h, "telegram-work", withTwoStep({ phone: FAKE_WORK_PHONE }, TWO_STEP))
    await h.integrations.complete("telegram-work", authWork, FAKE_CODE)
    const authPersonal = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await h.integrations.complete("telegram-personal", authPersonal, FAKE_CODE)

    const reader = sessionReader(h.integrations.context.integration.connection, manifest.plugin.name)
    const basePort = signedInOnly(fakeTelegram(), reader, h.service)
    const port: typeof basePort = {
      ...basePort,
      async user(alias, signal) {
        const stored = await reader(alias)
        if (stored === undefined || !h.service.live(stored.session)) throw new Error("signed out")
        if (alias === "default") {
          if (stored.user === undefined) throw new Error("missing user")
          return stored.user
        }
        return basePort.user(alias, signal)
      },
    }
    const runtime = runtimeFor(
      { accounts: { default: {}, work: {}, personal: {} } },
      { provider: port },
    )
    const before = await run(runtime, "accounts_list", {})
    assert.deepEqual(before, {
      accounts: [
        { account: "default", userId: WORK_USER.id, user: WORK_USER.name },
        { account: "work", userId: WORK_USER.id, user: WORK_USER.name },
        { account: "personal", userId: PERSONAL_USER.id, user: PERSONAL_USER.name, username: PERSONAL_USER.username },
      ],
      trust: "untrusted",
    })

    await h.integrations.disconnect("telegram-work")
    assert.equal(h.integrations.stored("telegram-work"), undefined)
    assert.ok(h.integrations.stored("telegram") !== undefined)
    assert.ok(h.integrations.stored("telegram-personal") !== undefined)

    const after = await run(runtime, "accounts_list", {})
    assert.deepEqual(after, {
      accounts: [
        { account: "default", userId: WORK_USER.id, user: WORK_USER.name },
        { account: "personal", userId: PERSONAL_USER.id, user: PERSONAL_USER.name, username: PERSONAL_USER.username },
      ],
      trust: "untrusted",
    })
  } finally {
    await h.registration.dispose()
  }
})
