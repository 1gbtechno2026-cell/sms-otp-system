import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type Account } from "../api";
import { ImportDialog } from "./ImportDialog";

type Editing = { mode: "add" } | { mode: "edit"; account: Account };

export function Accounts({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [importing, setImporting] = useState(false);
  const [confirm, setConfirm] = useState<{ phones: string[] } | null>(null);
  const [notice, setNotice] = useState("");

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return onUnauthorized();
    setError(e instanceof ApiError ? e.message : "Something went wrong");
  }, [onUnauthorized]);

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ accounts: Account[]; total: number }>(`/api/accounts?${new URLSearchParams({ ...(q.trim() ? { q: q.trim() } : {}), limit: "1000" })}`);
      setAccounts(r.accounts); setTotal(r.total); setError("");
      setSelected((s) => new Set([...s].filter((p) => r.accounts.some((a) => a.phone === p))));
    } catch (e) { fail(e); }
  }, [q, fail]);

  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  const toggle = (p: string) => setSelected((s) => { const n = new Set(s); n.has(p) ? n.delete(p) : n.add(p); return n; });
  const allSelected = !!accounts?.length && accounts.every((a) => selected.has(a.phone));

  const doDelete = async () => {
    if (!confirm) return;
    try {
      const r = confirm.phones.length === 1
        ? await api.del<{ deleted: number }>(`/api/accounts/${confirm.phones[0]}`)
        : await api.post<{ deleted: number }>("/api/accounts/bulk-delete", { phones: confirm.phones });
      setNotice(`Deleted ${r.deleted} account${r.deleted === 1 ? "" : "s"}.`);
      setConfirm(null); setSelected(new Set()); await load();
    } catch (e) { setConfirm(null); fail(e); }
  };

  return (
    <section>
      <div className="bar">
        <h1>Accounts <span className="count">{total}</span></h1>
        <input type="search" aria-label="Search accounts" placeholder="Search phone, operator, label" value={q} onChange={(e) => setQ(e.target.value)} />
        <button onClick={() => setImporting(true)}>Import CSV / Excel</button>
        <button className="primary" onClick={() => setEditing({ mode: "add" })}>Add account</button>
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {selected.size > 0 && (
        <div className="selbar" role="status">
          {selected.size} selected
          <button className="danger" onClick={() => setConfirm({ phones: [...selected] })}>Delete selected</button>
          <button className="link" onClick={() => setSelected(new Set())}>Clear</button>
        </div>
      )}
      {accounts === null ? <p className="muted">Loading…</p> : accounts.length === 0 ? (
        <p className="empty">{q ? "No accounts match your search." : "No accounts yet. Import a CSV/Excel file or add one."}</p>
      ) : (
        <div className="tablewrap">
          <table>
            <thead><tr>
              <th><input type="checkbox" aria-label="Select all" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(accounts.map((a) => a.phone)))} /></th>
              <th>Phone</th><th>Operator</th><th>Label</th><th>Status</th><th>Last used</th><th><span className="sr">Actions</span></th>
            </tr></thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.phone}>
                  <td><input type="checkbox" aria-label={`Select ${a.phone}`} checked={selected.has(a.phone)} onChange={() => toggle(a.phone)} /></td>
                  <td>{a.phone}</td><td>{a.operator || "—"}</td><td>{a.label || "—"}</td>
                  <td><span className={`pill ${a.isActive ? "stored" : "error"}`}>{a.isActive ? "active" : "disabled"}</span></td>
                  <td>{a.lastUsedAt ? new Date(a.lastUsedAt).toLocaleString() : "never"}</td>
                  <td className="rowactions">
                    <button className="link" onClick={() => setEditing({ mode: "edit", account: a })} aria-label={`Edit ${a.phone}`}>Edit</button>
                    <button className="link danger" onClick={() => setConfirm({ phones: [a.phone] })} aria-label={`Delete ${a.phone}`}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small">Passwords are stored as one-way hashes and cannot be viewed. To change one, edit the account and enter a new password.</p>

      {editing && <AccountForm editing={editing} onClose={() => setEditing(null)} onSaved={(m) => { setEditing(null); setNotice(m); void load(); }} onFail={fail} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} onImported={() => void load()} onUnauthorized={onUnauthorized} />}
      {confirm && (
        <div className="overlay" role="presentation">
          <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="del-title">
            <h2 id="del-title">Delete {confirm.phones.length === 1 ? confirm.phones[0] : `${confirm.phones.length} accounts`}?</h2>
            <p className="muted">The login is removed and the phone stops receiving new OTPs. Past messages are kept.</p>
            <div className="actions"><button onClick={() => setConfirm(null)}>Cancel</button><button className="danger solid" onClick={doDelete}>Delete</button></div>
          </div>
        </div>
      )}
    </section>
  );
}

function AccountForm({ editing, onClose, onSaved, onFail }: { editing: Editing; onClose: () => void; onSaved: (msg: string) => void; onFail: (e: unknown) => void }) {
  const a = editing.mode === "edit" ? editing.account : null;
  const [phone, setPhone] = useState(a?.phone ?? "");
  const [password, setPassword] = useState("");
  const [operator, setOperator] = useState(a?.operator ?? "");
  const [label, setLabel] = useState(a?.label ?? "");
  const [isActive, setActive] = useState(a?.isActive ?? true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (a) {
        await api.put(`/api/accounts/${a.phone}`, { ...(password ? { password } : {}), operator: operator || undefined, label, isActive });
        onSaved(`Updated ${a.phone}.`);
      } else {
        await api.post("/api/accounts", { phone_no: phone, password, operator, label });
        onSaved("Account added.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onFail(err);
      setError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally { setBusy(false); }
  };

  return (
    <div className="overlay" role="presentation">
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="acc-title" onSubmit={submit}>
        <h2 id="acc-title">{a ? `Edit ${a.phone}` : "Add account"}</h2>
        {!a && <label>Phone number<input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" required autoFocus /></label>}
        <label>{a ? "New password (leave blank to keep)" : "Password"}
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required={!a} autoComplete="new-password" />
        </label>
        <label>Operator <input value={operator} onChange={(e) => setOperator(e.target.value)} placeholder="JIO, AIRTEL, VI…" maxLength={32} /></label>
        <label>Label <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} /></label>
        {a && <label className="check"><input type="checkbox" checked={isActive} onChange={(e) => setActive(e.target.checked)} /> Active</label>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
    </div>
  );
}
