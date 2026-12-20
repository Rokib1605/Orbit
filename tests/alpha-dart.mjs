// Isolated synthetic credentials go to a local child on stdin only.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { listenLab } from "../services/identity/server.mjs";
import { store } from "../services/identity/store.mjs";
const dir = mkdtempSync(join(tmpdir(),"orbit-dart-"));
const path = join(dir,"lab.sqlite");
const db = store(path,Date.now,{alpha1:true});
let lab;
try {
  const people = ["Rokib","Maya","Ayan","Nila","Farhan"].map((name) => {
    const id = db.account("fixture",name,name).id;
    const {access} = db.register(id,{id:randomUUID(),publicKey:new Uint8Array(32),counter:0},"test").tokens;
    return {id,access,session:db.state(access).session};
  });
  for (const p of people.slice(1)) {
    const {token} = db.mutate(people[0].access,{op:"invite"});
    db.mutate(p.access,{op:"accept",code:token});
  }
  lab = await listenLab({fixture:true,path,alpha1:true}, {}, {});
  const codes = people.map(p => db.phone.manage(p.access,{op:"issue",session:p.session}).code);
  for (const [name,input] of [
    ["contract",{people,room:randomUUID(),origin:lab.origin}],
    ["phone_contract",{codes,port:lab.server.address().port}],
  ]) {
  const proc = spawn("dart", ["packages/alpha_dart/test/"+name+".dart"], {
    stdio:["pipe","inherit","inherit"], timeout:60000,
  });
  const exit = once(proc,"exit");
  proc.stdin.end(JSON.stringify(input));
  const [code] = await exit;
  if (code !== 0) throw Error("Dart contract check failed");
  }
} finally {
  if (lab) await new Promise((resolve) => lab.server.close(resolve));
  db.close();
  rmSync(dir,{recursive:true,force:true});
}
