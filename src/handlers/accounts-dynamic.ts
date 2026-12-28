/**
 * `accounts_add` and `accounts_remove`: manage dynamic Telegram account aliases without restarting OpenCode.
 */
import {
  ACCOUNTS_ADD_SCHEMA,
  ACCOUNTS_REMOVE_SCHEMA,
  type DynamicAccountAddInput,
  type DynamicAccountAddOutput,
  type DynamicAccountRemoveInput,
  type DynamicAccountRemoveOutput,
} from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { RefusalError } from "../errors.ts"

/** Strict output schema for `accounts_add`. */
export const ACCOUNTS_ADD_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    alias: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    addedAt: { type: "string", minLength: 1 },
    label: { type: "string", minLength: 1 },
    ownerId: { type: "string", minLength: 1 },
    problems: { type: "array", items: { type: "string" } },
  },
  required: ["alias", "name", "addedAt", "problems"],
  additionalProperties: false,
}

/** Strict output schema for `accounts_remove`. */
export const ACCOUNTS_REMOVE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    alias: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    removed: { const: true },
    problems: { type: "array", items: { type: "string" } },
  },
  required: ["alias", "name", "removed", "problems"],
  additionalProperties: false,
}

/** `accounts_add`: add a dynamic Telegram account alias live with no restart. */
export function accountsAddHandler(add?: (input?: DynamicAccountAddInput) => Promise<DynamicAccountAddOutput>): MethodHandler {
  return {
    description:
      "Add a Telegram account alias dynamically without restarting OpenCode. Inputs: optional alias (never default), profile, label and ownerId. Always asks for confirmation. Use for Telegram, not Slack, Messaging or GWS.",
    input: ACCOUNTS_ADD_SCHEMA,
    output: ACCOUNTS_ADD_OUTPUT,
    async run(input) {
      if (add === undefined) {
        throw new RefusalError(
          "INPUT_INVALID",
          "dynamic Telegram accounts are not enabled in this runtime",
          "Configure accounts under options.accounts and reload OpenCode.",
        )
      }
      return add(input as DynamicAccountAddInput)
    },
  }
}

/** `accounts_remove`: remove one dynamic Telegram account alias without touching sibling accounts. */
export function accountsRemoveHandler(remove?: (input: DynamicAccountRemoveInput) => Promise<DynamicAccountRemoveOutput>): MethodHandler {
  return {
    description:
      "Remove one dynamically added Telegram account alias without affecting sibling accounts. Inputs: alias. Always asks for confirmation. Use for Telegram, not Slack, Messaging or GWS.",
    input: ACCOUNTS_REMOVE_SCHEMA,
    output: ACCOUNTS_REMOVE_OUTPUT,
    async run(input) {
      if (remove === undefined) {
        throw new RefusalError(
          "INPUT_INVALID",
          "dynamic Telegram accounts are not enabled in this runtime",
          "Remove static accounts from options.accounts and reload OpenCode.",
        )
      }
      return remove(input as unknown as DynamicAccountRemoveInput)
    },
  }
}
