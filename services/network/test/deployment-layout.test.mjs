// B76 add/add merge: backend B75-B suite (4 tests) + foundation
// REV14 suite (2 tests, adapted to the 5-file identity runtime and
// both harmonized Dockerfiles) in one file; neither suite dropped.
// B75-B deployment layout: the production image must actually
// contain what server.mjs can import. Regression: the old
// services/network/Dockerfile context excluded
// services/identity entirely and the manifest omitted
// openid-client (imported by identity/provider.mjs), so the
// ceremony graph died with ERR_MODULE_NOT_FOUND in isolation
// while every in-tree test passed via borrowed node_modules.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdtempSync, readFileSync, readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)),
  "..", "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const json = (p) => JSON.parse(read(p));
const IDENTITY_RUNTIME = [
  "services/identity/provider.mjs",
  "services/identity/discovery-guard.mjs",
  "services/identity/idp-fetch.mjs",
  "services/identity/errors.mjs",
  "services/identity/provider-support.mjs",
];
const EXCLUDED = [
  "services/identity/fixture.mjs",
  "services/identity/store.mjs",
  "services/identity/server.mjs",
  "services/network/enrollment-lab.mjs",
];

test("production dependencies are pinned, incl. openid-client", () => {
  const pkg = json("services/network/package.json");
  // Exact pins only: no range may drift the production image.
  for (const [name, version] of Object.entries(pkg.dependencies))
    assert.match(version, /^\d+\.\d+\.\d+$/, `${name} not pinned`);
  assert.equal(pkg.dependencies["openid-client"], "6.9.1");
  const lock = json("services/network/package-lock.json");
  assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies);
  for (const name of Object.keys(pkg.dependencies)) {
    const entry = lock.packages[`node_modules/${name}`];
    assert.ok(entry, `${name} missing from lockfile`);
    assert.equal(entry.version, pkg.dependencies[name]);
    assert.match(entry.integrity, /^sha512-/);
    assert.ok(!entry.dev, `${name} must not be dev-only`);
  }
});

test("server import graph stays inside the production runtime", async () => {
  const seen = new Set(), bare = new Set(), dynamic = new Set();
  const stack = ["services/network/server.mjs"];
  const specRe =
    /(?:from\s+|import\s*\(\s*)"(\.[^"]+|node:[^"]+|[a-z@][a-z0-9@/._-]*)"/g;
  while (stack.length) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, spec] of read(file).matchAll(specRe)) {
      if (spec.startsWith("node:")) { bare.add(spec); continue; }
      if (!spec.startsWith(".")) { bare.add(spec); continue; }
      const target = normalize(join(dirname(file), spec));
      if (target.endsWith("identity/fixture.mjs")) {
        dynamic.add(target); continue; // lab-only, guarded below
      }
      stack.push(target);
    }
  }
  for (const file of IDENTITY_RUNTIME)
    assert.ok(seen.has(file), `${file} not reachable from server`);
  for (const file of EXCLUDED)
    assert.ok(!seen.has(file), `${file} leaked into production graph`);
  assert.ok(![...seen].some((f) => f.startsWith("services/alpha/") ||
    f.startsWith("services/dev/")), "lab service in production graph");
  assert.ok(!bare.has("node:sqlite"), "SQLite in production graph");
  const pkg = json("services/network/package.json");
  for (const name of bare)
    if (!name.startsWith("node:"))
      assert.ok(pkg.dependencies[name],
        `bare import ${name} not a pinned production dependency`);
  // The one excluded dynamic import is the lab fixture, and
  // provider.mjs refuses it deployed / pins it when absent.
  assert.deepEqual([...dynamic], ["services/identity/fixture.mjs"]);
  const provider = read("services/identity/provider.mjs");
  assert.match(provider, /fixture_refused_in_deployed_mode/);
  assert.match(provider, /fixture_unavailable/);
  assert.match(provider, /from "\.\/provider-support\.mjs"/);
  assert.doesNotMatch(provider, /from "\.\/store\.mjs"/);
  // Discovery/fetch guards are wired, not just present.
  // B76: one canonical Rejected class across both import paths,
  // and the hardened digest from errors.mjs via the shim.
  const errors = await import("../../identity/errors.mjs");
  const support = await import("../../identity/provider-support.mjs");
  assert.equal(support.Rejected, errors.Rejected);
  assert.equal(support.check, errors.check);
  assert.throws(() => support.digest(null),
    (e) => e instanceof errors.Rejected && e.message === "invalid_request");
  assert.match(provider, /discoveryGuard\(/);
  assert.match(provider, /timedFetch\(/);
});

test("both Dockerfiles + dockerignores describe the isolated runtime", () => {
  // B76 decision: foundation rewrote services/network/Dockerfile as a
  // root-context isolated runtime, so the B75-ci deletion (aimed at the
  // old network-context file) is rejected; both files are kept and
  // must describe the same runtime set (see ADDA_INTEGRATION_MATRIX).
  assert.ok(existsSync(join(ROOT, "services/network/Dockerfile")));
  const docker = read("Dockerfile");
  assert.match(docker, /npm ci --ignore-scripts --omit=dev/);
  assert.match(docker,
    /COPY services\/network\/package\.json services\/network\/package-lock\.json/);
  assert.match(docker, /COPY services\/network\/\*\.mjs/);
  assert.match(docker, /COPY services\/network\/migrations/);
  for (const file of IDENTITY_RUNTIME)
    assert.ok(docker.includes(file), `${file} not copied by Dockerfile`);
  for (const file of EXCLUDED)
    assert.ok(!docker.includes(`COPY ${file}`) &&
      !docker.includes(` ${file} `), `${file} copied by Dockerfile`);
  assert.match(docker, /^USER node$/m);
  assert.match(docker, /ENV NODE_ENV=production/);
  assert.match(docker, /CMD \["node", "services\/network\/server\.mjs"\]/);
  const altDocker = read("services/network/Dockerfile");
  assert.match(altDocker, /npm ci --ignore-scripts --omit=dev/);
  assert.match(altDocker,
    /COPY services\/network\/package\.json services\/network\/package-lock\.json/);
  for (const file of IDENTITY_RUNTIME)
    assert.ok(altDocker.includes(file), `${file} not copied by alt Dockerfile`);
  for (const file of EXCLUDED)
    assert.ok(!altDocker.includes(`COPY ${file}`) &&
      !altDocker.includes(` ${file} `), `${file} copied by alt Dockerfile`);
  assert.match(altDocker, /^USER node$/m);
  assert.match(altDocker, /ENV NODE_ENV=production/);
  const altIgnore = read("services/network/Dockerfile.dockerignore");
  for (const file of IDENTITY_RUNTIME)
    assert.ok(altIgnore.includes(`!${file}`), `${file} not allowlisted (alt)`);
  const ignore = read(".dockerignore");
  assert.match(ignore, /^\*\*$/m);
  for (const file of IDENTITY_RUNTIME)
    assert.ok(ignore.includes(`!${file}`), `${file} not allowlisted`);
  assert.match(ignore, /^services\/network\/enrollment-lab\.mjs$/m);
  // Startup refusal: lab mode / lab opt-in in the production
  // image, and a missing ceremony module, refuse at startup.
  const server = read("services/network/server.mjs");
  assert.match(server, /refusing_lab_server_in_production/);
  assert.match(server, /oidc_ceremony_unavailable/);
});

test("isolated runtime installs, imports and refuses lab startup",
  { timeout: 180_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "adda-b75-layout-"));
    try {
      // Stage exactly what the Dockerfile copies.
      cpSync(join(ROOT, "services/network/package.json"),
        join(dir, "package.json"));
      cpSync(join(ROOT, "services/network/package-lock.json"),
        join(dir, "package-lock.json"));
      for (const f of readdirSync(join(ROOT, "services/network")))
        if (f.endsWith(".mjs") && f !== "enrollment-lab.mjs")
          cpSync(join(ROOT, "services/network", f),
            join(dir, "services/network", f));
      cpSync(join(ROOT, "services/network/migrations"),
        join(dir, "services/network/migrations"), { recursive: true });
      for (const file of IDENTITY_RUNTIME)
        cpSync(join(ROOT, file), join(dir, file));
      for (const file of EXCLUDED)
        assert.ok(!existsSync(join(dir, file)), `${file} staged`);

      const ci = spawnSync("npm",
        ["ci", "--ignore-scripts", "--omit=dev", "--prefer-offline",
          "--no-audit", "--no-fund"],
        { cwd: dir, encoding: "utf8", timeout: 150_000 });
      assert.equal(ci.status, 0, ci.stderr || ci.stdout);
      assert.ok(existsSync(join(dir,
        "node_modules/openid-client/package.json")));
      assert.ok(!existsSync(join(dir,
        "node_modules/@electric-sql/pglite")), "dev dep installed");

      const probe = spawnSync(process.execPath,
        ["--input-type=module", "-e", `
          const enrollment = await import("./services/network/enrollment.mjs");
          const ceremony = await import("./services/network/auth-ceremony.mjs");
          const { provider } = await import("./services/identity/provider.mjs");
          if (typeof enrollment.enrollment !== "function" ||
              typeof ceremony.createAuthCeremony !== "function")
            throw new Error("ceremony graph incomplete");
          for (const [env, code] of [
            [{ ADDA_MODE: "lab" }, "fixture_unavailable"],
            [{ ADDA_MODE: "production" },
              "fixture_refused_in_deployed_mode"],
          ]) {
            try { await provider(true, env); throw new Error("minted"); }
            catch (e) { if (e.message !== code) throw e; }
          }
          console.log("isolated-ok");
        `],
        { cwd: dir, encoding: "utf8", timeout: 60_000 });
      assert.equal(probe.status, 0, probe.stderr || probe.stdout);
      assert.match(probe.stdout, /isolated-ok/);

      // Lab mode (even with the lab opt-in) refuses at startup
      // in the production image, before any DB connection.
      for (const env of [
        { NODE_ENV: "production" },
        { NODE_ENV: "production", ADDA_MODE: "lab",
          ADDA_ALLOW_LAB_SERVER: "1" },
      ]) {
        const run = spawnSync(process.execPath,
          ["services/network/server.mjs"],
          { cwd: dir, encoding: "utf8", timeout: 30_000,
            env: { PATH: process.env.PATH, ...env } });
        assert.equal(run.status, 2, run.stderr || run.stdout);
        assert.match(run.stderr, /refusing_lab_server_in_production/);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

// ---- Foundation REV14 suite (adapted) ----
// Uses its own imports/helpers; names prefixed f- where they would
// collide with the backend suite above.
import {cp as fcp,mkdir as fmkdir,mkdtemp as fmkdtemp,readFile as freadFile,readdir as freaddir,rm as frm,stat as fstat,writeFile as fwriteFile} from "node:fs/promises";
import {execFile as fexecFileCallback} from "node:child_process";
import {promisify as fpromisify} from "node:util";
import {loadConfig} from "../config.mjs";
const fexecFile=fpromisify(fexecFileCallback);
const frepo=ROOT;
const fnetwork=join(frepo,"services","network");
const fparsed=async path=>JSON.parse(await freadFile(path,"utf8"));
async function fexists(path){try{await fstat(path);return true;}catch(e){if(e.code==="ENOENT")return false;throw e;}}
test("foundation: isolated production runtime resolves locked OIDC and database dependencies without legacy store",{timeout:30000},async t=>{
  const root=await fmkdtemp(join(tmpdir(),"adda-runtime-layout-"));
  t.after(()=>frm(root,{recursive:true,force:true}));
  const manifest=await fparsed(join(fnetwork,"package.json"));
  const lock=await fparsed(join(fnetwork,"package-lock.json"));
  assert.deepEqual(lock.packages[""].dependencies,manifest.dependencies);
  assert.deepEqual(Object.keys(manifest.dependencies).sort(),["jose","openid-client","pg"]);
  await fwriteFile(join(root,"package.json"),JSON.stringify(manifest));
  // Copy only installed packages present in the production lock. This
  // is a clean filesystem-layout import test, not a Docker image build
  // or supply-chain scan. Verify package versions match pinned lock.
  for(const [path,entry] of Object.entries(lock.packages)) {
    if(!path||entry.dev)continue;
    const candidates=[join(fnetwork,path),join(frepo,path)];
    let source=null;
    for(const candidate of candidates)if(await fexists(candidate)){source=candidate;break;}
    if(!source&&entry.optional)continue;
    assert.ok(source,"missing production dependency "+path);
    assert.equal((await fparsed(join(source,"package.json"))).version,entry.version);
    const dest=join(root,path);await fmkdir(dirname(dest),{recursive:true});await fcp(source,dest,{recursive:true,dereference:true});
  }
  for(const dir of ["network","identity"])await fmkdir(join(root,"services",dir),{recursive:true});
  for(const file of await freaddir(fnetwork))if(file.endsWith(".mjs")&&file!=="enrollment-lab.mjs")
    await fcp(join(fnetwork,file),join(root,"services","network",file));
  await fcp(join(fnetwork,"migrations"),join(root,"services","network","migrations"),{recursive:true});
  const identity=["provider.mjs","provider-support.mjs","discovery-guard.mjs","idp-fetch.mjs","errors.mjs"];
  const docker=await freadFile(join(fnetwork,"Dockerfile"),"utf8");
  const ignore=await freadFile(join(fnetwork,"Dockerfile.dockerignore"),"utf8");
  const sources=identity.map(file=>"services/identity/"+file);
  assert.ok(docker.split("\n").includes("COPY "+sources.join(" ")+" ./services/identity/"));
  assert.deepEqual(ignore.split(/\r?\n/).filter(line=>line.startsWith("!services/identity/")&&line!=="!services/identity/").sort(),
    sources.map(path=>"!"+path).sort());
  for(const file of identity)
    await fcp(join(frepo,"services","identity",file),join(root,"services","identity",file));
  assert.equal(await fexists(join(root,"services","identity","store.mjs")),false);
  assert.equal(await fexists(join(root,"services","identity","fixture.mjs")),false);
  assert.equal(await fexists(join(root,"services","network","enrollment-lab.mjs")),false);
  // Exercise the real entrypoint in a clean environment. Missing runtime
  // modules must not be mistaken for the intentional lab-mode refusal.
  await assert.rejects(fexecFile(process.execPath,["services/network/server.mjs"],{
    cwd:root,env:{NODE_ENV:"production",ADDA_MODE:"lab"},timeout:10000
  }),error=>error.code===2&&error.stderr.includes("refusing_lab_server"));
  const result=await fexecFile(process.execPath,["--input-type=module","-e",`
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
    await assert.rejects(provider(true,{}),e=>e.message==='fixture_unavailable');
    console.log('isolated runtime imports verified');
  `],{cwd:root,env:{...process.env,NODE_PATH:""},timeout:10000});
  assert.match(result.stdout,/isolated runtime imports verified/);
});

test("foundation: disposable Linux host-network staging values pass strict config without TLS bypass",()=>{
  const config=loadConfig({ADDA_MODE:"staging",ADDA_ALLOW_LOCAL_DB:"1",ADDA_SYNTHETIC_DATA:"1",
    DATABASE_URL:"postgres://adda:disposable@127.0.0.1:54329/adda_staging",OIDC_ISSUER:"https://id.example.invalid",
    OIDC_CLIENT_ID:"fixture",OIDC_CLIENT_SECRET:"x".repeat(32),OIDC_REDIRECT_URI:"https://client.example.invalid/callback",PORT:"4184"});
  assert.equal(config.mode,"staging");assert.equal(config.port,4184);
  assert.equal(new URL(config.databaseUrl).hostname,"127.0.0.1");
  assert.equal(config.registration,"closed");
});
