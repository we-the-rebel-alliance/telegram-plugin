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
