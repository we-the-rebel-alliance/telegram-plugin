/**
 * The plugin's own per-account read-only rule: Telegram has no scopes, so an account with `access: read` refuses every
 * write, and `status` lists what a Read and write sign-in would add as shortfalls.
 */
import { accountName, type AccountProfile, type Shortfall } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { ActionItem, Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { RefusalError } from "../errors.ts"
import type { HandlerRuntime } from "./index.ts"

/** The access level of one alias: its profile's `access`, with `write` when it is absent. */
export function accessOf(accounts: readonly AccountProfile[], alias: string): "read" | "write" {
  const profile = accounts.find((entry) => entry.alias === alias)?.profile
  return profile?.["access"] === "read" ? "read" : "write"
}

/** The words of an action's title with its first letter in lower case, for a shortfall or a refusal. */
function actionWords(action: ActionItem): string {
  const title = action.title ?? action.id
  return title === "" ? title : `${title.charAt(0).toLowerCase()}${title.slice(1)}`
}

/** One shortfall per declared action, in manifest order: what a Read-only account cannot do and how to allow it. */
export function writeShortfalls(manifest: Manifest): readonly Shortfall[] {
  return manifest.actions.map((action) => ({
    what: `Telegram: ${actionWords(action)}`,
    fix: "sign_in" as const,
    signIn: { access: "write" },
  }))
}

/** Refuse a write on a Read-only alias with SCOPE_MISSING, its account and the action's shortfall. */
export function refuseReadOnly(runtime: Pick<HandlerRuntime, "manifest" | "accounts">, alias: string, action: string | ActionItem): void {
  if (accessOf(runtime.accounts, alias) !== "read") return
  const entry = typeof action === "string" ? runtime.manifest.actions.find((item) => item.id === action) : action
  const title = entry === undefined ? (typeof action === "string" ? action : action.id) : actionWords(entry)
  const shortfall =
    entry === undefined
      ? undefined
      : { what: `Telegram: ${actionWords(entry)}`, fix: "sign_in" as const, signIn: { access: "write" } }
  const integration = accountName(runtime.manifest.plugin.name, alias)
  throw new RefusalError(
    "SCOPE_MISSING",
    `the account "${alias}" is Read-only, so it cannot ${title}`,
    `Sign in to ${integration} again with Read and write, then plan it again.`,
    { account: alias, ...(shortfall === undefined ? {} : { shortfall }) },
  )
}
