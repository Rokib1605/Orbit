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

test("direct ZIP install checks contents and the status probe never changes the device", {
  skip: process.platform !== "linux",
}, (t)=>{
  const dir=mkdtempSync(join(tmpdir(),"orbit-archive-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const log=join(dir,"calls");
  const archive=join(dir,"My ORBIT.zip");
  writeFileSync(join(dir,"adb"),`#!/bin/sh
case "$*" in
  devices) echo "a device";;
  "-s a shell pm path dev.orbit.friends.orbit.alpha") echo "package:/example/base.apk";;
  "-s a reverse --list") echo "UsbFfs $PORT tcp:4184";;
  *) echo "$*" >> "$LOG";;
esac
`,{mode:0o700});
  writeFileSync(join(dir,"curl"),'#!/bin/sh\necho \'<body data-alpha="1">\'\n',{mode:0o700});
  const run=(args,port="tcp:4184")=>{
    writeFileSync(log,"");
    const r=spawnSync("bash",["scripts/alpha-usb.sh",...args],{encoding:"utf8",
      env:{PATH:dir+":"+process.env.PATH,LOG:log,PORT:port,TMPDIR:dir}});
    return [r.status,readFileSync(log,"utf8").trim()];
  };
  assert.deepEqual(run(["check"]),[0,""]);
  assert.deepEqual(run(["check"],"tcp:4183"),[1,""]);
  for (const kind of ["bad","extra","ok"]) {
    const made=spawnSync("python3",["-c",`
import hashlib,sys,zipfile
with zipfile.ZipFile(sys.argv[1],"w") as z:
    z.writestr("ORBIT-Alpha-USB.apk",b"sample")
    digest = hashlib.sha256(b"wrong" if sys.argv[2]=="bad" else b"sample").hexdigest()
    z.writestr("SHA256SUMS",digest+"  ORBIT-Alpha-USB.apk"+chr(10))
    if sys.argv[2]=="extra": z.writestr("../unexpected","x")
`,archive,kind]);
    assert.equal(made.status,0);
    assert.deepEqual(run(["install",archive]),kind==="ok" ?
      [0,"-s a install -r ORBIT-Alpha-USB.apk\n-s a reverse tcp:4184 tcp:4184"] : [1,""]);
  }
});
