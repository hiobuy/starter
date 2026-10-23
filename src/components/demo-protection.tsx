"use client";

import Script from "next/script";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { DemoAction } from "@/lib/demo-security";

type DemoConfig = { enabled: boolean; siteKey?: string };
type Challenge = {
  id: number;
  action: DemoAction;
  siteKey: string;
  finish(token?: string, error?: Error): void;
};
type DemoFetch = (path: string, init: RequestInit) => Promise<Response>;
type Turnstile = {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
};
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}
const DemoFetchContext = createContext<DemoFetch | null>(null);

function abortError() {
  return new DOMException("Request cancelled", "AbortError");
}

export function DemoProtectionProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const active = useRef<Challenge | null>(null);
  const configPromise = useRef<Promise<DemoConfig> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const nextId = useRef(0);

  const demoFetch = useCallback<DemoFetch>((path, init) => {
    const action = path.match(
      /^\/api\/products\/(search|search-by-image|detail|parse)$/,
    )?.[1] as DemoAction | undefined;
    if (!action) return Promise.reject(new Error("Unknown demo request."));
    const run = async () => {
      if (init.signal?.aborted) throw abortError();
      if (!configPromise.current) {
        configPromise.current = fetch("/api/demo/config", {
          cache: "no-store",
          credentials: "same-origin",
        })
          .then(async (response) => {
            const data = await response.json();
            if (!response.ok || typeof data.enabled !== "boolean")
              throw new Error(
                data?.error?.message ||
                  "Demo protection is unavailable. Please try again.",
              );
            return data as DemoConfig;
          })
          .catch((error) => {
            configPromise.current = null;
            throw error;
          });
      }
      const config = await configPromise.current;
      if (init.signal?.aborted) throw abortError();
      const headers = new Headers(init.headers);
      if (config.enabled) {
        if (!config.siteKey)
          throw new Error("Demo protection is temporarily unavailable.");
        const token = await new Promise<string>((resolve, reject) => {
          const id = ++nextId.current;
          let settled = false;
          const onAbort = () => finish(undefined, abortError());
          const timeout = setTimeout(
            () =>
              finish(
                undefined,
                new Error("Security check timed out. Please try again."),
              ),
            120_000,
          );
          const finish: Challenge["finish"] = (token, error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            init.signal?.removeEventListener("abort", onAbort);
            if (active.current?.id === id) active.current = null;
            setChallenge((current) => (current?.id === id ? null : current));
            if (token) resolve(token);
            else
              reject(
                error ||
                  new Error("Security check cancelled. Please try again."),
              );
          };
          const next = { id, action, siteKey: config.siteKey!, finish };
          active.current = next;
          init.signal?.addEventListener("abort", onAbort, { once: true });
          setChallenge(next);
        });
        headers.set("x-turnstile-token", token);
      }
      if (init.signal?.aborted) throw abortError();
      return fetch(path, {
        ...init,
        headers,
        credentials: "same-origin",
        cache: "no-store",
      });
    };
    // Give each request its own single-use token, including rapid filter changes and pagination.
    const result = queue.current.then(run, run);
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  useEffect(
    () => () => {
      active.current?.finish(undefined, abortError());
    },
    [],
  );

  return (
    <DemoFetchContext.Provider value={demoFetch}>
      {children}
      {challenge ? (
        <TurnstileChallenge key={challenge.id} challenge={challenge} />
      ) : null}
    </DemoFetchContext.Provider>
  );
}

function TurnstileChallenge({ challenge }: { challenge: Challenge }) {
  const container = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [interactive, setInteractive] = useState(false);

  useEffect(() => {
    if (!ready || !container.current || !window.turnstile) return;
    const api = window.turnstile;
    const id = api.render(container.current, {
      sitekey: challenge.siteKey,
      action: challenge.action,
      theme: "dark",
      size: window.innerWidth < 390 ? "compact" : "flexible",
      appearance: "interaction-only",
      "response-field": false,
      retry: "never",
      "before-interactive-callback": () => setInteractive(true),
      callback: (token: string) => challenge.finish(token),
      "error-callback": () =>
        challenge.finish(
          undefined,
          new Error(
            "Security check failed. Please try again or disable extensions blocking Cloudflare.",
          ),
        ),
      "expired-callback": () =>
        challenge.finish(
          undefined,
          new Error("Security check expired. Please try again."),
        ),
      "timeout-callback": () =>
        challenge.finish(
          undefined,
          new Error("Security check timed out. Please try again."),
        ),
    });
    return () => api.remove(id);
  }, [ready, challenge]);

  return (
    <section
      className={`demo-verification${interactive ? " is-interactive" : ""}`}
      aria-label="Security verification"
      aria-live="polite"
    >
      {interactive ? (
        <>
          <h2>Quick security check</h2>
          <p>Please confirm to continue using the public demo.</p>
        </>
      ) : null}
      <div ref={container} className="demo-verification-widget" />
      {interactive ? (
        <button
          className="btn btn-ghost"
          type="button"
          onClick={() => challenge.finish()}
        >
          Cancel
        </button>
      ) : null}
      <Script
        id="demo-turnstile"
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        strategy="afterInteractive"
        onReady={() => setReady(true)}
        onError={() =>
          challenge.finish(
            undefined,
            new Error(
              "Could not load Cloudflare verification. Please check your connection and try again.",
            ),
          )
        }
      />
    </section>
  );
}

export function useDemoFetch() {
  const value = useContext(DemoFetchContext);
  if (!value) throw new Error("DemoProtectionProvider is required.");
  return value;
}
