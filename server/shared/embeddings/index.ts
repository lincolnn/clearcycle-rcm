/**
 * Public embeddings API. One module to import from for relevance
 * scoring, skill matching, and any future semantic retrieval.
 *
 * Behavior contract:
 *   - If VOYAGE_API_KEY is set, embeddings flow through Voyage with
 *     a disk cache.
 *   - If unset, every embed call returns null and callers are
 *     expected to fall back to keyword scoring transparently.
 */
export {
  embedOne,
  embedBatch,
  cosineSimilarity,
  cacheDir,
} from "./cache.ts";
export { voyageEnabled, voyageModelName } from "./voyage.ts";
