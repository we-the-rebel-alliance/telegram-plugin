/**
 * `folders_snapshot` for the `telegram.folders` snapshot source: the account's dialog folders as a contract `list`.
 *
 * Folder titles are screened for secrets and cut to 200 characters, capped at the contract `list` limit of 50 items.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { checkSource } from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, cutText, inputObject, optionalText } from "./inputs.ts"
import { screenedText } from "./screen.ts"

export const FOLDERS_SOURCE = "folders"
const MAX_LIST_ITEMS = 50

export const FOLDERS_SNAPSHOT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    source: { type: "string", description: 'The source this snapshot is for: "folders".' },
  },
  additionalProperties: false,
}

export const FOLDERS_SNAPSHOT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", minLength: 1 },
    asOf: { type: "string", minLength: 1 },
    data: {
      type: "object",
      properties: {
        items: {
          type: "array",
          maxItems: MAX_LIST_ITEMS,
          items: {
            type: "object",
            properties: {
              id: { type: "string", minLength: 1, maxLength: 128 },
              text: { type: "string", maxLength: 200 },
            },
            required: ["id", "text"],
            additionalProperties: false,
          },
        },
        editable: { type: "boolean" },
      },
      required: ["items", "editable"],
      additionalProperties: false,
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "asOf", "data", "trust"],
  additionalProperties: false,
}

/** `folders_snapshot`: the account's Telegram dialog folders as a contract `list` snapshot. */
export function foldersSnapshotHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Read a list snapshot of the account's Telegram dialog folders. Optional: source (folders), account. Not Slack, Messaging or GWS.",
    input: FOLDERS_SNAPSHOT_INPUT,
    output: FOLDERS_SNAPSHOT_SCHEMA,
    async run(raw, call) {
      const input = inputObject(raw, "folders_snapshot")
      checkKeys(input, ["source"], "folders_snapshot")
      checkSource(optionalText(input, "source"), "folders_snapshot", FOLDERS_SOURCE)
      const now = (runtime.now ?? Date.now)()
      const asOf = new Date(now).toISOString()

      const folders = await runtime.provider.folders(call.account, call.signal)
      const items = folders.slice(0, MAX_LIST_ITEMS).map((folder) => {
        const title = folder.title.trim()
        return {
          id: String(folder.id),
          text: title === "" ? String(folder.id) : cutText(screenedText(title), 200),
        }
      })

      return {
        account: call.account,
        asOf,
        data: {
          items,
          editable: false,
        },
        trust: TRUST,
      }
    },
  }
}
