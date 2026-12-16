import assert from "node:assert/strict"
import { test } from "node:test"
import { manifest } from "../../src/manifest.ts"
import { registerTelegramAccounts, type AccountsContext, type SignInWiring } from "../../src/accounts.ts"
import { SIGN_IN_LABEL, SIGN_IN_METHOD_ID } from "../../src/provider/sign-in.ts"
import { fakeSignIn } from "../support/sign-in.ts"

const wiring = (): SignInWiring => ({ port: fakeSignIn() })

interface RegisteredIntegration {
  readonly id: string
  name: string
}

/** A context with the two transforms, capturing the integrations a plugin registers and never the MCP servers. */
function context() {
  const integrations = new Map<string, RegisteredIntegration>()
  const methods: Record<string, unknown>[] = []
  let mcpTouched = false
  const fake = {
    integration: {
      transform: async (
        callback: (editor: {
          update(id: string, update: (integration: RegisteredIntegration) => void): void
          readonly method: { update(registration: Record<string, unknown>): void }
        }) => void,
      ) => {
        callback({
          update(id, update) {
            const integration: RegisteredIntegration = { id, name: "" }
            update(integration)
            integrations.set(id, integration)
          },
          method: {
            update(registration) {
              methods.push(registration)
            },
          },
        })
        return { dispose: async () => undefined }
      },
    },
    mcp: {
      transform: async () => {
        mcpTouched = true
        return { dispose: async () => undefined }
      },
    },
  } as unknown as AccountsContext
  return { fake, integrations, methods, mcpTouched: () => mcpTouched }
}

test("the integration mechanism registers one integration per alias, named for the account", async () => {
  const { fake, integrations, methods, mcpTouched } = context()
  const registration = await registerTelegramAccounts(fake, manifest, { accounts: { work: {}, personal: {} } }, wiring())
  assert.equal(registration.mechanism, "integration")
  assert.deepEqual(
    registration.accounts.map((account) => account.name),
    ["telegram-work", "telegram-personal"],
  )
  assert.deepEqual([...integrations.keys()].sort(), ["telegram-personal", "telegram-work"])
  assert.equal(integrations.get("telegram-work")?.name, "Telegram (work)")
  assert.deepEqual(
    methods
      .map((entry) => ({
        integrationID: entry["integrationID"],
        id: (entry["method"] as Record<string, unknown>)["id"],
        type: (entry["method"] as Record<string, unknown>)["type"],
        label: (entry["method"] as Record<string, unknown>)["label"],
      }))
      .sort((left, right) => String(left.integrationID).localeCompare(String(right.integrationID))),
    [
      { integrationID: "telegram-personal", id: SIGN_IN_METHOD_ID, type: "oauth", label: SIGN_IN_LABEL },
      { integrationID: "telegram-work", id: SIGN_IN_METHOD_ID, type: "oauth", label: SIGN_IN_LABEL },
    ],
  )
  assert.equal(typeof registration.dispose, "function")
  assert.equal(mcpTouched(), false, "the integration mechanism must not touch the MCP transform")
  assert.deepEqual(registration.problems, [])
  await registration.dispose()
})

test("with no accounts option the plugin has one default integration", async () => {
  const { fake, integrations, methods, mcpTouched } = context()
  const registration = await registerTelegramAccounts(fake, manifest, {}, wiring())
  assert.deepEqual(
    registration.accounts.map((account) => account.name),
    ["telegram"],
  )
  assert.deepEqual([...integrations.keys()], ["telegram"])
  assert.equal(methods.length, 1)
  assert.equal(methods[0]?.["integrationID"], "telegram")
  assert.equal(mcpTouched(), false)
  await registration.dispose()
})

test("a bad alias is reported and registers no integration", async () => {
  const { fake, integrations, methods } = context()
  const registration = await registerTelegramAccounts(fake, manifest, { accounts: { Work: {} } }, wiring())
  assert.ok(registration.problems.length > 0)
  assert.equal(integrations.size, 0)
  assert.deepEqual(methods, [])
  await registration.dispose()
})
