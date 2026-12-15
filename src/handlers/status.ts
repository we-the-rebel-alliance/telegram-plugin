/**
 * `status`: the plugin's state and every account alias, in the options' order. It carries no content and no credential.
 *
 * Each alias is read from the Telegram port on its own, so one failing alias never hides another alias's state. A
 * session ready answer carries the owner, an alias without a session is `needs_sign_in`, and any other failure is an
 * `error` with a reason cut and redacted by the contract's `redactReason`. The contract's `statusAnswer` assembles the
 * whole answer, and the account telemetry recorder is built once in setup.
 */
import { accountName, accountStatuses, redactReason, STATUS_SCHEMA, statusAnswer, type AccountSignal } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerRuntime } from "./index.ts"
import { checkEmptyInput, EMPTY, ownerOf } from "./shared.ts"

/** `status`: name, version, host, state, one entry per alias, unguarded agents and a next step. */
export function statusHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Read the Telegram plugin's version, OpenCode host, account status and any next step.",
    input: EMPTY,
    output: STATUS_SCHEMA,
    async run(input, call) {
      checkEmptyInput(input)
      const signals: Record<string, AccountSignal> = {}
      for (const account of runtime.accounts) {
        const integrationID = accountName(runtime.manifest.plugin.name, account.alias)
        try {
          const user = await runtime.provider.user(account.alias, call.signal)
          signals[account.alias] = { state: "ready", integrationID, owner: ownerOf(user) }
        } catch (error) {
          if (error instanceof SourceError && error.code === "NEEDS_SIGN_IN") {
            signals[account.alias] = { state: "needs_sign_in", integrationID }
          } else {
            signals[account.alias] = {
              state: "error",
              integrationID,
              reason: redactReason(error instanceof Error ? error.message : String(error)),
            }
          }
        }
      }
      const statuses = accountStatuses(runtime.accounts, signals)
      runtime.accountTelemetry.record(statuses, {
        traceparent: call.traceparent,
        ...(call.tracestate === undefined ? {} : { tracestate: call.tracestate }),
      })
      return statusAnswer({
        manifest: runtime.manifest,
        version: runtime.version,
        hostVersion: runtime.hostVersion,
        accounts: statuses,
        problems: runtime.problems,
        unguardedAgents: await call.unguardedAgents(),
      })
    },
  }
}
