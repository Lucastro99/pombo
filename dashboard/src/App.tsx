import { type CSSProperties, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { type Delivery, signOut, useSession } from "./api.ts";
import { Deliveries } from "./Deliveries.tsx";
import { DeliveryPanel } from "./DeliveryPanel.tsx";
import { Endpoints } from "./Endpoints.tsx";
import { KeyGate } from "./KeyGate.tsx";
import { useOverview } from "./Overview.tsx";
import { SendEvent } from "./SendEvent.tsx";
import { Backdrop, Icon, Logo, useMedia, withTransition } from "./ui.tsx";

const REFRESH_MS = 5000;

const sections = [
  { id: "deliveries", label: "Deliveries", icon: "list" },
  { id: "endpoints", label: "Endpoints", icon: "plug" },
  { id: "send", label: "Send event", icon: "send" },
] as const;

type Section = (typeof sections)[number]["id"];

// The section lives in the URL hash, so links, reloads and the back button
// all work without a router.
function useSection(): Section {
  const hash = useSyncExternalStore(
    (onChange) => {
      addEventListener("hashchange", onChange);
      return () => removeEventListener("hashchange", onChange);
    },
    () => location.hash,
  );
  return sections.find(({ id }) => hash === `#/${id}`)?.id ?? "deliveries";
}

export function App() {
  const session = useSession();
  return (
    <>
      <Backdrop />
      {session.key ? <Dashboard /> : <KeyGate rejected={session.rejected} />}
    </>
  );
}

function Dashboard() {
  const section = useSection();
  const overview = useOverview(REFRESH_MS);
  const [selected, setSelected] = useState<Delivery | null>(null);
  const [revision, setRevision] = useState(0);
  // Below this width the detail covers the page instead of sitting beside it.
  const wide = useMedia("(width >= 64rem)");

  // A new section slides in from the side its tab sits on, and closes the
  // detail of the previous one.
  const index = sections.findIndex(({ id }) => id === section);
  const [shown, setShown] = useState({ index, from: 0 });
  if (shown.index !== index) {
    setShown({ index, from: index > shown.index ? 32 : -32 });
    setSelected(null);
  }

  function close() {
    const id = selected?.id;
    // Rendered right away, so the page is no longer inert when focus returns.
    flushSync(() => setSelected(null));
    document.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus();
  }

  const open = selected !== null;
  // On phones the detail is pushed over the page like a native screen, and
  // what is behind it drops out of reach for keyboards and screen readers.
  const covered = open && !wide;
  const pushed = `transition duration-400 ease-out-expo ${covered ? "-translate-x-1/5 opacity-30" : ""}`;

  return (
    <>
      <div inert={covered} className={`overflow-x-clip ${pushed}`}>
        <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-ink/70 backdrop-blur-xl">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6">
            <Logo />
            <span className="text-[17px] font-semibold tracking-tight">
              pombo
            </span>
            <nav aria-label="Sections" className="mx-auto hidden md:block">
              <Tabs current={index} />
            </nav>
            <LiveIndicator
              state={
                overview.error ? "lost" : overview.data ? "live" : "connecting"
              }
            />
            <button
              type="button"
              onClick={() => withTransition(signOut)}
              className="-mr-2 flex h-11 items-center gap-2 rounded-full px-3 text-sm text-white/60 transition-colors duration-300 hover:bg-white/[0.05] hover:text-white"
            >
              <Icon name="signOut" />
              <span className="sr-only lg:not-sr-only">Sign out</span>
            </button>
          </div>
        </header>

        <div
          className={`transition-[padding] duration-400 ease-out-expo ${open ? "lg:pr-(--rail)" : ""}`}
        >
          <main
            key={section}
            className="mx-auto max-w-6xl flex animate-enter flex-col gap-6 px-4 pt-8 pb-32 sm:gap-8 sm:px-8 sm:pt-12 md:pb-16"
            style={{ "--from": `${shown.from}px` } as CSSProperties}
          >
            {section === "deliveries" ? (
              <Deliveries
                overview={overview.data}
                revision={revision}
                selectedId={selected?.id ?? null}
                onSelect={setSelected}
              />
            ) : section === "endpoints" ? (
              <Endpoints {...overview} />
            ) : (
              <SendEvent
                data={overview.data}
                onSent={overview.refresh}
                onSelect={setSelected}
              />
            )}
          </main>
        </div>
      </div>

      <nav
        aria-label="Sections"
        inert={covered}
        className={`fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.07] bg-ink/90 px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden ${pushed}`}
      >
        <Tabs current={index} bar />
      </nav>

      <DeliveryPanel
        delivery={selected}
        onClose={close}
        onChange={() => {
          setRevision(revision + 1);
          overview.refresh();
        }}
      />
    </>
  );
}

/**
 * The section links, as a segmented control in the header or as a tab bar
 * at the bottom of the screen on phones. The highlight slides between them.
 */
function Tabs({ current, bar = false }: { current: number; bar?: boolean }) {
  return (
    <ul
      className={`relative grid grid-cols-3 ${bar ? "" : "w-[26rem] rounded-full bg-black/30 p-1 ring-1 ring-white/[0.06] ring-inset"}`}
    >
      <li
        aria-hidden="true"
        className={`absolute transition-[translate] duration-400 ease-out-expo ${bar ? "top-0 left-0 flex h-0.5 w-1/3 justify-center" : "inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-full bg-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_0_28px_rgba(124,58,237,0.3)] ring-1 ring-white/10 ring-inset"}`}
        style={{ translate: `${current * 100}% 0` }}
      >
        {bar && (
          <span className="h-full w-10 rounded-full bg-accent shadow-[0_0_16px_4px_rgba(167,139,250,0.5)]" />
        )}
      </li>
      {sections.map(({ id, label, icon }, index) => (
        <li key={id} className="relative">
          <a
            href={`#/${id}`}
            aria-current={index === current ? "page" : undefined}
            className={`flex items-center justify-center text-white/50 transition-colors duration-300 hover:text-white aria-[current=page]:text-white ${bar ? "h-16 flex-col gap-1 text-[11px] font-medium aria-[current=page]:text-accent-light" : "h-9 gap-2 rounded-full text-[13px] font-medium"}`}
          >
            <Icon name={icon} className={bar ? "size-5" : "size-4"} />
            {label}
          </a>
        </li>
      ))}
    </ul>
  );
}

const live = {
  connecting: { label: "Connecting", dot: "bg-white/40" },
  live: { label: "Live", dot: "bg-emerald-400" },
  lost: { label: "Reconnecting", dot: "bg-amber-400" },
};

function LiveIndicator({ state }: { state: keyof typeof live }) {
  return (
    <p
      title={`Refreshes every ${REFRESH_MS / 1000} seconds while this tab is visible`}
      className="ml-auto flex items-center gap-2 rounded-full border border-white/[0.06] bg-white/[0.03] px-3 py-1.5 text-xs text-white/70 md:ml-0"
    >
      <span className="relative flex size-2">
        {state === "live" && (
          <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/60" />
        )}
        <span className={`relative size-2 rounded-full ${live[state].dot}`} />
      </span>
      {live[state].label}
    </p>
  );
}
