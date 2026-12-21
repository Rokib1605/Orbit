import { createRoot } from "react-dom/client";
import { useEffect, useState, useRef } from "react";
import {
  startRegistration,
  startAuthentication,
} from "@simplewebauthn/browser";
import {
  ArrowRight,
  Check,
  Copy,
  Fingerprint,
  KeyRound,
  Laptop,
  LogOut,
  ShieldCheck,
  Smartphone,
  Ticket,
  Users,
} from "lucide-react";
import { Face, Logo } from "../art";
import "../style.css";
import "./devices.css";

type Device = {
  id: string;
  label: string;
  status: string;
  current: boolean;
  seen: number;
};
type Contact = { id: string; alias: string };
type State = {
  status: "initial" | "out" | "enroll" | "pending" | "trusted";
  alias?: string;
  session?: string;
  existing?: boolean;
  devices?: Device[];
  friends?: Contact[];
  blocked?: Contact[];
  deadline?: number;
};
const fixture = document.body.dataset.mode === "fixture";
const labels: Record<string, string> = {
  session_changed: "Your session changed. Reload and try again.",
  slow_down: "Too many attempts. Wait a minute.",
  sign_in: "Sign in again to continue.",
  expired: "That check expired. Try again.",
  check_code: "Check the six digits and the five-minute limit.",
  invite_unavailable: "That invite is no longer available. Ask for a new one.",
  device_limit: "Remove an old device or wait for a pending request to expire.",
};
async function request(
  path: string,
  data: unknown = {},
  retry = true,
): Promise<any> {
  const res = await fetch("/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (res.status === 401 && retry && ["state", "action", "v1/alpha/link"].includes(path)) {
    const renew = async () => {
      // A different tab may already have renewed the shared HttpOnly cookies.
      try {
        await request("state", {}, false);
      } catch {
        await request("refresh", {}, false);
      }
    };
    if (navigator.locks) await navigator.locks.request("orbit-session", renew);
    else await renew();
    return request(path, data, false);
  }
  const result = await res.json();
  if (!res.ok) throw new Error(result.code);
  return result;
}
function PhoneLink({ session }: { session: string }) {
  const [code, setCode] = useState("");
  const [until, setUntil] = useState(0);
  const [linkedUntil, setLinkedUntil] = useState(0);
  const [now, setNow] = useState(Date.now);
  const linked = linkedUntil > now;
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const last = useRef(0);
  async function manage(op: "issue" | "disconnect" | "status") {
    const index = ++last.current;
    if (op !== "status") {
      setBusy(true);
      setError("");
      setCode("");
    }
    try {
      const response = await request("v1/alpha/link", { session, op });
      if (index !== last.current) return;
      setNow(Date.now());
      setLinkedUntil(response.linked ? response.expires : 0);
      if (op === "issue") {
        setCode(response.code);
        setUntil(response.until);
      } else if (response.linked || op === "disconnect") setCode("");
    } catch {
      if (index === last.current && op !== "status")
        setError("Link unavailable. Check your session and try again.");
    } finally {
      if (op !== "status") setBusy(false);
    }
  }
  useEffect(() => { void manage("status"); }, []);
  useEffect(() => {
    if ((!code && !linked) || busy) return;
    const tick = setInterval(() => {
      const stamp = Date.now();
      setNow(stamp);
      if (code && stamp >= until) setCode("");
    }, code ? 1000 : 10000);
    const refresh = () => {
      if (document.visibilityState === "visible") void manage("status");
    };
    const timer = setInterval(refresh, code ? 3000 : 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(tick);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [code, until, busy, linked]);
  return <details onToggle={e => {
    if (e.currentTarget.open && !busy) void manage("status");
  }}>
    <summary style={{cursor:"pointer", padding:"14px 0"}}>Android · USB pairing</summary>
    <p>Use fictional data. Connect your phone via USB forwarding first.</p>
    {linked && <>
      <p role="status">Android linked</p>
      <p>Link ends by {new Date(linkedUntil).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"})} on this laptop’s clock. Replacing it disconnects the current phone.</p>
    </>}
    {code && seconds > 0 && <>
      <p>Enter this private code in ORBIT Alpha on your phone.</p>
      <output aria-label="Phone pairing code" style={{fontSize:18,letterSpacing:1,overflowWrap:"anywhere"}}>
        {code.match(/.{4}/g)?.join(" ")}
      </output>
      <p role="timer">Code expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2,"0")}</p>
    </>}
    <button className="outline" disabled={busy} onClick={() => {
      if (!linked || window.confirm("Disconnect the linked phone and issue a replacement code?")) void manage("issue");
    }}>{linked ? "Replace phone link" : "Generate phone code"}</button>
    <button className="quiet" disabled={busy} onClick={() => manage("disconnect")}>Disconnect phone</button>
    {error && <p role="alert">{error}</p>}
  </details>;
}
function App() {
  const [s, show] = useState<State>({ status: "initial" }),
    [error, fail] = useState(
      location.search ? "Sign-in failed. Please try again." : "",
    ),
    [busy, setBusy] = useState(false);
  const [label, setLabel] = useState(
    innerWidth < 700 ? "My phone" : "My laptop",
  );
  const [token, invite] = useState(""),
    [input, fill] = useState(""),
    [code, setCode] = useState(sessionStorage.getItem("orbit.pending") || "");
  const [selection, select] = useState<Device>(),
    [digits, write] = useState(""),
    [tab, switchTo] = useState(0),
    [note, say] = useState("");
  const version = useRef(0);
  function reset() {
    if (document.body.dataset.alpha === "1" && s.session) {
      try {
        const prefix = "orbit.alpha1.queue." + s.session + ".";
        for (const k of Object.keys(localStorage))
          if (k.startsWith(prefix)) localStorage.removeItem(k);
      } catch { /* Storage may be unavailable in a private profile. */ }
    }
    setCode("");
    sessionStorage.removeItem("orbit.pending");
    fill("");
    invite("");
    select(undefined);
    write("");
    switchTo(0);
    say("");
  }
  async function sync() {
    const v = ++version.current;
    try {
      const next = await request("state");
      if (v !== version.current) return;
      if (s.session && next.session !== s.session) reset();
      if (
        s.status === "pending" &&
        next.status === "trusted" &&
        s.session === next.session
      ) {
        reset();
        say("Device approved");
      }
      show(next);
    } catch (e) {
      if (v !== version.current) return;
      if ((e as Error).message === "sign_in") {
        reset();
        show({ status: "out" });
        if (s.status !== "initial") fail("Session ended. Sign in to continue.");
      } else fail("Connection unavailable. Reload to reconnect.");
    }
  }
  useEffect(() => {
    sync();
  }, []);
  useEffect(() => {
    if (!["pending", "trusted"].includes(s.status) || busy) return;
    const id = setInterval(sync, s.status === "pending" ? 1200 : 2800);
    return () => clearInterval(id);
  }, [s.status, s.session, busy]);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    version.current++;
    setBusy(true);
    fail("");
    say("");
    try {
      await fn();
    } catch (e) {
      const err = e as Error;
      fail(
        labels[err.message] ||
          (/Allowed|InvalidState|WebAuthn/.test(err.name)
            ? "Passkey cancelled or unavailable. Try your existing passkey."
            : "That action could not be completed. Try again."),
      );
    } finally {
      setBusy(false);
    }
  }
  function login(account?: string) {
    run(async () => {
      reset();
      location.assign((await request("login", { account })).url);
    });
  }
  function verify(mode: "register" | "signin") {
    run(async () => {
      const optionsJSON = await request("options", { mode });
      const response =
        mode === "register"
          ? await startRegistration({ optionsJSON })
          : await startAuthentication({ optionsJSON });
      const info = await request("verify", { response, label });
      if (info.code) {
        setCode(info.code);
        sessionStorage.setItem("orbit.pending", info.code);
      }
      await sync();
    });
  }
  function action(op: string, id?: string, value?: string) {
    run(async () => {
      const r = await request("action", {
        op,
        id,
        code: value,
        session: s.session,
      });
      if (op === "logout") {
        reset();
        show({ status: "out" });
        return;
      }
      if (op === "invite") invite(r.token);
      if (op === "accept") fill("");
      if (op === "approve" || op === "revoke") {
        select(undefined);
        write("");
      }
      await sync();
      say(
        (
          {
            approve: "Device approved",
            revoke: "Access removed",
            accept: "Friend added",
            block: "Blocked",
            unblock: "Unblocked",
          } as Record<string, string>
        )[op] || "",
      );
    });
  }
  return (
    <div className="trust">
      <section>
        <div className="top">
          <Logo size={37} />
          ORBIT <small>{fixture ? "Test accounts" : "Provider test"}</small>
        </div>
        {s.status === "initial" && <p>Opening device settings…</p>}
        {s.status === "out" && (
          <>
            <div className="hero">
              <Fingerprint size={48} />
            </div>
            <h1>Welcome to ORBIT</h1>
            <p>
              {fixture
                ? "Choose a fictional account to test passkeys. The first passkey starts a new account."
                : "Continue with your email provider, then verify a passkey."}
            </p>
            {fixture ? (
              ["Rokib", "Nila", "Farhan", "Maya", "Ayan"].map((name) => (
                <button
                  key={name}
                  className="row"
                  disabled={busy}
                  onClick={() => login(name)}
                >
                  <Face size={38} id={name.toLowerCase()} />
                  {name}
                  <ArrowRight size={18} />
                </button>
              ))
            ) : (
              <button
                className="primary"
                disabled={busy}
                onClick={() => login()}
              >
                Continue with email
              </button>
            )}
          </>
        )}
        {s.status === "enroll" && (
          <>
            <div className="hero">
              <KeyRound size={42} />
            </div>
            <h1>Hello, {s.alias}</h1>
            {s.existing ? (
              <>
                <p>
                  Sign in with an approved passkey or ask an existing device to
                  approve a new one.
                </p>
                <button
                  className="primary"
                  disabled={busy}
                  onClick={() => verify("signin")}
                >
                  Use existing passkey
                </button>
                <h3>New passkey</h3>
              </>
            ) : (
              <p>
                Create your first passkey. Your browser will ask you to confirm.
              </p>
            )}
            <label>
              Device name
              <input
                maxLength={36}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <button
              disabled={!label.trim() || busy}
              className={s.existing ? "outline" : "primary"}
              onClick={() => verify("register")}
            >
              {s.existing ? "Add a new passkey" : "Create passkey"}
            </button>
            <button
              className="quiet"
              onClick={() =>
                run(async () => {
                  await request("cancel");
                  reset();
                  show({ status: "out" });
                })
              }
            >
              Use another account
            </button>
          </>
        )}
        {s.status === "pending" && (
          <>
            <div className="hero">
              <Smartphone size={43} />
            </div>
            <h1>Approve this device</h1>
            <p>
              Open Devices on your signed-in browser. Select Review and enter
              this code there.
            </p>
            <output>{code || "Code unavailable"}</output>
            <p>
              Expires at {new Date(s.deadline!).toLocaleTimeString()}. Keep this
              window open. Never send the code in a message.
            </p>
            <button
              className="quiet"
              disabled={busy}
              onClick={() => action("logout")}
            >
              Sign out
            </button>
          </>
        )}
        {s.status === "trusted" && (
          <>
            <div className="heading">
              <h1>{s.alias}</h1>
              <button
                disabled={busy}
                aria-label="Sign out"
                onClick={() => action("logout")}
              >
                <LogOut size={21} />
              </button>
            </div>
            {document.body.dataset.alpha === "1" && (
              <button className="primary" disabled={busy} onClick={() => location.assign("/alpha")}>
                Open chats <ArrowRight size={18} />
              </button>
            )}
            <div className="filters">
              {["Devices", "Friends"].map((name, i) => (
                <button
                  key={name}
                  aria-pressed={tab === i}
                  onClick={() => {
                    switchTo(i);
                    fail("");
                    say("");
                    select(undefined);
                    write("");
                  }}
                >
                  {i ? <Users size={18} /> : <Laptop size={18} />}
                  {name}
                </button>
              ))}
            </div>
            {tab === 0 ? (
              <>
                {document.body.dataset.alpha === "1" && s.session &&
                  <PhoneLink key={s.session} session={s.session} />}
                <h3>Passkeys · {s.devices?.length}</h3>
                {s.devices?.map((d) => (
                  <div className={"tile " + d.status} key={d.id}>
                    <div className="heading">
                      <span className="emblem">
                        {d.current ? (
                          <ShieldCheck size={23} />
                        ) : (
                          <Smartphone size={22} />
                        )}
                      </span>
                      <div>
                        <b>{d.label}</b>
                        <small>
                          {d.current
                            ? "This sign-in"
                            : d.status === "pending"
                              ? "Waiting for approval"
                              : "Last active " +
                                new Date(d.seen).toLocaleTimeString()}
                        </small>
                      </div>
                      {!d.current && (
                        <button
                          onClick={() => {
                            select(selection?.id === d.id ? undefined : d);
                            write("");
                            fail("");
                          }}
                        >
                          {selection?.id === d.id
                            ? "Close"
                            : d.status === "pending"
                              ? "Review"
                              : "Manage"}
                        </button>
                      )}
                    </div>
                    {selection?.id === d.id && (
                      <>
                        {d.status === "pending" ? (
                          <>
                            <p>
                              Only approve a device you have in front of you.
                            </p>
                            <label>
                              Six-digit code
                              <input
                                inputMode="numeric"
                                maxLength={6}
                                autoComplete="off"
                                placeholder="000000"
                                value={digits}
                                onChange={(e) =>
                                  write(e.target.value.replace(/\D/g, ""))
                                }
                              />
                            </label>
                            <button
                              className="primary"
                              disabled={busy || digits.length !== 6}
                              onClick={() => action("approve", d.id, digits)}
                            >
                              Approve device
                            </button>
                          </>
                        ) : (
                          <p>Revoking this passkey ends all its sessions.</p>
                        )}
                        <button
                          disabled={busy}
                          className="danger"
                          onClick={() => action("revoke", d.id)}
                        >
                          {d.status === "pending"
                            ? "Deny request"
                            : "Revoke access"}
                        </button>
                      </>
                    )}
                  </div>
                ))}
                <p>
                  Some passkeys sync across devices. Each row represents a
                  credential, which can be shared by several browsers.
                </p>
              </>
            ) : (
              <>
                <h3>One-time invitation</h3>
                <button
                  className="outline"
                  disabled={busy}
                  onClick={() => action("invite")}
                >
                  <Ticket size={20} />
                  Create invite
                </button>
                {token && (
                  <>
                    <p>
                      Share privately. The first eligible account to redeem it
                      becomes a friend. Expires in 10 minutes.
                    </p>
                    <input
                      aria-label="Your invite"
                      readOnly
                      value={token}
                      onFocus={(e) => e.target.select()}
                    />
                    <button
                      className="quiet"
                      onClick={() =>
                        run(async () => {
                          await navigator.clipboard.writeText(token);
                          say("Copied");
                        })
                      }
                    >
                      <Copy size={17} />
                      Copy invite
                    </button>
                  </>
                )}
                <label>
                  Received an invite?
                  <input
                    placeholder="Paste invite"
                    value={input}
                    onChange={(e) => fill(e.target.value.trim())}
                  />
                </label>
                <button
                  className="primary"
                  disabled={busy || !input}
                  onClick={() => action("accept", undefined, input)}
                >
                  Accept invite
                </button>
                <h3>Friends · {s.friends?.length}</h3>
                {[...s.friends!, ...s.blocked!].map((x) => {
                  const blocked = s.blocked!.includes(x);
                  return (
                    <div className="heading" key={x.id}>
                      <b>{x.alias}</b>
                      <button
                        disabled={busy}
                        onClick={() =>
                          action(blocked ? "unblock" : "block", x.id)
                        }
                      >
                        {blocked ? "Unblock" : "Block"}
                      </button>
                    </div>
                  );
                })}
              </>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        {note && (
          <p role="status">
            <Check size={17} />
            {note}
          </p>
        )}
        <small className="caption">
          Device lab · Separate from demo chats
          <br />
          Use a test browser profile and sample data.
        </small>
      </section>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
