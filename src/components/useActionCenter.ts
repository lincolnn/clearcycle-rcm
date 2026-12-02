import { useState, useEffect, useCallback, useRef } from "react";
import { io as socketIO, type Socket } from "socket.io-client";

export interface ActionPreview {
  type: string;
  content: string;
  metadata?: Record<string, unknown>;
}

export interface PendingAction {
  action_id: string;
  action_type: string;
  category: string;
  status: string;
  risk_level: "low" | "medium" | "high" | "critical";
  summary: string;
  triggered_at: string;
  expires_at: string | null;
  preview: ActionPreview;
  requires_typed_confirmation: boolean;
  confirmation_phrase: string | null;
}

export interface CompletedAction {
  action_id: string;
  action_type: string;
  summary: string;
  status: string;
  completed_at: string;
}

export interface WorkflowStep {
  action_id: string;
  step: number;
  status: string;
  message: string;
}

export function useActionCenter() {
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);
  const [completedActions, setCompletedActions] = useState<CompletedAction[]>([]);
  const [workflowProgress, setWorkflowProgress] = useState<
    Map<string, WorkflowStep[]>
  >(new Map());
  const [connected, setConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);

  // Unread count = pending actions count
  const unreadCount = pendingActions.length;

  useEffect(() => {
    const socket = socketIO({
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
    });
    socketRef.current = socket;

    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));

    const initialLoad = new AbortController();
    socket.on("actions:snapshot", ({ actions }: { actions: PendingAction[] }) => {
      // A slower initial HTTP response must not replace the newer socket snapshot.
      initialLoad.abort();
      setPendingActions(actions);
    });

    // Action events
    socket.on("action:pending", ({ action }: { action: PendingAction }) => {
      setPendingActions((prev) => {
        const filtered = prev.filter((a) => a.action_id !== action.action_id);
        return [...filtered, action];
      });
    });

    socket.on("action:rejected", ({ action_id }: { action_id: string }) => {
      setPendingActions((prev) => prev.filter((a) => a.action_id !== action_id));
    });

    socket.on("action:expired", ({ action_id }: { action_id: string }) => {
      setPendingActions((prev) => prev.filter((a) => a.action_id !== action_id));
    });

    socket.on("action:executing", ({ action_id }: { action_id: string }) => {
      setPendingActions((prev) => prev.filter((a) => a.action_id !== action_id));
    });

    socket.on(
      "action:executing_in",
      ({ action_id, secs }: { action_id: string; secs: number }) => {
        setPendingActions((prev) =>
          prev.map((a) =>
            a.action_id === action_id
              ? { ...a, status: `executing_in_${secs}` }
              : a
          )
        );
      }
    );

    socket.on(
      "action:completed",
      ({ action_id, result }: { action_id: string; result: unknown }) => {
        setPendingActions((prev) => prev.filter((a) => a.action_id !== action_id));
        setCompletedActions((prev) => [
          {
            action_id,
            action_type: "",
            summary: "",
            status: "completed",
            completed_at: new Date().toISOString(),
            ...((result as Record<string, unknown>) || {}),
          },
          ...prev,
        ]);
      }
    );

    socket.on(
      "action:failed",
      ({ action_id, error }: { action_id: string; error: string }) => {
        setPendingActions((prev) => prev.filter((a) => a.action_id !== action_id));
        setCompletedActions((prev) => [
          {
            action_id,
            action_type: "",
            summary: `Failed: ${error}`,
            status: "failed",
            completed_at: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
    );

    // Workflow step events
    socket.on("workflow:step", (step: WorkflowStep) => {
      setWorkflowProgress((prev) => {
        const next = new Map(prev);
        const steps = next.get(step.action_id) || [];
        // Update existing step or add new
        const idx = steps.findIndex((s) => s.step === step.step);
        if (idx >= 0) {
          steps[idx] = step;
        } else {
          steps.push(step);
        }
        next.set(step.action_id, [...steps]);
        return next;
      });
    });

    // Load initial pending actions
    fetch("/api/cfo/actions/pending", { signal: initialLoad.signal })
      .then((r) => r.json())
      .then((data) => {
        if (!initialLoad.signal.aborted && data.actions) setPendingActions(data.actions);
      })
      .catch(() => {});

    return () => {
      initialLoad.abort();
      socket.disconnect();
    };
  }, []);

  const approveAction = useCallback(
    async (actionId: string, phrase?: string) => {
      const res = await fetch("/api/cfo/action/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action_id: actionId,
          confirmation_phrase: phrase,
        }),
      });
      const data = await res.json();
      // Optimistic UI update — the backend also emits "action:completed"
      // which the socket listener handles, but socket events can drop or
      // be late. This guarantees the card disappears from pending.
      if (data.success) {
        setPendingActions((prev) => prev.filter((a) => a.action_id !== actionId));
      }
      return data;
    },
    []
  );

  const rejectAction = useCallback(
    async (actionId: string, reason?: string) => {
      const res = await fetch("/api/cfo/action/reject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action_id: actionId, reason }),
      });
      const data = await res.json();
      if (data.success) setPendingActions((prev) => prev.filter((a) => a.action_id !== actionId));
      return data;
    },
    []
  );

  return {
    pendingActions,
    completedActions,
    workflowProgress,
    connected,
    unreadCount,
    approveAction,
    rejectAction,
  };
}
