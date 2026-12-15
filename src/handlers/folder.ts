/**
 * The working folder rules file methods share.
 *
 * A file method reads and writes only inside the session's working folder. `workingFolderOf` resolves that folder to its
 * real path and refuses a missing, relative or non-folder value with UNAVAILABLE. `isInside` answers whether one path
 * sits strictly inside another, without relying on a string prefix. `fileInFolder` resolves one path to a real plain
 * file inside the folder for a send plan, and `plannedFile` checks one planned file again at commit and answers its
 * bytes.
 */
import { createHash } from "node:crypto"
import { readFile, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { failure } from "../errors.ts"
import type { HandlerRuntime } from "./index.ts"

/** One file a send plan stored: its relative real path, name, size and SHA-256. */
export interface PlannedFile {
  readonly path: string
  readonly name: string
  readonly size: number
  readonly sha256: string
}

/** One file found inside the working folder for a send plan, with the bytes read once and hashed. */
export interface FileInFolder extends PlannedFile {
  readonly bytes: Uint8Array
}

const UNSAFE_FILE_NAME = /[\p{Cc}\p{Cf}\u2028\u2029]/u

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

/** True when a file name is 1 to 255 UTF-16 code units and has no control, separator or invisible format character. */
export function validFileName(name: string): boolean {
  return name.length >= 1 && name.length <= 255 && !UNSAFE_FILE_NAME.test(name)
}

function notAFile(position: number): never {
  throw failure(
    "INPUT_INVALID",
    `file ${position} is not a file inside the session's working folder`,
    "Pass the path of a file inside the working folder.",
  )
}

/**
 * Resolve one path a send plan named to a real plain file inside `root`, read its bytes once and answer its metadata.
 * Missing paths, paths outside the folder, links that leave it and paths that are not plain files all refuse alike.
 */
export async function fileInFolder(root: string, given: string, limit: number, position = 1): Promise<FileInFolder> {
  let real: string
  try {
    real = await realpath(path.resolve(root, given))
  } catch {
    return notAFile(position)
  }
  if (!isInside(root, real)) return notAFile(position)
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(real)
  } catch {
    return notAFile(position)
  }
  if (!info.isFile()) return notAFile(position)
  const name = path.basename(real)
  if (!validFileName(name)) {
    throw failure(
      "INPUT_INVALID",
      `file ${position} has a name a preview cannot show truthfully`,
      "Rename the file, then plan again.",
    )
  }
  if (info.size === 0) {
    throw failure("INPUT_INVALID", `the file ${name} is empty`, "Pass a file that has content.")
  }
  if (info.size > limit) {
    throw failure(
      "TOO_LARGE",
      `the file ${name} is ${info.size} bytes, and this plugin sends at most 20 MB (${limit} bytes) a file`,
      "Tell the person; they can send it in Telegram themselves.",
    )
  }
  let bytes: Buffer
  try {
    bytes = await readFile(real)
  } catch {
    return notAFile(position)
  }
  if (bytes.length !== info.size) return notAFile(position)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const relative = path.relative(root, real).split(path.sep).join("/")
  return { path: relative, name, size: info.size, sha256, bytes: new Uint8Array(bytes) }
}

/**
 * Check one planned file again at commit: its joined path must be its own real path, still inside `root` and a plain
 * file, and its bytes must match the planned size and SHA-256. Answers the bytes read once.
 */
export async function plannedFile(root: string, entry: PlannedFile): Promise<Uint8Array> {
  const refuse = () =>
    failure(
      "PLAN_INVALID",
      `the file ${entry.name} changed after the message was planned`,
      "Plan the message again, then commit the new planId.",
    )
  const joined = path.join(root, entry.path)
  if (!isInside(root, joined)) throw refuse()
  let real: string
  try {
    real = await realpath(joined)
  } catch {
    throw refuse()
  }
  if (real !== joined) throw refuse()
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(real)
  } catch {
    throw refuse()
  }
  if (!info.isFile()) throw refuse()
  let bytes: Buffer
  try {
    bytes = await readFile(real)
  } catch {
    throw refuse()
  }
  if (bytes.length !== entry.size) throw refuse()
  if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw refuse()
  return new Uint8Array(bytes)
}
