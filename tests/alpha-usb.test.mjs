import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";

test("USB helper selects one authorized target and verifies the archive before install", {
  skip: process.platform !== "linux",
}, (t)=>{
  const dir = mkdtempSync(join(tmpdir(),"orbit-usb-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const log = join(dir,"calls");
  writeFileSync(join(dir,"adb"),`#!/bin/sh
if [ "$1" = devices ]; then
  printf '%s\\n' "$LIST"
else
  echo "$*" >> "$LOG"
fi
`,{mode:0o700});
  const run = (args,list="a device",serial="")=>{
    writeFileSync(log,"");
    const r=spawnSync("bash",["scripts/alpha-usb.sh",...args],{env:{
      PATH:dir+":"+process.env.PATH,LOG:log,LIST:list,ANDROID_SERIAL:serial,
    },encoding:"utf8"});
    return [r.status,readFileSync(log,"utf8").trim()];
  };
  assert.deepEqual(run([],"a unauthorized"),[1,""]);
  const two="a device\nb device";
  assert.deepEqual(run([],two),[1,""]);
  assert.deepEqual(run([],two,"c"),[1,""]);
  assert.deepEqual(run([],two,"b"),[0,"-s b reverse tcp:4184 tcp:4184"]);
  assert.deepEqual(run(["disconnect"]),[0,"-s a reverse --remove tcp:4184"]);
  const apk="ORBIT-Alpha-USB.apk";
  writeFileSync(join(dir,apk),"sample");
  writeFileSync(join(dir,"SHA256SUMS"),"bad checksum");
  assert.deepEqual(run(["install",dir]),[1,""]);
  writeFileSync(join(dir,"SHA256SUMS"),createHash("sha256").update("sample").digest("hex")+"  "+apk+"\n");
  assert.deepEqual(run(["install",dir]),[0,"-s a install -r "+apk+"\n-s a reverse tcp:4184 tcp:4184"]);
});
