import { useState, useEffect } from "react";
import { Clock, Eye, Check, XIcon, AlertTriangle } from "lucide-react";
import type { PendingAction, CompletedAction } from "./useActionCenter";

const RISK_COLORS = {
  low: "bg-[#B8C9B233] text-[#3E8558] border border-[#B8C9B266]",
  medium: "bg-[#F4C77B33] text-[#8A6423] border border-[#F4C77B66]",
  high: "bg-coral-deep/15 text-coral-deep border border-coral-deep/30",
  critical: "bg-coral-deep/25 text-coral-deep border border-coral-deep/50",
};

function TimeRemaining({ expiresAt }: { expiresAt: string }) {
  const [remaining, setRemaining] = useState("");

  useEffect(() => {
    const update = () => {
      const diff = new Date(expiresAt).getTime() - Date.now();
      if (diff <= 0) {
        setRemaining("Expired");
        return;
      }
      const mins = Math.floor(diff / 60000);
      const secs = Math.floor((diff % 60000) / 1000);
      setRemaining(`${mins}:${String(secs).padStart(2, "0")}`);
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [expiresAt]);

  return (
    <span className="flex items-center gap-1 text-[11px] font-mono text-ink-3">
      <Clock size={11} />
      {remaining}
    </span>
  );
}

export function PendingActionCard({
  action,
  onPreview,
  onApprove,
  onReject,
}: {
  action: PendingAction;
  onPreview: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const [previewed, setPreviewed] = useState(false);

  return (
    <div role="group" aria-label={action.summary} className="border border-line-soft rounded-2xl p-3.5 mb-2.5 bg-white shadow-cindra-sm">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1.5 flex-wrap">
            <span
              className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${RISK_COLORS[action.risk_level]}`}
            >
              {action.risk_level}
            </span>
            <span className="text-[10.5px] font-mono text-ink-3">
              {action.action_type.replace(/_/g, " ")}
            </span>
          </div>
          <p className="text-[13px] text-ink leading-snug">
            {action.summary}
          </p>
        </div>
        {action.expires_at && <TimeRemaining expiresAt={action.expires_at} />}
      </div>

      {/* Executing countdown */}
      {action.status.startsWith("executing_in_") && (
        <div className="mb-3 px-2.5 py-1.5 bg-coral-deep/10 border border-coral-deep/30 rounded-xl text-[12px] text-coral-deep flex items-center gap-1.5">
          <AlertTriangle size={13} />
          Executing in {action.status.split("_").pop()}s…
        </div>
      )}

      <div className="flex items-center gap-2">
        <button
          onClick={() => {
            setPreviewed(true);
            onPreview();
          }}
          className="flex items-center gap-1 px-3 py-1.5 text-[12px] text-ink-2 hover:text-ink bg-cream-50 border border-line-soft rounded-full transition-colors cursor-pointer"
        >
          <Eye size={13} />
          Preview
        </button>
        <button
          onClick={onApprove}
          disabled={!previewed && action.risk_level !== "low"}
          className="flex items-center gap-1 px-3 py-1.5 text-[12px] bg-ink text-white rounded-full hover:bg-navy-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Check size={13} />
          Approve
        </button>
        <button
          onClick={onReject}
          className="flex items-center gap-1 px-3 py-1.5 text-[12px] text-ink-3 hover:text-coral-deep hover:bg-coral-deep/10 rounded-full transition-colors cursor-pointer ml-auto"
        >
          <XIcon size={13} />
          Reject
        </button>
      </div>
    </div>
  );
}

export function CompletedActionCard({ action }: { action: CompletedAction }) {
  return (
    <div className="border border-line-soft rounded-xl px-3 py-2 mb-1.5 bg-white">
      <div className="flex items-center gap-2">
        <span
          className="w-1.5 h-1.5 rounded-full shrink-0"
          style={{
            background:
              action.status === "completed" ? "#5FB27A" : "#D17A5C",
            boxShadow:
              action.status === "completed"
                ? "0 0 0 3px #5FB27A33"
                : "0 0 0 3px #D17A5C33",
          }}
        />
        <span className="text-[12px] text-ink-2 flex-1 truncate">
          {action.action_type.replace(/_/g, " ") || action.summary}
        </span>
        <span className="text-[10px] font-mono text-ink-3 shrink-0">
          {new Date(action.completed_at).toLocaleTimeString()}
        </span>
      </div>
    </div>
  );
}
