// Explicit synthetic, loopback-only transport. A production HTTP router must
// NOT import this lab: it accepts one of five fictional sample identities.
import {createServer} from "node:http";
import {enrollment} from "./enrollment.mjs";
import {NetworkFailure} from "./delivery.mjs";

const MAX_BODY=12*1024, MAX_INFLIGHT=8;
const profiles=new Set(["Rokib","Nila","Maya","Farhan","Ayan"]);
const token=v=>typeof v==="string" && /^[A-Za-z0-9_-]{43}$/.test(v);
const spki=v=>typeof v==="string" && /^[A-Za-z0-9_-]{122}$/.test(v);
const sig=v=>typeof v==="string" && /^[A-Za-z0-9_-]{1,96}$/.test(v);
const callback=v=>typeof v==="string" && v.length<=8192;
const bool=v=>typeof v==="boolean";
const exact=(obj,keys)=>obj && typeof obj==="object" && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k));
const send=(res,status,value)=>{
  const body=JSON.stringify(value);
  res.writeHead(status,{"content-type":"application/json;charset=utf-8",
    "content-length":Buffer.byteLength(body),"cache-control":"no-store",
    "x-content-type-options":"nosniff","connection":"close"});
  res.end(body);
};
const fail=(res,status,code)=>send(res,status,{version:1,error:{code}});

const labMode=()=>{
  const mode=process.env.ADDA_MODE;
  return (mode===undefined ? "lab" : mode)==="lab";
};
const LAB_REFUSAL="Enrollment lab requires an explicit synthetic loopback fixture outside deployed modes";

export async function createEnrollmentLab(database,options={}) {
  // B54-C: options were destructured in the signature, so a
  // throwing fixture/host/port getter crashed raw instead of
  // the pinned lab refusal. Snapshot exactly once; unreadable
  // or shapeless wiring is the same refusal as a bad fixture.
  let fixture,host,port;
  try {
    if(!options || typeof options!=="object" || Array.isArray(options))
      throw new Error(LAB_REFUSAL);
    // B56-C: read each option exactly once (the
    // undefined-check + value form read a flipping getter
    // twice; enrollment.mjs B53-C parity).
    const fixtureOpt=options.fixture,hostOpt=options.host,
      portOpt=options.port;
    fixture=fixtureOpt===undefined ? false : fixtureOpt;
    host=hostOpt===undefined ? "127.0.0.1" : hostOpt;
    port=portOpt===undefined ? 0 : portOpt;
  } catch { throw new Error(LAB_REFUSAL); }
  // REV-10 adversarial: unknown ADDA_MODE fails closed too.
  // REV-15 adversarial: string port = unix-socket path to
  // listen(), bypassing the loopback TCP bind (see http.mjs).
  if (fixture!==true || !["127.0.0.1","::1"].includes(host) ||
      !Number.isInteger(port) || port<0 || port>65535 || !labMode())
    throw new Error(LAB_REFUSAL);
  const built=await enrollment(database,{fixture:true});
  // B54-C: pin the ceremony ops once (intrinsic bind); the
  // request path must not re-read them off the built object.
  const auth={};
  try {
    for (const k of ["begin","finish","requestDeviceApproval",
        "reviewDevice","decideDevice","claimDevice"]) {
      const fn=built[k];
      if (typeof fn!=="function") throw new Error(LAB_REFUSAL);
      auth[k]=Function.prototype.bind.call(fn,built);
    }
  } catch { throw new Error(LAB_REFUSAL); }
  const ops=new Map([
    ["begin",{fields:{spki,sample:v=>profiles.has(v)},fn:(_,d)=>auth.begin(d.spki,d.sample)}],
    ["finish",{fields:{handle:token,callback,signature:sig},fn:(_,d)=>auth.finish(d.handle,d.callback,d.signature)}],
    ["request_approval",{fields:{handle:token,callback,signature:sig},fn:(_,d)=>auth.requestDeviceApproval(d.handle,d.callback,d.signature)}],
    ["review",{protected:true,fields:{id:token,spki},fn:(a,d)=>auth.reviewDevice(a,d.id,d.spki)}],
    ["decide",{protected:true,fields:{id:token,handle:token,approve:bool,signature:sig},fn:(a,d)=>auth.decideDevice(a,d.id,d.handle,d.approve,d.signature)}],
    ["claim",{fields:{id:token,signature:sig},fn:(_,d)=>auth.claimDevice(d.id,d.signature)}],
  ]);
  let inflight=0, requests=0, resetAt=0;
  const server=createServer(async(req,res)=>{
    try {
      // REV-17 adversarial: REV-16 re-checked ADDA_MODE at
      // listen(), but flipping lab -> production AFTER listen
      // still served fixture-identity requests (verified 400
      // invalid_request, not refusal). Re-check per request,
      // and again immediately before dispatch below in case
      // the mode flips while the body is uploading.
      if (!labMode()) return fail(res,403,"unavailable");
      const address=server.address();
      if (!address || req.headers.host!==`${host==="::1"?"[::1]":host}:${address.port}` ||
        req.headers.origin!==undefined) return fail(res,403,"unavailable");
      if (req.url!=="/v1/enrollment-lab") return fail(res,404,"not_found");
      if (req.method!=="POST") return fail(res,405,"method_not_allowed");
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"]??""))
        return fail(res,415,"unsupported_media_type");
      if (Number(req.headers["content-length"])>MAX_BODY) return fail(res,413,"too_large");
      // A local fixture limit, not a multi-host or production rate limiter.
      const now=Date.now();
      if (now>=resetAt) { requests=0; resetAt=now+60_000; }
      if (inflight>=MAX_INFLIGHT || ++requests>120) return fail(res,429,"rate_limited");
      inflight++;
      try {
        let length=0;
        const chunks=[];
        for await (const chunk of req.iterator({destroyOnReturn:false})) {
          length+=chunk.length;
          if (length>MAX_BODY) return fail(res,413,"too_large");
          chunks.push(chunk);
        }
        let payload;
        try {payload=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));}
        catch {return fail(res,400,"invalid_request");}
        if (!exact(payload,["op","version","data"]) || payload.version!==1)
          return fail(res,400,"invalid_request");
        const op=ops.get(payload.op);
        if (!op || !exact(payload.data,Object.keys(op.fields)) ||
          !Object.entries(op.fields).every(([k,valid])=>valid(payload.data[k])))
          return fail(res,400,"invalid_request");
        const access=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization??"")?.[1];
        if (op.protected && !access) return fail(res,401,"sign_in");
        if (!op.protected && req.headers.authorization!==undefined) return fail(res,400,"invalid_request");
        if (!labMode()) return fail(res,403,"unavailable");
        const result=await op.fn(access,payload.data);
        return send(res,200,{version:1,result});
      } finally {inflight--;}
    } catch(error) {
      if (res.destroyed || res.headersSent) return res.destroy();
      if (error instanceof NetworkFailure && error.code==="sign_in") return fail(res,401,"sign_in");
      return fail(res,500,"internal_error");
    }
  });
  server.headersTimeout=10_000;
  server.requestTimeout=15_000;
  server.setTimeout(15_000,socket=>socket.destroy());
  return {
    listen:()=>new Promise((resolve,reject)=>{
      // REV-16 adversarial: ADDA_MODE was checked only at
      // construction; flipping it lab -> production between
      // createEnrollmentLab() and listen() still bound the
      // fixture-identity lab in a deployed mode (verified).
      // Re-check at bind time, the moment the lab goes live.
      if (!labMode())
        return reject(new Error(LAB_REFUSAL));
      const failed=error=>reject(error);
      server.once("error",failed);
      server.listen(port,host,()=>{
        server.removeListener("error",failed);
        resolve(server.address());
      });
    }),
    close:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())),
  };
}
