/**
 * Slack file metadata + binary download helpers used by the inbound
 * denial-PDF flow. The Slack `file_shared` event delivers a file id;
 * we look up the file via `files.info` to get its URL and metadata,
 * then GET the `url_private` with the bot token to download the
 * binary.
 *
 * Required scope: `files:read`. Without it, files.info returns
 * `not_allowed_token_type` or `missing_scope` and the orchestrator
 * surfaces that as a thread reply.
 */

const API = "https://slack.com/api";

export interface SlackFileInfo {
  id: string;
  name: string;
  title?: string;
  filetype?: string;
  mimetype?: string;
  size?: number;
  url_private?: string;
  url_private_download?: string;
  // The channels this file was shared into (we filter on this for
  // the #billing-ops scope).
  channels?: string[];
  groups?: string[];
  ims?: string[];
  shares?: {
    public?: Record<string, Array<{ ts: string; thread_ts?: string }>>;
    private?: Record<string, Array<{ ts: string; thread_ts?: string }>>;
  };
  user?: string;
  created?: number;
}

export interface FileInfoResult {
  ok: boolean;
  file?: SlackFileInfo;
  error?: string;
}

export async function getSlackFileInfo(
  token: string,
  file_id: string
): Promise<FileInfoResult> {
  try {
    const r = await fetch(`${API}/files.info?file=${encodeURIComponent(file_id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await r.json()) as {
      ok: boolean;
      file?: SlackFileInfo;
      error?: string;
    };
    if (!body.ok) return { ok: false, error: body.error ?? `HTTP ${r.status}` };
    return { ok: true, file: body.file };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export interface FileDownloadResult {
  ok: boolean;
  bytes?: Buffer;
  byte_size?: number;
  error?: string;
}

const MAX_DOWNLOAD_BYTES = Math.max(
  64 * 1024,
  Number(process.env.SLACK_FILE_MAX_BYTES) || 10 * 1024 * 1024
);

function slackFileUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.hostname !== "files.slack.com" || url.port || url.username || url.password) {
    throw new Error("Unexpected Slack file host");
  }
  return url;
}

export async function downloadSlackFile(
  token: string,
  url_private: string
): Promise<FileDownloadResult> {
  try {
    const r = await fetch(slackFileUrl(url_private), {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!r.ok) {
      return { ok: false, error: `HTTP ${r.status} on url_private` };
    }
    // Slack sometimes returns a redirect HTML page if the token can't
    // see the file. Detect by content-type.
    const ct = r.headers.get("content-type") ?? "";
    if (ct.includes("text/html")) {
      return {
        ok: false,
        error: "Slack returned HTML — the bot token likely can't read this file (missing files:read or not in the channel)",
      };
    }
    if (!r.body) return { ok: false, error: "Missing file body" };
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = r.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_DOWNLOAD_BYTES) {
          await reader.cancel();
          return { ok: false, error: "Slack file exceeds download limit" };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return { ok: true, bytes: Buffer.concat(chunks, size), byte_size: size };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export interface PostThreadReplyResult {
  ok: boolean;
  ts?: string;
  channel?: string;
  error?: string;
}

export async function postThreadReply(
  token: string,
  channel: string,
  thread_ts: string,
  text: string
): Promise<PostThreadReplyResult> {
  try {
    const r = await fetch(`${API}/chat.postMessage`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        channel,
        thread_ts,
        text,
        mrkdwn: true,
        unfurl_links: false,
        unfurl_media: false,
      }),
    });
    const body = (await r.json()) as {
      ok: boolean;
      ts?: string;
      channel?: string;
      error?: string;
    };
    return body;
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export interface UploadFileToThreadResult {
  ok: boolean;
  file_id?: string;
  error?: string;
}

/**
 * Upload a file as a thread reply. Uses files.uploadV2 (3-step flow:
 * getUploadURLExternal → POST bytes → completeUploadExternal). The
 * thread_ts on the complete step posts the file inside the existing
 * thread instead of as a top-level channel message.
 */
export async function uploadFileToThread(input: {
  token: string;
  channel_id: string;
  thread_ts: string;
  filename: string;
  bytes: Buffer;
  contentType: string;
  title?: string;
}): Promise<UploadFileToThreadResult> {
  try {
    const params = new URLSearchParams({
      filename: input.filename,
      length: String(input.bytes.byteLength),
    });
    const r1 = await fetch(`${API}/files.getUploadURLExternal?${params}`, {
      headers: { Authorization: `Bearer ${input.token}` },
    });
    const body1 = (await r1.json()) as {
      ok: boolean;
      upload_url?: string;
      file_id?: string;
      error?: string;
    };
    if (!body1.ok || !body1.upload_url || !body1.file_id) {
      return { ok: false, error: body1.error ?? "no upload_url" };
    }

    const r2 = await fetch(slackFileUrl(body1.upload_url), {
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      method: "POST",
      headers: { "Content-Type": input.contentType },
      body: input.bytes as unknown as BodyInit,
    });
    if (!r2.ok) {
      return { ok: false, error: `bytes POST returned HTTP ${r2.status}` };
    }

    const r3 = await fetch(`${API}/files.completeUploadExternal`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${input.token}`,
      },
      body: JSON.stringify({
        files: [
          { id: body1.file_id, ...(input.title ? { title: input.title } : {}) },
        ],
        channel_id: input.channel_id,
        thread_ts: input.thread_ts,
      }),
    });
    const body3 = (await r3.json()) as { ok: boolean; error?: string };
    if (!body3.ok) {
      return { ok: false, error: body3.error };
    }
    return { ok: true, file_id: body1.file_id };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
