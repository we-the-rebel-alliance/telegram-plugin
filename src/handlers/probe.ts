/**
 * `probe`: whose an account is. It reads the account, never any content.
 *
 * The plugin has no source yet, so any `source` given is refused with SOURCE_UNKNOWN. Malformed input is refused with
 * INPUT_INVALID through the contract's `parseProbeInput`. The answer is the contract's probe shape without `source`.
 */
import { PROBE_SCHEMA, parseProbeInput, TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText } from "../cut.ts"
import type { HandlerRuntime } from "./index.ts"
import { ownerOf, refuseInput, refuseSource } from "./shared.ts"

const INPUT: JsonSchema = {
  type: "object",
  properties: { source: { type: "string", description: "The source to probe; this plugin has no source yet." } },
  additionalProperties: false,
}

/** `probe`: the owner of the account the register resolved. */
export function probeHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Read the Telegram user and owner an account is signed in as. Pass account when the plugin serves several aliases. It reads no content.",
    input: INPUT,
    output: PROBE_SCHEMA,
    async run(input, call) {
      if (typeof input !== "object" || input === null || Array.isArray(input)) refuseInput(["the input must be an object"])
      const parsed = parseProbeInput(input)
      if (!parsed.ok) refuseInput(parsed.problems)
      const extra = Object.keys(input).filter((key) => key !== "source")
      if (extra.length > 0) refuseInput(extra.map((key) => `"${cutText(key, 60)}" is not an input of probe`))
      if (parsed.value.source !== undefined) refuseSource(runtime.manifest.plugin.name, parsed.value.source)
      const user = await runtime.provider.user(call.account, call.signal)
      return { account: call.account, owner: ownerOf(user), trust: TRUST }
    },
  }
}
