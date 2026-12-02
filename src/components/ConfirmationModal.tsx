import { useState, useEffect, useRef } from "react";
import { X, Check, AlertTriangle, Copy, FileDown } from "lucide-react";
import type { PendingAction } from "./useActionCenter";

interface ConfirmationModalProps {
  action: PendingAction;
  onApprove: (phrase?: string) => void;
  onReject: () => void;
  onClose: () => void;
}

function DocumentPreview({ content }: { content: string }) {
  return (
    <div className="bg-cream-50 border border-line-soft rounded-2xl p-4 max-h-[400px] overflow-y-auto">
      <pre className="text-[13px] text-ink whitespace-pre-wrap font-sans leading-relaxed">
        {content}
      </pre>
    </div>
  );
}

function EmailPreview({ content }: { content: string }) {
  // Parse first; render outside the try so JSX construction isn't wrapped
  // in try/catch (render errors aren't catchable there anyway).
  let data: { to?: string; cc?: string; subject?: string; body?: string };
  try {
    data = JSON.parse(content);
  } catch {
    return <DocumentPreview content={content} />;
  }
  return (
    <div className="bg-white border border-line-soft rounded-2xl overflow-hidden">
      <div className="px-4 py-3 border-b border-line-soft space-y-1 bg-cream-50">
        <div className="text-[12.5px]">
          <span className="text-ink-3">To: </span>
          <span className="text-ink">{data.to}</span>
        </div>
        {data.cc && (
          <div className="text-[12.5px]">
            <span className="text-ink-3">CC: </span>
            <span className="text-ink">{data.cc}</span>
          </div>
        )}
        <div className="text-[12.5px]">
          <span className="text-ink-3">Subject: </span>
          <span className="text-ink font-medium">{data.subject}</span>
        </div>
      </div>
      <div className="px-4 py-3 max-h-[300px] overflow-y-auto">
        <pre className="text-[12.5px] text-ink whitespace-pre-wrap font-sans leading-relaxed">
          {data.body}
        </pre>
      </div>
    </div>
  );
}

function MessagePreview({ content }: { content: string }) {
  let data: { channel?: string; message?: string };
  try {
    data = JSON.parse(content);
  } catch {
    return <DocumentPreview content={content} />;
  }
  return (
    <div className="bg-white border border-line-soft rounded-2xl p-4">
      <div className="flex items-center gap-2 mb-3">
        <span className="eyebrow" style={{ color: "#8A95A3" }}>
          Channel:
        </span>
        <span className="text-[12px] text-ink font-medium">{data.channel}</span>
      </div>
      <div className="bg-cream-50 rounded-xl px-3.5 py-2.5 text-[13px] text-ink border border-line-soft">
        {data.message}
      </div>
    </div>
  );
}

function CalendarPreview({ content }: { content: string }) {
  let data: {
    title?: string;
    duration_minutes?: number;
    attendees?: string[];
    proposed_slots?: string[];
    description?: string;
  };
  try {
    data = JSON.parse(content);
  } catch {
    return <DocumentPreview content={content} />;
  }
  return (
    <div className="bg-white border border-line-soft rounded-2xl p-4">
      <h4
        className="font-display text-ink mb-3"
        style={{ fontSize: 20, letterSpacing: "-0.015em" }}
      >
        {data.title}
      </h4>
      <div className="space-y-1 text-[12.5px] text-ink-2">
        <div>Duration: {data.duration_minutes} minutes</div>
        <div>Attendees: {data.attendees?.join(", ") || "None specified"}</div>
        {Array.isArray(data.proposed_slots) && data.proposed_slots.length > 0 && (
          <div>Proposed times: {data.proposed_slots.join(", ")}</div>
        )}
        {data.description && <div>Note: {data.description}</div>}
      </div>
    </div>
  );
}

function WorkflowPreview({ content }: { content: string }) {
  return (
    <div className="bg-cream-50 border border-line-soft rounded-2xl p-4 max-h-[400px] overflow-y-auto">
      <pre className="text-[13px] text-ink whitespace-pre-wrap font-sans leading-relaxed">
        {content}
      </pre>
    </div>
  );
}

export default function ConfirmationModal({
  action,
  onApprove,
  onReject,
  onClose,
}: ConfirmationModalProps) {
  const [phrase, setPhrase] = useState("");
  const [countdown, setCountdown] = useState<number | null>(null);

  const approvalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (approvalTimer.current !== null) clearTimeout(approvalTimer.current);
  }, []);

  const needsPhrase = action.requires_typed_confirmation;
  const phraseMatch =
    !needsPhrase ||
    phrase.toLowerCase() === action.confirmation_phrase?.toLowerCase();

  // Handle critical countdown after approval
  useEffect(() => {
    if (countdown !== null && countdown > 0) {
      const timer = setTimeout(() => setCountdown(countdown - 1), 1000);
      return () => clearTimeout(timer);
    }
  }, [countdown]);

  function handleApprove() {
    if (action.risk_level === "critical") {
      setCountdown(10);
      approvalTimer.current = setTimeout(() => {
        onApprove(needsPhrase ? phrase : undefined);
      }, 10000);
    } else {
      onApprove(needsPhrase ? phrase : undefined);
    }
  }

  function handleCopy() {
    navigator.clipboard.writeText(action.preview.content);
  }

  // Render preview based on type
  function renderPreview() {
    const { type, content } = action.preview;
    switch (type) {
      case "document":
        return <DocumentPreview content={content} />;
      case "email":
        return <EmailPreview content={content} />;
      case "message":
        return <MessagePreview content={content} />;
      case "calendar_event":
        return <CalendarPreview content={content} />;
      case "workflow_plan":
        return <WorkflowPreview content={content} />;
      default:
        return <DocumentPreview content={content} />;
    }
  }

  return (
    <div role="dialog" aria-label="Review action" aria-modal="true" className="fixed inset-0 z-[60] flex items-center justify-center bg-[rgba(38,48,63,0.5)] backdrop-blur-sm">
      <div className="bg-white rounded-2xl shadow-cindra w-[580px] max-h-[85vh] flex flex-col border border-line-soft">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-line-soft">
          <div>
            <div className="eyebrow mb-1">Approval required</div>
            <h3
              className="font-display text-ink"
              style={{ fontSize: 24, letterSpacing: "-0.02em", lineHeight: 1.1 }}
            >
              {action.action_type
                .replace(/_/g, " ")
                .replace(/\b\w/g, (c) => c.toUpperCase())}
            </h3>
            <p className="text-[12.5px] text-ink-2 mt-1">{action.summary}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close preview"
            className="p-1.5 text-ink-3 hover:text-ink cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Preview content */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {renderPreview()}

          {/* Copy / Download buttons */}
          <div className="flex items-center gap-2 mt-4">
            <button
              onClick={handleCopy}
              className="flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] text-ink-2 hover:text-ink border border-line-soft bg-white hover:bg-cream-50 rounded-full transition-colors cursor-pointer"
            >
              <Copy size={12} />
              Copy
            </button>
            {action.action_type === "draft_document" && typeof action.preview.metadata?.denial_id === "string" && (
              <a
                href={`/api/denials-appeals/packets/${encodeURIComponent(action.action_id)}/pdf`}
                download
                className="flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] text-ink-2 hover:text-ink border border-line-soft bg-white hover:bg-cream-50 rounded-full"
              >
                <FileDown size={12} />
                Download PDF
              </a>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-line-soft bg-cream-50">
          {/* Critical countdown */}
          {countdown !== null && countdown > 0 && (
            <div className="mb-3">
              <div className="flex items-center gap-2 text-[12.5px] text-coral-deep mb-2">
                <AlertTriangle size={14} />
                Executing in {countdown}s…
              </div>
              <div className="w-full bg-white rounded-full h-1.5 border border-line-soft overflow-hidden">
                <div
                  className="bg-coral-deep h-full rounded-full transition-all"
                  style={{ width: `${(countdown / 10) * 100}%` }}
                />
              </div>
              <button
                onClick={() => {
                  onClose();
                }}
                className="mt-2 text-[12px] text-coral-deep hover:underline cursor-pointer"
              >
                Cancel Execution
              </button>
            </div>
          )}

          {/* Typed confirmation for high/critical */}
          {needsPhrase && countdown === null && (
            <div className="mb-3">
              <label className="text-[11.5px] text-ink-2 block mb-1.5">
                Type <span className="font-mono text-ink">“{action.confirmation_phrase}”</span> to confirm
              </label>
              <input
                type="text"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                className="w-full px-4 py-2 text-[13.5px] border border-line-soft rounded-full bg-white focus:outline-none focus:border-coral-deep focus:ring-2 focus:ring-coral-deep/15"
                placeholder={action.confirmation_phrase || ""}
              />
            </div>
          )}

          {countdown === null && (
            <div className="flex items-center gap-2 justify-end">
              <button
                onClick={onReject}
                className="px-4 py-2 text-[12.5px] text-ink-2 hover:text-ink border border-line-soft bg-white rounded-full transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleApprove}
                disabled={!phraseMatch}
                className="flex items-center gap-1.5 px-5 py-2 text-[12.5px] bg-ink text-white rounded-full hover:bg-navy-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Check size={13} />
                Approve
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
