/**
 * What a record holds under a key that came from outside, such as a thread id
 * in a link. Read plainly, a key like `constructor` answers the object's own
 * machinery and the page throws (SAPOCW-5).
 */
export function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}
