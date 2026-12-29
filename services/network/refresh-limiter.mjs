// In-process lab/staging refresh admission. Limits are per hashed token
// and global; over-limit traffic cannot grow the token map. A trusted
// external edge still needs its own per-source rate/connection limits.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";

export function createRefreshLimiter(options={}) {
  // B55-C: options were destructured in the signature, so a
  // throwing getter / null options crashed construction raw
  // instead of the pinned configuration TypeError (verified),
  // and a throwing clock crashed allow() raw in the auth
  // refresh path (verified). Snapshot each option exactly
  // once; unreadable/shapeless wiring is the pinned
  // TypeError, a broken clock denies admission.
  let clock,windowMs,perToken,globalLimit,maxKeys;
  try {
    if (!options || typeof options!=="object" ||
        Array.isArray(options)) throw new Error("options");
    const c=options.clock, w=options.windowMs, t=options.perToken,
      g=options.globalLimit, k=options.maxKeys;
    clock=c===undefined?()=>performance.now():c;
    windowMs=w===undefined?60_000:w;
    perToken=t===undefined?30:t;
    globalLimit=g===undefined?6000:g;
    maxKeys=k===undefined?12000:k;
  } catch {
    throw new TypeError("Invalid refresh limiter configuration");
  }
  if (typeof clock!=="function" || [windowMs,perToken,globalLimit,maxKeys].some(n=>!Number.isSafeInteger(n)||n<1))
    throw new TypeError("Invalid refresh limiter configuration");
  const tokens=new Map();
  let total=0,globalUntil=0;
  function allow(token) {
    if (typeof token!=="string") return false;
    let now;
    try { now=clock(); } catch { return false; }
    if (!Number.isFinite(now)) return false;
    if (now>=globalUntil) {total=0;globalUntil=now+windowMs;}
    // Check the global ceiling before hashing or allocating an entry.
    if (total>=globalLimit) return false;
    const key=createHash("sha256").update(token).digest("base64url");
    let bucket=tokens.get(key);
    if (bucket && now>=bucket.until) {tokens.delete(key);bucket=null;}
    if (bucket && bucket.count>=perToken) return false;
    if (!bucket) {
      if (tokens.size>=maxKeys) {
        for (const [k,v] of tokens) if (now>=v.until) tokens.delete(k);
        // Do not evict an unexpired bucket, which would reset its limit.
        if (tokens.size>=maxKeys) return false;
      }
      bucket={count:0,until:now+windowMs};
      tokens.set(key,bucket);
    }
    bucket.count++;
    total++;
    return true;
  }
  return {allow,trackedKeys:()=>tokens.size};
}
