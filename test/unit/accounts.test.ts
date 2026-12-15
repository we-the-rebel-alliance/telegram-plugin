import assert from "node:assert/strict"
import { test } from "node:test"
import { manifest } from "../../src/manifest.ts"
import { registerTelegramAccounts, type AccountsContext } from "../../src/accounts.ts"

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
  const registration = await registerTelegramAccounts(fake, manifest, { accounts: { work: {}, personal: {} } })
  assert.equal(registration.mechanism, "integration")
  assert.deepEqual(
    registration.accounts.map((account) => account.name),
    ["telegram-work", "telegram-personal"],
  )
  assert.deepEqual([...integrations.keys()].sort(), ["telegram-personal", "telegram-work"])
  assert.equal(integrations.get("telegram-work")?.name, "Telegram (work)")
  assert.deepEqual(methods, [])
  assert.equal(mcpTouched(), false, "the integration mechanism must not touch the MCP transform")
  assert.deepEqual(registration.problems, [])
})

test("with no accounts option the plugin has one default integration", async () => {
  const { fake, integrations, mcpTouched } = context()
  const registration = await registerTelegramAccounts(fake, manifest, {})
  assert.deepEqual(
    registration.accounts.map((account) => account.name),
    ["telegram"],
  )
  assert.deepEqual([...integrations.keys()], ["telegram"])
  assert.equal(mcpTouched(), false)
})

test("a bad alias is reported and registers no integration", async () => {
  const { fake, integrations } = context()
  const registration = await registerTelegramAccounts(fake, manifest, { accounts: { Work: {} } })
  assert.ok(registration.problems.length > 0)
  assert.equal(integrations.size, 0)
})
