/**
 * The working folder rules file methods share.
 *
 * A file method reads and writes only inside the session's working folder. `workingFolderOf` resolves that folder to its
 * real path and refuses a missing, relative or non-folder value with UNAVAILABLE. `isInside` answers whether one path
 * sits strictly inside another, without relying on a string prefix.
 */
import { realpath, stat } from "node:fs/promises"
import path from "node:path"
import { failure } from "../errors.ts"
import type { HandlerRuntime } from "./index.ts"

function noWorkingFolder() {
  return failure(
    "UNAVAILABLE",
    "this session has no working folder the plugin can use",
    "Start the session in a folder, then try again.",
  )
}

/** The real path of the session's working folder, or UNAVAILABLE when it is absent, relative, missing or not a folder. */
export async function workingFolderOf(runtime: HandlerRuntime): Promise<string> {
  const folder = runtime.workingFolder
  if (folder === undefined || !path.isAbsolute(folder)) throw noWorkingFolder()
  let real: string
  try {
    real = await realpath(folder)
  } catch {
    throw noWorkingFolder()
  }
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(real)
  } catch {
    throw noWorkingFolder()
  }
  if (!info.isDirectory()) throw noWorkingFolder()
  return real
}

/** True only when `target` is strictly inside `root`, by `path.relative` rather than a string prefix. */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  if (relative === "" || path.isAbsolute(relative)) return false
  if (relative === ".." || relative.startsWith(`..${path.sep}`)) return false
  return true
}
