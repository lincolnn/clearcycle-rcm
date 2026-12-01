/** A single filename component, with room for its extension. */
export function isFileId(id: unknown): id is string {
  return typeof id === "string" && /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,239}$/.test(id);
}
