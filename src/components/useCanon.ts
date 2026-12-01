import { useCallback, useEffect, useState } from "react";

export type Confidentiality = "public" | "internal" | "founder-only";

export interface CanonFrontmatter {
  confidentiality: Confidentiality;
  audience: string[];
  owner: string;
  updated?: string;
}

export interface CanonListItem {
  id: string;
  title: string;
  frontmatter: CanonFrontmatter;
  preview: string;
}

export interface CanonFile {
  id: string;
  title: string;
  frontmatter: CanonFrontmatter;
  body: string;
  raw: string;
}

export function useCanonList() {
  const [files, setFiles] = useState<CanonListItem[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/canon");
      const d = await r.json();
      setFiles(d.files ?? []);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { files, loading, refresh };
}

export function useCanonFile(id: string | null) {
  const [file, setFile] = useState<CanonFile | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!id) {
      setFile(null);
      return;
    }
    setLoading(true);
    try {
      const r = await fetch(`/api/canon/${id}`);
      if (r.ok) {
        const d = await r.json();
        setFile(d);
      } else {
        setFile(null);
      }
    } catch {
      setFile(null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const save = useCallback(
    async (raw: string): Promise<boolean> => {
      if (!id) return false;
      try {
        const r = await fetch(`/api/canon/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ raw }),
        });
        if (!r.ok) return false;
        await refresh();
        return true;
      } catch {
        return false;
      }
    },
    [id, refresh]
  );

  return { file, loading, save, refresh };
}
