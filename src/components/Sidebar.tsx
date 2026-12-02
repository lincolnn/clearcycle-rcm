import {
  Activity,
  BookOpen,
  Lightbulb,
  LogOut,
  Stethoscope,
  Inbox,
  FileText,
} from "lucide-react";

interface SidebarItem {
  label: string;
  icon: React.ReactNode;
  active?: boolean;
  rightAdornment?: React.ReactNode;
}

interface SidebarSection {
  title: string;
  items: SidebarItem[];
}

interface SidebarProps {
  activeItem?: string;
  onItemClick?: (label: string) => void;
}

function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      style={{ display: "block" }}
    >
      <path
        d="M20 4 C28 8, 32 14, 32 20"
        stroke="#F4C77B"
        strokeWidth="3.5"
        strokeLinecap="round"
        fill="none"
        opacity="0.9"
      />
      <path
        d="M32 20 C32 28, 26 33, 20 34"
        stroke="#D17A5C"
        strokeWidth="3.5"
        strokeLinecap="round"
        fill="none"
        opacity="0.9"
      />
      <path
        d="M20 34 C12 34, 6 28, 6 20 C6 12, 12 6, 20 6"
        stroke="#8BB0D6"
        strokeWidth="3.5"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="20" cy="20" r="2.2" fill="#F6F0E6" />
    </svg>
  );
}

export default function Sidebar({ activeItem, onItemClick }: SidebarProps) {
  const sections: SidebarSection[] = [
    {
      title: "REVENUE CYCLE",
      items: [
        { label: "Revenue Cycle", icon: <Stethoscope size={18} /> },
        { label: "Practice Schedule", icon: <Stethoscope size={18} /> },
        { label: "Claim Worklist", icon: <FileText size={18} /> },
        { label: "Action Center", icon: <Inbox size={18} /> },
      ],
    },
    {
      title: "SYSTEM",
      items: [
        { label: "Canon", icon: <BookOpen size={18} /> },
        { label: "Skills", icon: <Lightbulb size={18} /> },
        { label: "Telemetry", icon: <Activity size={18} /> },
      ],
    },
  ];

  return (
    <aside
      className="w-[240px] min-h-screen text-[#F6F0E6] flex flex-col shrink-0 relative"
      style={{
        background: `radial-gradient(ellipse 100% 70% at 0% 0%, rgba(74,107,150,0.55), transparent 60%),
                     radial-gradient(ellipse 100% 60% at 100% 100%, rgba(209,122,92,0.18), transparent 70%),
                     #26303F`,
      }}
    >
      {/* Logo */}
      <div className="px-5 py-5 flex items-center gap-2.5">
        <BrandMark size={28} />
        <div className="flex flex-col leading-none">
          <span className="font-display text-[24px] tracking-tight">RCM</span>
          <span className="font-mono text-[10px] tracking-[0.14em] text-[#F6F0E6]/55 uppercase mt-0.5">
            Agents
          </span>
        </div>
      </div>

      {/* Sections */}
      <nav className="flex-1 px-3 mt-2">
        {sections.map((section) => (
          <div key={section.title} className="mb-5">
            <p className="text-[10px] font-semibold tracking-[0.14em] text-[#F6F0E6]/45 px-2.5 mb-2">
              {section.title}
            </p>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const isActive = activeItem === item.label;
                return (
                  <li key={item.label}>
                    <button
                      onClick={() => onItemClick?.(item.label)}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-full text-[13.5px] transition-all cursor-pointer ${
                        isActive
                          ? "bg-[rgba(246,240,230,0.1)] text-[#F6F0E6] font-medium shadow-[inset_0_0_0_1px_rgba(246,240,230,0.12)]"
                          : "text-[#F6F0E6]/70 hover:text-[#F6F0E6] hover:bg-[rgba(246,240,230,0.05)]"
                      }`}
                    >
                      {item.icon}
                      {item.label}
                      {item.rightAdornment}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <a
        href="./denial-demo.html"
        className="mx-4 mb-4 flex items-center gap-2 rounded-lg border border-white/20 px-3 py-2 text-sm hover:bg-white/10"
      >
        <FileText size={17} /> Try the denial demo
      </a>

      {/* Footer */}
      <div className="px-3 pb-5 mt-auto border-t border-[rgba(246,240,230,0.08)] pt-4">
        <p className="text-[10px] tracking-[0.14em] text-[#F6F0E6]/40 px-2.5 mb-2 uppercase">
          Revenue-cycle agents
        </p>
        <button className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-full text-[13.5px] text-[#F6F0E6]/70 hover:text-[#F6F0E6] hover:bg-[rgba(246,240,230,0.06)] transition-all cursor-pointer">
          <LogOut size={18} />
          Sign out
        </button>
      </div>
    </aside>
  );
}
