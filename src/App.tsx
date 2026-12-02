import ClinicView from "./components/ClinicView";
import { useState } from "react";
import Sidebar from "./components/Sidebar";
import MedicalBillerView from "./components/MedicalBillerView";
import ActionCenter from "./components/ActionCenter";
import TelemetryView from "./components/TelemetryView";
import CanonView from "./components/CanonView";
import SkillsView from "./components/SkillsView";

import ClaimWorklist from "./components/ClaimWorklist";

type ActiveView = "clinic" | "worklist" | "revenue-cycle" | "telemetry" | "canon" | "skills";

export default function App() {
  const [actionCenterOpen, setActionCenterOpen] = useState(false);
  const [activeView, setActiveView] = useState<ActiveView>("revenue-cycle");

  function handleSidebarClick(label: string) {
    switch (label) {
      case "Revenue Cycle":
        setActiveView("revenue-cycle");
        break;
      case "Practice Schedule":
        setActiveView("clinic");
        break;
      case "Claim Worklist":
        setActiveView("worklist");
        break;
      case "Action Center":
        setActionCenterOpen(true);
        break;
      case "Telemetry":
        setActiveView("telemetry");
        break;
      case "Canon":
        setActiveView("canon");
        break;
      case "Skills":
        setActiveView("skills");
        break;
    }
  }

  const sidebarActiveItem =
    activeView === "clinic" ? "Practice Schedule" : activeView === "worklist" ? "Claim Worklist" : activeView === "telemetry"
      ? "Telemetry"
      : activeView === "canon"
        ? "Canon"
        : activeView === "skills"
          ? "Skills"
          : "Revenue Cycle";

  return (
    <div className="flex min-h-screen">
      <Sidebar activeItem={sidebarActiveItem} onItemClick={handleSidebarClick} />

      <main className="flex-1 overflow-y-auto">
        {activeView === "clinic" ? <ClinicView /> : activeView === "worklist" ? (
          <ClaimWorklist reviewing={actionCenterOpen} openReview={() => setActionCenterOpen(true)} />
        ) : activeView === "telemetry" ? (
          <TelemetryView />
        ) : activeView === "canon" ? (
          <CanonView />
        ) : activeView === "skills" ? (
          <SkillsView />
        ) : (
          <MedicalBillerView />
        )}
      </main>

      {/* Action Center toggle — drafts proposed by agents are always one
          click away from any view. */}
      {!actionCenterOpen && (
        <button
          onClick={() => setActionCenterOpen(true)}
          className="fixed bottom-6 right-6 z-40 flex items-center gap-2 bg-ink hover:bg-navy-800 text-white px-5 py-3 rounded-full shadow-cindra transition-all cursor-pointer"
        >
          <span className="text-[13.5px] font-medium">Action Center</span>
          <span className="opacity-60">→</span>
        </button>
      )}

      <ActionCenter
        isOpen={actionCenterOpen}
        onClose={() => setActionCenterOpen(false)}
      />
    </div>
  );
}
