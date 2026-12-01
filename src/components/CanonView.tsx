import { useEffect, useMemo, useState } from "react";
import { BookOpen, Lock, Globe, Users, Save, Edit2 } from "lucide-react";
import {
  useCanonList,
  useCanonFile,
  type CanonListItem,
  type Confidentiality,
} from "./useCanon";

function ConfidentialityBadge({ level }: { level: Confidentiality }) {
  const styles: Record<Confidentiality, { cls: string; icon: React.ReactNode }> =
    {
      public: {
        cls: "bg-[#B8C9B233] text-[#3E8558] border-[#B8C9B266]",
        icon: <Globe size={10} />,
      },
      internal: {
        cls: "bg-cream-50 text-ink-2 border-line-soft",
        icon: <Users size={10} />,
      },
      "founder-only": {
        cls: "bg-[#F4C77B33] text-[#8A6423] border-[#F4C77B66]",
        icon: <Lock size={10} />,
      },
    };
  const s = styles[level];
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${s.cls}`}
    >
      {s.icon}
      {level}
    </span>
  );
}

function FileRow({
  item,
  selected,
  onClick,
}: {
  item: CanonListItem;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all cursor-pointer ${
        selected
          ? "bg-white border-coral-deep ring-2 ring-coral-deep/15"
          : "bg-white border-line-soft hover:border-line"
      }`}
    >
      <div className="flex items-center justify-between mb-1">
        <span className="text-[12.5px] font-medium text-ink">
          {item.title}
        </span>
        <ConfidentialityBadge level={item.frontmatter.confidentiality} />
      </div>
      <div className="text-[10.5px] text-ink-3 font-mono mb-1">
        {item.id}.md
      </div>
      <div className="text-[11.5px] text-ink-2 line-clamp-2">
        {item.preview.replace(/^#+\s*/, "")}
      </div>
    </button>
  );
}

export default function CanonView() {
  const { files, loading: listLoading, refresh: refreshList } = useCanonList();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { file, loading, save } = useCanonFile(selectedId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    setEditing(false);
    if (file) setDraft(file.raw);
  }, [file]);

  // Default to the first file once loaded.
  useEffect(() => {
    if (!selectedId && files.length > 0) {
      setSelectedId(files[0].id);
    }
  }, [files, selectedId]);

  const grouped = useMemo(() => {
    const byGroup: Record<string, CanonListItem[]> = {};
    for (const f of files) {
      const group = f.id.includes("/") ? f.id.split("/")[0] : "core";
      (byGroup[group] ??= []).push(f);
    }
    // Put "core" first, then alpha.
    const keys = Object.keys(byGroup).sort((a, b) =>
      a === "core" ? -1 : b === "core" ? 1 : a.localeCompare(b)
    );
    return keys.map((k) => ({ group: k, items: byGroup[k] }));
  }, [files]);

  async function handleSave() {
    if (!selectedId) return;
    setSaving(true);
    const ok = await save(draft);
    setSaving(false);
    if (ok) {
      setEditing(false);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
      refreshList();
    }
  }

  return (
    <div className="max-w-[1200px] mx-auto px-8 py-8">
      <div className="mb-8 flex items-start gap-4">
        <div className="w-14 h-14 rounded-2xl bg-white border border-line-soft flex items-center justify-center shadow-cindra-sm">
          <BookOpen size={24} className="text-coral-deep" />
        </div>
        <div>
          <div className="eyebrow mb-2">Shared truth</div>
          <h1
            className="font-display text-ink"
            style={{ fontSize: 44, lineHeight: 1, letterSpacing: "-0.03em" }}
          >
            Canon.
          </h1>
          <p className="text-[14.5px] text-ink-2 mt-2 max-w-[540px]">
            Shared truth every agent reads before responding. Edit here,
            changes take effect within a minute.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-[320px_1fr] gap-5">
        {/* File list */}
        <div className="space-y-4">
          {listLoading ? (
            <div className="text-sm text-ink-2">Loading…</div>
          ) : (
            grouped.map(({ group, items }) => (
              <div key={group}>
                <div className="eyebrow mb-2 px-1" style={{ color: "#8A95A3" }}>
                  {group}
                </div>
                <div className="space-y-1.5">
                  {items.map((it) => (
                    <FileRow
                      key={it.id}
                      item={it}
                      selected={selectedId === it.id}
                      onClick={() => setSelectedId(it.id)}
                    />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Viewer / editor */}
        <div className="rounded-2xl border border-line-soft bg-white overflow-hidden flex flex-col shadow-cindra-sm">
          {!file ? (
            <div className="p-10 text-center text-sm text-ink-2">
              {loading ? "Loading…" : "Select a file on the left."}
            </div>
          ) : (
            <>
              <div className="px-5 py-3.5 border-b border-line-soft flex items-center justify-between">
                <div>
                  <div className="font-display text-ink text-[20px] tracking-tight leading-tight">
                    {file.title}
                  </div>
                  <div className="text-[11px] text-ink-3 font-mono mt-0.5">
                    server/canon/{file.id}.md
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <ConfidentialityBadge
                    level={file.frontmatter.confidentiality}
                  />
                  {file.frontmatter.updated && (
                    <span className="text-[11px] font-mono text-ink-3">
                      updated {file.frontmatter.updated}
                    </span>
                  )}
                  {editing ? (
                    <>
                      {savedFlash && (
                        <span className="text-[11px] text-[#3E8558]">
                          saved
                        </span>
                      )}
                      <button
                        onClick={() => {
                          setEditing(false);
                          setDraft(file.raw);
                        }}
                        className="text-[11.5px] px-3 py-1.5 rounded-full text-ink-2 hover:bg-cream-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleSave}
                        disabled={saving || draft === file.raw}
                        className="text-[11.5px] px-3 py-1.5 rounded-full bg-ink text-white hover:bg-navy-800 disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
                      >
                        <Save size={11} />
                        {saving ? "saving…" : "Save"}
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => setEditing(true)}
                      className="text-[11.5px] px-3 py-1.5 rounded-full border border-line bg-white text-ink-2 hover:bg-cream-50 cursor-pointer flex items-center gap-1.5"
                    >
                      <Edit2 size={11} />
                      Edit
                    </button>
                  )}
                </div>
              </div>
              <div className="flex-1 overflow-y-auto">
                {editing ? (
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    spellCheck={false}
                    className="w-full h-[calc(100vh-260px)] p-5 text-[12.5px] font-mono text-ink focus:outline-none resize-none bg-cream-50"
                  />
                ) : (
                  <pre className="p-5 text-[12.5px] whitespace-pre-wrap text-ink leading-relaxed font-mono bg-cream-50">
                    {file.raw}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
