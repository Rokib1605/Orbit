// Internal ceremony only. No public route, mobile secret or browser token.
import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { provider } from "../identity/provider.mjs";
import { NetworkFailure } from "./delivery.mjs";
import { sessions } from "./sessions.mjs";
import { deviceApprovals } from "./device-approval.mjs";

const random = () => randomBytes(32).toString("base64url");
const requireProof = ok => { if (!ok) throw new NetworkFailure("sign_in"); };
const single = async (db, sql, args) => (await db.query(sql, args)).rows[0];

async function bindDevice(database, {issuer, subject}, thumbprint, deadline, clock,
  registration = "open", allowlist = new Set()) {
  return database.transaction(async db => {
    // REV-03 scoped locks (docs/ADDA_LOCK_ORDERING.md), replacing
    // the global device lock: identity lock (246187104) then
    // thumbprint lock (246187105), always in that order. First
    // registration races only against the same identity or the
    // same device key; unrelated enrollments proceed in parallel.
    // Existing accounts take the account-device lock before the
    // device row, matching issue/revoke/logout_all. New accounts are
    // isolated by the identity lock until their first transaction commits.
    await db.query("SELECT pg_advisory_xact_lock(246187104, hashtext($1))",
      [issuer.length + ":" + issuer + subject]);
    await db.query("SELECT pg_advisory_xact_lock(246187105, hashtext($1))",
      [thumbprint]);
    requireProof(clock() < deadline);
    const account = await single(db,
      "SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2", [issuer,subject]);
    if (account) await db.query("SELECT pg_advisory_xact_lock(246187103, hashtext($1))",
      [account.id]);
    const binding = await single(db,
      `SELECT d.id,d.account_id,d.revoked_at FROM orbit_device_keys k
       JOIN orbit_devices d ON d.id=k.device_id WHERE k.thumbprint=$1 FOR SHARE`, [thumbprint]);
    if (account || binding) {
      // New devices on existing accounts require a separate approval ceremony.
      requireProof(account && binding && account.id===binding.account_id && !binding.revoked_at);
      const result=await sessions({transaction: work=>work(db)},clock).issue({issuer,subject,deviceId:binding.id});
      requireProof(clock()<deadline);
      return result;
    }
    // A4: closed/allowlist registration outside lab. Existing
    // accounts (handled above) are unaffected; new account creation
    // requires explicit owner policy. Generic sign_in, no row.
    requireProof(registration === "open" ||
      (registration === "allowlist" && allowlist.has(issuer + "|" + subject)));
    const id=randomUUID(), device=randomUUID();
    await db.query("INSERT INTO orbit_accounts(id,issuer,subject) VALUES($1,$2,$3)",[id,issuer,subject]);
    await db.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[device,id]);
    await db.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",[device,thumbprint]);
    const result=await sessions({transaction: work=>work(db)},clock).issue({issuer,subject,deviceId:device});
    requireProof(clock()<deadline);
    return result;
  });
}

export async function enrollment(database, {env=process.env, clock=Date.now, fixture=false}={}) {
  // A14: synthetic fixture identities must never mint sessions in a
  // deployed mode, whatever the caller wired up.
  if (fixture && ["staging", "production"].includes(env.ADDA_MODE))
    throw new Error("fixture enrollment refused in deployed mode");
  const deployedMode = ["staging", "production"].includes(env.ADDA_MODE);
  const registration = fixture ? "open"
    : (env.ADDA_REGISTRATION ?? (deployedMode ? "closed" : "open"));
  if (!["closed", "open", "allowlist"].includes(registration))
    throw new Error("ADDA_REGISTRATION must be closed|open|allowlist");
  const allowlist = new Set((env.ADDA_REGISTRATION_ALLOWLIST ?? "")
    .split(",").map(v => v.trim()).filter(Boolean));
  const redirect=fixture ? "https://client.invalid/orbit/callback" : env.OIDC_REDIRECT_URI;
  const trusted = new URL(redirect);
  if (trusted.protocol!=="https:" || trusted.username || trusted.password ||
      trusted.href!==trusted.origin+trusted.pathname)
    throw new Error("Expected a fixed HTTPS redirect");
  const identity=await provider(fixture,env);
  const approval=deviceApprovals(database,clock);
  const pending=new Map();
  let starting=0;
  const startingBySource=new Map(), startingByKey=new Map();
  function reserve(counts,key) {counts.set(key,(counts.get(key)??0)+1);}
  function release(counts,key) {
    const remaining=(counts.get(key)??1)-1;
    if (remaining>0) counts.set(key,remaining); else counts.delete(key);
  }

  // A2: per-source pending cap. Transport MUST pass a stable
  // source key (client IP at the trusted edge); default shared
  // bucket still bounds total pending below the global cap.
  async function begin(spki, sample, source = "unknown") {
    const now=clock();
    for (const [key,item] of pending) if (now>=item.deadline) pending.delete(key);
    requireProof(pending.size+starting<256 && (fixture || sample===undefined));
    // Reserve source capacity before the first asynchronous operation;
    // a burst of begin() calls must not all see the same free slot.
    requireProof(typeof source==="string" && source.length>=1 && source.length<=256 &&
      [...pending.values()].filter(i=>i.source===source).length+
      (startingBySource.get(source)??0)<10);
    starting++; reserve(startingBySource,source);
    let reservedKey=null;
    try {
      // Canonical Android-compatible DER SPKI, uncompressed P-256.
      requireProof(typeof spki==="string" && spki.length===122);
      const key=createPublicKey({key:Buffer.from(spki,"base64url"),format:"der",type:"spki"});
      requireProof(key.asymmetricKeyType==="ec" && key.asymmetricKeyDetails.namedCurve==="prime256v1" &&
        key.export({type:"spki",format:"der"}).toString("base64url")===spki);
      const thumbprint=await calculateJwkThumbprint(key.export({format:"jwk"}));
      // One device key cannot monopolise the pending-ceremony table.
      requireProof([...pending.values()]
        .filter(i=>i.thumbprint===thumbprint).length+
        (startingByKey.get(thumbprint)??0)<3);
      reserve(startingByKey,thumbprint); reservedKey=thumbprint;
      const {url,proof}=await identity.begin(trusted.href,sample);
      requireProof(clock()<now+300_000);
      const handle=random();
      const challenge="ORBIT-device-v1."+random()+"."+thumbprint+"."+proof.state;
      pending.set(handle,{proof,key,thumbprint,challenge,source,deadline:now+300_000});
      // Only url goes to the external browser. Keep handle in the initiating app.
      return {url,handle,challenge};
    } catch {
      requireProof(false);
    } finally {
      if (reservedKey!==null) release(startingByKey,reservedKey);
      release(startingBySource,source); starting--;
    }
  }

  async function verifyCeremony(handle,callback,signature) {
    const item=pending.get(handle);
    pending.delete(handle); // burn on every attempt before any await
    requireProof(item && clock()<item.deadline);
    let verified;
    try {
      requireProof(typeof callback==="string" && callback.length<=8192 && !callback.includes("#"));
      const url=new URL(callback);
      requireProof(url.origin===trusted.origin && url.pathname===trusted.pathname &&
        !url.username && !url.password && !url.searchParams.has("error"));
      for (const name of ["code","state"])
        requireProof(url.searchParams.getAll(name).length===1 && url.searchParams.get(name));
      requireProof(url.searchParams.get("state")===item.proof.state);
      requireProof(typeof signature==="string" && signature.length<=96);
      const sig=Buffer.from(signature,"base64url");
      requireProof(sig.toString("base64url")===signature &&
        verify("sha256",Buffer.from(item.challenge),item.key,sig));
      verified=await identity.finish(url,item.proof);
      requireProof(verified.issuer && verified.subject && clock()<item.deadline);
    } catch {
      // No provider responses, secrets or callback URLs in client errors.
      requireProof(false);
    }
    return {verified,item};
  }

  async function finish(handle,callback,signature) {
    const {verified,item}=await verifyCeremony(handle,callback,signature);
    return bindDevice(database,verified,item.thumbprint,item.deadline,clock,registration,allowlist);
  }

  // A new device on an existing account must prove the same recent OIDC
  // identity and key first. Neither this nor the approval code issues a session.
  async function requestDeviceApproval(handle,callback,signature) {
    const {verified,item}=await verifyCeremony(handle,callback,signature);
    return approval.request(verified,item.key,item.thumbprint,item.deadline);
  }

  return {begin,finish,requestDeviceApproval,
    reviewDevice:approval.review, decideDevice:approval.decide,
    claimDevice:approval.claim};

}
