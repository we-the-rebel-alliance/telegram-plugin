/**
 * The plugin's one entry: `Plugin.define({ id, setup })`, the host gate, the skills, the accounts and the shared
 * wiring call.
 *
 * `wireTelegram` builds the handlers, registers them through the contract, resolves accounts, generates the access
 * rules and binds the message watch to the bus. `registerSkills` adds the package's `skills/` files, which OpenCode
 * does not discover on its own. This file never calls `ctx.tool`, `ctx.rpc` or `ctx.permission` itself.
 */
import { Plugin } from "@opencode/plugin"
import { accountName, accountsOf, createAccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { assertHost } from "@we-the-rebel-alliance/plugin-contract/register"
import { registerTelegramAccounts } from "./accounts.ts"
import { grantWiring } from "./grants.ts"
import { manifest, packageName, version } from "./manifest.ts"
import { brokerAsk, createReloadGate, createSharedRegistration } from "./registration.ts"
import { sessionReader } from "./sessions.ts"
import { createTelegram } from "./provider/telegram.ts"
import { readSkills, registerSkills } from "./skills.ts"
import { wireTelegram } from "./wiring.ts"

export default Plugin.define({
  id: manifest.plugin.name,
  async setup(context) {
    assertHost(context, manifest)
    // Check every skill before anything registers, so a malformed file fails setup with one clear error.
    const skills = readSkills()

    const options = context.options ?? {}
    const plan = accountsOf(manifest, options)
    if (!plan.ok) throw new Error(`OPTIONS_INVALID: ${plan.problems.join("; ")}. Next step: fix the plugin's accounts option.`)

    // The plugin holds each account's credential: one integration per alias, named <plugin> or <plugin>-<alias>.
    const reloadGate = createReloadGate(() => context.integration.reload())
    const shared = createSharedRegistration({
      env: process.env,
      ask: brokerAsk(options, process.env),
      changed: () => reloadGate.changed(),
    })
    try {
      const sessions = sessionReader(context.integration.connection, manifest.plugin.name)
      const ended = async (alias: string): Promise<void> => {
        const integrationID = accountName(manifest.plugin.name, alias)
        try {
          const connection = await context.integration.connection.active(integrationID)
          if (connection === undefined) return
          await context.integration.connection.status({
            integrationID,
            connection,
            status: { status: "needs_auth", message: "Telegram ended this session. Sign in again." },
          })
        } catch {
          // Reporting an ended session to the host is best effort.
        }
      }
      const telegram = createTelegram({
        sessions,
        shared,
        ended,
      })
      const accountRegistration = await registerTelegramAccounts(context, manifest, options, {
        port: telegram.signIn,
        shared,
      })

      // A host that publishes its action key and keeps durable storage gets a grant verifier, so a commit can run with
      // the grant a person's confirmation signs. A host that publishes neither gets no verifier: the plugin starts, and
      // every non-read method stays behind a permission ask.
      const wiring = grantWiring(context, packageName)
      const wired = await wireTelegram(
        context,
        {
          manifest,
          version,
          hostVersion: context.app.version,
          accounts: plan.value.accounts,
          provider: telegram.port,
          problems: () => [...accountRegistration.problems, ...shared.problems()],
          accountTelemetry: createAccountTelemetry(manifest, { version }),
          workingFolder: context.location?.directory,
        },
        {
          ...(wiring === undefined ? {} : { grant: wiring }),
          telemetry: { version },
        },
      )
      const skillRegistration = await registerSkills(context, skills)
      reloadGate.ready()
      return async () => {
        reloadGate.close()
        try {
          await skillRegistration.dispose()
        } finally {
          try {
            await wired.dispose()
          } finally {
            try {
              await accountRegistration.dispose()
            } finally {
              try {
                await telegram.dispose()
              } finally {
                shared.dispose()
              }
            }
          }
        }
      }
    } catch (error) {
      reloadGate.close()
      shared.dispose()
      throw error
    }
  },
})
