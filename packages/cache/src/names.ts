/**
 * Names of caches. Shared by the compiler extension and the runtime: this module is **pure** (no
 * imports, no I/O).
 */

/** Longest name of a cache. */
export const MAX_NAME_LENGTH = 200

/**
 * Why `name` cannot name a cache, `undefined` when it can. `[` and `#` start a key in the store: a name
 * containing one of them could collide with the keys of another cache.
 */
export function nameProblem(name: unknown): { readonly message: string; readonly hint: string } | undefined {
  const hint = "Use a short stable name, such as 'users.by-id'"
  if (typeof name !== 'string') return { message: 'the name must be a string', hint }
  if (name === '') return { message: 'the name is empty', hint }
  if (name.length > MAX_NAME_LENGTH) return { message: `the name is longer than ${MAX_NAME_LENGTH} characters`, hint }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  if (/[\s[\]#\u0000-\u001f\u007f]/.test(name)) {
    return { message: "the name cannot contain spaces, '[', ']' nor '#'", hint }
  }
  return undefined
}
