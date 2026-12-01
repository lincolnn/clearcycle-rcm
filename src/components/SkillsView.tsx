import { useEffect, useMemo, useState } from "react";
import {
  Lightbulb,
  Star,
  Edit2,
  Save,
  CheckCircle2,
  Archive,
} from "lucide-react";
import {
  useSkillsList,
  useSkillDetail,
  type Skill,
  type EditableSkillFields,
} from "./useSkills";

function StatusBadge({ status }: { status: Skill["status"] }) {
  const styles: Record<Skill["status"], string> = {
    active: "bg-[#B8C9B233] text-[#3E8558] border-[#B8C9B266]",
    deprecated: "bg-cream-50 text-ink-3 border-line-soft",
    pending_review: "bg-[#F4C77B33] text-[#8A6423] border-[#F4C77B66]",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border ${styles[status]}`}
    >
      {status === "deprecated" && <Archive size={10} />}
      {status === "active" && <CheckCircle2 size={10} />}
      {status}
    </span>
  );
}

function Rating({ value }: { value: number | null }) {
  if (value == null)
    return (
      <span className="text-[11px] text-ink-3 inline-flex items-center gap-0.5">
        <Star size={10} />—
      </span>
    );
  return (
    <span className="text-[11px] inline-flex items-center gap-0.5 text-[#8A6423]">
      <Star size={10} className="fill-yellow-warm text-yellow-warm" />
      {value}
    </span>
  );
}

function SkillRow({
  skill,
  selected,
  onClick,
}: {
  skill: Skill;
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
      } ${skill.status !== "active" ? "opacity-70" : ""}`}
    >
      <div className="flex items-center justify-between mb-1 gap-2">
        <span className="text-[12.5px] font-medium text-ink truncate">
          {skill.name}
        </span>
        <StatusBadge status={skill.status} />
      </div>
      <div className="flex items-center justify-between text-[10.5px] text-ink-3">
        <span className="font-mono truncate">{skill.id}</span>
        <span className="flex items-center gap-2 shrink-0">
          <span className="font-mono">{skill.uses} uses</span>
          <Rating value={skill.avg_rating} />
        </span>
      </div>
    </button>
  );
}

const AGENT_LABEL: Record<string, string> = {
  cfo: "CFO",
  jennie: "Jennie",
  "sales-manager": "Sales Manager",
};

export default function SkillsView() {
  const { skills, agents, loading, refresh } = useSkillsList();
  const [selected, setSelected] = useState<{ agent: string; id: string } | null>(
    null
  );
  const { skill, saving, save } = useSkillDetail(
    selected?.agent ?? null,
    selected?.id ?? null
  );

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<EditableSkillFields>({});
  const [savedFlash, setSavedFlash] = useState(false);

  // Reset draft when a new skill is selected.
  useEffect(() => {
    setEditing(false);
    if (skill) {
      setDraft({
        name: skill.name,
        status: skill.status,
        trigger_keywords: skill.trigger_keywords,
        instruction: skill.instruction,
        example_q: skill.example_q,
        example_a: skill.example_a,
      });
    }
  }, [skill]);

  // Default selection.
  useEffect(() => {
    if (!selected && skills.length > 0) {
      setSelected({ agent: skills[0].agent_id, id: skills[0].id });
    }
  }, [skills, selected]);

  const grouped = useMemo(() => {
    const byAgent: Record<string, Skill[]> = {};
    for (const s of skills) {
      (byAgent[s.agent_id] ??= []).push(s);
    }
    const keys = Object.keys(byAgent).sort((a, b) =>
      (AGENT_LABEL[a] ?? a).localeCompare(AGENT_LABEL[b] ?? b)
    );
    return keys.map((agent) => ({
      agent,
      label: AGENT_LABEL[agent] ?? agent,
      items: byAgent[agent],
    }));
  }, [skills]);

  async function handleSave() {
    if (!selected) return;
    const ok = await save(draft);
    if (ok) {
      setEditing(false);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1500);
      refresh();
    }
  }

  function dirty(): boolean {
    if (!skill) return false;
    return (
      (draft.name ?? skill.name) !== skill.name ||
      (draft.status ?? skill.status) !== skill.status ||
      (draft.instruction ?? skill.instruction) !== skill.instruction ||
      (draft.example_q ?? skill.example_q) !== skill.example_q ||
      (draft.example_a ?? skill.example_a) !== skill.example_a ||
      JSON.stringify(draft.trigger_keywords ?? skill.trigger_keywords) !==
        JSON.stringify(skill.trigger_keywords)
    );
  }

  return (
    <div className="max-w-[1200px] mx-auto px-8 py-8">
      <div className="mb-8 flex items-start gap-4">
        <div className="w-14 h-14 rounded-2xl bg-white border border-line-soft flex items-center justify-center shadow-cindra-sm">
          <Lightbulb size={24} className="text-yellow-warm" />
        </div>
        <div>
          <div className="eyebrow mb-2">Reasoning library</div>
          <h1
            className="font-display text-ink"
            style={{ fontSize: 44, lineHeight: 1, letterSpacing: "-0.03em" }}
          >
            Skills.
          </h1>
          <p className="text-[14.5px] text-ink-2 mt-2 max-w-[600px]">
            Reusable reasoning patterns each agent matches against the user's
            query. Edit triggers, instruction, and examples — changes take
            effect within a minute.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-[360px_1fr] gap-5">
        <div className="space-y-4">
          {loading ? (
            <div className="text-sm text-ink-2">Loading…</div>
          ) : grouped.length === 0 ? (
            <div className="text-sm text-ink-2">No skills yet.</div>
          ) : (
            grouped.map(({ agent, label, items }) => (
              <div key={agent}>
                <div className="eyebrow mb-2 px-1 flex items-center justify-between" style={{ color: "#8A95A3" }}>
                  <span>{label}</span>
                  <span className="font-mono text-ink-3 normal-case tracking-normal">
                    {items.length}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {items.map((s) => (
                    <SkillRow
                      key={`${s.agent_id}/${s.id}`}
                      skill={s}
                      selected={
                        selected?.agent === s.agent_id && selected?.id === s.id
                      }
                      onClick={() =>
                        setSelected({ agent: s.agent_id, id: s.id })
                      }
                    />
                  ))}
                </div>
              </div>
            ))
          )}
          {agents.length > grouped.length && (
            <div className="text-[10.5px] text-ink-3 px-1 pt-3 border-t border-line-soft mt-2">
              Agents without skills yet:{" "}
              {agents
                .filter((a) => !grouped.find((g) => g.agent === a))
                .map((a) => AGENT_LABEL[a] ?? a)
                .join(", ")}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-line-soft bg-white overflow-hidden flex flex-col shadow-cindra-sm">
          {!skill ? (
            <div className="p-10 text-center text-sm text-ink-2">
              Select a skill on the left.
            </div>
          ) : (
            <>
              <div className="px-5 py-3.5 border-b border-line-soft flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="font-display text-ink text-[22px] leading-tight tracking-tight truncate">
                    {skill.name}
                  </div>
                  <div className="text-[11px] text-ink-3 font-mono mt-0.5">
                    {AGENT_LABEL[skill.agent_id] ?? skill.agent_id} ·{" "}
                    {skill.id} · v{skill.version}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusBadge status={skill.status} />
                  <Rating value={skill.avg_rating} />
                  <span className="text-[11px] font-mono text-ink-3">
                    {skill.uses} uses
                  </span>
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
                          if (skill) {
                            setDraft({
                              name: skill.name,
                              status: skill.status,
                              trigger_keywords: skill.trigger_keywords,
                              instruction: skill.instruction,
                              example_q: skill.example_q,
                              example_a: skill.example_a,
                            });
                          }
                        }}
                        className="text-[11.5px] px-3 py-1.5 rounded-full text-ink-2 hover:bg-cream-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleSave}
                        disabled={saving || !dirty()}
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

              <div className="flex-1 overflow-y-auto p-6 space-y-6">
                {/* Status + keywords */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <div className="eyebrow mb-1.5" style={{ color: "#8A95A3" }}>
                      Status
                    </div>
                    {editing ? (
                      <select
                        value={draft.status ?? skill.status}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            status: e.target.value as Skill["status"],
                          })
                        }
                        className="text-[12.5px] border border-line rounded-full px-3 py-1.5 bg-white"
                      >
                        <option value="active">active</option>
                        <option value="deprecated">deprecated</option>
                        <option value="pending_review">pending_review</option>
                      </select>
                    ) : (
                      <StatusBadge status={skill.status} />
                    )}
                  </div>
                  <div>
                    <div className="eyebrow mb-1.5" style={{ color: "#8A95A3" }}>
                      Name
                    </div>
                    {editing ? (
                      <input
                        value={draft.name ?? skill.name}
                        onChange={(e) =>
                          setDraft({ ...draft, name: e.target.value })
                        }
                        className="w-full text-[12.5px] border border-line rounded-full px-3 py-1.5 bg-white"
                      />
                    ) : (
                      <span className="text-[12.5px] text-ink">
                        {skill.name}
                      </span>
                    )}
                  </div>
                </div>

                {/* Trigger keywords */}
                <div>
                  <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
                    Trigger keywords
                  </div>
                  {editing ? (
                    <input
                      value={(draft.trigger_keywords ?? skill.trigger_keywords).join(
                        ", "
                      )}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          trigger_keywords: e.target.value
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="w-full text-[12.5px] border border-line rounded-xl px-3 py-2 font-mono bg-white"
                    />
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {skill.trigger_keywords.map((kw) => (
                        <span
                          key={kw}
                          className="text-[11px] px-2.5 py-1 rounded-full bg-cream-50 text-ink-2 font-mono border border-line-soft"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Instruction */}
                <div>
                  <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
                    Instruction
                  </div>
                  {editing ? (
                    <textarea
                      value={draft.instruction ?? skill.instruction}
                      onChange={(e) =>
                        setDraft({ ...draft, instruction: e.target.value })
                      }
                      rows={6}
                      className="w-full text-[13px] border border-line rounded-xl px-3 py-2.5 leading-relaxed bg-white"
                    />
                  ) : (
                    <p className="text-[13px] text-ink leading-relaxed whitespace-pre-wrap">
                      {skill.instruction}
                    </p>
                  )}
                </div>

                {/* Example Q / A */}
                <div className="grid grid-cols-1 gap-4">
                  <div className="bg-cream-50 border border-line-soft rounded-2xl p-4">
                    <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
                      Example question
                    </div>
                    {editing ? (
                      <input
                        value={draft.example_q ?? skill.example_q}
                        onChange={(e) =>
                          setDraft({ ...draft, example_q: e.target.value })
                        }
                        className="w-full text-[13px] border border-line rounded-full px-3 py-2 bg-white"
                      />
                    ) : (
                      <p className="font-display text-[16px] text-ink italic leading-snug">
                        “{skill.example_q}”
                      </p>
                    )}
                  </div>
                  <div className="bg-cream-50 border border-line-soft rounded-2xl p-4">
                    <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
                      Example answer
                    </div>
                    {editing ? (
                      <textarea
                        value={draft.example_a ?? skill.example_a}
                        onChange={(e) =>
                          setDraft({ ...draft, example_a: e.target.value })
                        }
                        rows={5}
                        className="w-full text-[13px] border border-line rounded-xl px-3 py-2.5 bg-white"
                      />
                    ) : (
                      <p className="text-[13px] text-ink whitespace-pre-wrap">
                        {skill.example_a}
                      </p>
                    )}
                  </div>
                </div>

                {/* Ratings history (read-only) */}
                {skill.ratings.length > 0 && (
                  <div>
                    <div className="eyebrow mb-2" style={{ color: "#8A95A3" }}>
                      Ratings ({skill.ratings.length})
                    </div>
                    <ul className="space-y-1.5">
                      {skill.ratings
                        .slice(-5)
                        .reverse()
                        .map((r, i) => (
                          <li
                            key={i}
                            className="text-[11px] flex items-center justify-between font-mono text-ink-2"
                          >
                            <span>{r.message_id}</span>
                            <span className="flex items-center gap-2">
                              <span
                                className={
                                  r.rating >= 4
                                    ? "text-[#3E8558]"
                                    : r.rating <= 2
                                      ? "text-coral-deep"
                                      : "text-ink-2"
                                }
                              >
                                ★ {r.rating}
                              </span>
                              <span className="text-ink-3">
                                {new Date(r.timestamp).toLocaleDateString()}
                              </span>
                            </span>
                          </li>
                        ))}
                    </ul>
                  </div>
                )}

                {/* Metadata footer */}
                <div className="pt-4 border-t border-line-soft text-[10.5px] font-mono text-ink-3 grid grid-cols-2 gap-2">
                  <div>
                    Created:{" "}
                    {new Date(skill.created_at).toLocaleDateString()} (
                    {skill.created_by})
                  </div>
                  {skill.last_used && (
                    <div>
                      Last used:{" "}
                      {new Date(skill.last_used).toLocaleDateString()}
                    </div>
                  )}
                  {skill.last_refined && (
                    <div>
                      Last refined:{" "}
                      {new Date(skill.last_refined).toLocaleDateString()}
                    </div>
                  )}
                  {skill.refined_from && (
                    <div className="font-mono">
                      Refined from: {skill.refined_from}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
