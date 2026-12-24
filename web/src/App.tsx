import { useEffect, useState } from "react";
import { api } from "./api";
import { Accounts } from "./pages/Accounts";
import { GetOtp } from "./pages/GetOtp";
import { Login } from "./pages/Login";
import { Messages } from "./pages/Messages";

type Route = "otp" | "accounts" | "messages";
const parse = (): Route => (location.hash.startsWith("#/admin/messages") ? "messages" : location.hash.startsWith("#/admin") ? "accounts" : "otp");

export function App() {
  const [route, setRoute] = useState<Route>(parse());
  const [auth, setAuth] = useState<{ authenticated: boolean; loginEnabled: boolean } | null>(null);

  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  useEffect(() => {
    api.get<{ authenticated: boolean; loginEnabled: boolean }>("/api/admin/me").then(setAuth).catch(() => setAuth({ authenticated: false, loginEnabled: true }));
  }, []);

  const logout = async () => {
    await api.post("/api/admin/logout").catch(() => {});
    setAuth((a) => (a ? { ...a, authenticated: false } : a));
    location.hash = "#/";
  };
  const onUnauthorized = () => setAuth((a) => (a ? { ...a, authenticated: false } : a));
  const isAdminRoute = route !== "otp";

  return (
    <div className="shell">
      <header className="top">
        <a className="brand" href="#/">SMS&nbsp;OTP</a>
        <nav aria-label="Main">
          <a href="#/" aria-current={route === "otp" ? "page" : undefined}>Get OTP</a>
          <a href="#/admin" aria-current={isAdminRoute ? "page" : undefined}>Admin</a>
        </nav>
      </header>
      <main>
        {route === "otp" && <GetOtp />}
        {isAdminRoute && auth === null && <p className="muted" role="status">Loading…</p>}
        {isAdminRoute && auth && !auth.authenticated && <Login loginEnabled={auth.loginEnabled} onDone={() => setAuth({ ...auth, authenticated: true })} />}
        {isAdminRoute && auth?.authenticated && (
          <>
            <div className="tabs" role="tablist">
              <a role="tab" href="#/admin" aria-selected={route === "accounts"}>Accounts</a>
              <a role="tab" href="#/admin/messages" aria-selected={route === "messages"}>Messages</a>
              <button className="link" onClick={logout}>Log out</button>
            </div>
            {route === "accounts" ? <Accounts onUnauthorized={onUnauthorized} /> : <Messages onUnauthorized={onUnauthorized} />}
          </>
        )}
      </main>
    </div>
  );
}
