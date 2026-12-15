/**
 * The working folder rules file methods share.
 *
 * A file method reads and writes only inside the session's working folder. `workingFolderOf` resolves that folder to its
 * real path, refuses the filesystem root and the person's home folder, and refuses a missing, relative or non-folder
 * value with UNAVAILABLE. `isInside` answers whether one path sits strictly inside another, without relying on a string
 * prefix. `fileInFolder` resolves one path to a real plain file inside the folder for a send plan, and `plannedFile`
 * checks one planned file again at commit and answers its bytes. Hidden files and files in hidden folders are refused,
 * and both open the real path once and read from that same handle.
 */
import { createHash } from "node:crypto"
import { constants } from "node:fs"
import { open, realpath, stat } from "node:fs/promises"
import os from "node:os"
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
const EXTRA_WHITESPACE = /(?!\u0020)[\s\p{Zs}]/u
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

function noWorkingFolder() {
  return failure(
    "UNAVAILABLE",
    "this session has no working folder the plugin can use",
    "Start the session in a folder, then try again.",
  )
}

function boundedWorkingFolder() {
  return failure(
    "UNAVAILABLE",
    "this session's working folder is the whole disk or the home folder, and the plugin does not read or write files there",
    "Start the session in a project folder, then try again.",
  )
}

/** True when `value` is the root of its filesystem, by `path.parse` and a pure comparison. */
export function isFilesystemRoot(value: string): boolean {
  return path.parse(value).root === value
}

/**
 * The real path of the session's working folder, or UNAVAILABLE when it is absent, relative, missing, not a folder,
 * the filesystem root or the person's home folder. The home folder is injectable for tests.
 */
export async function workingFolderOf(runtime: HandlerRuntime, homeFolder?: string): Promise<string> {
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
  let homeReal: string | undefined
  try {
    const home = homeFolder ?? os.homedir()
    homeReal = await realpath(home)
  } catch {
    homeReal = undefined
  }
  if (isFilesystemRoot(real) || (homeReal !== undefined && real === homeReal)) throw boundedWorkingFolder()
  return real
}

/** True only when `target` is strictly inside `root`, by `path.relative` rather than a string prefix. */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  if (relative === "" || path.isAbsolute(relative)) return false
  if (relative === ".." || relative.startsWith(`..${path.sep}`)) return false
  return true
}

/** True when a file name is 1 to 255 UTF-16 code units, is not blank or edge-whitespace, and has no control, invisible, other whitespace or backslash character. */
export function validFileName(name: string): boolean {
  if (name.length < 1 || name.length > 255) return false
  if (name.trim() === "") return false
  if (name !== name.trimStart() || name !== name.trimEnd()) return false
  if (name.includes("\\")) return false
  if (UNSAFE_FILE_NAME.test(name) || EXTRA_WHITESPACE.test(name)) return false
  return true
}

function hiddenRelative(relative: string): boolean {
  return relative.split("/").some((segment) => segment.startsWith("."))
}

function notPreviewableName(position: number): never {
  throw failure(
    "INPUT_INVALID",
    `file ${position} has a name a preview cannot show truthfully`,
    "Rename the file, then plan again.",
  )
}

function notAFile(position: number): never {
  throw failure(
    "INPUT_INVALID",
    `file ${position} is not a file inside the session's working folder`,
    "Pass the path of a file inside the working folder.",
  )
}

async function readAtMost(
  handle: Awaited<ReturnType<typeof open>>,
  size: number,
): Promise<Uint8Array | undefined> {
  if (!Number.isInteger(size) || size < 1) return undefined
  const buffer = Buffer.alloc(size + 1)
  let filled = 0
  try {
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, null)
      if (bytesRead === 0) break
      filled += bytesRead
    }
  } catch {
    return undefined
  }
  if (filled !== size) return undefined
  return buffer.subarray(0, size)
}

/**
 * Resolve one path a send plan named to a real plain file inside `root`, read its bytes once and answer its metadata.
 * Missing paths, paths outside the folder, hidden paths, links that leave it and paths that are not plain files all
 * refuse alike.
 */
export async function fileInFolder(root: string, given: string, limit: number, position = 1): Promise<FileInFolder> {
  let real: string
  try {
    real = await realpath(path.resolve(root, given))
  } catch {
    return notAFile(position)
  }
  if (!isInside(root, real)) return notAFile(position)
  const relative = path.relative(root, real).split(path.sep).join("/")
  if (hiddenRelative(relative)) return notAFile(position)
  if (relative.split("/").some((segment) => segment.includes("\\"))) throw notPreviewableName(position)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(real, READ_FLAGS)
  } catch {
    return notAFile(position)
  }
  try {
    let info: Awaited<ReturnType<typeof handle.stat>>
    try {
      info = await handle.stat()
    } catch {
      return notAFile(position)
    }
    if (!info.isFile()) return notAFile(position)
    const name = path.basename(real)
    if (!validFileName(name)) throw notPreviewableName(position)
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
    const bytes = await readAtMost(handle, info.size)
    if (bytes === undefined) return notAFile(position)
    const sha256 = createHash("sha256").update(bytes).digest("hex")
    return { path: relative, name, size: info.size, sha256, bytes }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * Check one planned file again at commit: its joined path must be its own real path, still inside `root`, not hidden
 * and a plain file, and its bytes must match the planned size and SHA-256. Answers the bytes read once.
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
  const relative = path.relative(root, real).split(path.sep).join("/")
  if (hiddenRelative(relative)) throw refuse()
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(real, READ_FLAGS)
  } catch {
    throw refuse()
  }
  try {
    let info: Awaited<ReturnType<typeof handle.stat>>
    try {
      info = await handle.stat()
    } catch {
      throw refuse()
    }
    if (!info.isFile()) throw refuse()
    if (info.size === 0 || info.size !== entry.size) throw refuse()
    const bytes = await readAtMost(handle, entry.size)
    if (bytes === undefined) throw refuse()
    if (createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw refuse()
    return bytes
  } finally {
    await handle.close().catch(() => undefined)
  }
}
