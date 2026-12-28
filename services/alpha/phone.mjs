// A temporary, conversation and friends companion to one trusted fixture session.
// Keep browser credentials out of the mobile client and out of the link code.
import { randomBytes, randomUUID } from "node:crypto";

export function installPhone({db,get,all,run,check,actor,now,tx,digest,secret,relationships,relationship}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS alpha_phones (
      parent TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      sid TEXT NOT NULL UNIQUE, code TEXT UNIQUE, until INTEGER NOT NULL,
      bearer TEXT UNIQUE, expires INTEGER NOT NULL
    );
  `);
  const valid = (ok) => check(ok,400,"invalid_request");
  // B33-B BC4: manage/redeem/control dereferenced data before
  // any shape check, so null data was an opaque TypeError
  // (500-class) and an array/string read as session_changed.
  // Auth still runs first; shapeless data is invalid_request.
  const dataOk = (data) => data && typeof data === "object" &&
    !Array.isArray(data);
  // B36-C BF3: BD6 fixed alpha delivery's send stamp; phone
  // issue/redeem still wrote until/expires from an unchecked
  // now() -- NaN binds NULL against NOT NULL (opaque abort),
  // fractional/negative stamps break expiry ordering. Refuse
  // before any write. Status/disconnect keep working under a
  // broken clock (read/lower state only).
  const saneNow = () => {
    const at = now();
    check(Number.isSafeInteger(at) && at >= 0, 500, "unavailable");
    return at;
  };
  function manage(access,data) {
    return tx(() => {
      const a = actor(access);
      valid(dataOk(data));
      check(data.session === a.sid,409,"session_changed");
      valid(["issue","disconnect","status"].includes(data.op) &&
        Object.keys(data).length === 2);
      if (data.op === "disconnect") {
        run("DELETE FROM alpha_phones WHERE parent=?",a.sid);
        return {linked:false};
      }
      if (data.op === "status") {
        const p = get("SELECT expires FROM alpha_phones WHERE parent=? AND bearer IS NOT NULL AND expires>?",a.sid,now());
        return {linked:!!p,expires:p?.expires};
      }
      const code = randomBytes(8).toString("hex").toUpperCase();
      const until = saneNow()+120000;
      // Preserve the queue namespace for a re-link to the same parent only.
      // Issuing a fresh code immediately invalidates its predecessor and token.
      run(`INSERT INTO alpha_phones(parent,sid,code,until,expires)
           VALUES(?,?,?,?,0) ON CONFLICT(parent) DO UPDATE SET
           code=excluded.code,until=excluded.until,bearer=NULL,expires=0`,
           a.sid,randomUUID(),digest(code),until);
      return {code,until};
    });
  }
  function redeem(data) {
    return tx(() => {
      valid(dataOk(data) && data.op === "pair" && typeof data.code === "string" &&
        /^[0-9A-F]{16}$/.test(data.code) && Object.keys(data).length === 2);
      const at = saneNow();
      const p = get(`SELECT p.sid, s.expires, d.uid, u.alias
        FROM alpha_phones p JOIN sessions s ON s.id=p.parent
        JOIN devices d ON d.id=s.device JOIN users u ON u.id=d.uid
        WHERE p.code=? AND p.until>? AND s.expires>? AND d.status='trusted'`,
        digest(data.code),at,at);
      check(p,401,"invalid_code");
      check(Number.isSafeInteger(p.expires) && p.expires >= 0,
        500,"unavailable");
      const token = secret(), expires = Math.min(p.expires,at+3600000);
      run("UPDATE alpha_phones SET bearer=?,expires=?,code=NULL,until=0 WHERE sid=?",
        digest(token),expires,p.sid);
      return {token,session:p.sid,uid:p.uid,alias:p.alias,expires};
    });
  }
  function linked(token) {
    const p = get(`SELECT p.sid,d.uid,u.alias FROM alpha_phones p
      JOIN sessions s ON s.id=p.parent JOIN devices d ON d.id=s.device
      JOIN users u ON u.id=d.uid WHERE p.bearer=? AND p.expires>?
      AND s.expires>? AND d.status='trusted'`,digest(token),now(),now());
    check(p,401,"sign_in");
    return p;
  }
  function control(token,data) {
    return tx(() => {
      const p = linked(token);
      valid(dataOk(data));
      check(data.session === p.sid,409,"session_changed");
      const fields = (...allowed) => valid(data && typeof data === "object" &&
        !Array.isArray(data) && Object.keys(data).length === 2 + allowed.length &&
        Object.keys(data).every(k => ["session", "op", ...allowed].includes(k)));
      if (data.op === "unlink") {
        fields();
        run("DELETE FROM alpha_phones WHERE sid=?",p.sid);
        return {linked:false};
      }
      if (data.op === "profile") {
        fields();
        return {uid:p.uid,alias:p.alias,...relationships(p.uid)};
      }
      // The companion can manage friendships, but cannot approve or revoke
      // browser credentials, create sessions, enumerate users or act as a peer.
      if (data.op === "invite") fields();
      else if (data.op === "accept") {
        fields("code");
        valid(typeof data.code === "string" && /^[A-Za-z0-9_-]{43}$/.test(data.code));
      } else if (["block","unblock"].includes(data.op)) {
        fields("id");
        valid(typeof data.id === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.id));
      } else valid(false);
      const result = relationship(p.uid,data);
      return {...result,...relationships(p.uid)};

    });
  }
  return {manage,redeem,linked,control};
}
