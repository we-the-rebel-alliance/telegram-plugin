/**
 * The one place the plugin reads a credential from OpenCode's credential store.
 *
 * Every call reads the host again and never caches a session. A missing connection, a resolution that answers nothing
 * or a value the codec does not read all answer undefined; neither host call can make this reader throw.
 */
import type { Plugin } from "@opencode/plugin"
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { storedOf, type StoredSession } from "./provider/sign-in.ts"

/** Read one alias's stored session from OpenCode's connection door, on every call. */
export function sessionReader(
  connection: Pick<Plugin.Context["integration"]["connection"], "active" | "resolve">,
  plugin: string,
): (alias: string) => Promise<StoredSession | undefined> {
  return async (alias: string): Promise<StoredSession | undefined> => {
    try {
      const info = await connection.active(accountName(plugin, alias))
      if (info === undefined) return undefined
      const value = await connection.resolve(info)
      return value === undefined ? undefined : storedOf(value)
    } catch {
      return undefined
    }
  }
}
