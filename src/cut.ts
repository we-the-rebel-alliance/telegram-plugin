/** Cut a text to at most `max` characters. */
export function cutText(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max)
}
