import LiveEligibility from "./LiveEligibility";
import { useEffect, useRef, useState } from "react";
import {
  Send,
  RefreshCw,
  Play,
  Sparkles,
  CheckCircle2,
  Lightbulb,
  Workflow,
  BookOpen,
  Upload,
  Trash2,
  FileText,
  Link as LinkIcon,
  ListChecks,
  Clock,
  ChevronRight,
  ChevronDown,
  Plus,
} from "lucide-react";

interface Skill {
  id: string;
  name: string;
  trigger_keywords: string[];
  instruction: string;
  example_q: string;
  uses: number;
  avg_rating: number | null;
}

interface AskResult {
  ok: true;
  answer: string;
  tools_called: Array<{ name: string; ok?: boolean; delegated_to?: string }>;
  missingReports?: string[];
  reviewErrors?: string[];
  latency_ms: number;
}
interface AskError {
  ok: false;
  error: string;
}

type SubAgent =
  | "medical-biller"
  | "pre-submission"
  | "eligibility-verification"
  | "prior-auth"
  | "denials-appeals"
  | "revenue-intelligence";

interface SubAgentTab {
  id: SubAgent;
  label: string;
  blurb: string;
}

const SUB_AGENTS: SubAgentTab[] = [
  {
    id: "medical-biller",
    label: "Medical Biller",
    blurb: "Orchestrator. Pulls from prior-auth, denials, and underpayments.",
  },
  { id: "pre-submission", label: "Pre-submission Claim Reviewer", blurb: "Check a draft against encounter and coverage records before submission." },
  { id: "eligibility-verification", label: "Eligibility Verifier", blurb: "Verify eligibility evidence against the member, payer, service and date." },
  {
    id: "prior-auth",
    label: "Prior Auth",
    blurb: "Triage the PA queue, escalate stale, request missing docs.",
  },
  {
    id: "denials-appeals",
    label: "Denials & Appeals",
    blurb: "Classify denials, draft first-level appeals.",
  },
  {
    id: "revenue-intelligence",
    label: "Revenue Intelligence",
    blurb: "Find payer underpayments, quantify recoverable revenue, draft disputes.",
  },
];

interface Workflow {
  id: string;
  agent: SubAgent;
  title: string;
  description: string;
  prompt: string;
  expectedReports?: SubAgent[];
}

const WORKFLOWS: Workflow[] = [
  {
    id: "wf-review-draft", agent: "pre-submission", title: "Review DEMO-DEN-03 before submission",
    description: "Compare the original and corrected drafts against the encounter and fictional eligibility response.",
    prompt: "Review the original and corrected revisions of DEMO-DEN-03. Show what changed and cite the evidence for each check.",
  },
  {
    id: "wf-verify-coverage", agent: "eligibility-verification", title: "Verify visit coverage",
    description: "Check the recorded payer response for the member, payer, service and visit date.",
    prompt: "Verify eligibility for DEMO-DEN-03 and identify the supporting evidence.",
  },
  {
    id: "wf-revcycle-status",
    agent: "medical-biller",
    title: "Full revenue-cycle status",
    description:
      "Review claim readiness, recorded eligibility, authorization queues, denials, and underpayments in one briefing.",
    expectedReports: ["pre-submission", "eligibility-verification", "prior-auth", "denials-appeals", "revenue-intelligence"],
    prompt: "Give me a read-only full revenue-cycle briefing from all five specialists. Ask pre-submission and eligibility-verification to review the original DEMO-DEN-03 draft and its recorded coverage evidence. Ask prior-auth about unresolved authorizations, denials-appeals about denied claims, and revenue-intelligence about remittance underpayments. Use the dates in the source records. Report blockers, amounts, and next steps for review. Identify unavailable results. Do not create drafts or initiate outreach.",
  },
  {
    id: "wf-pa-triage",
    agent: "prior-auth",
    title: "Triage prior-auth queue",
    description:
      "Classify each PA as 🔴 / 🟡 / 🟢, propose calls / emails for the 🔴s, hand denials back to the biller for appeal routing.",
    prompt: "Triage the prior-auth queue.",
  },
  {
    id: "wf-denial-classify",
    agent: "denials-appeals",
    title: "Classify open denials",
    description:
      "Walk the CO-50 / CO-197 / CO-16 / CO-45 taxonomy. Returns appealable rows, corrected resubmits, write-offs, and dollar exposure.",
    prompt: "Classify open denials as appealable vs write-off vs corrected resubmit.",
  },
  {
    id: "wf-draft-appeal",
    agent: "denials-appeals",
    title: "Draft a first-level appeal letter",
    description:
      "Cites the applicable sample policy, summarizes patient clinical course, and routes a draft_document into the Action Center for approval.",
    prompt: "Draft a first-level appeal letter for DEMO-DEN-01.",
  },
  {
    id: "wf-build-packet",
    agent: "denials-appeals",
    title: "Build appeals packet (with KB citations)",
    description:
      "Pulls cited guidelines and RCTs from the knowledge base, drafts the letter, and assembles a single packet routed to the Action Center.",
    prompt:
      "Build a full appeals packet for DEMO-DEN-01. List relevant docs from the knowledge base first, cite the ones that support a CO-50 medical-necessity argument, draft the letter, then assemble_appeals_packet.",
  },
];

interface KbDocMetadata {
  doc_id: string;
  title: string;
  content_type: "markdown" | "text" | "pdf";
  filename: string;
  source_url?: string;
  tags: string[];
  summary: string;
  byte_size: number;
  uploaded_at: string;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("FileReader returned non-string"));
        return;
      }
      // result is like "data:application/pdf;base64,JVBERi0..."
      const i = result.indexOf(",");
      resolve(i >= 0 ? result.slice(i + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error("FileReader returned non-string"));
        return;
      }
      resolve(reader.result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsText(file, "utf-8");
  });
}

function inferContentType(filename: string): "markdown" | "text" | "pdf" | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".txt")) return "text";
  if (lower.endsWith(".pdf")) return "pdf";
  return null;
}

interface CaseSummary {
  denial_id: string;
  status: string;
  event_count: number;
  first_event_ts: string;
  last_event_ts: string;
  payer?: string;
  amount_usd?: number;
  reason_code?: string;
  patient_ref?: string;
  last_summary: string;
}

interface DenialEvent {
  ts: string;
  denial_id: string;
  type: string;
  summary: string;
  agent_id?: string;
  action_id?: string;
  metadata?: Record<string, unknown>;
}

interface CaseDetail {
  denial_id: string;
  status: string;
  events: DenialEvent[];
}

const STATUS_PILL: Record<string, { label: string; className: string }> = {
  discovered: { label: "discovered", className: "bg-cream-100 text-ink-2" },
  drafting: { label: "drafting", className: "bg-[#F4C77B33] text-[#8A6500]" },
  awaiting_approval: {
    label: "awaiting approval",
    className: "bg-[#F4C77B55] text-[#8A6500]",
  },
  rejected: { label: "rejected", className: "bg-coral-deep/15 text-coral-deep" },
  approved: { label: "approved", className: "bg-[#5FB27A22] text-[#2D6B41]" },
  sent: { label: "sent", className: "bg-[#5FB27A33] text-[#2D6B41]" },
  awaiting_payer: {
    label: "awaiting payer",
    className: "bg-[#8BB0D633] text-[#1F4A78]",
  },
  won: { label: "won ✓", className: "bg-[#5FB27A] text-white" },
  lost: { label: "lost", className: "bg-coral-deep/30 text-coral-deep" },
  withdrawn: { label: "withdrawn", className: "bg-cream-200 text-ink-3" },
};

const EVENT_TYPE_COLOR: Record<string, string> = {
  discovered: "bg-cream-200 text-ink-2",
  triaged: "bg-[#F4C77B22] text-[#8A6500]",
  kb_doc_attached: "bg-[#8BB0D622] text-[#1F4A78]",
  letter_drafted: "bg-[#F4C77B22] text-[#8A6500]",
  packet_drafted: "bg-[#F4C77B33] text-[#8A6500]",
  packet_approved: "bg-[#5FB27A22] text-[#2D6B41]",
  packet_rejected: "bg-coral-deep/15 text-coral-deep",
  packet_sent: "bg-[#5FB27A33] text-[#2D6B41]",
  payer_response_received: "bg-[#8BB0D633] text-[#1F4A78]",
  appeal_outcome: "bg-ink-1 text-cream-50",
  note: "bg-cream-100 text-ink-3",
};

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function fmtDollars(n: number | undefined): string {
  if (typeof n !== "number") return "";
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
}

function CasesPanel() {
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Manual event form state — used to record payer responses + outcomes.
  const [showAddForm, setShowAddForm] = useState(false);
  const [newType, setNewType] = useState("payer_response_received");
  const [newSummary, setNewSummary] = useState("");
  const [newOutcome, setNewOutcome] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  async function loadCases() {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/denials-appeals/cases");
      const data = await r.json();
      setCases(data.cases ?? []);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function loadDetail(denial_id: string) {
    setDetailLoading(true);
    try {
      const r = await fetch(
        `/api/denials-appeals/cases/${encodeURIComponent(denial_id)}`
      );
      if (!r.ok) {
        setDetail(null);
        return;
      }
      const data = (await r.json()) as CaseDetail;
      setDetail(data);
    } catch {
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }

  useEffect(() => {
    loadCases();
  }, []);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId]);

  function resetAddForm() {
    setShowAddForm(false);
    setNewType("payer_response_received");
    setNewSummary("");
    setNewOutcome("");
    setAddError(null);
  }

  async function handleAddEvent() {
    if (!selectedId) return;
    if (!newSummary.trim()) {
      setAddError("Summary is required.");
      return;
    }
    setAdding(true);
    setAddError(null);
    try {
      const metadata: Record<string, unknown> = {};
      if (newType === "appeal_outcome") {
        if (!newOutcome) {
          setAddError("Pick an outcome (won, lost, withdrawn).");
          setAdding(false);
          return;
        }
        metadata.outcome = newOutcome;
      }
      const r = await fetch(
        `/api/denials-appeals/cases/${encodeURIComponent(selectedId)}/events`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: newType,
            summary: newSummary.trim(),
            metadata,
          }),
        }
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body.error) {
        setAddError(body.error || `HTTP ${r.status}`);
        return;
      }
      resetAddForm();
      await Promise.all([loadCases(), loadDetail(selectedId)]);
    } catch (err) {
      setAddError((err as Error).message);
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="mb-8">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-ink-1 flex items-center gap-1.5">
          <ListChecks size={14} className="text-ink-3" /> Cases — denial
          timeline
        </h2>
        <button
          onClick={loadCases}
          className="text-[11px] text-ink-3 hover:text-ink-1 inline-flex items-center gap-1"
        >
          <RefreshCw size={11} /> refresh
        </button>
      </div>
      <p className="text-[12px] text-ink-3 mb-3 leading-relaxed">
        One row per denial. Status updates automatically when the agent drafts
        a packet, or you approve / reject one in the Action Center. Add a
        manual event to record a payer response or final outcome.
      </p>

      {loading && <div className="text-[13px] text-ink-3">Loading cases…</div>}
      {error && (
        <div className="text-[13px] text-coral-deep">Error: {error}</div>
      )}

      {!loading && !error && cases.length === 0 && (
        <div className="rounded-lg border border-dashed border-line-soft p-6 text-center">
          <div className="text-[13px] text-ink-3">
            No denial cases yet. Cases are created automatically when the
            agent drafts an appeals packet, or when you log a manual event
            for a denial id.
          </div>
        </div>
      )}

      {cases.length > 0 && (
        <div className="grid gap-2">
          {cases.map((c) => {
            const isOpen = c.denial_id === selectedId;
            const pill =
              STATUS_PILL[c.status] ?? {
                label: c.status,
                className: "bg-cream-100 text-ink-2",
              };
            return (
              <div
                key={c.denial_id}
                className="rounded-lg border border-line-soft bg-white"
              >
                <button
                  onClick={() =>
                    setSelectedId(isOpen ? null : c.denial_id)
                  }
                  className="w-full flex items-start gap-3 p-3 text-left hover:bg-cream-50 transition-colors"
                >
                  {isOpen ? (
                    <ChevronDown size={14} className="text-ink-3 mt-0.5" />
                  ) : (
                    <ChevronRight size={14} className="text-ink-3 mt-0.5" />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline gap-2 flex-wrap">
                      <span className="font-medium text-[13.5px] text-ink-1 font-mono">
                        {c.denial_id}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10.5px] font-medium ${pill.className}`}
                      >
                        {pill.label}
                      </span>
                      {c.payer && (
                        <span className="text-[11.5px] text-ink-2">
                          {c.payer}
                        </span>
                      )}
                      {typeof c.amount_usd === "number" && (
                        <span className="text-[11.5px] text-ink-2">
                          {fmtDollars(c.amount_usd)}
                        </span>
                      )}
                      {c.reason_code && (
                        <span className="text-[10.5px] font-mono text-ink-3">
                          {c.reason_code}
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-ink-3 mt-0.5">
                      {c.last_summary}
                    </div>
                    <div className="text-[10.5px] text-ink-3 mt-1 flex items-center gap-2">
                      <Clock size={10} /> last updated{" "}
                      {fmtTime(c.last_event_ts)} · {c.event_count} event
                      {c.event_count === 1 ? "" : "s"}
                    </div>
                  </div>
                </button>

                {isOpen && (
                  <div className="border-t border-line-soft px-3 py-3 bg-cream-50">
                    {detailLoading && (
                      <div className="text-[12px] text-ink-3">
                        Loading timeline…
                      </div>
                    )}
                    {!detailLoading && detail && detail.denial_id === c.denial_id && (
                      <>
                        <ol className="space-y-2 mb-3">
                          {[...detail.events]
                            .sort((a, b) => a.ts.localeCompare(b.ts))
                            .map((ev, i) => {
                            const cls =
                              EVENT_TYPE_COLOR[ev.type] ??
                              "bg-cream-100 text-ink-3";
                            return (
                              <li
                                key={i}
                                className="flex items-start gap-2 text-[12px]"
                              >
                                <span
                                  className={`px-1.5 py-0.5 rounded font-mono text-[10px] whitespace-nowrap ${cls}`}
                                >
                                  {ev.type}
                                </span>
                                <div className="flex-1 min-w-0">
                                  <div className="text-ink-1 leading-relaxed">
                                    {ev.summary}
                                  </div>
                                  <div className="text-[10.5px] text-ink-3 mt-0.5 flex items-center gap-2 flex-wrap">
                                    <span>{fmtTime(ev.ts)}</span>
                                    {ev.agent_id && (
                                      <span className="font-mono">
                                        {ev.agent_id}
                                      </span>
                                    )}
                                    {ev.action_id && (
                                      <span className="font-mono">
                                        {ev.action_id}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </li>
                            );
                          })}
                        </ol>

                        {!showAddForm ? (
                          <button
                            onClick={() => setShowAddForm(true)}
                            className="inline-flex items-center gap-1 text-[11.5px] text-ink-3 hover:text-ink-1"
                          >
                            <Plus size={11} /> add event (payer response /
                            outcome)
                          </button>
                        ) : (
                          <div className="rounded-lg border border-line-soft bg-white p-3 mt-2">
                            <div className="flex items-center gap-2 mb-2 text-[12px] font-medium text-ink-1">
                              <Plus size={12} className="text-coral-deep" /> Add
                              event for {c.denial_id}
                            </div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mb-2">
                              <div>
                                <label className="block text-[11px] text-ink-3 mb-1">
                                  Type
                                </label>
                                <select
                                  value={newType}
                                  onChange={(e) => setNewType(e.target.value)}
                                  className="w-full px-2 py-1.5 text-[12.5px] rounded-md border border-line-soft bg-white"
                                >
                                  <option value="payer_response_received">
                                    payer_response_received
                                  </option>
                                  <option value="appeal_outcome">
                                    appeal_outcome
                                  </option>
                                  <option value="note">note</option>
                                  <option value="kb_doc_attached">
                                    kb_doc_attached
                                  </option>
                                </select>
                              </div>
                              {newType === "appeal_outcome" && (
                                <div>
                                  <label className="block text-[11px] text-ink-3 mb-1">
                                    Outcome
                                  </label>
                                  <select
                                    value={newOutcome}
                                    onChange={(e) =>
                                      setNewOutcome(e.target.value)
                                    }
                                    className="w-full px-2 py-1.5 text-[12.5px] rounded-md border border-line-soft bg-white"
                                  >
                                    <option value="">(select)</option>
                                    <option value="won">won</option>
                                    <option value="lost">lost</option>
                                    <option value="withdrawn">withdrawn</option>
                                  </select>
                                </div>
                              )}
                            </div>
                            <textarea
                              value={newSummary}
                              onChange={(e) => setNewSummary(e.target.value)}
                              placeholder="One-sentence summary (e.g. 'Payer requested progress note for the sample visit.')"
                              rows={2}
                              className="w-full px-2 py-1.5 text-[12.5px] rounded-md border border-line-soft bg-white resize-none mb-2"
                            />
                            {addError && (
                              <div className="text-[11.5px] text-coral-deep mb-2">
                                {addError}
                              </div>
                            )}
                            <div className="flex items-center gap-2">
                              <button
                                onClick={handleAddEvent}
                                disabled={adding || !newSummary.trim()}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-ink-1 text-cream-50 hover:bg-ink-2 disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                {adding ? (
                                  <>
                                    <RefreshCw
                                      size={11}
                                      className="animate-spin"
                                    />{" "}
                                    Adding…
                                  </>
                                ) : (
                                  <>
                                    <Plus size={11} /> Add event
                                  </>
                                )}
                              </button>
                              <button
                                onClick={resetAddForm}
                                className="text-[11.5px] text-ink-3 hover:text-ink-1"
                              >
                                cancel
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function KbPanel() {
  const [docs, setDocs] = useState<KbDocMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Upload form state
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [tagsRaw, setTagsRaw] = useState("");
  const [summary, setSummary] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/denials-appeals/kb");
      const data = await r.json();
      setDocs(data.docs ?? []);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function resetForm() {
    setFile(null);
    setTitle("");
    setSourceUrl("");
    setTagsRaw("");
    setSummary("");
    setUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function onFileChange(f: File | null) {
    setFile(f);
    setUploadError(null);
    setUploadSuccess(null);
    if (f && !title.trim()) {
      // Default the title to the filename without extension.
      const base = f.name.replace(/\.[^.]+$/, "");
      setTitle(base);
    }
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) onFileChange(dropped);
  }

  async function handleUpload() {
    setUploadSuccess(null);
    if (!file) {
      setUploadError(
        "Pick a file first — drop a .md / .txt / .pdf into the box above, or click it to choose."
      );
      return;
    }
    const content_type = inferContentType(file.name);
    if (!content_type) {
      setUploadError(
        `Unsupported file type "${file.name.split(".").pop()}" — use .md, .txt, or .pdf.`
      );
      return;
    }
    if (!title.trim()) {
      setUploadError("Title is required.");
      return;
    }
    if (content_type === "pdf" && !summary.trim()) {
      setUploadError(
        "PDFs need a written Summary so the agent has something to cite (no server-side text extraction)."
      );
      return;
    }
    setUploading(true);
    setUploadError(null);
    try {
      const encoding: "utf8" | "base64" =
        content_type === "pdf" ? "base64" : "utf8";
      const content =
        encoding === "base64"
          ? await readFileAsBase64(file)
          : await readFileAsText(file);

      const r = await fetch("/api/denials-appeals/kb", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim() || file.name,
          content_type,
          filename: file.name,
          source_url: sourceUrl.trim() || undefined,
          tags: tagsRaw
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
          summary: summary.trim(),
          content,
          encoding,
        }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body.error) {
        setUploadError(body.error || `HTTP ${r.status}`);
        return;
      }
      const savedTitle = title.trim() || file.name;
      const savedDocId = (body as { doc_id?: string }).doc_id ?? "";
      setUploadSuccess(
        `Uploaded "${savedTitle}"${savedDocId ? ` (doc_id: ${savedDocId})` : ""}.`
      );
      resetForm();
      await load();
      // Auto-clear the success banner after a few seconds.
      setTimeout(() => setUploadSuccess(null), 6000);
    } catch (err) {
      setUploadError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function handleDelete(doc_id: string) {
    if (!confirm(`Delete "${doc_id}"? This is permanent.`)) return;
    try {
      const r = await fetch(
        `/api/denials-appeals/kb/${encodeURIComponent(doc_id)}`,
        { method: "DELETE" }
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        alert(`Delete failed: ${body.error ?? `HTTP ${r.status}`}`);
        return;
      }
      await load();
    } catch (err) {
      alert(`Delete failed: ${(err as Error).message}`);
    }
  }

  const inferredType = file ? inferContentType(file.name) : null;

  return (
    <div className="mb-8">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-ink-1 flex items-center gap-1.5">
          <BookOpen size={14} className="text-ink-3" /> Knowledge base —
          guidelines, payer policies, RCTs
        </h2>
        <button
          onClick={load}
          className="text-[11px] text-ink-3 hover:text-ink-1 inline-flex items-center gap-1"
        >
          <RefreshCw size={11} /> refresh
        </button>
      </div>
      <p className="text-[12px] text-ink-3 mb-3 leading-relaxed">
        Uploaded docs are read by the Denials & Appeals specialist when
        drafting an appeals packet — it cites by title + source URL. PDFs
        aren't text-extracted on the server, so for PDFs the
        <span className="font-medium"> founder-written summary </span>
        is what the agent quotes from. Markdown / text are read in full.
      </p>

      {/* Upload form */}
      <div className="mb-4 rounded-lg border border-line-soft bg-white p-4">
        <div className="flex items-center gap-2 mb-2 text-[13px] font-medium text-ink-1">
          <Upload size={14} className="text-coral-deep" /> Upload a document
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="md:col-span-2">
            <label className="block text-[11px] text-ink-3 mb-1">
              File (.md, .txt, .pdf) <span className="text-coral-deep">*</span>
            </label>
            {/* Hidden native input — surfaced via the drag-drop zone below. */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".md,.markdown,.txt,.pdf"
              onChange={(e) => onFileChange(e.target.files?.[0] ?? null)}
              className="hidden"
            />
            {!file ? (
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={onDrop}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={`flex flex-col items-center justify-center w-full px-4 py-6 rounded-lg border-2 border-dashed cursor-pointer transition-colors ${
                  dragOver
                    ? "border-coral-deep bg-coral-deep/5"
                    : "border-line-soft bg-cream-50 hover:border-coral-deep/60 hover:bg-coral-deep/5"
                }`}
              >
                <Upload size={20} className="text-coral-deep mb-2" />
                <p className="text-[13px] text-ink-1 font-medium">
                  Drop a file here, or click to choose
                </p>
                <p className="text-[11px] text-ink-3 mt-1">
                  .md / .txt up to ~10 MB · .pdf up to ~10 MB (summary required)
                </p>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border border-line-soft bg-cream-50">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <FileText size={14} className="text-coral-deep shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[12.5px] text-ink-1 font-medium truncate">
                      {file.name}
                    </div>
                    <div className="text-[10.5px] text-ink-3 font-mono">
                      {formatBytes(file.size)} ·{" "}
                      {inferredType ?? "unsupported type"}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => onFileChange(null)}
                  title="Remove file"
                  className="text-ink-3 hover:text-coral-deep p-1"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            )}
          </div>
          <div>
            <label className="block text-[11px] text-ink-3 mb-1">Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Fictional therapy policy §2"
              className="w-full px-3 py-1.5 text-[13px] rounded-md border border-line-soft bg-white focus:outline-none focus:border-ink-3"
            />
          </div>
          <div>
            <label className="block text-[11px] text-ink-3 mb-1">
              Source URL (optional)
            </label>
            <input
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://example.org/sample-policy"
              className="w-full px-3 py-1.5 text-[13px] rounded-md border border-line-soft bg-white focus:outline-none focus:border-ink-3"
            />
          </div>
          <div>
            <label className="block text-[11px] text-ink-3 mb-1">
              Tags (comma separated)
            </label>
            <input
              type="text"
              value={tagsRaw}
              onChange={(e) => setTagsRaw(e.target.value)}
              placeholder="sample-policy, co-50, therapy"
              className="w-full px-3 py-1.5 text-[13px] rounded-md border border-line-soft bg-white focus:outline-none focus:border-ink-3 font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-ink-3 mb-1">
              Summary {inferredType === "pdf" && "(required for PDF)"}
            </label>
            <input
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="One-line description of what this doc supports."
              className="w-full px-3 py-1.5 text-[13px] rounded-md border border-line-soft bg-white focus:outline-none focus:border-ink-3"
            />
          </div>
        </div>
        {uploadError && (
          <div className="mt-3 px-3 py-2 rounded-md bg-coral-deep/10 border border-coral-deep/30 text-[12px] text-coral-deep">
            {uploadError}
          </div>
        )}
        {uploadSuccess && (
          <div className="mt-3 px-3 py-2 rounded-md bg-[#5FB27A22] border border-[#5FB27A55] text-[12px] text-[#2D6B41]">
            ✓ {uploadSuccess}
          </div>
        )}
        <div className="mt-3 flex items-center gap-2">
          <button
            onClick={handleUpload}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12.5px] font-medium bg-ink-1 text-cream-50 hover:bg-ink-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {uploading ? (
              <>
                <RefreshCw size={12} className="animate-spin" /> Uploading…
              </>
            ) : (
              <>
                <Upload size={12} /> Upload
              </>
            )}
          </button>
          {(file || title || summary) && !uploading && (
            <button
              onClick={resetForm}
              className="text-[11.5px] text-ink-3 hover:text-ink-1"
            >
              clear
            </button>
          )}
        </div>
      </div>

      {/* Doc list */}
      {loading && <div className="text-[13px] text-ink-3">Loading docs…</div>}
      {error && (
        <div className="text-[13px] text-coral-deep">Error: {error}</div>
      )}
      {!loading && !error && docs.length === 0 && (
        <div className="rounded-lg border border-dashed border-line-soft p-6 text-center">
          <div className="text-[13px] text-ink-3">
            Knowledge base is empty. Upload a sample policy clause, payer policy
            bulletin, or evidence summary to anchor your appeals.
          </div>
        </div>
      )}
      {docs.length > 0 && (
        <div className="grid gap-2">
          {docs.map((doc) => (
            <div
              key={doc.doc_id}
              className="rounded-lg border border-line-soft bg-white p-3 flex items-start gap-3"
            >
              <FileText
                size={16}
                className={
                  doc.content_type === "pdf"
                    ? "text-coral-deep mt-0.5"
                    : "text-ink-3 mt-0.5"
                }
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <div className="font-medium text-[13.5px] text-ink-1">
                    {doc.title}
                  </div>
                  <span className="px-1.5 py-0.5 rounded bg-cream-100 text-[10px] font-mono text-ink-3">
                    {doc.content_type}
                  </span>
                  <span className="text-[10.5px] text-ink-3">
                    {formatBytes(doc.byte_size)}
                  </span>
                </div>
                <div className="text-[11px] text-ink-3 font-mono">
                  {doc.doc_id} · {doc.filename}
                </div>
                {doc.summary && (
                  <p className="text-[12px] text-ink-2 mt-1 leading-relaxed">
                    {doc.summary}
                  </p>
                )}
                <div className="mt-1 flex items-center gap-3 text-[10.5px] text-ink-3 flex-wrap">
                  {doc.source_url && (
                    <a
                      href={doc.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 hover:text-ink-1"
                    >
                      <LinkIcon size={10} /> source
                    </a>
                  )}
                  {doc.tags.length > 0 && (
                    <span className="font-mono">
                      tags: {doc.tags.join(", ")}
                    </span>
                  )}
                  <span>
                    uploaded {new Date(doc.uploaded_at).toLocaleString()}
                  </span>
                </div>
              </div>
              <button
                onClick={() => handleDelete(doc.doc_id)}
                title="Delete"
                className="p-1.5 text-ink-3 hover:text-coral-deep transition-colors"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function MedicalBillerView() {
  const [activeAgent, setActiveAgent] = useState<SubAgent>("medical-biller");

  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(true);
  const [skillsError, setSkillsError] = useState<string | null>(null);

  const [askInput, setAskInput] = useState("");
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState<AskResult | AskError | null>(null);

  async function loadSkills(agent: SubAgent) {
    setSkillsLoading(true);
    setSkillsError(null);
    try {
      const r = await fetch(`/api/${agent}/skills`);
      const data = await r.json();
      setSkills(data.skills ?? []);
    } catch (err) {
      setSkillsError((err as Error).message);
    } finally {
      setSkillsLoading(false);
    }
  }

  useEffect(() => {
    setAskResult(null);
    loadSkills(activeAgent);
  }, [activeAgent]);

  async function ask(agent: SubAgent, question: string, expectedReports?: SubAgent[]) {
    const q = question.trim();
    if (!q || asking) return;
    setAsking(true);
    setAskResult(null);
    try {
      const r = await fetch(`/api/${agent}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          caller: "founder",
          correlation_id: `corr_mb_${Date.now()}`,
          depth: 1,
        }),
      });
      const data = await r.json();
      if (!r.ok || data.error) {
        setAskResult({ ok: false, error: data.error || `HTTP ${r.status}` });
        return;
      }
      const calls: AskResult["tools_called"] = data.tools_called ?? [];
      setAskResult({
        ok: true,
        missingReports: expectedReports?.filter(id =>
          !calls.some(call => call.name === "ask_agent" && call.ok && call.delegated_to === id)
        ).map(id => SUB_AGENTS.find(agent => agent.id === id)?.label ?? id),
        answer:
          data.answer ||
          "(agent returned no text — check the Action Center for any drafts)",
        tools_called: calls,
        latency_ms: data.latency_ms || 0,
      });
      setAskInput("");
    } catch (err) {
      setAskResult({ ok: false, error: (err as Error).message });
    } finally {
      setAsking(false);
    }
  }

  function runSkill(skill: Skill) {
    const prompt = skill.example_q?.trim() || `Use the ${skill.name} skill.`;
    ask(activeAgent, prompt);
  }

  async function runWorkflow(wf: Workflow) {
    setActiveAgent(wf.agent);
    if (wf.agent !== "pre-submission" && wf.agent !== "eligibility-verification") {
      return ask(wf.agent, wf.prompt, wf.expectedReports);
    }
    setAsking(true);
    setAskResult(null);
    const started = performance.now();
    try {
      const revisions = wf.agent === "pre-submission" ? ["original", "corrected"] : ["original"];
      const reports = await Promise.allSettled(revisions.map(async revision => {
        const response = await fetch(`/api/${wf.agent}/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ case_id: "DEMO-DEN-03", revision }),
        });
        if (!response.ok) throw new Error(`Review failed (HTTP ${response.status})`);
        const report = await response.json();
        const findings = report.checks.map((check: {
          field: string; observed: string; evidence: string[]; status: string;
          requirement?: string; expected?: string; next_step: string | null;
        }) => [
          `${check.field} — ${check.status === "passed" ? "Passed" : "Needs review"}`,
          check.requirement, `Observed: ${check.observed}`, check.expected && `Expected: ${check.expected}`,
          `Evidence: ${check.evidence.join(", ")}`, check.next_step,
        ].filter(Boolean).join("\n"));
        return [`${report.claim_id} · ${revision} draft · ${report.status.replaceAll("_", " ")}`, ...findings].join("\n\n");
      }));
      const findings: string[] = [];
      const reviewErrors: string[] = [];
      reports.forEach((report, index) => {
        if (report.status === "fulfilled") findings.push(report.value);
        else {
          const reason = report.reason instanceof Error ? report.reason.message : "Request failed";
          reviewErrors.push(`${revisions[index]} draft review unavailable (${reason}). Run the review again to retry.`);
        }
      });
      if (findings.length === 0) {
        setAskResult({ ok: false, error: reviewErrors.join(" ") });
      } else {
        setAskResult({ ok: true, answer: findings.join("\n\n"), reviewErrors, tools_called: [], latency_ms: Math.round(performance.now() - started) });
      }
    } catch (err) {
      setAskResult({ ok: false, error: (err as Error).message });
    } finally {
      setAsking(false);
    }
  }

  const activeBlurb = SUB_AGENTS.find((a) => a.id === activeAgent)?.blurb ?? "";

  return (
    <div className="px-8 py-6 max-w-[1100px]">
      <header className="mb-6">
        <h1 className="text-[22px] font-semibold text-ink-1 tracking-tight mb-1">
          Medical Biller — Skills & Workflows
        </h1>
        <p className="text-[13px] text-ink-3 leading-relaxed max-w-[640px]">
          Run prior-auth and denials/appeals workflows. Drafts and proposals
          land in the Action Center for your approval — nothing auto-sends.
        </p>
      </header>

      {/* Workflows */}
      <div className="mb-2 flex items-center gap-1.5">
        <h2 className="text-[14px] font-semibold text-ink-1 flex items-center gap-1.5">
          <Workflow size={14} className="text-ink-3" /> Workflows
        </h2>
      </div>
      <div className="grid grid-cols-2 gap-3 mb-8">
        {WORKFLOWS.map((wf) => (
          <div
            key={wf.id}
            className="rounded-lg border border-line-soft bg-white p-4 flex flex-col"
          >
            <div className="flex items-start justify-between gap-3 mb-1.5">
              <div className="font-medium text-[13.5px] text-ink-1 leading-tight">
                {wf.title}
              </div>
              <span className="px-1.5 py-0.5 rounded bg-cream-100 text-[10.5px] font-mono text-ink-3 whitespace-nowrap">
                {wf.agent}
              </span>
            </div>
            <p className="text-[12px] text-ink-3 leading-relaxed mb-3 flex-1">
              {wf.description}
            </p>
            <button
              onClick={() => runWorkflow(wf)}
              disabled={asking}
              className="self-start inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-ink-1 text-cream-50 hover:bg-ink-2 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <Play size={11} /> Run
            </button>
          </div>
        ))}
      </div>

      {/* Sub-agent tabs */}
      <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-line-soft">
        {SUB_AGENTS.map((a) => {
          const active = a.id === activeAgent;
          return (
            <button
              key={a.id}
              onClick={() => setActiveAgent(a.id)}
              className={`px-3 py-2 text-[12.5px] font-medium border-b-2 -mb-px transition-colors ${
                active
                  ? "border-coral-deep text-ink-1"
                  : "border-transparent text-ink-3 hover:text-ink-1"
              }`}
            >
              {a.label}
            </button>
          );
        })}
      </div>
      <p className="text-[12px] text-ink-3 mb-5">{activeBlurb}</p>
      {activeAgent === "eligibility-verification" && <LiveEligibility />}

      {/* Cases + Knowledge base — only on the Denials & Appeals tab */}
      {activeAgent === "denials-appeals" && <CasesPanel />}
      {activeAgent === "denials-appeals" && <KbPanel />}

      {/* Ask input */}
      <div className="mb-6 rounded-lg border border-line-soft bg-white p-4">
        <div className="flex items-center gap-2 mb-2 text-[13px] font-medium text-ink-1">
          <Sparkles size={14} className="text-coral-deep" />
          Ask {SUB_AGENTS.find((a) => a.id === activeAgent)?.label}
        </div>
        <p className="text-[12px] text-ink-3 mb-3 leading-relaxed">
          Free-form request. Try{" "}
          <span className="font-mono text-ink-2">
            {activeAgent === "pre-submission" || activeAgent === "eligibility-verification"
              ? "Check the original draft for DEMO-DEN-03."
              : activeAgent === "denials-appeals"
              ? `"Draft an appeal for DEMO-DEN-01 using the supplied sample policy."`
              : activeAgent === "prior-auth"
                ? `"Which prior auths are stale (>14 days no response)?"`
                : `"Full revenue-cycle status this week."`}
          </span>
        </p>
        <div className="flex items-start gap-2">
          <textarea
            value={askInput}
            onChange={(e) => setAskInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                ask(activeAgent, askInput);
              }
            }}
            placeholder={`Describe what you want ${
              SUB_AGENTS.find((a) => a.id === activeAgent)?.label
            } to do...`}
            disabled={asking}
            rows={2}
            className="flex-1 px-3 py-2 text-[13px] rounded-md border border-line-soft bg-white focus:outline-none focus:border-ink-3 resize-none disabled:bg-cream-50 disabled:text-ink-3"
          />
          <button
            onClick={() => ask(activeAgent, askInput)}
            disabled={asking || !askInput.trim()}
            title="⌘+Enter to send"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-[13px] font-medium bg-ink-1 text-cream-50 hover:bg-ink-2 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
          >
            {asking ? (
              <>
                <RefreshCw size={14} className="animate-spin" /> Running…
              </>
            ) : (
              <>
                <Send size={14} /> Run
              </>
            )}
          </button>
        </div>
      </div>

      {/* Last reply */}
      {askResult && (
        <div className="mb-6 rounded-lg border border-line-soft bg-white p-4">
          {!askResult.ok ? (
            <div className="text-[12.5px] text-coral-deep">{askResult.error}</div>
          ) : (
            <>
              <div className="flex items-center gap-2 mb-2 text-[11.5px] text-ink-3">
                <CheckCircle2 size={11} className="text-[#5FB27A]" />
                <span>
                  {Math.round(askResult.latency_ms / 100) / 10}s ·{" "}
                  {askResult.tools_called.length} tool call
                  {askResult.tools_called.length === 1 ? "" : "s"}
                </span>
                {askResult.tools_called.some(
                  (t) => t.name === "propose_action"
                ) && (
                  <span className="px-1.5 py-0.5 rounded bg-[#5FB27A22] text-[#2D6B41] text-[10.5px] font-medium">
                    drafts in Action Center
                  </span>
                )}
                {askResult.tools_called.some((t) => t.name === "ask_agent") && (
                  <span className="px-1.5 py-0.5 rounded bg-coral-deep/10 text-coral-deep text-[10.5px] font-medium">
                    delegated ×
                    {
                      askResult.tools_called.filter((t) => t.name === "ask_agent")
                        .length
                    }
                  </span>
                )}
              </div>
              {askResult.reviewErrors?.map(message => (
                <p key={message} role="status" className="mb-2 text-[12.5px] text-coral-deep">{message}</p>
              ))}
              {Boolean(askResult.missingReports?.length) && (
                <p role="status" className="mb-2 text-[12.5px] text-coral-deep">
                  Incomplete briefing. Missing reports from {askResult.missingReports?.join(", ")}.
                </p>
              )}
              <div className="text-[12.5px] text-ink-1 whitespace-pre-wrap leading-relaxed">
                {askResult.answer}
              </div>
              {askResult.tools_called.length > 0 && (
                <details className="mt-3 group">
                  <summary className="cursor-pointer text-[11px] text-ink-3 hover:text-ink-1">
                    show tool calls
                  </summary>
                  <ul className="mt-1.5 space-y-0.5 text-[11px] text-ink-3 font-mono">
                    {askResult.tools_called.map((t, i) => (
                      <li key={i}>
                        {t.ok === false ? "✗" : "·"} {t.name}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      )}

      {/* Skills list */}
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[14px] font-semibold text-ink-1 flex items-center gap-1.5">
          <Lightbulb size={14} className="text-ink-3" /> Skills (
          {SUB_AGENTS.find((a) => a.id === activeAgent)?.label})
        </h2>
        <button
          onClick={() => loadSkills(activeAgent)}
          className="text-[11px] text-ink-3 hover:text-ink-1 inline-flex items-center gap-1"
        >
          <RefreshCw size={11} /> refresh
        </button>
      </div>

      {skillsLoading && (
        <div className="text-[13px] text-ink-3">Loading skills…</div>
      )}
      {skillsError && (
        <div className="text-[13px] text-coral-deep">Error: {skillsError}</div>
      )}

      {!skillsLoading && !skillsError && skills.length === 0 && (
        <div className="rounded-lg border border-dashed border-line-soft p-6 text-center">
          <div className="text-[13px] text-ink-3">
            No active skills loaded for{" "}
            <span className="font-mono">{activeAgent}</span>. Skills live in{" "}
            <code className="font-mono">
              server/{activeAgent.replace("-", "_")}/skills/library/
            </code>
            .
          </div>
        </div>
      )}

      {skills.length > 0 && (
        <div className="grid gap-3">
          {skills.map((skill) => (
            <div
              key={skill.id}
              className="rounded-lg border border-line-soft bg-white p-4"
            >
              <div className="flex items-start justify-between gap-4 mb-2">
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-[14px] text-ink-1 mb-0.5">
                    {skill.name}
                  </div>
                  <div className="text-[11px] text-ink-3 font-mono">
                    {skill.id}
                  </div>
                </div>
                <button
                  onClick={() => runSkill(skill)}
                  disabled={asking}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-cream-100 text-ink-1 hover:bg-cream-200 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Play size={11} /> Run
                </button>
              </div>
              {skill.example_q && (
                <p className="text-[12px] text-ink-2 italic mb-2">
                  "{skill.example_q}"
                </p>
              )}
              <details className="group">
                <summary className="cursor-pointer text-[11px] text-ink-3 hover:text-ink-1">
                  show instruction
                </summary>
                <div className="mt-1.5 p-2.5 bg-cream-50 rounded text-[11.5px] text-ink-2 whitespace-pre-wrap leading-relaxed">
                  {skill.instruction}
                </div>
              </details>
              <div className="mt-2 flex items-center gap-3 text-[10.5px] text-ink-3">
                <span>{skill.uses} uses</span>
                <span>·</span>
                <span>
                  {skill.avg_rating !== null
                    ? `★ ${skill.avg_rating.toFixed(1)}`
                    : "no ratings"}
                </span>
                <span>·</span>
                <span className="font-mono">
                  triggers: {skill.trigger_keywords.slice(0, 5).join(", ")}
                  {skill.trigger_keywords.length > 5 && "…"}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
