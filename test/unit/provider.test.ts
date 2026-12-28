import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { openClient } from "../../src/provider/client.ts"
import { createTelegram } from "../../src/provider/telegram.ts"
import { FAKE_REGISTRATION_ONE } from "../support/sign-in.ts"

const provider = createTelegram({
  sessions: async () => undefined,
  open: () => {
    throw new Error("the provider test opened a client")
  },
})
const telegram = provider.port

/** Run one read and return the refusal it throws. */
async function refusalFor(alias: string, signal?: AbortSignal): Promise<SourceError> {
  try {
    await telegram.user(alias, signal)
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail(`the Telegram port answered for ${alias}`)
}

test("the real port refuses every alias with NEEDS_SIGN_IN in the contract form", async () => {
  for (const alias of ["default", "work", "personal"]) {
    const error = await refusalFor(alias)
    assert.equal(error.code, "NEEDS_SIGN_IN", alias)
    assert.match(error.message, /^NEEDS_SIGN_IN: .+\. Next step: .+\.$/, alias)
  }
})

test("the next step names the alias's own integration and gives one true instruction", async () => {
  const cases = [
    ["default", "telegram"],
    ["work", "telegram-work"],
    ["personal", "telegram-personal"],
  ] as const
  for (const [alias, integration] of cases) {
    const error = await refusalFor(alias)
    const next = `Sign in to ${integration} from OpenCode's sign-in screen.`
    assert.equal(error.next, next, alias)
    assert.ok(error.message.includes(integration), `${alias}: ${error.message}`)
    assert.ok(error.message.includes(`Next step: ${next}`), `${alias}: ${error.message}`)
  }
  const work = await refusalFor("work")
  assert.doesNotMatch(work.next, /telegram-personal/)
})

test("createTelegram disposes once and refuses later port and sign-in calls", async () => {
  const made = createTelegram({
    sessions: async () => undefined,
    open: () => {
      throw new Error("the provider test opened a client")
    },
  })
  await made.dispose()
  await made.dispose()
  const portError = await refusalForWith(made, "work")
  assert.equal(portError.code, "UNAVAILABLE")
  assert.equal(portError.what, "the plugin is shutting down")
  let signInError: unknown
  try {
    await made.signIn.begin({ phone: "+9996610001", registration: { id: 1, hash: "0".repeat(32) } })
  } catch (error) {
    signInError = error
  }
  assert.ok(signInError instanceof SourceError)
  assert.equal(signInError.code, "UNAVAILABLE")
  assert.equal(signInError.what, "the plugin is shutting down")
})

async function refusalForWith(made: ReturnType<typeof createTelegram>, alias: string): Promise<SourceError> {
  try {
    await made.port.user(alias)
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail(`the Telegram port answered for ${alias}`)
}

test("a sign-in client receives raw server updates with no updates manager and no loop", async () => {
  const client = await openClient(FAKE_REGISTRATION_ONE)
  try {
    const base = client._client
    assert.equal("updates" in base ? (base as { readonly updates?: unknown }).updates : undefined, undefined)
    assert.notEqual((base as unknown as { readonly params: { readonly disableUpdates?: boolean } }).params.disableUpdates, true)
    const seen: unknown[] = []
    const listener = (update: unknown): void => {
      seen.push(update)
    }
    client.onServerUpdate.add(listener)
    const update = {
      _: "updateShort",
      update: { _: "updateServiceNotification", popup: true, type: "X", message: "hello" },
      date: 0,
    }
    base.onServerUpdate.emit(update as never)
    assert.deepEqual(seen, [update])
    client.onServerUpdate.remove(listener)
    base.onServerUpdate.emit(update as never)
    assert.deepEqual(seen, [update])
  } finally {
    await client.destroy()
  }
})
