import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { createSignIn, createTelegram } from "../../src/provider/telegram.ts"
import { portRefusalSuite } from "../support/port-suite.ts"

const telegram = createTelegram()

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

portRefusalSuite("the shipped port", () => ({ port: createTelegram(), signIn: createSignIn() }))
