import { useState, type FormEvent } from "react";
import { api, ApiError } from "../api";

export function Login({ loginEnabled, onDone }: { loginEnabled: boolean; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!loginEnabled) {
    return <section className="card narrow"><h1>Admin</h1><p className="error" role="alert">Admin login is disabled. Set <code>ADMIN_PASSWORD</code> on the server.</p></section>;
  }
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try { await api.post("/api/admin/login", { password }); onDone(); }
    catch (err) { setError(err instanceof ApiError ? err.message : "Login failed"); }
    finally { setBusy(false); }
  };
  return (
    <section className="card narrow">
      <h1>Admin sign in</h1>
      <form onSubmit={submit}>
        <label>Admin password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus required />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy || !password}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </section>
  );
}
