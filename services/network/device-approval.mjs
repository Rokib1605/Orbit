// Internal, short-lived device pairing. Public transport, hardware-backed keys,
// app attestation and account recovery are separate release gates.
// Pending requests deliberately fail closed on restart. No tokens are stored
// in requests; only the final authorized account/device binding is persisted.
import { createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { calculateJwkThumbprint } from "jose";
import { NetworkFailure } from "./delivery.mjs";
import { sessions } from "./sessions.mjs";
import { audit } from "./audit.mjs";

const random = () => randomBytes(32).toString("base64url");
const check = ok => { if (!ok) throw new NetworkFailure("sign_in"); };
const one = async (db, sql, args=[]) => (await db.query(sql,args)).rows[0];
const token = value => typeof value==="string" && /^[A-Za-z0-9_-]{43}$/.test(value);
// REV-03 scoped locks (docs/ADDA_LOCK_ORDERING.md), replacing the
// global device lock. Fixed order everywhere: identity (246187104)
// -> thumbprint (246187105) -> account-device (246187103,hashtext
// (accountId), shared with sessions.deviceMutation so approval and
// revocation of one account serialize; other accounts parallel).
const lockIdentity = (db,issuer,subject) =>
  db.query("SELECT pg_advisory_xact_lock(246187104, hashtext($1))",
    [issuer.length + ":" + issuer + subject]);
const lockThumbprint = (db,thumbprint) =>
  db.query("SELECT pg_advisory_xact_lock(246187105, hashtext($1))",[thumbprint]);
const lockAccountDevices = (db,accountId) =>
  db.query("SELECT pg_advisory_xact_lock(246187103, hashtext($1))",[accountId]);
// REV-09B: evictionNotice default-off; only an explicit true
// from deviceApprovals()' options reaches issue() in claim().
const within = (db,clock,evictionNotice=false) =>
  sessions({transaction:work=>work(db)},clock,
    {evictionNotice: evictionNotice === true});
const signed = (key,message,signature) => {
  if (typeof signature!=="string" || signature.length>96) return false;
  try {
    const bytes=Buffer.from(signature,"base64url");
    return bytes.toString("base64url")===signature &&
      verify("sha256",Buffer.from(message),key,bytes);
  } catch { return false; }
};
async function publicKey(spki) {
  try {
    check(typeof spki==="string" && spki.length===122);
    const key=createPublicKey({key:Buffer.from(spki,"base64url"),format:"der",type:"spki"});
    check(key.asymmetricKeyType==="ec" && key.asymmetricKeyDetails.namedCurve==="prime256v1" &&
      key.export({format:"der",type:"spki"}).toString("base64url")===spki);
    return {key,thumbprint:await calculateJwkThumbprint(key.export({format:"jwk"}))};
  } catch { check(false); }
}

export function deviceApprovals(database,clock=Date.now,options={}) {
  // B47-C: snapshot options once; unreadable/non-object options
  // fail closed (sign_in) instead of crashing construction raw.
  if (!options || typeof options !== "object" || Array.isArray(options))
    check(false);
  let evictionNotice;
  try { evictionNotice = options.evictionNotice === true; }
  catch { check(false); }
  // A throwing/non-function clock is a broken clock: NaN fails
  // every window check closed instead of leaking raw.
  const readClock = () => {
    try { return typeof clock === "function" ? clock() : NaN; }
    catch { return NaN; }
  };
  // B53-C: database.transaction was re-read per op, so
  // swapping it after wiring retargeted request/review/
  // decide/claim (verified: a swapped transaction minted a
  // pending approval for a forged account row) and a
  // throwing transaction getter crashed request raw
  // (sessions B52-C parity). Pin it exactly once (intrinsic
  // bind); unreadable/shapeless wiring refuses sign_in.
  let pinnedTx = null;
  try {
    // B61-C: array/function database carrying transaction
    // pinned it (B60-C residual); shapeless pins null.
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const transact = (fn) => {
    check(pinnedTx !== null);
    return pinnedTx(fn);
  };
  const pending=new Map();
  let starting=0;
  // INT-next5 adversarial: in-flight request reservations per
  // account. The per-account cap in request() was checked
  // against pending inside the transaction, but pending.set ran
  // after the transaction committed, so concurrent requests for
  // one account all passed before any landed (verified 12/12 vs
  // cap 5 with commit latency). Check-and-reserve below is
  // synchronous inside the transaction callback; the reservation
  // is released in finally with no await between pending.set
  // and the release.
  const startingByAccount=new Map();
  // AUTONOMOUS-B adversarial: deadline was unbounded here
  // (Infinity and +10y accepted, expiresAt Invalid Date), so a
  // pending approval could hold per-account/global cap slots
  // forever; enrollment's 300 s ceremony window was the only
  // guard, a union seam. Enforce the same window at this layer:
  // safe-integer deadline, now < deadline <= now+300_000, and a
  // backward/broken clock never extends a pending approval.
  const WINDOW_MS=300_000;
  const inWindow=(now,deadline)=>Number.isSafeInteger(now) &&
    Number.isSafeInteger(deadline) && now<deadline &&
    deadline-now<=WINDOW_MS;
  const sweep=()=>{
    const now=readClock();
    // B21-B AQ4: a non-finite clock read every pending
    // approval as expired and the sweep DELETED them all, so
    // a transient broken clock permanently destroyed live
    // ceremonies instead of failing closed until recovery
    // (the AP5 presence mirror). live() still refuses under
    // a broken clock; sweep simply reclaims nothing.
    if (!Number.isSafeInteger(now)) return;
    for (const [id,item] of pending)
      if (!item.busy && !inWindow(now,item.deadline)) pending.delete(id);
  };
  const live=item=>check(item && inWindow(readClock(),item.deadline));
  const lookup=id=>{
    sweep();
    const item=token(id) && pending.get(id);
    live(item);
    return item;
  };
  async function exclusive(id,action) {
    const item=lookup(id);
    check(!item.busy);
    item.busy=true;
    try { return await action(item); }
    finally { item.busy=false; }
  }
  async function request(identity={},key,thumbprint,deadline) {
    // B47-C: snapshot identity once; unreadable = sign_in.
    let issuer, subject;
    try {
      // B61-C: array/function identity carrying issuer/subject
      // requested approval like a plain object.
      if (identity && typeof identity === "object" &&
          !Array.isArray(identity)) {
        issuer=identity.issuer; subject=identity.subject;
      }
    }
    catch { check(false); }
    sweep();
    check(typeof issuer==="string" && issuer.length>=1 &&
      issuer.length<=512 && typeof subject==="string" &&
      subject.length>=1 && subject.length<=512 &&
      typeof thumbprint==="string" && thumbprint.length>=1 &&
      thumbprint.length<=128);
    // B78-B: key and thumbprint were trusted as a pair, so a
    // request proving possession of key B could register key
    // C's thumbprint at claim -- C then signed in as the
    // account without ever being approved (verified). Bind
    // them here: public EC P-256 key only, thumbprint must be
    // exactly that key's JWK thumbprint.
    try {
      check(key && key.type==="public" &&
        key.asymmetricKeyType==="ec" &&
        key.asymmetricKeyDetails?.namedCurve==="prime256v1" &&
        await calculateJwkThumbprint(key.export({format:"jwk"}))===thumbprint);
    } catch { check(false); }
    check(inWindow(readClock(),deadline) && pending.size+starting<256);
    // A2: per-account pending cap so one account cannot fill all
    // approval slots. Account id is known only after the lookup
    // below, so this is rechecked there against live pending.
    starting++;
    let reservedAccount=null;
    try {
      const account=await transact(async db=>{
        await lockIdentity(db,issuer,subject);
        await lockThumbprint(db,thumbprint);
        const account=await one(db,"SELECT id FROM orbit_accounts WHERE issuer=$1 AND subject=$2",[issuer,subject]);
        check(account && await one(db,`SELECT 1 FROM orbit_device_keys k
          JOIN orbit_devices d ON d.id=k.device_id
          WHERE d.account_id=$1 AND d.revoked_at IS NULL LIMIT 1`,[account.id]));
        check(!await one(db,"SELECT 1 FROM orbit_device_keys WHERE thumbprint=$1",[thumbprint]));
        // PROD-next4 union hardening: sweep expired pending
        // synchronously before counting (entry sweep may predate
        // a long lookup), and reserve at most once per request()
        // call -- if a transaction wrapper ever re-invoked this
        // callback, a second increment would leak (finally
        // releases one), permanently shrinking the cap. A
        // re-invocation for a different account fails closed.
        sweep();
        check(reservedAccount===null || reservedAccount===account.id);
        check([...pending.values()].filter(i=>i.account===account.id).length+
          (startingByAccount.get(account.id)??0)-
          (reservedAccount===account.id?1:0)<5);
        // Reserve synchronously with the check (no await between);
        // released in the outer finally on every path, including
        // a transaction rollback after this point.
        if (reservedAccount===null) {
          reservedAccount=account.id;
          startingByAccount.set(account.id,
            (startingByAccount.get(account.id)??0)+1);
        }
        await audit(db,"device_approval_requested",account.id,null);
        return account.id;
      });
      check(inWindow(readClock(),deadline));
      const id=random();
      const claimChallenge="ADDA-device-claim-v1."+id+"."+random()+"."+thumbprint;
      pending.set(id,{account,issuer,subject,key,thumbprint,deadline,claimChallenge,status:"pending"});
      // The public QR may contain id only. Keep claimChallenge on the new device.
      return {id,claimChallenge,expiresAt:new Date(deadline)};
    } finally {
      starting--;
      if (reservedAccount!==null) {
        const n=(startingByAccount.get(reservedAccount)??0)-1;
        if (n<=0) startingByAccount.delete(reservedAccount);
        else startingByAccount.set(reservedAccount,n);
      }
    }
  }

  async function actingDevice(db,access,item,thumbprint) {
    live(item);
    const principal=await within(db,readClock).scope(access);
    check(principal.accountId===item.account);
    check(await one(db,"SELECT 1 FROM orbit_device_keys WHERE device_id=$1 AND thumbprint=$2",
      [principal.deviceId,thumbprint]));
    live(item);
    return principal;
  }

  async function review(access,id,spki) {
    return exclusive(id,async item=>{
      check(item.status==="pending");
      const {key,thumbprint}=await publicKey(spki);
      const principal=await transact(async db=>{
        await lockAccountDevices(db,item.account);
        return actingDevice(db,access,item,thumbprint);
      });
      live(item);
      const handle=random();
      const binding=id+"."+handle+"."+item.thumbprint+"."+principal.deviceId;
      const approveChallenge="ADDA-device-approve-v1."+binding;
      const denyChallenge="ADDA-device-deny-v1."+binding;
      item.review={handle,key,thumbprint,principal,approveChallenge,denyChallenge};
      // A review discloses only the new key fingerprint to its own account.
      return {handle,approveChallenge,denyChallenge,fingerprint:item.thumbprint,expiresAt:new Date(item.deadline)};
    });
  }

  async function decide(access,id,handle,approve,signature) {
    return exclusive(id,async item=>{
      const review=item.review;
      check(item.status==="pending" && review && token(handle) && handle===review.handle &&
        typeof approve==="boolean" && signed(review.key,approve?review.approveChallenge:review.denyChallenge,signature));
      const principal=await transact(async db=>{
        await lockAccountDevices(db,item.account);
        const principal=await actingDevice(db,access,item,review.thumbprint);
        check(principal.deviceId===review.principal.deviceId && principal.sessionId===review.principal.sessionId);
        return principal;
      });
      live(item);
      // B28-B AX6: item.review was deleted before this separate
      // audit transaction, so an audit failure stranded the
      // pairing pending with no review -- the same signed decide
      // could never retry although no decision was recorded.
      // Audit first (exclusive() already serializes decide), and
      // only consume the review once it commits; an ambiguous
      // audit commit may duplicate the audit row on retry, never
      // the decision itself.
      await transact(db=>
        audit(db,"device_approval_decided",principal.accountId,principal.deviceId));
      delete item.review;
      if (!approve) {
        pending.delete(id);
        return {status:"denied"};
      }
      item.status="approved";
      item.approver={...principal,thumbprint:review.thumbprint};
      return {status:"approved"};
    });
  }

  async function claim(id,signature) {
    return exclusive(id,async item=>{
      check(item.status==="approved" && signed(item.key,item.claimChallenge,signature));
      // A valid claim is single-use even if the transaction fails. An orphaned
      // half-registered device is avoided by issuing in the same transaction.
      pending.delete(id);
      return transact(async db=>{
        await lockIdentity(db,item.issuer,item.subject);
        await lockThumbprint(db,item.thumbprint);
        await lockAccountDevices(db,item.account);
        live(item);
        const approver=item.approver;
        const source=await one(db,`SELECT s.access_until,s.expires_at,d.revoked_at
          FROM orbit_sessions s
          JOIN orbit_devices d ON d.id=s.device_id AND d.account_id=s.account_id
          JOIN orbit_device_keys k ON k.device_id=d.id
          WHERE s.id=$1 AND s.device_id=$2 AND s.account_id=$3
            AND s.ended_at IS NULL AND k.thumbprint=$4 FOR SHARE OF s,d`,
          [approver.sessionId,approver.deviceId,item.account,approver.thumbprint]);
        const now=readClock();
        check(source && !source.revoked_at && +source.access_until>now && +source.expires_at>now);
        check(await one(db,"SELECT 1 FROM orbit_accounts WHERE id=$1 AND issuer=$2 AND subject=$3",
          [item.account,item.issuer,item.subject]));
        check(!await one(db,"SELECT 1 FROM orbit_device_keys WHERE thumbprint=$1",[item.thumbprint]));
        // A10: bound devices per account.
        const {n:deviceCount}=await one(db,
          `SELECT count(*)::int AS n FROM orbit_devices
           WHERE account_id=$1 AND revoked_at IS NULL`,[item.account]);
        check(deviceCount<10);
        live(item);
        const deviceId=randomUUID();
        await db.query("INSERT INTO orbit_devices(id,account_id) VALUES($1,$2)",[deviceId,item.account]);
        await db.query("INSERT INTO orbit_device_keys(device_id,thumbprint) VALUES($1,$2)",[deviceId,item.thumbprint]);
        live(item);
        await audit(db,"device_added",item.account,deviceId);
        const result=await within(db,readClock,evictionNotice).issue({issuer:item.issuer,subject:item.subject,deviceId});
        live(item);
        check(+source.access_until>readClock() && +source.expires_at>readClock());
        return result;
      });
    });
  }
  return {request,review,decide,claim};
}
