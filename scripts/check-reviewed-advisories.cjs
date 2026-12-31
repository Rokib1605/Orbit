// Read public data locally. No dependency names or versions are sent to a lookup API.
const fs = require("node:fs");
const assert = require("node:assert/strict");
const semver = require("semver");

function affected(version, range) {
  assert.ok(["ECOSYSTEM", "SEMVER"].includes(range.type), "unsupported range");
  let inside = false;
  for (const event of range.events) {
    if ("introduced" in event) {
      inside = event.introduced === "0" || semver.gte(version, event.introduced);
    } else {
      if ("fixed" in event || "limit" in event) {
        if (inside && semver.lt(version, event.fixed ?? event.limit)) return true;
      } else if ("last_affected" in event) {
        if (inside && semver.lte(version, event.last_affected)) return true;
      } else throw Error("unknown range boundary");
      inside = false;
    }
  }
  return inside;
}

const example = {type:"SEMVER", events:[
  {introduced:"0"}, {fixed:"1.2.3"}, {introduced:"2.0.0"}, {last_affected:"2.1.0"}
]};
for (const [v, expected] of Object.entries({"1.2.2":true,"1.2.3":false,"2.0.0":true,"2.1.0":true,"2.1.1":false}))
  assert.equal(affected(v, example), expected);

const locked = new Map();
for (const file of ["package-lock.json", "services/network/package-lock.json"]) {
  const entries = Object.entries(JSON.parse(fs.readFileSync(file, "utf8")).packages);
  assert.ok(entries.length > 1);
  console.log(file, entries.length - 1, "locked entries");
  for (const [path, pkg] of entries) {
    if (!path) continue;
    const name = pkg.name || path.split("node_modules/").at(-1);
    assert.ok(semver.valid(pkg.version) && name);
    if (!locked.has(name)) locked.set(name, []);
    locked.get(name).push({file, version:pkg.version});
  }
}
let records = 0;
const findings = new Set();
const root = "public-advisories/advisories/github-reviewed";
for (const path of fs.readdirSync(root, {recursive:true})) {
  if (!path.endsWith(".json")) continue;
  const entry = JSON.parse(fs.readFileSync(root + "/" + path, "utf8"));
  if (entry.withdrawn) continue;
  for (const item of entry.affected || []) {
    if (item.package?.ecosystem !== "npm") continue;
    records++;
    const name = item.package.name;
    for (const {file, version} of locked.get(name) || []) {
      assert.ok(item.versions?.length || item.ranges?.length, entry.id);
      if (item.versions?.includes(version) || item.ranges?.some(r => affected(version, r)))
        findings.add([file, name, version, entry.id].join(" "));
    }
  }
}
assert.ok(records > 1000, "incomplete advisory checkout");
console.log(records, "reviewed npm package records,", findings.size, "matches");
for (const line of findings) console.log("Match", line);
if (findings.size) process.exitCode = 1;
