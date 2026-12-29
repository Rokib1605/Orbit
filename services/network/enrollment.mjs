// Internal ceremony only. No public route, mobile secret or browser token.
import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { provider } from "../identity/provider.mjs";
import { NetworkFailure } from "./delivery.mjs";
import { sessions } from "./sessions.mjs";
import { deviceApprovals } from "./device-approval.mjs";
import { featureFlags } from "./flags.mjs";

const random = () => randomBytes(32).toString("base64url");
const requireProof = ok => { if (!ok) throw new NetworkFailure("sign_in"); };
const single = async (db, sql, args) => (await db.query(sql, args)).rows[0];

async function bindDevice(database, {issuer, subject}, thumbprint, deadline, clock,
  registration = "open", allowlist = new Set(), evictionNotice = false) {
  // B53-C: shapeless pinned wiring (see enrollment()) refuses
  // sign_in, never a raw TypeError/getter crash.
  requireProof(typeof database?.transaction === "function");
  return database.transaction(async db => {
    // REV-03 scoped locks (docs/ADDA_LOCK_ORDERING.md), replacing
    // the global device lock: identity lock (246187104) then
    // thumbprint lock (246187105), always in that order. First
    // registration races only against the same identity or the
    // same device key; unrelated enrollments proceed in parallel.
    // Revocation takes the account-device lock (246187103,hashtext)
    // then the device row; bindDevice holds no account lock and
    // takes the device row FOR SHARE below, so no cycle exists.
    await db.query("SELECT pg_advisory_xact_lock(246187104, hashtext($1))",
      [issuer.length + ":" + issuer + subject]);
    await db.query("SELECT pg_advisory_xact_lock(246187105, hashtext($1))",
      [thumbprint]);
    requireProof(clock() < deadline);
    const account = await single(db,
      "SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2", [issuer,subject]);
    const binding = await single(db,
      `SELECT d.id,d.account_id,d.revoked_at FROM orbit_device_keys k
       JOIN orbit_devices d ON d.id=k.device_id WHERE k.thumbprint=$1 FOR SHARE`, [thumbprint]);
    if (account || binding) {
      // New devices on existing accounts require a separate approval ceremony.
      requireProof(account && binding && account.id===binding.account_id && !binding.revoked_at);
      const result=await sessions({transaction: work=>work(db)},clock,
        {evictionNotice: evictionNotice === true}).issue({issuer,subject,deviceId:binding.id});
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
    const result=await sessions({transaction: work=>work(db)},clock,
        {evictionNotice: evictionNotice === true}).issue({issuer,subject,deviceId:device});
    requireProof(clock()<deadline);
    return result;
  });
}

export async function enrollment(database, options={}) {
  // B53-C: database.transaction was re-read per op and the
  // original object handed to deviceApprovals, so swapping
  // it after wiring retargeted finish/recover/approval
  // session-minting transactions, and a throwing
  // transaction getter crashed finish raw (both verified;
  // sessions B52-C parity). Pin it exactly once (intrinsic
  // bind) into the frozen facade every op below sees;
  // unreadable/shapeless wiring is a null transaction and
  // the db-using ops refuse sign_in (begin needs no db).
  let pinnedTx = null;
  try {
    // B61-C: array/function database carrying transaction
    // pinned it (B60-C residual); shapeless pins null.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  database = Object.freeze({ transaction: pinnedTx });
  // B47-C: snapshot wiring options once; unreadable/non-object
  // options refuse pinned instead of crashing raw or silently
  // defaulting (a string options bag previously meant real
  // ceremony + process.env). The ceremony facade maps this to
  // its 503; direct callers get the same fail-closed shape.
  if (!options || typeof options !== "object" || Array.isArray(options))
    throw new Error("enrollment options must be an object");
  let env, clock, fixture;
  try {
    // B53-C: read each option exactly once (getter flip
    // between the undefined check and the value read).
    const envOpt = options.env, clockOpt = options.clock,
      fixtureOpt = options.fixture;
    env = envOpt === undefined ? process.env : envOpt;
    clock = clockOpt === undefined ? Date.now : clockOpt;
    fixture = fixtureOpt === undefined ? false : fixtureOpt;
  } catch { throw new Error("enrollment options must be an object"); }
  if (typeof clock !== "function")
    throw new Error("clock must be a function");
  // A throwing clock is a broken clock: NaN fails every window
  // check closed (sign_in) instead of leaking a raw error.
  const readClock = () => { try { return clock(); } catch { return NaN; } };
  // REV-11 adversarial: only exact true is fixture (see
  // provider.mjs); truthy non-booleans get the real ceremony,
  // deployed registration default and provider config checks.
  fixture = fixture === true;
  // REV-13 adversarial: non-object env crashed with a TypeError
  // and a getter/inherited env could flip ADDA_MODE between
  // this check and provider(env) re-reading it. Snapshot the
  // keys enrollment + provider consult, by name, once.
  if (!env || typeof env !== "object" || Array.isArray(env))
    throw new Error("env must be an object");
  try {
    env = Object.fromEntries(
      ["ADDA_MODE", "ADDA_REGISTRATION", "ADDA_REGISTRATION_ALLOWLIST",
        "ADDA_FLAGS", "ADDA_SYNTHETIC_DATA", "OIDC_REDIRECT_URI",
        "OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET",
        "ADDA_APP_LINK_HOST",
        "ADDA_OIDC_ALLOW_HTTP_LOOPBACK"].map((k) => [k, env[k]]));
  } catch { throw new Error("env must be an object"); }
  // A14 + REV-10 adversarial: synthetic fixture identities must
  // never mint sessions outside explicit lab mode. An unrecognised
  // ADDA_MODE (typo/case, e.g. "Production") previously bypassed
  // the staging/production check and defaulted registration open;
  // unknown modes now fail closed like production (flags.mjs
  // pattern), whatever the caller wired up.
  const mode = env.ADDA_MODE === undefined ? "lab" : env.ADDA_MODE;
  if (fixture && mode !== "lab")
    throw new Error("fixture enrollment refused in deployed mode");
  // REV-12 adversarial: non-string env values (null-as-unset,
  // allowlist/flags arrays or numbers) must not silently pick
  // defaults or coerce; only undefined is unset.
  for (const k of ["ADDA_REGISTRATION", "ADDA_REGISTRATION_ALLOWLIST",
      "ADDA_FLAGS", "OIDC_REDIRECT_URI"])
    if (env[k] !== undefined && typeof env[k] !== "string")
      throw new Error(k + " must be a string when set");
  const deployedMode = mode !== "lab";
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
  // B37-B App Links pin (defense in depth beyond config.mjs /
  // auth-ceremony.mjs): when the owner configured an App Links
  // host, the redirect host must equal it exactly, so a caller
  // bypassing loadConfig cannot widen the callback target.
  if (env.ADDA_APP_LINK_HOST !== undefined &&
      (typeof env.ADDA_APP_LINK_HOST !== "string" ||
       trusted.hostname !== env.ADDA_APP_LINK_HOST))
    throw new Error("OIDC_REDIRECT_URI host must equal ADDA_APP_LINK_HOST");
  // REV-09B eviction notice: derived from the same strict flag
  // parser/gates as everywhere else (default off; lab opt-in;
  // staging synthetic-ack only; production/unknown forced off).
  // A malformed ADDA_FLAGS throws here, fail-closed, exactly as
  // config.mjs startup would refuse it. Fixture mode reads the
  // same env, so tests stay off unless they opt in explicitly.
  const evictionNotice = featureFlags(env.ADDA_FLAGS ?? "",
    mode,
    env.ADDA_SYNTHETIC_DATA === "1").enabled("eviction_notice");
  const identity=await provider(fixture,env);
  const approval=deviceApprovals(database,readClock,{evictionNotice});
  const pending=new Map();
  let starting=0;
  // REV-20 adversarial: the per-source/per-key caps below
  // counted only SETTLED pending entries, but begin() awaits
  // (thumbprint, identity.begin) before pending.set — so
  // concurrent begins all passed the caps (verified 30/30
  // same-source vs cap 10, 12/12 same-key vs cap 3; only the
  // global starting counter held). Reserve the source slot
  // synchronously at entry and the key slot synchronously
  // after its check, before any further await.
  const startingBySource=new Map(), startingByThumb=new Map();
  const bump=(map,key,delta)=>{
    const n=(map.get(key)??0)+delta;
    if (n<=0) map.delete(key); else map.set(key,n);
  };

  // A2: per-source pending cap. Transport MUST pass a stable
  // source key (client IP at the trusted edge); default shared
  // bucket still bounds total pending below the global cap.
  async function begin(spki, sample, source = "unknown") {
    // REV-19 adversarial: the per-source pending cap compares
    // source by identity, so a fresh object (or any non-string)
    // per call bypassed it entirely (verified 12/12 begins vs
    // 10 for a stable string source; only the global cap held).
    // The transport contract is a stable string key (client IP
    // at the trusted edge); anything else is refused generically.
    // REV-20 adversarial: a string source still aliased one
    // source into many cap buckets via trailing space/tab/
    // newline/NBSP/zero-width/control suffixes (verified 110
    // begins for one source at cap 10). The transport key is
    // an IP/edge identifier: printable ASCII, no spaces.
    requireProof(typeof source==="string" && source.length>=1 &&
      source.length<=128 && /^[!-~]+$/.test(source));
    const now=readClock();
    // REV-20 adversarial: a broken/future clock made
    // ceremonies that never expire (NaN deadline: purge
    // comparison always false, verified begin accepted) or
    // outlive the 5-minute window after a backward step.
    // Same fail-closed window as calls REV-19/20.
    requireProof(Number.isSafeInteger(now) &&
      Number.isSafeInteger(now+300_000));
    for (const [key,item] of pending)
      if (!Number.isSafeInteger(item.deadline) ||
          now>=item.deadline || item.deadline-now>300_000)
        pending.delete(key);
    requireProof(pending.size+starting<256 && (fixture || sample===undefined));
    requireProof([...pending.values()]
        .filter(i=>i.source===source).length+
      (startingBySource.get(source)??0)<10);
    starting++;
    bump(startingBySource,source,1);
    let thumbprint=null, thumbReserved=false;
    try {
      // Canonical Android-compatible DER SPKI, uncompressed P-256.
      requireProof(typeof spki==="string" && spki.length===122);
      const key=createPublicKey({key:Buffer.from(spki,"base64url"),format:"der",type:"spki"});
      requireProof(key.asymmetricKeyType==="ec" && key.asymmetricKeyDetails.namedCurve==="prime256v1" &&
        key.export({type:"spki",format:"der"}).toString("base64url")===spki);
      thumbprint=await calculateJwkThumbprint(key.export({format:"jwk"}));
      // One device key cannot monopolise the pending-ceremony table.
      requireProof([...pending.values()]
        .filter(i=>i.thumbprint===thumbprint).length+
        (startingByThumb.get(thumbprint)??0)<3);
      bump(startingByThumb,thumbprint,1);
      thumbReserved=true;
      // B47-C: snapshot the provider result once; the stored
      // proof is our copy, so later mutation/re-reads cannot
      // retarget state/nonce/verifier mid-ceremony.
      const begun=await identity.begin(trusted.href,sample);
      const url=begun?.url, rawProof=begun?.proof;
      const proof={state:rawProof?.state,nonce:rawProof?.nonce,
        verifier:rawProof?.verifier,
        redirect_uri:rawProof?.redirect_uri};
      requireProof(typeof url==="string" && url.length>=1 &&
        url.length<=8192 &&
        [proof.state,proof.nonce,proof.verifier].every(v=>
          typeof v==="string" && v.length>=1 && v.length<=512) &&
        // B51-A BA51-1: a provider proof bound to any other
        // redirect than the trusted one is refused here;
        // finish() then re-checks the callback against it.
        (proof.redirect_uri===undefined ||
          proof.redirect_uri===trusted.href));
      const handle=random();
      const challenge="ORBIT-device-v1."+random()+"."+thumbprint+"."+proof.state;
      pending.set(handle,{proof,key,thumbprint,challenge,source,deadline:now+300_000});
      // Only url goes to the external browser. Keep handle in the initiating app.
      return {url,handle,challenge};
    } catch {
      requireProof(false);
    } finally {
      starting--;
      bump(startingBySource,source,-1);
      if (thumbReserved) bump(startingByThumb,thumbprint,-1);
    }
  }

  async function verifyCeremony(handle,callback,signature) {
    const item=pending.get(handle);
    pending.delete(handle); // burn on every attempt before any await
    // REV-20: a deadline further out than the ceremony window
    // is a future-dated/broken clock (see begin); the
    // ceremony does not get the extra time.
    const verifyNow=readClock();
    requireProof(item && Number.isSafeInteger(verifyNow) &&
      verifyNow<item.deadline && item.deadline-verifyNow<=300_000);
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
      const rawVerified=await identity.finish(url,item.proof);
      // B47-C: snapshot identity once -- the issuer/subject
      // checked here are the ones bindDevice/approval receive,
      // never a second getter read.
      verified={issuer:rawVerified?.issuer,subject:rawVerified?.subject};
      const finishNow=readClock();
      requireProof(typeof verified.issuer==="string" &&
        verified.issuer.length>=1 && verified.issuer.length<=512 &&
        typeof verified.subject==="string" &&
        verified.subject.length>=1 && verified.subject.length<=512 &&
        Number.isSafeInteger(finishNow) && finishNow<item.deadline &&
        item.deadline-finishNow<=300_000);
    } catch {
      // No provider responses, secrets or callback URLs in client errors.
      requireProof(false);
    }
    return {verified,item};
  }

  async function finish(handle,callback,signature) {
    const {verified,item}=await verifyCeremony(handle,callback,signature);
    return bindDevice(database,verified,item.thumbprint,item.deadline,readClock,registration,allowlist,evictionNotice);
  }

  // A new device on an existing account must prove the same recent OIDC
  // identity and key first. Neither this nor the approval code issues a session.
  async function requestDeviceApproval(handle,callback,signature) {
    const {verified,item}=await verifyCeremony(handle,callback,signature);
    return approval.request(verified,item.key,item.thumbprint,item.deadline);
  }

  // B37-B recovery: OIDC re-proof + new-device proof for an
  // EXISTING account. Known active device -> session (same
  // bindDevice path as finish). Unknown device -> device
  // approval by an existing active device (approval_required;
  // no session until review/decide/claim). No account, a
  // revoked/foreign key, or no active device to approve ->
  // generic sign_in: recovery never registers an account and
  // never bypasses approval. Lost-all-devices recovery needs
  // the separately reviewed recovery-code ceremony
  // (docs/ADDA_AUTH_ARCHITECTURE.md) and is not implemented
  // here. The pre-check only routes; bindDevice and
  // approval.request re-validate authoritatively in their
  // transactions, so a race cannot widen the outcome.
  async function recover(handle,callback,signature) {
    const {verified,item}=await verifyCeremony(handle,callback,signature);
    requireProof(typeof database.transaction === "function");
    const route=await database.transaction(async db=>{
      const account=await single(db,
        "SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2",
        [verified.issuer,verified.subject]);
      if (!account) return "refused";
      const binding=await single(db,
        `SELECT d.account_id,d.revoked_at FROM orbit_device_keys k
         JOIN orbit_devices d ON d.id=k.device_id WHERE k.thumbprint=$1`,
        [item.thumbprint]);
      if (binding)
        return binding.account_id===account.id && !binding.revoked_at
          ? "session" : "refused";
      const active=await single(db,
        `SELECT 1 AS ok FROM orbit_devices
         WHERE account_id=$1 AND revoked_at IS NULL LIMIT 1`,[account.id]);
      return active ? "approval" : "refused";
    });
    requireProof(route!=="refused");
    if (route==="session") {
      const pair=await bindDevice(database,verified,item.thumbprint,
        item.deadline,readClock,registration,allowlist,evictionNotice);
      return {status:"session",...pair};
    }
    const approvalRequest=await approval.request(
      verified,item.key,item.thumbprint,item.deadline);
    return {status:"approval_required",...approvalRequest};
  }

  return {begin,finish,requestDeviceApproval,recover,
    reviewDevice:approval.review, decideDevice:approval.decide,
    claimDevice:approval.claim};

}
