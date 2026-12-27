/**
 * `accounts_list`: every signed-in Telegram account alias, in the options' order.
 *
 * An alias without a session, or whose read fails for another reason, is left out: its state is `status`'s to report.
 * The answer carries no content, and each entry is `{ account, userId, user?, username? }`. It is marked untrusted.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerRuntime } from "./index.ts"
import { checkEmptyInput, EMPTY } from "./shared.ts"

/** The strict answer schema: one entry per signed-in alias and the untrusted mark. */
export const ACCOUNTS_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    accounts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          account: { type: "string", minLength: 1 },
          userId: { type: "string", minLength: 1 },
          user: { type: "string", minLength: 1 },
          username: { type: "string", minLength: 1 },
        },
        required: ["account", "userId"],
        additionalProperties: false,
      },
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["accounts", "trust"],
  additionalProperties: false,
}

/** `accounts_list`: every signed-in account alias with its Telegram user id, name and username. */
export function accountsHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List signed-in Telegram account aliases with user id, name and username; aliases without a session are left out. Takes no input. Use for Telegram, not Slack, Messaging or GWS.",
    input: EMPTY,
    output: ACCOUNTS_SCHEMA,
    async run(input, call) {
      checkEmptyInput(input)
      const accounts: Array<Record<string, unknown>> = []
      for (const profile of runtime.accounts) {
        try {
          const user = await runtime.provider.user(profile.alias, call.signal)
          const name = user.name.trim()
          const username = user.username?.trim() ?? ""
          accounts.push({
            account: profile.alias,
            userId: user.id,
            ...(name === "" ? {} : { user: name }),
            ...(username === "" ? {} : { username }),
          })
        } catch {
          // An alias without a usable sign-in is status's to report, not this list's to refuse.
        }
      }
      return { accounts, trust: TRUST }
    },
  }
}
