"use client";

import { useEffect, useState } from "react";
import { cleanCode, isSchoolEmail, normalizeEmail, safeNextPath, sendCode, verifyCode } from "@/lib/auth";
import { MISSING_ENV_MESSAGE, supabaseEnv } from "@/lib/supabase/env";
import { Icon } from "../ui/Icon";

const RESEND_SECONDS = 60;


/** Two steps: email → 6-digit code. Codes (not links) because Safe Links burns magic links. */
export function LoginForm() {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const configured = supabaseEnv() !== null;

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const requestCode = async () => {
    setError(null);
    if (!isSchoolEmail(email)) {
      setError("Please use your @greenhill.org email address.");
      return;
    }
    setBusy(true);
    try {
      await sendCode(email);
      setStep("code");
      setCode("");
      setCooldown(RESEND_SECONDS);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async () => {
    setError(null);
    setBusy(true);
    try {
      await verifyCode(email, code);
      // Full navigation so the proxy sees the new session cookie.
      window.location.assign(safeNextPath(new URLSearchParams(window.location.search).get("next")));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="w-full max-w-sm rounded-2xl border border-stone-200 bg-white p-8 shadow-lg">
      <div className="flex items-center gap-2">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-teal-700 text-white">
          <Icon name="laser" className="h-6 w-6" />
        </span>
        <div>
          <h1 className="text-lg font-semibold leading-tight">Greenhill Laser</h1>
          <p className="text-xs text-stone-500">Design, queue and watch the laser cutter</p>
        </div>
      </div>

      {!configured ? (
        <p className="mt-6 rounded-lg bg-red-50 p-3 text-sm text-red-800">{MISSING_ENV_MESSAGE}</p>
      ) : step === "email" ? (
        <form
          className="mt-6 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void requestCode();
          }}
        >
          <label htmlFor="email" className="block text-sm font-medium">
            School email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            autoFocus
            required
            placeholder="you@greenhill.org"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/40"
          />
          <button type="submit" disabled={busy} className="w-full rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60">
            {busy ? "Sending…" : "Email me a sign-in code"}
          </button>
          <p className="text-xs text-stone-500">We&apos;ll email you a 6-digit code. No password needed.</p>
        </form>
      ) : (
        <form
          className="mt-6 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode();
          }}
        >
          <p className="text-sm text-stone-700">
            We sent a code to <b>{normalizeEmail(email)}</b>. It can take a minute to arrive — check Junk too.
          </p>
          <label htmlFor="code" className="block text-sm font-medium">
            6-digit code
          </label>
          <input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={12}
            value={code}
            onChange={(e) => setCode(cleanCode(e.target.value))}
            className="w-full rounded-lg border border-stone-300 px-3 py-2 text-center text-2xl font-semibold tracking-[0.4em] tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/40"
          />
          <button type="submit" disabled={busy || code.length < 6} className="w-full rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-60">
            {busy ? "Checking…" : "Sign in"}
          </button>
          <div className="flex justify-between text-xs">
            <button type="button" className="text-stone-600 hover:underline" onClick={() => (setStep("email"), setError(null))}>
              Use a different email
            </button>
            <button type="button" disabled={cooldown > 0 || busy} className="text-teal-700 hover:underline disabled:text-stone-400 disabled:no-underline" onClick={() => void requestCode()}>
              {cooldown > 0 ? `Send a new code in ${cooldown}s` : "Send a new code"}
            </button>
          </div>
        </form>
      )}

      {error && (
        <p role="alert" className="mt-4 flex gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <Icon name="alert" className="mt-0.5 h-4 w-4 shrink-0" />
          {error}
        </p>
      )}
    </div>
  );
}
