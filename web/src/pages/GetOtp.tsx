import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "../api";

type Phase =
  | { k: "form" }
  | { k: "waiting"; token: string; expiresAt: number }
  | { k: "received"; otp: string; card_last4: string | null; amount: string | null; sender: string; received_at: string }
  | { k: "delivered" }
  | { k: "expired" };

export function GetOtp() {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>({ k: "form" });
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const r = await api.post<{ token: string; expires_at: string }>("/api/otp-requests", { phone_no: phone, password });
      setPassword("");
      setPhase({ k: "waiting", token: r.token, expiresAt: Date.parse(r.expires_at) });
    } catch (err) {
      setError(err instanceof ApiError ? (err.status === 429 ? `${err.message}${err.retryAfter ? ` Try again in ${Math.ceil(err.retryAfter / 60)} min.` : ""}` : err.message) : "Something went wrong");
    } finally { setBusy(false); }
  };

  const poll = useCallback(async (token: string) => {
    try {
      const r = await api.get<any>(`/api/otp-requests/${token}`);
      if (r.status === "received") setPhase(r.otp ? { k: "received", ...r } : { k: "delivered" });
      else if (r.status === "expired") setPhase({ k: "expired" });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setPhase({ k: "expired" });
      // transient network errors: keep polling
    }
  }, []);

  useEffect(() => {
    if (phase.k !== "waiting") return;
    const token = phase.token;
    void poll(token);
    timer.current = window.setInterval(() => { setNow(Date.now()); void poll(token); }, 2000);
    const tick = window.setInterval(() => setNow(Date.now()), 500);
    return () => { clearInterval(timer.current); clearInterval(tick); };
  }, [phase.k === "waiting" ? phase.token : null, poll]);

  const reset = () => { setPhase({ k: "form" }); setError(""); setCopied(false); };
  const copy = async (otp: string) => {
    try { await navigator.clipboard.writeText(otp); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };

  if (phase.k === "form") {
    return (
      <section className="card narrow">
        <h1>Get OTP</h1>
        <p className="muted">Enter the phone number and its password. The OTP that arrives on that phone will appear here.</p>
        <form onSubmit={start}>
          <label>Phone number
            <input inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" placeholder="10-digit number" required />
          </label>
          <label>Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" required />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy || !phone || !password}>{busy ? "Checking…" : "Continue"}</button>
        </form>
      </section>
    );
  }
  if (phase.k === "waiting") {
    const left = Math.max(0, Math.ceil((phase.expiresAt - now) / 1000));
    return (
      <section className="card narrow center" aria-live="polite">
        <h1>Waiting for the OTP…</h1>
        <div className="spinner" aria-hidden="true" />
        <p>Listening on <strong>{phone}</strong>. Trigger the OTP now; it will show up here automatically.</p>
        <p className="muted">Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
        <button onClick={reset}>Cancel</button>
      </section>
    );
  }
  if (phase.k === "received") {
    return (
      <section className="card narrow center">
        <h1>Your OTP</h1>
        <p className="otp" aria-label="OTP" data-testid="otp">{phase.otp}</p>
        <button className="primary" onClick={() => copy(phase.otp)}>{copied ? "Copied ✓" : "Copy"}</button>
        <dl className="facts">
          {phase.card_last4 && <><dt>Card</dt><dd>•••• {phase.card_last4}</dd></>}
          {phase.amount && <><dt>Amount</dt><dd>₹{phase.amount}</dd></>}
          <dt>From</dt><dd>{phase.sender}</dd>
          <dt>Received</dt><dd>{new Date(phase.received_at).toLocaleTimeString()}</dd>
        </dl>
        <p className="muted">This OTP is shown once. Leaving this page will not show it again.</p>
        <button onClick={reset}>Done</button>
      </section>
    );
  }
  return (
    <section className="card narrow center">
      <h1>{phase.k === "delivered" ? "Already delivered" : "Request expired"}</h1>
      <p className="muted">{phase.k === "delivered" ? "This OTP was already shown. Start a new request to get another." : "No OTP arrived in time. Start again and trigger a fresh OTP."}</p>
      <button className="primary" onClick={reset}>Start over</button>
    </section>
  );
}
