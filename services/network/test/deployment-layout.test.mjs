import assert from "node:assert/strict";
import test from "node:test";
import {cp,mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFile as execFileCallback} from "node:child_process";
import {promisify} from "node:util";
import {loadConfig} from "../config.mjs";
const execFile=promisify(execFileCallback);
const repo=fileURLToPath(new URL("../../../",import.meta.url));
const network=join(repo,"services","network");
const parsed=async path=>JSON.parse(await readFile(path,"utf8"));
async function exists(path){try{await stat(path);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}

test("isolated production runtime resolves locked OIDC and database dependencies without legacy store",{timeout:30000},async t=>{
  const root=await mkdtemp(join(tmpdir(),"adda-runtime-layout-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const manifest=await parsed(join(network,"package.json"));
  const lock=await parsed(join(network,"package-lock.json"));
  assert.deepEqual(lock.packages[""].dependencies,manifest.dependencies);
  assert.deepEqual(Object.keys(manifest.dependencies).sort(),["jose","openid-client","pg"]);
  await writeFile(join(root,"package.json"),JSON.stringify(manifest));
  // Copy only installed packages present in the production lock. This
  // is a clean filesystem-layout import test, not a Docker image build
  // or supply-chain scan. Verify package versions match pinned lock.
  for(const [path,entry] of Object.entries(lock.packages)) {
    if(!path||entry.dev)continue;
    const candidates=[join(network,path),join(repo,path)];
    let source=null;
    for(const candidate of candidates)if(await exists(candidate)){source=candidate;break;}
    if(!source&&entry.optional)continue;
    assert.ok(source,"missing production dependency "+path);
    assert.equal((await parsed(join(source,"package.json"))).version,entry.version);
    const dest=join(root,path);await mkdir(dirname(dest),{recursive:true});await cp(source,dest,{recursive:true,dereference:true});
  }
  for(const dir of ["network","identity"])await mkdir(join(root,"services",dir),{recursive:true});
  for(const file of await readdir(network))if(file.endsWith(".mjs")&&file!=="enrollment-lab.mjs")
    await cp(join(network,file),join(root,"services","network",file));
  await cp(join(network,"migrations"),join(root,"services","network","migrations"),{recursive:true});
  const identity=["provider.mjs","provider-support.mjs","discovery-guard.mjs","idp-fetch.mjs"];
  const docker=await readFile(join(network,"Dockerfile"),"utf8");
  const ignore=await readFile(join(network,"Dockerfile.dockerignore"),"utf8");
  const sources=identity.map(file=>"services/identity/"+file);
  assert.ok(docker.split("\n").includes("COPY "+sources.join(" ")+" ./services/identity/"));
  assert.deepEqual(ignore.split(/\r?\n/).filter(line=>line.startsWith("!services/identity/")&&line!=="!services/identity/").sort(),
    sources.map(path=>"!"+path).sort());
  for(const file of identity)
    await cp(join(repo,"services","identity",file),join(root,"services","identity",file));
  assert.equal(await exists(join(root,"services","identity","store.mjs")),false);
  assert.equal(await exists(join(root,"services","identity","fixture.mjs")),false);
  assert.equal(await exists(join(root,"services","network","enrollment-lab.mjs")),false);
  // Exercise the real entrypoint in a clean environment. Missing runtime
  // modules must not be mistaken for the intentional lab-mode refusal.
  await assert.rejects(execFile(process.execPath,["services/network/server.mjs"],{
    cwd:root,env:{NODE_ENV:"production",ADDA_MODE:"lab"},timeout:10000
  }),error=>error.code===2&&error.stderr.includes("refusing_lab_server"));
  const result=await execFile(process.execPath,["--input-type=module","-e",`
    import assert from 'node:assert/strict';
    import {createAuthCeremony} from './services/network/auth-ceremony.mjs';
    import {createB37Integrator} from './services/network/b37-integrator.mjs';
    assert.equal(typeof createAuthCeremony,'function');
    assert.equal(typeof createB37Integrator,'function');
    import {provider} from './services/identity/provider.mjs';
    import {enrollment} from './services/network/enrollment.mjs';
    import {sessions} from './services/network/sessions.mjs';
    import {postgres, schemaVersion} from './services/network/database.mjs';
    assert.equal(typeof provider,'function');
    assert.equal(typeof enrollment,'function');
    assert.equal(typeof sessions,'function');
    assert.equal(typeof postgres,'function');
    assert.ok(schemaVersion>=29);
    // No synthetic fallback is shipped. Fail closed before any real auth.
    await assert.rejects(provider(true,{}),e=>e.code==='ERR_MODULE_NOT_FOUND');
    console.log('isolated runtime imports verified');
  `],{cwd:root,env:{...process.env,NODE_PATH:""},timeout:10000});
  assert.match(result.stdout,/isolated runtime imports verified/);
});

test("disposable Linux host-network staging values pass strict config without TLS bypass",()=>{
  const config=loadConfig({ADDA_MODE:"staging",ADDA_ALLOW_LOCAL_DB:"1",ADDA_SYNTHETIC_DATA:"1",
    DATABASE_URL:"postgres://adda:disposable@127.0.0.1:54329/adda_staging",OIDC_ISSUER:"https://id.example.invalid",
    OIDC_CLIENT_ID:"fixture",OIDC_CLIENT_SECRET:"x".repeat(32),OIDC_REDIRECT_URI:"https://client.example.invalid/callback",PORT:"4184"});
  assert.equal(config.mode,"staging");assert.equal(config.port,4184);
  assert.equal(new URL(config.databaseUrl).hostname,"127.0.0.1");
  assert.equal(config.registration,"closed");
});
