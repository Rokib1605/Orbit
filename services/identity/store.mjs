import { installPhone } from "../alpha/phone.mjs";
import { installDelivery } from "../alpha/delivery.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
export const secret = () => randomBytes(32).toString("base64url");
export const digest = (x) => createHash("sha256").update(x).digest("base64url");
const minute = 60_000,
  ttl = 10 * minute;
export class Rejected extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}
export function check(ok, status = 403, code = "unavailable") {
  if (!ok) throw new Rejected(status, code);
}
export function store(path = ":memory:", now = Date.now, { alpha1 = false } = {}) {
  // REV-15 adversarial: only exact true installs the alpha
  // phone/delivery lab; a truthy "false" previously did.
  alpha1 = alpha1 === true;
  const db = new DatabaseSync(path);
  db.exec(`
 PRAGMA foreign_keys=ON;
 PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,issuer TEXT NOT NULL,subject TEXT NOT NULL,alias TEXT NOT NULL, UNIQUE(issuer,subject));
 CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, uid TEXT NOT NULL REFERENCES users(id), credential TEXT UNIQUE NOT NULL, key BLOB NOT NULL,counter INTEGER NOT NULL,label TEXT NOT NULL, status TEXT NOT NULL, seen INTEGER NOT NULL, code TEXT, deadline INTEGER);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,device TEXT NOT NULL REFERENCES devices(id),access TEXT UNIQUE NOT NULL,until INTEGER NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS refresh(hash TEXT PRIMARY KEY, sid TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,used INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY,uid TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS cancelled(hash TEXT REFERENCES invites(hash) ON DELETE CASCADE,recipient TEXT,PRIMARY KEY(hash,recipient));
 CREATE TABLE IF NOT EXISTS friends(a TEXT,b TEXT,PRIMARY KEY(a,b),CHECK(a<b));
 CREATE TABLE IF NOT EXISTS blocks(actor TEXT,target TEXT,PRIMARY KEY(actor,target));
 CREATE INDEX IF NOT EXISTS owner ON devices(uid,status);
 CREATE INDEX IF NOT EXISTS session_device ON sessions(device);
 `);
  const get = (s, ...v) => db.prepare(s).get(...v),
    run = (s, ...v) => db.prepare(s).run(...v),
    all = (s, ...v) => db.prepare(s).all(...v);
  function tx(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function prune() {
    run("DELETE FROM sessions WHERE expires<=?", now());
    run("DELETE FROM invites WHERE expires<=?", now());
    run(
      "UPDATE devices SET status='expired',code=NULL WHERE status='pending' AND deadline<=?",
      now(),
    );
  }
  function account(issuer, subject, alias) {
    // B6-B AB5: only subject was shape-checked. A 100k alias
    // was stored and echoed in state/friends, and a null
    // issuer was silently swallowed by INSERT OR IGNORE
    // (NOT NULL conflict ignored, account() returned
    // undefined -- verified). Bound every field like the
    // provider does (sub <=255, alias sliced to 30 there;
    // 128 here is generous) and require the row to exist.
    check(typeof issuer === "string" && issuer.length >= 1 &&
      issuer.length <= 512 && typeof subject === "string" &&
      subject.length >= 1 && subject.length <= 255 &&
      typeof alias === "string" && alias.length >= 1 &&
      alias.length <= 128, 400);
    // B30-B AZ2: INSERT OR IGNORE froze the first-seen alias
    // forever; every login re-presents the current IdP alias,
    // so follow it (id/issuer/subject identity unchanged).
    run(
      "INSERT INTO users VALUES(?,?,?,?) ON CONFLICT(issuer,subject) DO UPDATE SET alias=excluded.alias",
      randomUUID(),
      issuer,
      subject,
      alias,
    );
    const row = get(
      "SELECT id,alias FROM users WHERE issuer=? AND subject=?",
      issuer,
      subject,
    );
    check(row, 400);
    return row;
  }
  function devices(uid) {
    prune();
    return all(
      "SELECT * FROM devices WHERE uid=? AND status IN ('trusted','pending')",
      uid,
    );
  }
  function session(device) {
    const sid = randomUUID(),
      access = secret(),
      refresh = secret();
    run(
      "INSERT INTO sessions VALUES(?,?,?,?,?)",
      sid,
      device,
      digest(access),
      now() + ttl,
      now() + 24 * 60 * minute,
    );
    run("INSERT INTO refresh(hash,sid) VALUES(?,?)", digest(refresh), sid);
    return { access, refresh };
  }
  function register(uid, credential, label) {
    // B6-B AB5: credential/label were unvalidated -- a 100k
    // public key, 100k label and negative counter were stored
    // verbatim (verified). WebAuthn credential ids/keys are
    // small; the server already slices labels to 36.
    check(typeof uid === "string" && uid.length >= 1 &&
      credential && typeof credential === "object" &&
      typeof credential.id === "string" &&
      credential.id.length >= 1 && credential.id.length <= 1024 &&
      credential.publicKey instanceof Uint8Array &&
      credential.publicKey.length >= 1 &&
      credential.publicKey.length <= 4096 &&
      Number.isSafeInteger(credential.counter) &&
      credential.counter >= 0 && credential.counter <= 4294967295 &&
      typeof label === "string" && label.length >= 1 &&
      label.length <= 64, 400);
    return tx(() => {
      prune();
      const count = get(
        "SELECT COUNT(*) n FROM devices WHERE uid=? AND status='trusted'",
        uid,
      ).n;
      check(
        count < 10 &&
          get(
            "SELECT COUNT(*) n FROM devices WHERE uid=? AND status='pending'",
            uid,
          ).n < 4,
        429,
        "device_limit",
      );
      check(
        !get("SELECT id FROM devices WHERE credential=?", credential.id),
        409,
        "duplicate",
      );
      const id = randomUUID(),
        code = count ? String(randomInt(100000, 1000000)) : null;
      run(
        "INSERT INTO devices VALUES(?,?,?,?,?,?,?,?,?,?)",
        id,
        uid,
        credential.id,
        credential.publicKey,
        credential.counter,
        label,
        count ? "pending" : "trusted",
        now(),
        code ? digest(id + code) : null,
        now() + 5 * minute,
      );
      return { tokens: session(id), code };
    });
  }
  function authenticate(uid, credential, previous, counter) {
    // B6-B AB5: the signature counter could regress (verified
    // -5 -> -100 accepted), defeating clone detection at this
    // layer if the caller/library check is bypassed. Counters
    // are uint32 and must increase, except the always-zero
    // authenticators WebAuthn allows (0 -> 0).
    check(typeof uid === "string" && typeof credential === "string" &&
      Number.isSafeInteger(previous) && previous >= 0 &&
      previous <= 4294967295 && Number.isSafeInteger(counter) &&
      counter >= 0 && counter <= 4294967295 &&
      (counter > previous || (counter === 0 && previous === 0)), 400);
    return tx(() => {
      const d = get(
        "SELECT * FROM devices WHERE credential=? AND uid=? AND status='trusted' AND counter=?",
        credential,
        uid,
        previous,
      );
      check(d);
      run(
        "UPDATE devices SET counter=?,seen=? WHERE id=?",
        counter,
        now(),
        d.id,
      );
      return session(d.id);
    });
  }
  function actor(access, pending = false) {
    // B34-B BD4: a non-string/unbounded access token reached
    // createHash().update() as an opaque TypeError (or a whole
    // 100k hash) instead of 401 sign_in. Real tokens are the
    // 43-char secret() shape; 128 is generous.
    check(typeof access === "string" && access.length <= 128,
      401, "sign_in");
    prune();
    const a = get(
      "SELECT s.id sid,d.id device,d.uid,d.status,d.deadline,u.alias FROM sessions s JOIN devices d ON d.id=s.device JOIN users u ON u.id=d.uid WHERE s.access=? AND s.until>? AND d.status IN ('trusted','pending')",
      digest(access || ""),
      now(),
    );
    check(a, 401, "sign_in");
    check(pending || a.status === "trusted", 403, "awaiting_approval");
    run(
      "UPDATE devices SET seen=? WHERE id=? AND seen<?",
      now(),
      a.device,
      now() - minute,
    );
    return a;
  }
  function rotate(token) {
    check(typeof token === "string" && token.length <= 128,
      401, "sign_in"); // BD4, as actor
    const result = tx(() => {
      prune();
      const hash = digest(token || "");
      const r = get(
        "SELECT r.sid,r.used,d.status FROM refresh r JOIN sessions s ON s.id=r.sid JOIN devices d ON d.id=s.device WHERE hash=?",
        hash,
      );
      if (!r) return;
      if (r.used || r.status !== "trusted") {
        run("DELETE FROM sessions WHERE id=?", r.sid);
        return;
      }
      const access = secret(),
        refresh = secret();
      run("UPDATE refresh SET used=1 WHERE hash=?", hash);
      run("INSERT INTO refresh(hash,sid) VALUES(?,?)", digest(refresh), r.sid);
      run(
        "UPDATE sessions SET access=?,until=? WHERE id=?",
        digest(access),
        now() + ttl,
        r.sid,
      );
      return { access, refresh };
    });
    check(result, 401, "sign_in");
    return result;
  }
  const relationships = (uid) => ({
    friends: all(
      "SELECT u.id,u.alias FROM users u JOIN friends f ON (u.id=f.a AND f.b=?) OR (u.id=f.b AND f.a=?) ORDER BY u.alias,u.id",
      uid, uid,
    ),
    blocked: all(
      "SELECT u.id,u.alias FROM users u JOIN blocks b ON b.target=u.id WHERE b.actor=? ORDER BY u.alias,u.id",
      uid,
    ),
  });
  // Called inside the authenticated browser or companion transaction.
  // Never accept a caller-supplied acting user.
  function relationship(uid, { op, id, code }) {
    if (op === "invite") {
      run("DELETE FROM invites WHERE expires<=?", now());
      check(get("SELECT COUNT(*) n FROM invites WHERE uid=?", uid).n < 12,
        429, "invite_limit");
      const token = secret();
      run(
        "INSERT INTO invites VALUES(?,?,?)",
        digest(token),
        uid,
        now() + ttl,
      );
      return { token };
    } else if (op === "accept") {
      check(typeof code === "string", 400);
      const inv = get(
        "SELECT * FROM invites WHERE hash=? AND expires>?",
        digest(code),
        now(),
      );
      check(
        inv &&
          uid !== inv.uid &&
          !get(
            "SELECT 1 FROM cancelled WHERE hash=? AND recipient=?",
            inv.hash,
            uid,
          ),
        409,
        "invite_unavailable",
      );
      const pair = [uid, inv.uid].sort();
      check(
        !get(
          "SELECT 1 FROM blocks WHERE (actor=? AND target=?) OR (actor=? AND target=?)",
          ...pair,
          ...pair.toReversed(),
        ),
        409,
        "invite_unavailable",
      );
      run("DELETE FROM invites WHERE hash=?", digest(code));
      run("INSERT OR IGNORE INTO friends VALUES(?,?)", ...pair);
    } else if (op === "block") {
      // B5-B AA5: blocking required an existing friendship
      // (the DELETE's changes count was checked), so a stranger
      // or group co-member could not be blocked here -- the
      // network service explicitly allows that (MB22:
      // "blocking must not require friendship"). Require only
      // that the target account exists (bounds blocks rows to
      // real accounts, like the network check), then unfriend
      // if needed.
      check(typeof id === "string" && id !== uid &&
        get("SELECT id FROM users WHERE id=?", id));
      const pair = [uid, id].sort();
      run("DELETE FROM friends WHERE a=? AND b=?", ...pair);
      run("INSERT OR IGNORE INTO blocks VALUES(?,?)", uid, id);
      for (const [owner, recipient] of [
        [uid, id],
        [id, uid],
      ])
        run(
          "INSERT OR IGNORE INTO cancelled(hash,recipient) SELECT hash,? FROM invites WHERE uid=?",
          recipient,
          owner,
        );
    } else if (op === "unblock") {
      // B5-B AA5: unblock was the one relationship op with no
      // id type check; a non-string id reached the SQLite
      // binder and threw an opaque TypeError (500) instead of
      // a clean rejection (verified).
      check(typeof id === "string", 400);
      for (const [owner, recipient] of [
        [uid, id],
        [id, uid],
      ])
        run(
          "INSERT OR IGNORE INTO cancelled(hash,recipient) SELECT hash,? FROM invites WHERE uid=?",
          recipient,
          owner,
        );
      check(
        run("DELETE FROM blocks WHERE actor=? AND target=?", uid, id).changes,
      );
    } else throw new Rejected(400, "unsupported");
    return {};
  }
  function state(access) {
    const a = actor(access, true);
    if (a.status === "pending")
      return { status: a.status, deadline: a.deadline, session: a.sid };
    return {
      status: a.status,
      session: a.sid,
      alias: a.alias,
      uid: a.uid,
      devices: devices(a.uid).map(({ id, label, status, seen, deadline }) => ({
        id,
        label,
        status,
        seen,
        current: a.device === id,
        deadline,
      })),
      ...relationships(a.uid),
    };
  }
  function mutate(access, data) {
    // BD4: null/string data destructured-threw TypeError.
    // Auth still runs first (BC4 pattern); shape is 400 after.
    const { op, id, code } =
      data && typeof data === "object" && !Array.isArray(data)
        ? data : {};
    return tx(() => {
      const a = actor(access, op === "logout");
      check(data && typeof data === "object" && !Array.isArray(data),
        400, "invalid_request");
      const uid = a.uid;
      const device = () =>
        get("SELECT * FROM devices WHERE uid=? AND id=?", uid, id);
      if (op === "logout") {
        run("DELETE FROM sessions WHERE id=?", a.sid);
        return {};
      }
      if (op === "approve") {
        const d = device();
        check(
          d?.status === "pending" &&
            d.deadline > now() &&
            typeof code === "string" &&
            d.code === digest(d.id + code),
          409,
          "check_code",
        );
        check(
          get(
            "SELECT COUNT(*) n FROM devices WHERE uid=? AND status='trusted'",
            uid,
          ).n < 10,
          429,
          "device_limit",
        );
        run("UPDATE devices SET status='trusted',code=NULL WHERE id=?", id);
      } else if (op === "revoke") {
        const d = device();
        check(
          d && id !== a.device && ["trusted", "pending"].includes(d.status),
        );
        run("UPDATE devices SET status='revoked',code=NULL WHERE id=?", id);
        run("DELETE FROM sessions WHERE device=?", id);
      } else {
        return relationship(uid, { op, id, code });
      }
      return {};
    });
  }
  const lab = {};
  if (alpha1) {
    const context = { db, get, all, run, check, actor, now, tx };
    const phone = installPhone({ ...context, digest, secret, relationships, relationship });
    lab.phone = phone;
    lab.deliver = installDelivery({ ...context,
      actor: (auth) => auth?.phone ? phone.linked(auth.phone) : actor(auth),
    });
  }
  return {
    ...lab,
    account,
    devices,
    register,
    authenticate,
    state,
    mutate,
    rotate,
    actor,
    close: () => db.close(),
  };
}
