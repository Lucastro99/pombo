import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { Status } from "./api.ts";

const icons = {
  close: "M6 6l12 12M18 6 6 18",
  back: "M15 5l-7 7 7 7",
  replay: "M4 12a8 8 0 0 1 14.2-5M20 4v4h-4M20 12a8 8 0 0 1-14.2 5M4 20v-4h4",
  signOut: "M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10",
  check: "M5 12.5 10 17 19 7",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2",
  alert:
    "M12 8v5M12 16.5v.01M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  inbox:
    "M3 13h5l1.5 3h5L16 13h5M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  shield: "M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6zM9 12l2 2 4-4",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  send: "M21 3 10 14M21 3l-7 18-4-7-7-4z",
  plus: "M12 5v14M5 12h14",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  trash:
    "M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3",
  copy: "M9 9h10v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2zM5 15H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h9a1 1 0 0 1 1 1v1",
  key: "M15 9a3 3 0 1 0 0-.01M12.5 11.5 4 20M7 17l2 2M9 15l2 2",
};

const button =
  "flex h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-medium whitespace-nowrap transition duration-500 ease-out-expo disabled:cursor-wait disabled:opacity-70";

export const primaryButton = `${button} bg-primary text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] hover:bg-[#8b4cf6] hover:shadow-glow`;

export const dangerButton = `${button} bg-rose-500 text-white hover:bg-rose-400 hover:shadow-[0_0_40px_rgba(244,63,94,0.35)]`;

export const secondaryButton = `${button} bg-white/[0.05] text-white/85 ring-1 ring-white/10 ring-inset hover:bg-white/[0.09] hover:text-white hover:ring-accent/40`;

export const fieldClass =
  "block w-full rounded-xl border border-white/10 bg-black/40 px-3.5 font-mono text-sm text-white transition duration-300 placeholder:font-sans placeholder:text-white/35 hover:border-white/20 focus:border-accent/60 focus:shadow-[0_0_0_4px_rgba(124,58,237,0.18)] focus:outline-none aria-invalid:border-rose-400/50";

export const inputClass = `${fieldClass} h-12 sm:h-11`;

export function Icon({
  name,
  className = "size-4",
}: {
  name: keyof typeof icons;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d={icons[name]} />
    </svg>
  );
}

export function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="size-4 animate-spin rounded-full border-2 border-white/25 border-t-white"
    />
  );
}

/** The pombo mark: a paper plane, for a service whose job is delivery. */
export function Logo({ className = "size-8" }: { className?: string }) {
  return (
    <span
      className={`grid shrink-0 place-items-center rounded-[30%] bg-linear-135 from-primary to-accent shadow-glow ring-1 ring-white/20 ring-inset ${className}`}
    >
      <svg
        viewBox="0 0 32 32"
        aria-hidden="true"
        className="size-[62%] text-white"
      >
        <path
          d="M5 15.5 27 6l-5.5 21-6.5-8z M15 19l12-13"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}

/** Violet light and film grain behind the glass, as on the Zaptus site. */
export function Backdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
    >
      <div className="absolute inset-x-0 top-0 h-[32rem] bg-[linear-gradient(rgba(255,255,255,0.035)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.035)_1px,transparent_1px)] mask-[radial-gradient(ellipse_at_top,black,transparent_70%)] bg-size-[48px_48px]" />
      <div className="absolute -top-64 -left-48 size-[44rem] animate-breathe rounded-full bg-primary/20 blur-[120px]" />
      <div className="absolute top-1/3 -right-56 size-[34rem] animate-drift rounded-full bg-violet-600/10 blur-[140px]" />
      <div className="noise absolute inset-0 opacity-[0.035]" />
    </div>
  );
}

const tones = {
  pending: "bg-amber-400/10 text-amber-200 ring-amber-400/25",
  succeeded: "bg-emerald-400/10 text-emerald-200 ring-emerald-400/25",
  dead: "bg-rose-400/10 text-rose-200 ring-rose-400/25",
};

export const dots = {
  pending: "bg-amber-400",
  succeeded: "bg-emerald-400",
  dead: "bg-rose-400",
};

export function statusLabel(status: Status, attempts: number) {
  if (status === "pending") return attempts > 0 ? "Retrying" : "Pending";
  return status === "succeeded" ? "Succeeded" : "Dead";
}

export function StatusBadge({
  status,
  attempts,
}: {
  status: Status;
  attempts: number;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap ring-1 ring-inset ${tones[status]}`}
    >
      <span className="relative flex size-1.5">
        {status === "pending" && (
          <span
            className={`absolute inset-0 animate-ping rounded-full opacity-75 ${dots[status]}`}
          />
        )}
        <span className={`relative size-1.5 rounded-full ${dots[status]}`} />
      </span>
      {statusLabel(status, attempts)}
    </span>
  );
}

/** Splits a URL so the host can stand out from the scheme and path. */
export function Url({ url, bare = false }: { url: string; bare?: boolean }) {
  const { protocol, host, pathname, search } = new URL(url);
  return (
    <>
      {!bare && <span className="text-white/40">{`${protocol}//`}</span>}
      <span className="text-white/90">{host}</span>
      <span className="text-white/55">
        {pathname === "/" ? "" : pathname}
        {search}
      </span>
    </>
  );
}

/** A labelled form control with a hint that turns into the error, if any. */
export function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div>
      <label
        htmlFor={id}
        className="text-[11px] font-medium tracking-[0.15em] text-white/60 uppercase"
      >
        {label}
      </label>
      <div className="mt-2">{children}</div>
      <p
        id={`${id}-note`}
        className={`mt-2 min-h-5 text-[13px] leading-snug ${error ? "animate-rise text-rose-300" : "text-white/45"}`}
      >
        {error ?? hint}
      </p>
    </div>
  );
}

/**
 * A modal on the native <dialog>, which brings focus trapping, Escape and an
 * inert page for free: a bottom sheet on phones, centered above that. The last
 * item stays rendered while the dialog animates out.
 */
export function Dialog<T>({
  item,
  onClose,
  labelledBy,
  children,
}: {
  item: T | null;
  onClose: () => void;
  labelledBy: string;
  children: (item: T) => ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [shown, setShown] = useState(item);
  if (item !== null && item !== shown) setShown(item);
  const open = item !== null;

  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.showModal();
    if (!open && dialog?.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={labelledBy}
      onClose={onClose}
      className="sheet"
    >
      {shown !== null && children(shown)}
    </dialog>
  );
}

/** The header of a dialog: a title, an optional line under it, and a close button. */
export function DialogHeader({
  id,
  title,
  children,
  onClose,
}: {
  id: string;
  title: string;
  children?: ReactNode;
  onClose: () => void;
}) {
  return (
    <header className="flex items-start gap-4 px-5 pt-5 sm:px-6 sm:pt-6">
      <div className="min-w-0 flex-1">
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          {title}
        </h2>
        {children && (
          <p className="mt-1 text-sm leading-relaxed text-white/55">
            {children}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="-mt-1.5 -mr-2 grid size-11 shrink-0 place-items-center rounded-full text-white/55 transition-colors duration-300 hover:bg-white/[0.06] hover:text-white"
      >
        <Icon name="close" className="size-5" />
      </button>
    </header>
  );
}

/** The title block at the top of each screen. */
export function ScreenHeading({
  eyebrow,
  title,
  body,
}: {
  eyebrow: string;
  title: string;
  body: string;
}) {
  return (
    <div>
      <p className="text-[11px] font-medium tracking-[0.2em] text-accent uppercase">
        {eyebrow}
      </p>
      <h1 className="text-gradient mt-2 pb-1 text-4xl font-semibold tracking-[-0.03em] sm:text-5xl">
        {title}
      </h1>
      <p className="mt-2 max-w-xl text-[15px] leading-relaxed text-white/50">
        {body}
      </p>
    </div>
  );
}

/** The centered state a list shows when it is empty or failed to load. */
export function Message({
  tone,
  title,
  body,
  action,
}: {
  tone: "empty" | "error";
  title: string;
  body: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      className="flex animate-rise flex-col items-center px-6 py-16 text-center sm:py-20"
    >
      <span className="relative grid size-16 place-items-center">
        <span
          className={`absolute inset-0 rounded-3xl blur-xl ${tone === "error" ? "bg-rose-500/25" : "bg-primary/40"}`}
        />
        <span
          className={`relative grid size-14 place-items-center rounded-2xl bg-linear-160 ring-1 ring-inset ${tone === "error" ? "from-rose-400/20 to-rose-400/5 text-rose-200 ring-rose-300/25" : "from-primary/40 to-primary/10 text-accent-light ring-accent/30"}`}
        >
          <Icon
            name={tone === "error" ? "alert" : "inbox"}
            className="size-6"
          />
        </span>
      </span>
      <h2 className="mt-6 text-lg font-semibold tracking-tight">{title}</h2>
      <p className="mt-2 mb-6 max-w-sm text-sm leading-relaxed text-white/55">
        {body}
      </p>
      {action}
    </div>
  );
}

/** Runs a state change as a view transition where the browser has them. */
export function withTransition(update: () => void) {
  if (!document.startViewTransition) return update();
  document.startViewTransition(() => flushSync(update));
}

/** Whether a media query matches, kept in sync as the viewport changes. */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (onChange) => {
      const list = matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => matchMedia(query).matches,
  );
}
