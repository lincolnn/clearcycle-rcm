/**
 * Voyage AI embeddings client. Fetch-based to avoid adding an SDK
 * dependency. Voyage is Anthropic's recommended embedding provider.
 *
 * Set VOYAGE_API_KEY in .env to enable. When unset, every public
 * function returns null and callers fall back to keyword scoring.
 *
 * Model: voyage-3 (general-purpose, 1024-d, $0.06 / 1M tokens).
 * Switch to voyage-3-large (1024-d, higher quality, $0.18/M) by
 * exporting VOYAGE_MODEL=voyage-3-large.
 */

const VOYAGE_API_URL = "https://api.voyageai.com/v1/embeddings";
const DEFAULT_MODEL = "voyage-3";

export interface VoyageEmbeddingResponse {
  data: { embedding: number[]; index: number }[];
  model: string;
  usage?: { total_tokens: number };
}

export function voyageModelName(): string {
  return process.env.VOYAGE_MODEL || DEFAULT_MODEL;
}

export function voyageEnabled(): boolean {
  return Boolean(process.env.VOYAGE_API_KEY);
}

/**
 * Embed a batch of strings. Returns null if the API key is unset OR
 * the call failed — callers should treat null as "embeddings
 * unavailable, fall back to keyword".
 *
 * Voyage's batch limit is 128 inputs per request; we chunk for
 * larger batches.
 */
export async function voyageEmbedBatch(
  texts: string[]
): Promise<number[][] | null> {
  if (!voyageEnabled()) return null;
  if (texts.length === 0) return [];

  const apiKey = process.env.VOYAGE_API_KEY!;
  const model = voyageModelName();
  const out: number[][] = new Array(texts.length);

  for (let start = 0; start < texts.length; start += 128) {
    const chunk = texts.slice(start, start + 128);
    let response: Response;
    try {
      response = await fetch(VOYAGE_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ input: chunk, model }),
      });
    } catch (err) {
      console.warn(
        `[voyage] network error: ${(err as Error).message} — falling back to keyword scoring for this batch`
      );
      return null;
    }
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      console.warn(
        `[voyage] HTTP ${response.status}: ${body.slice(0, 200)} — falling back to keyword scoring`
      );
      return null;
    }
    const json = (await response.json()) as VoyageEmbeddingResponse;
    if (!Array.isArray(json.data) || json.data.length !== chunk.length) {
      console.warn(
        `[voyage] unexpected response shape — falling back to keyword scoring`
      );
      return null;
    }
    for (const item of json.data) {
      out[start + item.index] = item.embedding;
    }
  }

  return out;
}

export async function voyageEmbedOne(text: string): Promise<number[] | null> {
  const r = await voyageEmbedBatch([text]);
  return r ? r[0] : null;
}
