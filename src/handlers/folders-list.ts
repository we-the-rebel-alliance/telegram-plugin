/**
 * `folders_list`: the account's folders as `{ options: [{ id, label }] }`.
 *
 * The folder id is a decimal string and the label is its title, cut to 200 characters. `source`, when given, must be
 * `chats`. Every answer is marked untrusted.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramFolder } from "../provider/port.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkChatsSource, checkKeys, cutText, inputObject, optionalText } from "./inputs.ts"

const INPUT: JsonSchema = {
  type: "object",
  properties: { source: { type: "string", description: 'The source this list is for: "chats".' } },
  additionalProperties: false,
}

export { INPUT as FOLDERS_LIST_INPUT }

/** The strict answer schema for `folders_list`. */
export const FOLDERS_LIST_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    options: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          label: { type: "string", maxLength: 200 },
        },
        required: ["id", "label"],
        additionalProperties: false,
      },
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["options", "trust"],
  additionalProperties: false,
}

function labelOf(folder: TelegramFolder): string {
  const title = folder.title.trim()
  return title === "" ? String(folder.id) : cutText(title, 200)
}

/** `folders_list`: the account's folders, with their ids and labels. */
export function foldersListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List the account's Telegram folders with each folder id and title. Optional: account, source (chats). Use for Telegram, not Slack, Messaging or GWS.",
    input: INPUT,
    output: FOLDERS_LIST_SCHEMA,
    async run(input, call) {
      const data = inputObject(input, "folders_list")
      checkKeys(data, ["source"], "folders_list")
      const source = optionalText(data, "source")
      checkChatsSource(source, "folders_list")
      const folders = await runtime.provider.folders(call.account, call.signal)
      return {
        options: folders.map((folder) => ({ id: String(folder.id), label: labelOf(folder) })),
        trust: TRUST,
      }
    },
  }
}
