// B96-A Docker/compose hardening + container-bridge bind.
// Static template assertions (no Docker in the authoring VM:
// docker/podman absent, so nothing here claims an image build
// or a compose run) plus adversarial ADDA_BIND_HOST validation
// in config.mjs and the http.mjs defence-in-depth re-check.
// Flags off, 0/56, production readiness unchanged.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { get as httpGet } from "node:http";
import { loadConfig } from "../config.mjs";
import { createNetworkServer } from "../http.mjs";
import { bindAddressClass, normalizeIp } from
  "../source-attribution.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)),
  "..", "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const compose = read("docs/staging/docker-compose.yml");
const count = (re) => (compose.match(re) ?? []).length;

const staging = {
  ADDA_MODE: "staging", ADDA_ALLOW_LOCAL_DB: "1",
  DATABASE_URL:
    "postgres://adda:synthetic@127.0.0.1:54329/adda_staging",
  OIDC_ISSUER: "https://id.example.invalid",
  OIDC_CLIENT_ID: "fixture",
  OIDC_CLIENT_SECRET: "synthetic-secret-0123456789abcdef",
  OIDC_REDIRECT_URI: "https://client.example.invalid/callback",
};
const privateBind = {
  ADDA_BIND_HOST: "172.28.1.10", ADDA_BIND_PRIVATE_ACK: "1",
  ADDA_TRUSTED_PROXIES: "172.28.1.1",
};

test("compose: both services hardened (read-only, caps, limits, logs)", () => {
  assert.equal(count(/read_only: true/g), 2);
  assert.equal(count(/cap_drop: \["ALL"\]/g), 2);
  assert.equal(count(/no-new-privileges:true/g), 2);
  assert.equal(count(/init: true/g), 2);
  assert.equal(count(/restart: unless-stopped/g), 2);
  assert.equal(count(/pids_limit: \d+/g), 2);
  assert.equal(count(/cpus: "1\.0"/g), 2);
  assert.equal(count(/memswap_limit:/g), 2);
  assert.equal(count(/max-size: "10m"/g), 2);
  assert.equal(count(/max-file: "3"/g), 2);
  assert.match(compose, /mem_limit: 1g/);
  assert.match(compose, /mem_limit: 512m/);
  assert.match(compose, /stop_grace_period: 30s/);
  // App grace exceeds the server's 30s shutdown deadline.
  assert.match(compose, /stop_grace_period: 35s/);
  assert.match(compose, /stop_signal: SIGINT/);
  assert.match(compose, /tmpfs:/);
  // Db entrypoint cap set is exact; app re-adds nothing.
  assert.match(compose,
    /cap_add: \["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"\]/);
  assert.equal(count(/cap_add:/g), 1);
  assert.match(compose, /user: "node"/);
});

test("compose: loopback ports, internal db network, static edge bind", () => {
  assert.ok(compose.includes('"127.0.0.1:54329:5432"'));
  assert.ok(compose.includes('"127.0.0.1:4184:4184"'));
  assert.ok(compose.includes('profiles: ["app"]'));
  // Every published mapping is loopback short syntax.
  for (const line of compose.split("\n"))
    if (/^\s*ports:/.test(line))
      assert.match(line,
        /ports: \["127\.0\.0\.1:\d+:\d+"\]$/, line);
  assert.match(compose, /internal: true/);
  assert.ok(compose.includes("ipv4_address: 172.28.0.2"));
  assert.ok(compose.includes("ipv4_address: 172.28.0.10"));
  assert.ok(compose.includes("ipv4_address: 172.28.1.10"));
  assert.ok(compose.includes("gateway: 172.28.1.1"));
  assert.match(compose, /condition: service_healthy/);
  assert.ok(compose.includes("pg_isready"));
  // No widening constructs, no TLS bypass acknowledgement.
  assert.doesNotMatch(compose, /network_mode:/);
  assert.doesNotMatch(compose, /privileged:\s*true/);
  assert.ok(!compose.includes("ADDA_DB_TLS_ACK"));
  assert.doesNotMatch(compose, /0\.0\.0\.0:\d+:/);
});

test("compose: secrets required interpolation, bind defaults safe", () => {
  // Secret values are operator interpolation with :? (fail if
  // unset), never literal/defaulted values in the template.
  for (const key of ["POSTGRES_PASSWORD", "DATABASE_URL",
      "OIDC_CLIENT_SECRET"]) {
    const line = compose.split("\n")
      .find((l) => l.includes(key + ":"));
    assert.ok(line, key);
    assert.match(line, /\$\{[A-Z_]+:\?/, line);
  }
  assert.ok(compose.includes("${ADDA_BIND_HOST:-127.0.0.1}"));
  assert.ok(compose.includes("${ADDA_BIND_PRIVATE_ACK:-}"));
  assert.ok(compose.includes("${ADDA_TRUSTED_PROXIES:-}"));
  // Mutable tags are documented, no invented digest anywhere.
  assert.ok(compose.includes("postgres:16-alpine"));
  assert.doesNotMatch(compose, /@sha256:[0-9a-f]{64}/);
});

test("dockerfiles: multi-stage, non-root, bind-aware healthcheck", () => {
  for (const file of ["Dockerfile", "services/network/Dockerfile"]) {
    const docker = read(file);
    assert.equal(
      (docker.match(/^FROM node:24-alpine/gm) ?? []).length, 2,
      file);
    assert.doesNotMatch(docker, /@sha256:[0-9a-f]{64}/, file);
    assert.match(docker, /^USER node$/m, file);
    assert.match(docker, /ENV NODE_ENV=production/, file);
    assert.match(docker, /STOPSIGNAL SIGTERM/, file);
    assert.match(docker,
      /rm -f \.\/services\/network\/enrollment-lab\.mjs/, file);
    assert.match(docker, /HEALTHCHECK .*--start-period=/, file);
    assert.ok(docker.includes("ADDA_BIND_HOST"), file);
    assert.doesNotMatch(docker, /CMD wget/, file);
    assert.match(docker,
      /CMD \["node", "services\/network\/server\.mjs"\]/, file);
  }
  const ignore = read(".dockerignore");
  assert.match(ignore, /^\*\*$/m);
  assert.match(ignore, /^services\/network\/enrollment-lab\.mjs$/m);
});

test("bindAddressClass: only loopback/private classify", () => {
  const cls = (ip) => bindAddressClass(normalizeIp(ip));
  assert.equal(cls("127.0.0.1"), "loopback");
  assert.equal(cls("127.9.9.9"), "loopback");
  assert.equal(cls("::1"), "loopback");
  assert.equal(cls("::ffff:127.0.0.1"), "loopback");
  for (const ip of ["10.0.0.5", "172.16.0.1", "172.31.255.1",
      "192.168.1.1", "fd00::1", "fc12:3456::1"])
    assert.equal(cls(ip), "private", ip);
  for (const ip of ["0.0.0.0", "::", "8.8.8.8", "172.32.0.1",
      "172.15.0.1", "192.169.0.1", "169.254.169.254",
      "100.64.0.1", "224.0.0.1", "192.0.2.1", "fe80::1",
      "2001:db8::1", "ff02::1"])
    assert.equal(cls(ip), null, ip);
});

test("config bind: loopback default and explicit loopback need no ack", () => {
  assert.equal(loadConfig({}).bindHost, "127.0.0.1");
  assert.equal(loadConfig({}).bindPrivate, false);
  assert.equal(loadConfig(staging).bindHost, "127.0.0.1");
  assert.equal(loadConfig({ ...staging, ADDA_BIND_HOST: "" })
    .bindHost, "127.0.0.1");
  assert.equal(loadConfig({ ...staging, ADDA_BIND_HOST: "::1" })
    .bindHost, "::1");
  assert.equal(loadConfig({ ...staging,
    ADDA_BIND_HOST: "127.0.0.2" }).bindHost, "127.0.0.2");
  // Mapped spelling canonicalizes to the loopback literal.
  assert.equal(loadConfig({ ...staging,
    ADDA_BIND_HOST: "::ffff:127.0.0.1" }).bindHost, "127.0.0.1");
});

test("config bind: private bridge needs ack + private trusted edge", () => {
  const ok = loadConfig({ ...staging, ...privateBind });
  assert.equal(ok.bindHost, "172.28.1.10");
  assert.equal(ok.bindPrivate, true);
  // Serialized config carries the bind (not a secret), no secret.
  assert.ok(JSON.stringify(ok).includes("172.28.1.10"));
  assert.ok(!JSON.stringify(ok)
    .includes(staging.OIDC_CLIENT_SECRET));
  assert.throws(() => loadConfig({ ...staging,
    ADDA_BIND_HOST: "172.28.1.10",
    ADDA_TRUSTED_PROXIES: "172.28.1.1" }),
    /ADDA_BIND_PRIVATE_ACK=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_BIND_HOST: "172.28.1.10", ADDA_BIND_PRIVATE_ACK: "0",
    ADDA_TRUSTED_PROXIES: "172.28.1.1" }),
    /ADDA_BIND_PRIVATE_ACK=1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_BIND_HOST: "172.28.1.10", ADDA_BIND_PRIVATE_ACK: "1" }),
    /ADDA_TRUSTED_PROXIES/);
  // A public trusted proxy means off-host reachability: refused.
  assert.throws(() => loadConfig({ ...staging, ...privateBind,
    ADDA_TRUSTED_PROXIES: "8.8.8.8" }), /ADDA_TRUSTED_PROXIES/);
  assert.throws(() => loadConfig({ ...staging, ...privateBind,
    ADDA_TRUSTED_PROXIES: "172.28.1.1,8.8.8.8" }),
    /ADDA_TRUSTED_PROXIES/);
  // Loopback edge (same-host proxy) is a valid trusted set.
  assert.equal(loadConfig({ ...staging, ...privateBind,
    ADDA_TRUSTED_PROXIES: "127.0.0.1" }).bindPrivate, true);
});

test("config bind: wildcard/public/link-local/hostname always refused", () => {
  for (const host of ["0.0.0.0", "::", "8.8.8.8", "169.254.1.1",
      "fe80::1", "100.64.0.1", "localhost", "db", "example.com",
      "172.28.1.10:4184", "[172.28.1.10]", " 172.28.1.10",
      "172.28.1.10 ", "0172.28.1.10", "172.28.1", "fe80::1%eth0",
      "0xac1c010a", "*", ""]) {
    if (host === "") continue; // empty = unset, covered above
    assert.throws(() => loadConfig({ ...staging, ...privateBind,
      ADDA_BIND_HOST: host }),
      /loopback or private IP literal/, host);
  }
});

test("config bind: lab refused, ack garbage refused, non-string refused", () => {
  assert.throws(() => loadConfig({ ...privateBind }),
    /refused in lab mode/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_BIND_PRIVATE_ACK: "true" }),
    /ADDA_BIND_PRIVATE_ACK must be 0 or 1/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_BIND_HOST: 17228 }), /ADDA_BIND_HOST must be a string/);
  assert.throws(() => loadConfig({ ...staging,
    ADDA_BIND_PRIVATE_ACK: true }),
    /ADDA_BIND_PRIVATE_ACK must be a string/);
});

test("http bind: private needs ack option + trusted edge, else refused", () => {
  const session = {};
  // Historic loopback still binds (construction only).
  createNetworkServer(session, { host: "127.0.0.1", port: 0 });
  createNetworkServer(session, { host: "::1", port: 0 });
  assert.throws(() => createNetworkServer(session,
    { host: "0.0.0.0", port: 0 }), /Refusing non-loopback/);
  assert.throws(() => createNetworkServer(session,
    { host: "172.28.1.10", port: 0 }), /Refusing non-loopback/);
  assert.throws(() => createNetworkServer(session,
    { host: "172.28.1.10", port: 0, privateBindAck: true }),
    /Refusing non-loopback/);
  assert.throws(() => createNetworkServer(session,
    { host: "172.28.1.10", port: 0, privateBindAck: true,
      trustedProxies: new Set(["8.8.8.8"]) }),
    /Refusing non-loopback/);
  assert.throws(() => createNetworkServer(session,
    { host: "8.8.8.8", port: 0, privateBindAck: true,
      trustedProxies: new Set(["172.28.1.1"]) }),
    /Refusing non-loopback/);
  // Validated shape constructs.
  createNetworkServer(session, { host: "172.28.1.10", port: 0,
    privateBindAck: true,
    trustedProxies: new Set(["172.28.1.1"]) });
});

test("http bind: private listener serves healthz with exact Host", async () => {
  // 127.0.0.2 is loopback-class but a distinct interface
  // address, exercising the non-default bind + Host authority
  // without needing a routable private address in the VM.
  const app = createNetworkServer({}, { host: "127.0.0.2",
    port: 0 });
  const address = await app.listen();
  const probe = (hostHeader) => new Promise((resolve, reject) => {
    const req = httpGet({ host: "127.0.0.2", port: address.port,
      path: "/healthz", agent: false,
      headers: { host: hostHeader } }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
    req.on("error", reject);
    req.setTimeout(3000, () => req.destroy(new Error("timeout")));
  });
  try {
    assert.equal(await probe(`127.0.0.2:${address.port}`), 200);
    // Loopback authority is not accepted on a different bind.
    assert.equal(await probe(`127.0.0.1:${address.port}`), 403);
  } finally {
    await app.close();
  }
});

test("image healthcheck probe exits 0 against a live listener", async () => {
  const docker = read("Dockerfile");
  const line = docker.split("\n")
    .find((l) => l.includes("ADDA_BIND_HOST") && l.includes("CMD"));
  const argv = JSON.parse(line.trim().replace(/^CMD\s+/, ""));
  assert.equal(argv[0], "node");
  const app = createNetworkServer({}, { host: "127.0.0.1",
    port: 0 });
  const address = await app.listen();
  // Async spawn: spawnSync would block this process's event
  // loop and the in-process listener could never answer.
  const probe = (port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv.slice(1), {
      env: { PATH: process.env.PATH,
        ADDA_BIND_HOST: "127.0.0.1", PORT: String(port) },
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.on("error", reject);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve(status);
    });
  });
  try {
    assert.equal(await probe(address.port), 0);
    assert.equal(await probe(1), 1);
  } finally {
    await app.close();
  }
});

test("staging-checklist compose guard accepts the hardened template", () => {
  // Fake docker (rev17-20 pattern): proves the guard parses the
  // shipped compose as loopback-only; no real Docker exists here
  // and no compose run is claimed.
  const dir = mkdtempSync(join(tmpdir(), "adda-b96-fake-docker-"));
  try {
    const log = join(dir, "calls.log");
    writeFileSync(join(dir, "docker"),
      `#!/bin/sh\necho "$@" >> ${log}\nexit 0\n`);
    chmodSync(join(dir, "docker"), 0o755);
    const run = spawnSync(process.execPath,
      [join(ROOT, "staging/staging-checklist.mjs"),
        "--execute", "--phase", "compose"],
      { encoding: "utf8", timeout: 30_000,
        env: { PATH: dir + ":" + process.env.PATH,
          ADDA_STAGING_CHECKLIST_ACK: "disposable-staging",
          ADDA_STAGING_COMPOSE_FILE:
            join(ROOT, "docs/staging/docker-compose.yml") } });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const calls = readFileSync(log, "utf8");
    assert.match(calls, /compose .* config -q/);
    assert.match(calls, /compose .* up -d db/);
    assert.doesNotMatch(calls, /up -d app/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server wires validated bind, no hardcoded loopback listener", () => {
  const server = read("services/network/server.mjs");
  assert.match(server, /host: config\.bindHost/);
  assert.match(server, /privateBindAck: config\.bindPrivate/);
  assert.doesNotMatch(server, /host: "127\.0\.0\.1"/);
});
