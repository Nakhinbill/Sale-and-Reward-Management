import type { Session } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { AdminPage } from "./components/AdminPage";
import { DrawOverlay } from "./components/DrawOverlay";
import { HomePage } from "./components/HomePage";
import { LeaderboardPage, ReceiptsPage, ResultsPage } from "./components/Pages";
import { RewardsPage } from "./components/RewardsPage";
import { SalesPage } from "./components/SalesPage";
import { ApiError, api, errorText } from "./lib/api";
import { AUTH_MODE_LABEL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./lib/config";
import { chosenCampaign } from "./lib/storage";
import { supabase } from "./lib/supabase";
import type { Campaign, Me } from "./lib/types";
import { LiveProvider, useLive } from "./live";

type Route = "home" | "sales" | "rewards" | "board" | "receipts" | "results" | "admin";
const ROUTES: Route[] = ["home", "sales", "rewards", "board", "receipts", "results", "admin"];

function useHashRoute(): [Route | null, (r: Route) => void] {
  const read = () => {
    const h = window.location.hash.replace(/^#\/?/, "") as Route;
    return ROUTES.includes(h) ? h : null;
  };
  const [route, setRoute] = useState<Route | null>(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [route, (r: Route) => (window.location.hash = `/${r}`)];
}

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return <Centered><p>ยังไม่ได้ตั้งค่า VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY</p></Centered>;
  }
  if (session === undefined) return <Centered><p className="muted">กำลังโหลด…</p></Centered>;
  if (!session) return <SignIn />;
  const meta = session.user.user_metadata ?? {};
  const profile = { display_name: text(meta.display_name) };
  return <Shell key={session.user.id} uid={session.user.id} email={session.user.email ?? ""} profile={profile} />;
}

/** Name the user typed when signing up (kept in Supabase Auth user metadata). */
type Profile = { display_name: string };

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="centered">{children}</div>;
}

const MIN_PASSWORD = 6; // Supabase Auth's default minimum

/** Thai message for a failed sign-up, keyed on Supabase Auth's error codes. */
function signUpErrorText(err: { code?: string; message: string; status?: number }): string {
  switch (err.code) {
    case "signup_disabled":
    case "email_provider_disabled":
      return "ระบบปิดการสมัครด้วยตนเอง กรุณาติดต่อผู้จัดกิจกรรมเพื่อขอบัญชี";
    case "user_already_exists":
    case "email_exists":
      return "อีเมลนี้มีบัญชีอยู่แล้ว กรุณาเข้าสู่ระบบ";
    case "weak_password":
      return "รหัสผ่านไม่ปลอดภัยพอ กรุณาตั้งรหัสผ่านที่ยาวและเดายากขึ้น";
    case "email_address_invalid":
      return "อีเมลไม่ถูกต้อง";
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return "มีการสมัครบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่";
  }
  return "สมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่";
}

function SignIn() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const signingUp = mode === "signup";

  const switchMode = (next: "signin" | "signup") => {
    setMode(next);
    setError(null);
    setNotice(null);
    setPassword("");
    setConfirm("");
  };

  const signIn = async () => {
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (!err) return;
    if (err.code === "email_not_confirmed") setError("กรุณายืนยันอีเมลจากลิงก์ที่ส่งไปก่อนเข้าสู่ระบบ");
    else setError(err.message.includes("Invalid login") ? "อีเมลหรือรหัสผ่านไม่ถูกต้อง" : "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่");
  };

  const signUp = async () => {
    if (password.length < MIN_PASSWORD) return setError(`รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร`);
    if (password !== confirm) return setError("รหัสผ่านทั้งสองช่องไม่ตรงกัน");
    if (!name.trim()) return setError("กรุณากรอกชื่อที่แสดง");
    const { data, error: err } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: window.location.origin + window.location.pathname,
        data: { display_name: name.trim() }, // used to join the campaign on first sign-in
      },
    });
    if (err) return setError(signUpErrorText(err));
    // With a session the user is signed in straight away (onAuthStateChange takes over). Without one the
    // project requires email confirmation. Supabase answers the same way for an already-registered
    // address, so this message deliberately doesn't say whether the account is new.
    if (!data.session) {
      setMode("signin");
      setPassword("");
      setConfirm("");
      setNotice("ส่งลิงก์ยืนยันไปที่อีเมลของคุณแล้ว กดยืนยันจากอีเมล แล้วกลับมาเข้าสู่ระบบที่นี่");
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await (signingUp ? signUp() : signIn());
    } catch {
      setError(signingUp ? "สมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่" : "เข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="signin">
      <form className="card signin-card" onSubmit={submit}>
        <div className="brand-mark" aria-hidden="true">🎡</div>
        <h1>{signingUp ? "สร้างบัญชีใหม่" : "ลุ้นโชคยอดขาย"}</h1>
        <p className="muted">
          {signingUp
            ? "สมัครด้วยอีเมลของคุณ เข้าสู่ระบบแล้วเริ่มบันทึกยอดขายได้ทันที"
            : "เข้าสู่ระบบครั้งเดียว แล้วบันทึกยอดขายเพื่อสะสมตั๋วลุ้นรางวัล"}
        </p>
        {notice && <p className="notice" role="status">{notice}</p>}
        <label className="field-label" htmlFor="email">อีเมล</label>
        <input id="email" className="input" type="email" autoComplete={signingUp ? "email" : "username"} value={email}
          onChange={(e) => setEmail(e.target.value)} required />
        <label className="field-label" htmlFor="password">รหัสผ่าน</label>
        <input id="password" className="input" type="password" autoComplete={signingUp ? "new-password" : "current-password"}
          minLength={signingUp ? MIN_PASSWORD : undefined} value={password} onChange={(e) => setPassword(e.target.value)} required />
        {signingUp && (
          <>
            <label className="field-label" htmlFor="confirm">ยืนยันรหัสผ่าน</label>
            <input id="confirm" className="input" type="password" autoComplete="new-password" value={confirm}
              onChange={(e) => setConfirm(e.target.value)} required />
            <NameField name={name} onName={setName} />
          </>
        )}
        {error && <p className="field-error" role="alert">{error}</p>}
        <button className="btn btn-primary btn-xl" disabled={busy}>
          {signingUp ? (busy ? "กำลังสร้างบัญชี…" : "สร้างบัญชี") : busy ? "กำลังเข้าสู่ระบบ…" : "เข้าสู่ระบบ"}
        </button>
        <p className="signin-switch">
          {signingUp ? "มีบัญชีอยู่แล้ว?" : "ยังไม่มีบัญชี?"}{" "}
          <button type="button" className="link-btn" onClick={() => switchMode(signingUp ? "signin" : "signup")}>
            {signingUp ? "เข้าสู่ระบบ" : "สร้างบัญชีใหม่"}
          </button>
        </p>
        {AUTH_MODE_LABEL && <p className="mock-badge">{AUTH_MODE_LABEL}</p>}
      </form>
    </div>
  );
}

/** If there is exactly one open campaign, use it; otherwise keep an explicit choice or ask. */
function pickCampaign(me: Me, uid: string, current: string | null): string | null {
  const list = me.campaigns;
  if (current && list.some((c) => c.id === current)) return current;
  const chosen = chosenCampaign.get(uid);
  if (chosen && list.some((c) => c.id === chosen)) return chosen;
  const joined = list.filter((c) => c.is_member);
  const pool = joined.length ? joined : list;
  const open = pool.filter((c) => !c.frozen_at);
  if (open.length === 1) return open[0].id;
  if (pool.length === 1) return pool[0].id;
  if (open.length === 0 && pool.length > 0) {
    // Nothing open: the most recently frozen campaign is where a draw is (or just was) happening.
    return [...pool].sort((a, b) => (b.frozen_at ?? "").localeCompare(a.frozen_at ?? ""))[0].id;
  }
  return null;
}

function NameField({ name, onName }: { name: string; onName: (v: string) => void }) {
  return (
    <>
      <label className="field-label" htmlFor="dname">ชื่อที่แสดง</label>
      <input id="dname" className="input" autoComplete="name" maxLength={80} value={name} placeholder="เช่น สมหญิง ใจดี"
        onChange={(e) => onName(e.target.value)} required />
    </>
  );
}

/**
 * Puts a signed-in employee into the current campaign. With the name from sign-up this happens on its
 * own; accounts without one (created before, or in the dashboard) type it once here.
 * onJoined reloads the campaign list and says whether the campaign is now visible.
 */
function JoinCampaign({ profile, onJoined }: { profile: Profile; onJoined: () => Promise<boolean> }) {
  const [name, setName] = useState(profile.display_name);
  const [busy, setBusy] = useState(!!profile.display_name);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const join = useCallback(async (n: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.join(n); // idempotent, so retrying after a network error is safe
      if (await onJoined()) return; // the campaign shows up and this screen goes away
      setError("เข้าร่วมแล้ว แต่ยังโหลดแคมเปญไม่ได้ กรุณาลองอีกครั้ง หรือติดต่อผู้จัดกิจกรรม");
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  }, [onJoined]);

  useEffect(() => {
    if (started.current || !profile.display_name) return;
    started.current = true;
    void join(profile.display_name);
  }, [join, profile]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy && name.trim()) void join(name.trim());
  };

  if (busy && !error) return <p className="muted">กำลังเข้าร่วมแคมเปญ…</p>;
  return (
    <form className="card" onSubmit={submit}>
      <h2 className="section-title">เข้าร่วมแคมเปญ</h2>
      <p>กรอกชื่อของคุณ เพื่อให้แสดงในตารางอันดับและวงล้อ</p>
      <NameField name={name} onName={setName} />
      {error && <p className="field-error" role="alert">{error}</p>}
      <button className="btn btn-primary btn-xl" disabled={busy || !name.trim()}>
        {busy ? "กำลังเข้าร่วม…" : "เข้าร่วม"}
      </button>
    </form>
  );
}

function Shell({ uid, email, profile }: { uid: string; email: string; profile: Profile }) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cid, setCid] = useState<string | null>(null);
  const [route] = useHashRoute();

  const loadMe = useCallback(async (): Promise<Me | null> => {
    try {
      const m = await api.me();
      setMe(m);
      setError(null);
      setCid((cur) => {
        const next = pickCampaign(m, uid, cur);
        if (next) chosenCampaign.set(uid, next); // keep this tab on the same campaign across reloads
        return next;
      });
      return m;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await supabase.auth.signOut();
      setError(errorText(e));
      return null;
    }
  }, [uid]);
  const afterJoin = useCallback(async () => ((await loadMe())?.campaigns.length ?? 0) > 0, [loadMe]);
  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const choose = (id: string | null) => {
    chosenCampaign.set(uid, id);
    setCid(id);
  };

  if (!me) {
    return (
      <Centered>
        {error ? (
          <div className="card">
            <p>{error}</p>
            <button className="btn btn-dark" onClick={() => void loadMe()}>ลองอีกครั้ง</button>
          </div>
        ) : (
          <p className="muted">กำลังโหลด…</p>
        )}
      </Centered>
    );
  }

  const campaign = me.campaigns.find((c) => c.id === cid) ?? null;

  if (!campaign) {
    // Employees only see campaigns they are in, so an empty list means "not joined yet".
    const mustJoin = !me.is_organizer && me.campaigns.length === 0;
    return (
      <div className="app">
        <TopBar email={email} />
        <main className="main stack">
          {mustJoin ? <JoinCampaign profile={profile} onJoined={afterJoin} /> : <CampaignPicker me={me} onPick={choose} />}
        </main>
      </div>
    );
  }

  const isMember = !!campaign.is_member;
  const tabs: { id: Route; label: string; icon: string }[] = [
    { id: "home", label: "หน้าแรก", icon: "🏠" },
    ...(isMember ? [{ id: "sales" as Route, label: "ยอดขาย", icon: "฿" }] : []),
    { id: "rewards", label: "รางวัล", icon: "🎁" },
    { id: "board", label: "อันดับ", icon: "🏆" },
    ...(isMember ? [{ id: "receipts" as Route, label: "ใบเสร็จ", icon: "🧾" }] : []),
    { id: "results", label: "ผลรางวัล", icon: "🎡" },
    ...(me.is_organizer ? [{ id: "admin" as Route, label: "จัดการ", icon: "⚙" }] : []),
  ];
  const active: Route = route && tabs.some((t) => t.id === route) ? route : tabs[0].id;

  return (
    <LiveProvider cid={campaign.id}>
      <div className="app">
        <TopBar email={email}>
          <CampaignSwitch me={me} campaign={campaign} onPick={choose} />
        </TopBar>
        <ConnectionPill />
        <FreezeWatcher onChange={() => void loadMe()} />
        <main className="main">
          {active === "home" && <HomePage uid={uid} cid={campaign.id} isMember={isMember} frozen={!!campaign.frozen_at} />}
          {active === "sales" && <SalesPage key={campaign.id} uid={uid} cid={campaign.id} campaignFrozen={!!campaign.frozen_at} />}
          {active === "rewards" && <RewardsPage cid={campaign.id} isMember={isMember} frozen={!!campaign.frozen_at} />}
          {active === "board" && <LeaderboardPage cid={campaign.id} />}
          {active === "receipts" && <ReceiptsPage cid={campaign.id} />}
          {active === "results" && <ResultsPage />}
          {active === "admin" && <AdminPage campaign={campaign} />}
        </main>
        <nav className="tabs" aria-label="เมนู">
          {tabs.map((t) => (
            <a key={t.id} href={`#/${t.id}`} className={t.id === active ? "tab active" : "tab"} aria-current={t.id === active ? "page" : undefined}>
              <span className="tab-icon" aria-hidden="true">{t.icon}</span>
              <span>{t.label}</span>
            </a>
          ))}
        </nav>
        <DrawOverlay uid={uid} cid={campaign.id} isMember={isMember} />
      </div>
    </LiveProvider>
  );
}

function TopBar({ email, children }: { email: string; children?: React.ReactNode }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <span className="logo" aria-hidden="true">🎡</span>
        <div className="topbar-main">{children ?? <strong>ลุ้นโชคยอดขาย</strong>}</div>
        <details className="account">
          <summary aria-label="บัญชี">☰</summary>
          <div className="account-menu">
            <p className="small">{email}</p>
            {AUTH_MODE_LABEL && <p className="mock-badge">{AUTH_MODE_LABEL}</p>}
            <ChangePassword />
            <button className="btn btn-ghost" onClick={() => void supabase.auth.signOut()}>ออกจากระบบ</button>
          </div>
        </details>
      </div>
    </header>
  );
}

/** Thai message for a failed password change, keyed on Supabase Auth's error codes. */
function passwordErrorText(err: { code?: string }): string {
  switch (err.code) {
    case "same_password":
      return "รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสผ่านเดิม";
    case "weak_password":
      return "รหัสผ่านไม่ปลอดภัยพอ กรุณาตั้งรหัสผ่านที่ยาวและเดายากขึ้น";
    case "reauthentication_needed":
    case "session_not_found":
      return "กรุณาออกจากระบบแล้วเข้าสู่ระบบใหม่ ก่อนเปลี่ยนรหัสผ่าน";
  }
  return "เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาลองใหม่";
}

/** Signed-in user sets a new password: type it twice, save. The current session stays signed in. */
function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const close = () => {
    setOpen(false);
    setPassword("");
    setConfirm("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (password.length < MIN_PASSWORD) return setMsg({ ok: false, text: `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD} ตัวอักษร` });
    if (password !== confirm) return setMsg({ ok: false, text: "รหัสผ่านทั้งสองช่องไม่ตรงกัน" });
    setBusy(true);
    setMsg(null);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) return setMsg({ ok: false, text: passwordErrorText(error) });
      close();
      setMsg({ ok: true, text: "เปลี่ยนรหัสผ่านแล้ว ครั้งหน้าใช้รหัสผ่านใหม่เข้าสู่ระบบ" });
    } catch {
      setMsg({ ok: false, text: "เปลี่ยนรหัสผ่านไม่สำเร็จ กรุณาลองใหม่" });
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <>
        {msg?.ok && <p className="field-ok small" role="status">{msg.text}</p>}
        <button className="btn btn-ghost" onClick={() => (setOpen(true), setMsg(null))}>เปลี่ยนรหัสผ่าน</button>
      </>
    );
  }
  return (
    <form className="change-password" onSubmit={submit} noValidate>
      <label className="field-label" htmlFor="new-password">รหัสผ่านใหม่</label>
      <input id="new-password" className="input" type="password" autoComplete="new-password" autoFocus value={password}
        onChange={(e) => (setPassword(e.target.value), setMsg(null))} />
      <label className="field-label" htmlFor="new-password-2">พิมพ์รหัสผ่านใหม่อีกครั้ง</label>
      <input id="new-password-2" className="input" type="password" autoComplete="new-password" value={confirm}
        onChange={(e) => (setConfirm(e.target.value), setMsg(null))} />
      {msg && !msg.ok && <p className="field-error" role="alert">{msg.text}</p>}
      <div className="row">
        <button className="btn btn-dark btn-sm" disabled={busy || !password || !confirm}>{busy ? "กำลังบันทึก…" : "บันทึกรหัสผ่าน"}</button>
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => (close(), setMsg(null))}>ยกเลิก</button>
      </div>
    </form>
  );
}

function statusLabel(c: Campaign) {
  return c.frozen_at ? "ปิดรับยอดแล้ว" : "เปิดรับยอด";
}

function CampaignSwitch({ me, campaign, onPick }: { me: Me; campaign: Campaign; onPick: (id: string) => void }) {
  return (
    <div className="campaign-switch">
      {me.campaigns.length > 1 ? (
        <select aria-label="เลือกแคมเปญ" value={campaign.id} onChange={(e) => onPick(e.target.value)}>
          {me.campaigns.map((c) => (
            <option key={c.id} value={c.id}>{c.name} · {statusLabel(c)}</option>
          ))}
        </select>
      ) : (
        <strong className="campaign-name">{campaign.name}</strong>
      )}
      {campaign.is_member && campaign.display_name && (
        <span className="small muted who-line">{campaign.display_name}{campaign.team ? ` · ${campaign.team}` : ""}</span>
      )}
    </div>
  );
}

function CampaignPicker({ me, onPick }: { me: Me; onPick: (id: string) => void }) {
  if (me.campaigns.length === 0) {
    return (
      <section className="card">
        <h2 className="section-title">ยังไม่มีแคมเปญ</h2>
        <p>สร้างแคมเปญโดยรันไฟล์ db/004_self_join.sql ใน Supabase SQL Editor แล้วโหลดหน้านี้ใหม่</p>
      </section>
    );
  }
  return (
    <section className="card">
      <h2 className="section-title">เลือกแคมเปญ</h2>
      <ul className="picker">
        {me.campaigns.map((c) => (
          <li key={c.id}>
            <button className="picker-item" onClick={() => onPick(c.id)}>
              <span className="picker-name">{c.name}</span>
              <span className={`status ${c.frozen_at ? "status-locked" : "status-good"}`}>{statusLabel(c)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Reload the campaign list (open/closed labels) when the live state reports a freeze. */
function FreezeWatcher({ onChange }: { onChange: () => void }) {
  const { live } = useLive();
  const frozen = live?.frozen_at ?? null;
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!live) return;
    if (seen.current !== undefined && seen.current !== frozen) onChange();
    seen.current = frozen;
  }, [live, frozen, onChange]);
  return null;
}

function ConnectionPill() {
  const { connection } = useLive();
  if (connection === "ok") return null;
  return <div className="conn-pill" role="status">กำลังเชื่อมต่อใหม่…</div>;
}
