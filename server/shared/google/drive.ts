/**
 * Google Drive helper — copy/share/list/delete files.
 *
 * Reuses the shared OAuth client from `server/shared/gmail/client.ts`.
 * Drive operations require a separately authorized Drive-capable token.
 * Gmail setup requests only Gmail access.
 *
 * Defensive notes:
 *   - All callers must scope deletes to files this app created. We
 *     enforce that by name prefix (the WC-snapshot workflow uses
 *     `[wc-snapshot]` so we never touch unrelated files in the user's
 *     Drive even if a bug feeds the wrong query into listByPrefix).
 *   - "Anyone with the link → reader" is the only public permission
 *     this module ever sets. We never set "anyone → writer" or
 *     "domain → reader" — keep the blast radius small.
 */
import { google, drive_v3 } from "googleapis";
import { getOAuthClient, gmailConfigStatus } from "../gmail/client.ts";

let _drive: drive_v3.Drive | null = null;

export function driveConfigStatus(): { configured: boolean; reason?: string } {
  // Drive uses the same OAuth as Gmail; if Gmail is configured, Drive is too,
  // assuming the user re-consented after the drive scope was added.
  return gmailConfigStatus();
}

export function getDrive(): drive_v3.Drive {
  if (_drive) return _drive;
  _drive = google.drive({ version: "v3", auth: getOAuthClient() });
  return _drive;
}

export interface CopyFileResult {
  file_id: string;
  name: string;
  web_view_link: string;
}

/** Copy a file in Drive. The copy lives in the authenticated user's
 *  My Drive (root) unless `parentFolderId` is set. */
export async function copyFile(input: {
  source_file_id: string;
  new_name: string;
  parent_folder_id?: string;
}): Promise<CopyFileResult> {
  const drive = getDrive();
  const r = await drive.files.copy({
    fileId: input.source_file_id,
    requestBody: {
      name: input.new_name,
      parents: input.parent_folder_id ? [input.parent_folder_id] : undefined,
    },
    fields: "id, name, webViewLink",
    supportsAllDrives: true,
  });
  if (!r.data.id || !r.data.name) {
    throw new Error("Drive copy returned no id/name");
  }
  return {
    file_id: r.data.id,
    name: r.data.name,
    web_view_link: r.data.webViewLink ?? `https://docs.google.com/spreadsheets/d/${r.data.id}/edit`,
  };
}

/** Make a file readable by anyone with the link. Idempotent — Drive
 *  rejects duplicate identical permissions, which we swallow. */
export async function shareAnyoneWithLinkReader(file_id: string): Promise<void> {
  const drive = getDrive();
  try {
    await drive.permissions.create({
      fileId: file_id,
      requestBody: { type: "anyone", role: "reader" },
      supportsAllDrives: true,
    });
  } catch (err: unknown) {
    // Drive returns 400 with a "duplicate" reason if the permission
    // already exists; treat as success.
    const e = err as { code?: number; message?: string };
    if (e.code === 400 && /duplicate/i.test(e.message ?? "")) return;
    throw err;
  }
}

export interface ListedFile {
  file_id: string;
  name: string;
  created_time: string;
}

/** List files whose name starts with the given prefix. Used by the
 *  cleanup pass to find old WC snapshots without scanning the whole
 *  Drive. The prefix is what protects unrelated files — anything
 *  outside the prefix is invisible to this query. */
export async function listByNamePrefix(prefix: string): Promise<ListedFile[]> {
  const drive = getDrive();
  const out: ListedFile[] = [];
  let pageToken: string | undefined = undefined;
  // Drive name-search is contains-only, so we filter again client-side
  // to enforce a true *prefix* match.
  const escaped = prefix.replace(/'/g, "\\'");
  do {
    const r: { data: drive_v3.Schema$FileList } = await drive.files.list({
      q: `name contains '${escaped}' and trashed = false`,
      fields: "nextPageToken, files(id, name, createdTime)",
      pageSize: 100,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    for (const f of r.data.files ?? []) {
      if (f.id && f.name && f.createdTime && f.name.startsWith(prefix)) {
        out.push({ file_id: f.id, name: f.name, created_time: f.createdTime });
      }
    }
    pageToken = r.data.nextPageToken ?? undefined;
  } while (pageToken);
  return out;
}

/** Move a file to trash (soft delete — recoverable for 30 days). We
 *  prefer trash over hard-delete so a misfire is recoverable. */
export async function trashFile(file_id: string): Promise<void> {
  const drive = getDrive();
  await drive.files.update({
    fileId: file_id,
    requestBody: { trashed: true },
    supportsAllDrives: true,
  });
}
