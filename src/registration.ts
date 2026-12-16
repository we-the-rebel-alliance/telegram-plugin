/**
 * The deployment's shared Telegram registration, read from the environment once in `setup`.
 *
 * Only `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` are read. A problem sentence names the variable and never its value.
 */
import type { TelegramRegistration } from "./provider/sign-in.ts"

const INCOMPLETE =
  "the shared Telegram registration in the environment is incomplete: set both TELEGRAM_API_ID and TELEGRAM_API_HASH, or neither"
const INVALID =
  "the shared Telegram registration in the environment is not valid: TELEGRAM_API_ID must be a number and TELEGRAM_API_HASH 32 hexadecimal characters"

/** Read the shared Telegram registration from the environment, or answer the one problem with it. */
export function sharedRegistration(
  env: Readonly<Record<string, string | undefined>>,
): { readonly registration?: TelegramRegistration; readonly problem?: string } {
  const idText = (env["TELEGRAM_API_ID"] ?? "").trim()
  const hashText = (env["TELEGRAM_API_HASH"] ?? "").trim()
  if (idText === "" && hashText === "") return {}
  if (idText === "" || hashText === "") return { problem: INCOMPLETE }
  if (!/^[0-9]{1,12}$/.test(idText) || Number(idText) <= 0 || !/^[0-9a-fA-F]{32}$/.test(hashText)) {
    return { problem: INVALID }
  }
  return { registration: { id: Number(idText), hash: hashText.toLowerCase() } }
}
