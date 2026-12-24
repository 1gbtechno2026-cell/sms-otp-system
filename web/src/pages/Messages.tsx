import { Fragment, useCallback, useEffect, useState } from "react";
import { api, ApiError, type LogEntry } from "../api";

const OUTCOMES = ["", "stored", "unmatched_phone", "bad_payload", "error"];

export function Messages({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [logs, setLogs] = useState<LogEntry[] | null>(null);
  const [outcome, setOutcome] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [next, setNext] = useState<string | null>(null);

  const load = useCallback(async (before?: string) => {
    setError("");
    const qs = new URLSearchParams({ limit: "25" });
    if (outcome) qs.set("outcome", outcome);
    if (phone.trim()) qs.set("phone", phone.trim());
    if (before) qs.set("before", before);
    try {
      const r = await api.get<{ logs: LogEntry[]; next_before: string | null }>(`/api/logs?${qs}`);
      setLogs((prev) => (before && prev ? [...prev, ...r.logs] : r.logs));
      setNext(r.next_before);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e instanceof ApiError ? e.message : "Could not load messages");
    }
  }, [outcome, phone, onUnauthorized]);

  useEffect(() => { void load(); }, [load]);

  return (
    <section>
      <div className="bar">
        <h1>Messages</h1>
        <label className="inline">Outcome
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            {OUTCOMES.map((o) => <option key={o} value={o}>{o || "all"}</option>)}
          </select>
        </label>
        <label className="inline">Phone
          <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10 digits" inputMode="numeric" />
        </label>
        <button onClick={() => load()}>Refresh</button>
      </div>
      <p className="muted">Everything the SMS forwarder sent to the webhook, newest first. Entries are deleted automatically after the retention period.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {logs && logs.length === 0 && <p className="empty">No messages yet.</p>}
      {logs && logs.length > 0 && (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Time</th><th>Outcome</th><th>Phone</th><th>Sender</th><th>OTP?</th><th>Parser</th><th /></tr></thead>
            <tbody>
              {logs.map((l) => (
                <Fragment key={l.id}>
                  <tr>
                    <td>{new Date(l.received_at).toLocaleString()}</td>
                    <td><span className={`pill ${l.outcome}`}>{l.outcome}</span></td>
                    <td>{l.parsed?.recipient || "—"}</td>
                    <td>{l.parsed?.sender || "—"}</td>
                    <td>{l.parsed ? (l.parsed.has_otp ? "yes" : "no") : "—"}</td>
                    <td>{l.parsed?.parser || "—"}</td>
                    <td><button className="link" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id}>{open === l.id ? "Hide" : "Raw"}</button></td>
                  </tr>
                  {open === l.id && (
                    <tr className="rawrow"><td colSpan={7}>
                      <pre>{l.body ?? "(empty)"}</pre>
                      {l.error && <p className="error">Error: {l.error}</p>}
                      <p className="muted">{l.path} · HTTP {l.http_status ?? "?"} · from {l.ip}</p>
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {next && <button onClick={() => load(next)}>Load more</button>}
    </section>
  );
}
