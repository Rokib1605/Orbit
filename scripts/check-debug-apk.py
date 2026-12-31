#!/usr/bin/env python3
"""Read back an ADDA debug APK with Android SDK tools. Never install the APK."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

ANDROID = "{http://schemas.android.com/apk/res/android}"
VARIANTS = {
    "ORBIT-Alpha-M03-Preview.apk": ("dev.orbit.friends.orbit", "Adda", None),
    "ORBIT-Alpha-USB.apk": ("dev.orbit.friends.orbit.alpha", "Adda Alpha", "localhost"),
    "ORBIT-Network-Lab.apk": ("dev.orbit.friends.orbit.networklab", "Adda Network Lab", "127.0.0.1"),
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def manifest_checks(root, variant):
    package, label, domain = VARIANTS[variant]
    require(root.get("package") == package, "Unexpected package")
    apps = root.findall("application")
    require(len(apps) == 1, "Expected one application")
    app = apps[0]
    require(app.get(ANDROID + "label") == label, "Unexpected label")
    require(app.get(ANDROID + "debuggable") == "true", "Expected debug build")
    require(app.get(ANDROID + "allowBackup") == "false", "Backup must be disabled")
    require(app.get(ANDROID + "usesCleartextTraffic") in (None, "false"), "Global cleartext opt-in")
    require(int(root.find("uses-sdk").get(ANDROID + "targetSdkVersion")) >= 28, "Check target SDK")
    ref = app.get(ANDROID + "networkSecurityConfig")
    require(bool(ref) == bool(domain), "Unexpected network configuration")
    for node in app.findall("provider"):
        require(node.get(ANDROID + "exported") == "false", "Provider must explicitly disable export")
    return ref


def network_checks(root, domain):
    require(root.tag == "network-security-config", "Wrong network root")
    require(sorted(child.tag for child in root) == ["base-config", "domain-config"], "Unexpected rules")
    base, rule = root.find("base-config"), root.find("domain-config")
    require(base.attrib == {"cleartextTrafficPermitted": "false"} and not len(base), "Unsafe default")
    require(rule.attrib == {"cleartextTrafficPermitted": "true"}, "Incorrect exception")
    require(len(rule) == 1 and rule[0].tag == "domain", "Unexpected domain rule")
    target = rule[0]
    require(target.attrib == {"includeSubdomains": "false"} and not len(target), "Broad exception")
    require((target.text or "").strip() == domain, "Wrong local endpoint")


def compiled_network_checks(root, tree, domain):
    # Some apkanalyzer builds omit text nodes in binary XML. Require aapt
    # to show exactly one literal under domain and compare both when present.
    values = [line.strip() for line in tree.splitlines() if line.strip().startswith("C:")]
    require(values == ['C: "' + domain + '"'], "Wrong compiled endpoint")
    require(re.search(r"(?m)^    E: domain .*?\n(?:      A: [^\n]*\n)*      C: ", tree),
            "Endpoint must belong to the domain element")
    target = root.find("domain-config/domain")
    require(target is not None, "Missing domain")
    if target.text is None:
        target.text = domain
    network_checks(root, domain)


def run(*args):
    return subprocess.check_output(args, text=True, timeout=90)


def audit(apk):
    require(apk.name in VARIANTS and not apk.is_symlink(), "Unrecognized debug artifact")
    digest = hashlib.sha256()
    with apk.open("rb") as data:
        for chunk in iter(lambda: data.read(1024 * 1024), b""):
            digest.update(chunk)
    expected = apk.with_name("SHA256SUMS").read_text().split()
    require(expected == [digest.hexdigest(), apk.name], "Digest or artifact name mismatch")
    sdk = Path(os.environ["ANDROID_HOME"])
    tools = [p for p in (sdk / "build-tools").iterdir()
             if re.fullmatch(r"\d+\.\d+\.\d+", p.name) and (p / "apksigner").exists()]
    build = max(tools, key=lambda p: tuple(map(int, p.name.split("."))))
    analyzer = sdk / "cmdline-tools/latest/bin/apkanalyzer"
    run(build / "apksigner", "verify", apk)
    root = ET.fromstring(run(analyzer, "manifest", "print", apk))
    ref = manifest_checks(root, apk.name)
    package, label, domain = VARIANTS[apk.name]
    with zipfile.ZipFile(apk) as archive:
        configs = [n for n in archive.namelist() if re.fullmatch(r"res/xml[^/]*/alpha_network\.xml", n)]
        require(configs == (["res/xml/alpha_network.xml"] if domain else []), "Unexpected resources")
    if domain:
        if ref != "@xml/alpha_network":
            resources = run(build / "aapt", "dump", "resources", apk)
            match = re.fullmatch(r"@(?:ref/)?(0x[0-9a-fA-F]{8}|[0-9]+)", ref)
            require(match, "Unknown compiled resource reference")
            ident = int(match.group(1), 0)
            require(re.search(r"resource 0x%08x .*:xml/alpha_network\b" % ident, resources),
                    "Manifest points to another resource")
        xml = run(analyzer, "resources", "xml", "--file", configs[0], apk)
        tree = run(build / "aapt", "dump", "xmltree", apk, configs[0])
        compiled_network_checks(ET.fromstring(xml), tree, domain)
    print("PASS", package, label, digest.hexdigest(), "local exception", domain or "none")


if __name__ == "__main__":
    audit(Path(sys.argv[1]))
