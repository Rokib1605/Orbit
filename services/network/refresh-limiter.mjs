// In-process lab/staging refresh admission. Limits are per hashed token
// and global; over-limit traffic cannot grow the token map. A trusted
// external edge still needs its own per-source rate/connection limits.
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";

export function createRefreshLimiter({clock=()=>performance.now(),windowMs=60_000,
  perToken=30,globalLimit=6000,maxKeys=12000}={}) {
  if (typeof clock!=="function" || [windowMs,perToken,globalLimit,maxKeys].some(n=>!Number.isSafeInteger(n)||n<1))
    throw new TypeError("Invalid refresh limiter configuration");
  const tokens=new Map();
  let total=0,globalUntil=0;
  function allow(token) {
    if (typeof token!=="string") return false;
    const now=clock();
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
