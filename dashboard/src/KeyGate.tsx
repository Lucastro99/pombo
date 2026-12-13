import { type FormEvent, useState } from "react";
import { ApiError, checkKey, errorMessage, signIn } from "./api.ts";
import {
  Field,
  Icon,
  inputClass,
  Logo,
  primaryButton,
  Spinner,
  withTransition,
} from "./ui.tsx";

const promises = [
  { icon: "shield", label: "HMAC signed" },
  { icon: "replay", label: "Backoff retries" },
  { icon: "inbox", label: "Dead letter replay" },
] as const;

export function KeyGate({ rejected }: { rejected: boolean }) {
  const [key, setKey] = useState("");
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped on every failure so the shake replays even for the same message.
  const [failures, setFailures] = useState(0);

  function fail(message: string) {
    setError(message);
    setFailures(failures + 1);
  }

  // The key is checked against the API before it is stored, so a typo is
  // caught here instead of on the first refresh of the dashboard.
  async function submit(event: FormEvent) {
    event.preventDefault();
    const candidate = key.trim();
    if (!candidate) return fail("Enter the API key to continue.");
    setChecking(true);
    setError(null);
    try {
      await checkKey(candidate);
      withTransition(() => signIn(candidate));
    } catch (cause) {
      setChecking(false);
      fail(
        cause instanceof ApiError && cause.status === 401
          ? "That key was not accepted."
          : errorMessage(cause),
      );
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center px-5 py-12">
      <div className="w-full max-w-[26rem]">
        <div className="mb-8 flex animate-rise flex-col items-center text-center">
          <span className="relative">
            <span className="absolute inset-0 animate-breathe rounded-full bg-primary/50 blur-2xl" />
            <Logo className="relative size-14" />
          </span>
          <p className="mt-7 text-[11px] font-medium tracking-[0.2em] text-accent uppercase">
            pombo dashboard
          </p>
          <h1 className="text-gradient mt-2 pb-1 text-3xl font-semibold tracking-[-0.03em] sm:text-4xl">
            Every webhook, accounted for
          </h1>
          <p className="mt-3 text-[15px] leading-relaxed text-white/50">
            Enter the key the pombo API was started with. It is the same key
            your services send events with.
          </p>
        </div>

        <form
          key={failures}
          onSubmit={submit}
          noValidate
          className={`glass gradient-border rounded-3xl p-5 shadow-lift sm:p-6 ${failures ? "animate-shake" : "animate-rise [animation-delay:80ms]"}`}
        >
          {rejected && (
            <p
              role="alert"
              className="mb-5 flex gap-2.5 rounded-xl bg-rose-400/10 px-3.5 py-3 text-sm leading-snug text-rose-200 ring-1 ring-rose-400/20 ring-inset"
            >
              <Icon name="alert" className="mt-px size-4 shrink-0" />
              The server rejected the saved key, so you were signed out. Enter a
              valid key to continue.
            </p>
          )}

          <Field id="api-key" label="API key" error={error}>
            <input
              id="api-key"
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              // biome-ignore lint/a11y/noAutofocus: the key is all this screen asks for.
              autoFocus
              autoComplete="off"
              spellCheck={false}
              placeholder="Paste your key"
              aria-invalid={error !== null}
              aria-describedby="api-key-note"
              className={inputClass}
            />
          </Field>

          <button
            type="submit"
            disabled={checking}
            className={`${primaryButton} mt-1 w-full`}
          >
            {checking ? (
              <>
                <Spinner /> Checking key
              </>
            ) : (
              <>
                Continue <Icon name="arrow" />
              </>
            )}
          </button>
        </form>

        <ul className="mt-8 flex animate-rise flex-wrap justify-center gap-2 [animation-delay:160ms] sm:-mx-8">
          {promises.map(({ icon, label }) => (
            <li
              key={label}
              className="flex items-center gap-1.5 rounded-full bg-white/[0.03] px-3 py-1.5 text-xs text-white/50 ring-1 ring-white/[0.06] ring-inset"
            >
              <Icon name={icon} className="size-3.5 text-accent" />
              {label}
            </li>
          ))}
        </ul>
        <p className="mt-5 text-center text-xs text-white/40">
          The key is stored in this browser until you sign out.
        </p>
      </div>
    </main>
  );
}
