/** Cut a text to at most `max` characters, never splitting a surrogate pair. */
export function cutText(value: string, max: number): string {
  if (value.length <= max) return value
  let end = Math.max(0, max)
  if (end > 0) {
    const code = value.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  return value.slice(0, end)
}

/** Collapse every run of whitespace and control characters to one space, trim, and cut to at most `max` characters. */
export function oneLine(value: string, max: number): string {
  let out = ""
  let pendingSpace = false
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    const blank = code <= 0x1f || (code >= 0x7f && code <= 0x9f) || char.trim() === ""
    if (blank) {
      if (out !== "") pendingSpace = true
    } else {
      if (pendingSpace) out += " "
      out += char
      pendingSpace = false
    }
  }
  return cutText(out, max)
}
