import { useState } from "react";
import { Shield, X, WifiOff } from "lucide-react";
import { useActionCenter } from "./useActionCenter";
import { PendingActionCard, CompletedActionCard } from "./ActionCard";
import ConfirmationModal from "./ConfirmationModal";

interface ActionCenterProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function ActionCenter({ isOpen, onClose }: ActionCenterProps) {
  const {
    pendingActions,
    completedActions,
    connected,
    approveAction,
    rejectAction,
  } = useActionCenter();

  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewAction = pendingActions.find(action => action.action_id === previewId);

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed right-0 top-0 bottom-0 w-[420px] z-50 flex flex-col bg-cream-50 border-l border-line-soft shadow-cindra">
        {/* Header — warm cream with coral accent */}
        <div
          className="flex items-center justify-between px-5 py-4 border-b border-line-soft relative overflow-hidden"
          style={{
            background: `radial-gradient(ellipse 80% 100% at 0% 0%, rgba(209,122,92,0.18), transparent 60%),
                         radial-gradient(ellipse 80% 100% at 100% 100%, rgba(74,107,150,0.12), transparent 60%),
                         #FFFFFF`,
          }}
        >
          <div className="flex items-center gap-3 relative">
            <div className="w-9 h-9 rounded-xl bg-coral-deep/15 border border-coral-deep/40 flex items-center justify-center text-coral-deep">
              <Shield size={16} />
            </div>
            <div>
              <h3 className="font-display text-[22px] text-ink leading-none tracking-tight">
                Action Center
              </h3>
              <div className="flex items-center gap-1.5 mt-1">
                {connected ? (
                  <>
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-[#5FB27A]"
                      style={{ boxShadow: "0 0 0 3px #5FB27A33" }}
                    />
                    <span className="text-[11px] text-ink-3 font-mono">
                      live
                    </span>
                  </>
                ) : (
                  <>
                    <WifiOff size={11} className="text-coral-deep" />
                    <span className="text-[11px] text-ink-3">Disconnected</span>
                  </>
                )}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close Action Center"
            className="p-1.5 text-ink-3 hover:text-ink transition-colors cursor-pointer relative"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          {/* Pending Approval */}
          <div className="px-5 py-4">
            <div className="flex items-center gap-2 mb-3">
              <h4 className="eyebrow">Pending Approval</h4>
              {pendingActions.length > 0 && (
                <span className="bg-coral-deep/15 text-coral-deep text-[10px] font-mono px-2 py-0.5 rounded-full border border-coral-deep/30">
                  {pendingActions.length}
                </span>
              )}
            </div>
            {pendingActions.length === 0 ? (
              <p className="text-[12px] text-ink-3 py-4 text-center">
                No pending actions
              </p>
            ) : (
              pendingActions.map((action) => (
                <PendingActionCard
                  key={action.action_id}
                  action={action}
                  onPreview={() => setPreviewId(action.action_id)}
                  onApprove={() => {
                    if (action.requires_typed_confirmation) {
                      setPreviewId(action.action_id);
                    } else {
                      approveAction(action.action_id);
                    }
                  }}
                  onReject={() => rejectAction(action.action_id)}
                />
              ))
            )}
          </div>

          {/* Completed Today */}
          <div className="px-5 py-4 border-t border-line-soft">
            <h4 className="eyebrow mb-3">Completed Today</h4>
            {completedActions.length === 0 ? (
              <p className="text-[12px] text-ink-3 py-4 text-center">
                No completed actions yet
              </p>
            ) : (
              completedActions.slice(0, 20).map((action) => (
                <CompletedActionCard
                  key={action.action_id}
                  action={action}
                />
              ))
            )}
          </div>
        </div>
      </div>

      {/* Confirmation Modal */}
      {previewAction && (
        <ConfirmationModal
          key={previewAction.action_id}
          action={previewAction}
          onApprove={(phrase) => {
            approveAction(previewAction.action_id, phrase);
            setPreviewId(null);
          }}
          onReject={() => {
            rejectAction(previewAction.action_id);
            setPreviewId(null);
          }}
          onClose={() => setPreviewId(null)}
        />
      )}
    </>
  );
}
