import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { attemptExpired } from "../../src/provider/telegram.ts"
import { fakeTelegram } from "../support/fake.ts"
import { portSuite } from "../support/port-suite.ts"
import {
  FAKE_CODE,
  FAKE_PERSONAL_PHONE,
  FAKE_REGISTRATION_ONE,
  fakeSignIn,
  signedInOnly,
} from "../support/sign-in.ts"

portSuite("the fake", () => {
  const signIn = fakeSignIn()
  return {
    port: signedInOnly(fakeTelegram(), async () => undefined, signIn),
    signIn,
  }
})

test("the fake: cancel refuses a later finish and a finish that was already pending", async () => {
  const signIn = fakeSignIn()
  const expected = attemptExpired()
  const first = await signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
  await first.cancel()
  await first.cancel()
  let later: unknown
  try {
    await first.finish({ code: FAKE_CODE })
  } catch (error) {
    later = error
  }
  assert.ok(later instanceof SourceError, `expected the attempt-expired refusal, got ${String(later)}`)
  assert.equal(later.code, expected.code)
  assert.equal(later.what, expected.what)
  assert.equal(later.next, expected.next)

  const second = await signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
  const pending = second.finish({ code: FAKE_CODE })
  await second.cancel()
  let settled: unknown
  try {
    await pending
    assert.fail("a cancelled finish answered")
  } catch (error) {
    settled = error
  }
  assert.ok(settled instanceof SourceError, `expected the attempt-expired refusal, got ${String(settled)}`)
  assert.equal(settled.code, expected.code)
  assert.equal(settled.what, expected.what)
  assert.equal(settled.next, expected.next)
})

test("the fake: a gated finish rejects promptly with attempt expired when cancelled", async () => {
  const signIn = fakeSignIn({ finish: "gate" })
  const attempt = await signIn.begin({ phone: FAKE_PERSONAL_PHONE, registration: FAKE_REGISTRATION_ONE })
  const pending = attempt.finish({ code: FAKE_CODE })
  for (let turn = 0; turn < 20 && signIn.waiting() === 0; turn += 1) await Promise.resolve()
  assert.equal(signIn.waiting(), 1)
  assert.equal(signIn.live("fake-session-1"), true)
  await attempt.cancel()
  signIn.release()
  let caught: unknown
  try {
    await pending
    assert.fail("a cancelled finish answered")
  } catch (error) {
    caught = error
  }
  const expected = attemptExpired()
  assert.ok(caught instanceof SourceError)
  assert.equal(caught.code, expected.code)
  assert.equal(caught.what, expected.what)
  assert.equal(caught.next, expected.next)
  assert.equal(signIn.live("fake-session-1"), false)
  const signOuts = signIn.calls.filter((call) => call.method === "signOut" && call.session === "fake-session-1")
  assert.equal(signOuts.length, 1)
})
