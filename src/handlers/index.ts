/**
 * The handler table: one entry per method the manifest declares, by the method's name.
 *
 * A handler says what one method looks like and does the work; `register` adds the account selector, the doors, the
 * permission assertions and the answer checks. The Telegram port is the only layer that talks to Telegram.
 */
import type { AccountProfile, AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { HandlerTable } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramPort } from "../provider/port.ts"
import { accountsHandler } from "./accounts.ts"
import { probeHandler } from "./probe.ts"
import { statusHandler } from "./status.ts"

/** The plugin state the handlers read, built once in `setup`. Nothing here changes after `register` returns. */
export interface HandlerRuntime {
  /** The validated manifest: status and the answer shapes come from it. */
  readonly manifest: Manifest
  /** The package version, which `status` reports. */
  readonly version: string
  /** The OpenCode release the plugin runs on. */
  readonly hostVersion: string
  /** The accounts the options declare, in their order. */
  readonly accounts: readonly AccountProfile[]
  readonly provider: TelegramPort
  /** What registering the accounts could not do, for `status.nextStep`. */
  readonly problems: readonly string[]
  /** The account events, built once in `setup` so a state that repeats writes nothing. */
  readonly accountTelemetry: AccountTelemetry
}

/** Every method's handler. */
export function handlersFor(runtime: HandlerRuntime): HandlerTable {
  return {
    status: statusHandler(runtime),
    accounts_list: accountsHandler(runtime),
    probe: probeHandler(runtime),
  }
}
