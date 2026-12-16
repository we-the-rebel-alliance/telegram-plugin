import assert from "node:assert/strict"
import { test } from "node:test"
import type { Credential } from "@opencode/plugin"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { registerTelegramAccounts, type TelegramAccountsRegistration } from "../../src/accounts.ts"
import { manifest } from "../../src/manifest.ts"
import {
  ATTEMPT_MS,
  SIGN_IN_HELP_URL,
  SIGN_IN_LABEL,
  SIGN_IN_METHOD_ID,
  credentialOf,
  labelOf,
  signInForm,
  storedOf,
  type CodeDelivery,
  type StoredSession,
  type TelegramRegistration,
} from "../../src/provider/sign-in.ts"
import {
  attemptExpired,
  badPhone,
  badRegistration,
  codeExpired,
  needsSignIn,
  noTelegramAccount,
  passwordNeeded,
  phoneRefused,
  signInWait,
  wrongCode,
  wrongPassword,
} from "../../src/provider/telegram.ts"
import { sessionReader } from "../../src/sessions.ts"
import { fakeTelegram, PERSONAL_USER, WORK_USER } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"
import {
  FAKE_CODE,
  FAKE_PASSWORD,
  FAKE_PERSONAL_PHONE,
  FAKE_REGISTRATION_ONE,
  FAKE_REGISTRATION_TWO,
  FAKE_WORK_PHONE,
  FAKE_WRONG_CODE,
  FAKE_WRONG_PASSWORD,
  fakeIntegrations,
  fakeSignIn,
  signedInOnly,
  type FakeIntegrations,
  type FakeSignIn,
  type FakeSignInOptions,
} from "../support/sign-in.ts"
import { manualTiming, type ManualTiming } from "../support/timing.ts"

const SHARED = FAKE_REGISTRATION_ONE
const OTHER_REGISTRATION: TelegramRegistration = { id: 3, hash: "0".repeat(32) }
const UNKNOWN_PHONE = ["+99966", "99999"].join("")
const OPTIONS = { accounts: { personal: {}, work: {} } } as const

interface Harness {
  readonly integrations: FakeIntegrations
  readonly service: FakeSignIn
  readonly timing: ManualTiming
  readonly registration: TelegramAccountsRegistration
}

interface HarnessOptions {
  readonly shared?: TelegramRegistration
  readonly signIn?: FakeSignInOptions
  readonly accounts?: Readonly<Record<string, Record<string, unknown>>>
}

async function harness(options: HarnessOptions = {}): Promise<Harness> {
  const integrations = fakeIntegrations()
  const service = fakeSignIn(options.signIn)
  const timing = manualTiming()
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: options.accounts ?? { personal: {}, work: {} } },
    {
      port: service,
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
        description: "Only when the account has a two-step password. It is used once for this sign-in and never stored.",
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
  const h = await harness({ shared: SHARED })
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
        description: "Only when the account has a two-step password. It is used once for this sign-in and never stored.",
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
  const h = await harness({ shared: SHARED })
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
    const h = await harness({ shared: SHARED, signIn: { delivery } })
    try {
      const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
      assert.equal(authorization.instructions, expected[delivery])
    } finally {
      await h.registration.dispose()
    }
  }
})

test("sign-in with a two-step password sends it to finish and never stores it", async () => {
  const h = await harness({ shared: SHARED })
  try {
    const authorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
    const credential = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    assert.deepEqual(callsOf(h, "finish"), [
      { method: "finish", phone: FAKE_WORK_PHONE, code: FAKE_CODE, password: FAKE_PASSWORD },
    ])
    assert.deepEqual(credential.metadata, {
      registration: "shared",
      userId: WORK_USER.id,
      name: WORK_USER.name,
    })
    assert.equal(JSON.stringify(credential).includes(FAKE_PASSWORD), false)
    assert.deepEqual(storedOf(credential), { session: "fake-session-1", user: WORK_USER })
    assert.equal(h.service.openAttempts(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("a two-step account with no password in the form is passwordNeeded and the attempt closes", async () => {
  const h = await harness({ shared: SHARED })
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
  const h = await harness({ shared: SHARED })
  try {
    const authorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_WRONG_PASSWORD })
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

test("a wrong code keeps the attempt and the right code on the same attempt signs in", async () => {
  const h = await harness({ shared: SHARED })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await expectRefusal(() => h.integrations.complete("telegram-personal", authorization, FAKE_WRONG_CODE), wrongCode())
    assert.equal(callsOf(h, "finish").length, 1)
    assert.equal(h.integrations.stored("telegram-personal"), undefined)
    assert.equal(h.service.openAttempts(), 1)
    const credential = await h.integrations.complete("telegram-personal", authorization, FAKE_CODE)
    assert.equal(callsOf(h, "finish").length, 2)
    assert.equal(h.integrations.stored("telegram-personal"), credential)
    assert.equal(h.service.openAttempts(), 0)
  } finally {
    await h.registration.dispose()
  }
})

test("an expired code closes the attempt and stores nothing", async () => {
  const h = await harness({
    shared: SHARED,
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
    shared: SHARED,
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
    shared: SHARED,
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
  const h = await harness({ shared: SHARED })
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
      shared: SHARED,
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
  const h = await harness({ shared: SHARED })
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

test("two aliases have independent attempts", async () => {
  const h = await harness({ shared: SHARED })
  try {
    const personal = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const work = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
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
  const h = await harness({ shared: SHARED })
  try {
    const personal = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const work = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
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
    const authorization = await start(h, "telegram-work", {
      phone: FAKE_WORK_PHONE,
      password: FAKE_PASSWORD,
      api_id: String(FAKE_REGISTRATION_TWO.id),
      api_hash: "F".repeat(32),
    })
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
  const h = await harness({ shared: SHARED })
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
  const h = await harness({ shared: OTHER_REGISTRATION, signIn: { sharedId: OTHER_REGISTRATION.id } })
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
  const unknown = await harness({ shared: SHARED })
  try {
    await expectRefusal(() => start(unknown, "telegram-personal", { phone: UNKNOWN_PHONE }), noTelegramAccount())
    assert.equal(callsOf(unknown, "begin").length, 1)
    assert.equal(unknown.service.openAttempts(), 0)
  } finally {
    await unknown.registration.dispose()
  }

  const malformed = await harness({ shared: SHARED })
  try {
    await expectRefusal(() => start(malformed, "telegram-personal", { phone: "hello" }), badPhone())
    await expectRefusal(() => start(malformed, "telegram-personal", {}), badPhone())
    assert.equal(callsOf(malformed, "begin").length, 0)
  } finally {
    await malformed.registration.dispose()
  }

  const planted = phoneRefused()
  const refused = await harness({
    shared: SHARED,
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
  const h = await harness({ shared: SHARED })
  try {
    const authorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const badCodes = ["", "   ", "0".repeat(65), "00000\n11111", "00000\n"]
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

test("label is @username when there is one, else the name, else undefined", async () => {
  const h = await harness({ shared: SHARED })
  try {
    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const personalCredential = await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const workAuthorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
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
  const malformed: readonly unknown[] = [
    null,
    "not-a-credential",
    { type: "key", key: "not-a-key", metadata: {} },
    { ...base, type: "key" },
    { ...base, methodID: "other-method" },
    { ...base, access: "not-json" },
    { ...base, access: JSON.stringify({ v: 2, session: "fake-session-1" }) },
    credentialOf({ session: "" }),
    credentialOf({ session: "s".repeat(16385) }),
    credentialOf({ session: "fake-session-1", registration: { id: 0, hash: FAKE_REGISTRATION_ONE.hash } }),
    credentialOf({ session: "fake-session-1", registration: { id: 1, hash: "0".repeat(31) } }),
    { ...base, metadata: undefined },
    { ...base, metadata: { registration: "shared", extra: "no" } },
    { ...base, metadata: { registration: "own" } },
  ]
  for (const value of malformed) {
    assert.equal(storedOf(value), undefined, JSON.stringify(value))
  }
})

test("two accounts end to end: status, accounts_list and each alias's own chats", async () => {
  const h = await harness({ shared: SHARED, accounts: OPTIONS.accounts })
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

    const workAuthorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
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
    assert.ok(personalChats.options.some((chat) => chat.label === "Kai Example"))
    assert.equal(personalChats.options.some((chat) => chat.label === "Priya Example"), false)
    assert.ok(workChats.options.some((chat) => chat.label === "Priya Example"))
    assert.equal(workChats.options.some((chat) => chat.label === "Kai Example"), false)
  } finally {
    await h.registration.dispose()
  }
})

test("disconnect with a shared registration signs out once, removes the store entry and leaves the other alias ready", async () => {
  const h = await harness({ shared: SHARED, accounts: OPTIONS.accounts })
  try {
    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    const personalCredential = await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const workAuthorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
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
    const authorization = await start(h, "telegram-work", {
      phone: FAKE_WORK_PHONE,
      password: FAKE_PASSWORD,
      api_id: String(FAKE_REGISTRATION_TWO.id),
      api_hash: FAKE_REGISTRATION_TWO.hash,
    })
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
  const h = await harness({ shared: SHARED })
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
    shared: SHARED,
    accounts: OPTIONS.accounts,
    signIn: { signOutFailures: { "fake-session-1": signInWait(30) } },
  })
  try {
    const authorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
    await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    await expectRefusal(() => h.integrations.disconnect("telegram-work"), signInWait(30))
    assert.equal(callsOf(h, "signOut").length, 1)
    assert.equal(h.integrations.stored("telegram-work"), undefined)
  } finally {
    await h.registration.dispose()
  }
})

test("revoke of an unreadable credential resolves and calls nothing", async () => {
  const h = await harness({ shared: SHARED })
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

test("a session Telegram ended makes its alias needs_sign_in and leaves the other alias unchanged", async () => {
  const h = await harness({ shared: SHARED, accounts: OPTIONS.accounts })
  try {
    const personalAuthorization = await start(h, "telegram-personal", { phone: FAKE_PERSONAL_PHONE })
    await h.integrations.complete("telegram-personal", personalAuthorization, FAKE_CODE)
    const workAuthorization = await start(h, "telegram-work", { phone: FAKE_WORK_PHONE, password: FAKE_PASSWORD })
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
  let credential: Credential.OAuth | undefined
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

    const authorization = await start(h, "telegram-work", {
      phone: FAKE_WORK_PHONE,
      password: FAKE_PASSWORD,
      api_id: String(FAKE_REGISTRATION_ONE.id),
      api_hash: FAKE_REGISTRATION_ONE.hash,
    })
    try {
      await h.integrations.complete("telegram-work", authorization, FAKE_WRONG_CODE)
    } catch (error) {
      errors.push(error)
    }
    credential = await h.integrations.complete("telegram-work", authorization, FAKE_CODE)
    const method = h.integrations.methodOf("telegram-work")
    label = method?.label?.(credential)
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
  assert.equal(errors.length, 2)
  assertRefusal(errors[0], wrongCode())
  assertRefusal(errors[1], signInWait(30))
  assert.ok(credential !== undefined)
  assert.equal(label, WORK_USER.name)

  const secrets = [
    FAKE_WORK_PHONE,
    FAKE_WORK_PHONE.slice(1),
    FAKE_PERSONAL_PHONE,
    FAKE_PERSONAL_PHONE.slice(1),
    FAKE_CODE,
    FAKE_WRONG_CODE,
    FAKE_PASSWORD,
    FAKE_WRONG_PASSWORD,
    FAKE_REGISTRATION_ONE.hash,
    FAKE_REGISTRATION_TWO.hash,
    session,
  ]
  const carries = (text: string, secret: string): boolean => {
    if (/^[0-9]+$/.test(secret)) return new RegExp(`(?:^|[^0-9])${secret}(?:[^0-9]|$)`).test(text)
    return text.includes(secret)
  }
  for (const error of errors) {
    const held = error as { readonly message?: unknown; readonly stack?: unknown }
    const text = `${String(held.message ?? "")}\n${String(held.stack ?? "")}`
    for (const secret of secrets) assert.equal(carries(text, secret), false, `an error carried ${secret}`)
  }
  for (const answer of [statusBefore, statusAfter, listBefore, listAfter]) {
    const text = JSON.stringify(answer)
    for (const secret of secrets) assert.equal(carries(text, secret), false, `an answer carried ${secret}`)
  }
  const metadataText = JSON.stringify(credential.metadata)
  for (const secret of secrets) {
    assert.equal(carries(metadataText, secret), false, `metadata carried ${secret}`)
  }
  for (const secret of secrets) {
    assert.equal(carries(label ?? "", secret), false, `the label carried ${secret}`)
  }
})
