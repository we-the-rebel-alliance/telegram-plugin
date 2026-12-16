/**
 * The form and the code attempt through the contract's fake OpenCode and `createSignIn`.
 *
 * This proves that the form and the attempt pass through the contract's client unchanged. The plugin's own `authorize`
 * and `callback` are proved in `sign-in.test.ts`.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { createSignIn, fakeOpenCode, type SignInAttempt, type SignInResult, type SignInStart } from "@we-the-rebel-alliance/plugin-contract/sign-in"
import { registerTelegramAccounts } from "../../src/accounts.ts"
import { manifest } from "../../src/manifest.ts"
import {
  SIGN_IN_HELP_URL,
  SIGN_IN_LABEL,
  SIGN_IN_METHOD_ID,
} from "../../src/provider/sign-in.ts"
import { FAKE_CODE, FAKE_PERSONAL_PHONE, FAKE_REGISTRATION_ONE, FAKE_WRONG_CODE, fakeIntegrations, fakeSignIn, withTwoStep } from "../support/sign-in.ts"

function must<T>(result: SignInResult<T>): T {
  if (!result.ok) throw new Error(result.message)
  return result.value
}

function pendingAttempt(result: SignInResult<SignInStart>): SignInAttempt {
  const start = must(result)
  if (start.status !== "pending") throw new Error("expected a pending attempt")
  return start.attempt
}

test("the form and the code attempt pass through the contract's client, including refusals and cancellation", async () => {
  const integrations = fakeIntegrations()
  const registration = await registerTelegramAccounts(
    integrations.context,
    manifest,
    { accounts: { work: {} } },
    { port: fakeSignIn() },
  )
  try {
    const registered = integrations.methodOf("telegram-work")
    assert.ok(registered !== undefined)
    const fake = fakeOpenCode({
      integrations: [
        {
          id: "telegram-work",
          name: "Telegram (work)",
          methods: [
            {
              type: "oauth",
              id: registered.method.id,
              label: registered.method.label,
              form: registered.method.form as never,
              mode: "code",
              code: FAKE_CODE,
              url: SIGN_IN_HELP_URL,
            },
          ],
        },
      ],
    })
    const client = createSignIn({
      url: fake.url,
      fetch: fake.fetch,
      now: () => 1000,
      sleep: async () => undefined,
    })

    const ways = must(await client.methods("telegram-work"))
    assert.deepEqual(ways, [
      {
        id: SIGN_IN_METHOD_ID,
        type: "oauth",
        label: SIGN_IN_LABEL,
        form: registered.method.form,
      },
    ])
    const method = ways[0]
    assert.ok(method !== undefined)

    const answer = withTwoStep(
      {
        phone: FAKE_PERSONAL_PHONE,
        api_id: String(FAKE_REGISTRATION_ONE.id),
        api_hash: FAKE_REGISTRATION_ONE.hash,
      },
      "",
    )
    const attempt = pendingAttempt(await client.start({ integration: "telegram-work", method, answer }))
    const startCall = fake.calls.find(
      (call) => call.method === "POST" && call.path === "/api/integration/telegram-work/connect/oauth",
    )
    assert.ok(startCall !== undefined)
    assert.deepEqual(startCall.body, { methodID: SIGN_IN_METHOD_ID, answer })

    const wrong = await client.submit(attempt, FAKE_WRONG_CODE)
    assert.equal(wrong.ok, false)
    if (!wrong.ok) assert.equal(wrong.reason, "refused")
    assert.deepEqual(await client.submit(attempt, FAKE_CODE), { ok: true, value: "complete" })

    const expiredAttempt = pendingAttempt(await client.start({ integration: "telegram-work", method, answer }))
    assert.equal(
      fake.settle({ integration: "telegram-work", attemptID: expiredAttempt.attemptID, status: "expired" }),
      true,
    )
    const expired = await client.wait(expiredAttempt)
    assert.equal(expired.ok, false)
    if (!expired.ok) assert.equal(expired.reason, "expired")

    const cancelledAttempt = pendingAttempt(await client.start({ integration: "telegram-work", method, answer }))
    const aborted = new AbortController()
    aborted.abort()
    const cancelled = await client.wait(cancelledAttempt, { signal: aborted.signal })
    assert.equal(cancelled.ok, false)
    if (!cancelled.ok) assert.equal(cancelled.reason, "cancelled")
    assert.deepEqual(
      fake.attempts().map((entry) => entry.attemptID),
      [attempt.attemptID, expiredAttempt.attemptID],
    )
    assert.deepEqual(
      fake.attempts().map((entry) => entry.status),
      ["complete", "expired"],
    )
  } finally {
    await registration.dispose()
  }
})
