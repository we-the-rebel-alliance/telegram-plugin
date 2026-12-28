/**
 * The plugin's one entry: `Plugin.define({ id, setup })`, the host gate, the skills, the accounts and the shared
 * wiring call.
 *
 * `wireTelegram` builds the handlers, registers them through the contract, resolves accounts, generates the access
 * rules and binds the message watch to the bus. `registerSkills` adds the package's `skills/` files, which OpenCode
 * does not discover on its own. This file never calls `ctx.tool`, `ctx.rpc` or `ctx.permission` itself.
 */
import { Plugin } from "@opencode/plugin"
import {
  accountName,
  accountsOf,
  createAccountTelemetry,
  type AccountProfile,
  type AccountStorage,
} from "@we-the-rebel-alliance/plugin-contract/accounts"
import { assertHost, register } from "@we-the-rebel-alliance/plugin-contract/register"
import { createTelegramAccountsManager, registerTelegramAccounts, type TelegramAccountsManager } from "./accounts.ts"
import { failure } from "./errors.ts"
import { grantWiring } from "./grants.ts"
import { eventsOptionsOf } from "./handlers/shared.ts"
import { manifest, packageName, version } from "./manifest.ts"
import { brokerAsk, createReloadGate, createSharedRegistration } from "./registration.ts"
import { sessionReader } from "./sessions.ts"
import { createTelegram } from "./provider/telegram.ts"
import { readSkills, registerSkills } from "./skills.ts"
import { wireTelegram } from "./wiring.ts"

export default Plugin.define({
  id: manifest.plugin.name,
  async setup(context, hostRegister?: typeof register) {
    assertHost(context, manifest)
    // Check every skill before anything registers, so a malformed file fails setup with one clear error.
    const skills = readSkills()

    const options = context.options ?? {}
    const plan = accountsOf(manifest, options)
    if (!plan.ok) throw new Error(`OPTIONS_INVALID: ${plan.problems.join("; ")}. Next step: fix the plugin's accounts option.`)
    const eventsOptions = eventsOptionsOf(options)
    const storage = (context as { readonly storage?: AccountStorage }).storage

    // The plugin holds each account's credential: one integration per alias, named <plugin> or <plugin>-<alias>.
    const reloadGate = createReloadGate(() => context.integration.reload())
    const shared = createSharedRegistration({
      env: process.env,
      ask: brokerAsk(options, process.env),
      changed: () => reloadGate.changed(),
    })
    let telegram: ReturnType<typeof createTelegram> | undefined
    let accountManager: TelegramAccountsManager | undefined
    let accountRegistration: Awaited<ReturnType<typeof registerTelegramAccounts>> | undefined
    let dynamicProblems: string[] = []
    let wired: Awaited<ReturnType<typeof wireTelegram>> | undefined
    let skillRegistration: Awaited<ReturnType<typeof registerSkills>> | undefined
    const safeDispose = async (disposeFn: (() => Promise<void> | void) | undefined): Promise<void> => {
      if (disposeFn === undefined) return
      try {
        await disposeFn()
      } catch {
        // Best-effort cleanup on setup failure.
      }
    }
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
      telegram = createTelegram({
        sessions,
        shared,
        ended,
      })
      const signInWiring = {
        port: telegram.signIn,
        shared,
      }
      let managerTransformed = false
      if (storage !== undefined) {
        const trackedIntegration = {
          ...context.integration,
          transform: ((fn: Parameters<typeof context.integration.transform>[0]) => {
            managerTransformed = true
            return context.integration.transform(fn)
          }) as typeof context.integration.transform,
        }
        accountManager = createTelegramAccountsManager(
          { ...context, integration: trackedIntegration, storage },
          manifest,
          options,
          signInWiring,
        )
      } else {
        accountRegistration = await registerTelegramAccounts(context, manifest, options, signInWiring)
      }
      const liveProfiles = (): readonly AccountProfile[] =>
        accountManager !== undefined ? accountManager.profiles() : plan.value.accounts
      const throwDynamicAccountError = (result: { readonly code: string; readonly what: string; readonly next: string }): never => {
        const mapped =
          result.code === "ACCOUNT_STATIC"
            ? "PERMISSION_DENIED"
            : result.code === "ACCOUNT_UNKNOWN"
              ? "ACCOUNT_UNKNOWN"
              : "INPUT_INVALID"
        throw failure(mapped, result.what, result.next)
      }

      // A host that publishes its action key and keeps durable storage gets a grant verifier, so a commit can run with
      // the grant a person's confirmation signs. A host that publishes neither gets no verifier: the plugin starts, and
      // every non-read method stays behind a permission ask.
      const wiring = grantWiring(context, packageName)
      wired = await wireTelegram(
        context,
        {
          manifest,
          version,
          hostVersion: context.app.version,
          get accounts() {
            return liveProfiles()
          },
          provider: telegram.port,
          problems: () => [...dynamicProblems, ...(accountRegistration?.problems ?? []), ...shared.problems()],
          accountTelemetry: createAccountTelemetry(manifest, { version }),
          workingFolder: context.location?.directory,
          eventsChats: eventsOptions.eventsChats,
          eventsFolders: eventsOptions.eventsFolders,
          eventsExcludeChats: eventsOptions.eventsExcludeChats,
          bareEventsAccount: plan.value.accounts.length === 1 ? plan.value.accounts[0]?.alias : undefined,
          accountsAdd: async (input) => {
            if (accountManager === undefined) {
              throw failure(
                "INPUT_INVALID",
                "dynamic Telegram accounts are unavailable because the host provides no persistent storage",
                "Configure accounts under options.accounts and reload OpenCode.",
              )
            }
            if (input?.alias === "default") {
              throw failure(
                "INPUT_INVALID",
                'account alias "default" is reserved',
                "Omit alias to generate one, or choose a non-default alias.",
              )
            }
            const result = await accountManager.add(input)
            if (!result.ok) return throwDynamicAccountError(result)
            return result.value
          },
          accountsRemove: async (input) => {
            if (accountManager === undefined) {
              throw failure(
                "INPUT_INVALID",
                "dynamic Telegram accounts are unavailable because the host provides no persistent storage",
                "Remove static accounts from options.accounts and reload OpenCode.",
              )
            }
            const result = await accountManager.remove(input)
            if (!result.ok) return throwDynamicAccountError(result)
            accountManager.cancelAlias(result.value.alias)
            return result.value
          },
        },
        {
          ...(wiring === undefined ? {} : { grant: wiring }),
          telemetry: { version },
          getAccounts: liveProfiles,
        },
        {},
        hostRegister,
      )
      // Sync dynamic integrations only after `wireTelegram(...)` has installed access rules and handlers.
      if (accountManager !== undefined) {
        const synced = await accountManager.sync()
        dynamicProblems = [...synced.problems]
        if (!managerTransformed && plan.value.accounts.length > 0 && synced.problems.length > 0) {
          // Keep statically configured integrations registered even when dynamic storage is unreadable or collides.
          accountRegistration = await registerTelegramAccounts(context, manifest, options, signInWiring)
        }
      }
      skillRegistration = await registerSkills(context, skills)
      reloadGate.ready()
      const registeredSkills = skillRegistration
      const registeredWired = wired
      const registeredManager = accountManager
      const registeredStatic = accountRegistration
      const createdTelegram = telegram
      return async () => {
        reloadGate.close()
        try {
          await registeredSkills.dispose()
        } finally {
          try {
            await registeredWired.dispose()
          } finally {
            try {
              await registeredManager?.dispose()
            } finally {
              try {
                await registeredStatic?.dispose()
              } finally {
                try {
                  await createdTelegram.dispose()
                } finally {
                  shared.dispose()
                }
              }
            }
          }
        }
      }
    } catch (error) {
      reloadGate.close()
      await safeDispose(() => skillRegistration?.dispose())
      await safeDispose(() => wired?.dispose())
      await safeDispose(() => accountManager?.dispose())
      await safeDispose(() => accountRegistration?.dispose())
      await safeDispose(() => telegram?.dispose())
      shared.dispose()
      throw error
    }
  },
})
