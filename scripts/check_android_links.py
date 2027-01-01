#!/usr/bin/env python3
"""Offline ADDA release consistency check. Never fetch a URL or read a signing key."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from xml.etree import ElementTree as ET

A = "{http://schemas.android.com/apk/res/android}"
APP = "dev.orbit.friends.orbit"
ROUTE = "/auth/callback"
RELATION = "delegate_permission/common.handle_all_urls"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    out = {}
    for key, value in pairs:
        require(key not in out, "Duplicate JSON key")
        out[key] = value
    return out


def fingerprint(value):
    require(isinstance(value, str) and re.fullmatch(r"(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}", value),
            "Expected a colon-separated SHA-256 certificate fingerprint")
    return value.replace(":", "").lower()


def verify(root, statements, signer, approved, host, redirect):
    labels = host.split(".")
    require(1 < len(labels) and len(host) <= 253 and
            all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", x) for x in labels)
            and re.fullmatch(r"[a-z][a-z0-9-]*", labels[-1]), "Invalid App Link domain")
    require(redirect == "https://" + host + ROUTE, "Redirect does not exactly match Android callback")
    require(root.get("package") == APP, "Incorrect Android package")
    app = root.find("application")
    require(app is not None and app.get(A+"debuggable", "false") == "false",
            "Debug APK cannot pass release verification")
    require(app.get(A+"allowBackup") == "false", "Backup must be disabled")
    rules = []
    for activity in list(app.findall("activity")) + list(app.findall("activity-alias")):
        for rule in activity.findall("intent-filter"):
            data = rule.findall("data")
            if any(x.get(A+"host") == host or x.get(A+"path") == ROUTE or
                   x.get(A+"pathPrefix") == ROUTE for x in data):
                rules.append((activity, rule, data))
    require(len(rules) == 1, "Expected one unambiguous callback filter")
    activity, rule, data = rules[0]
    require(activity.get(A+"name") in (".MainActivity", APP+".MainActivity")
            and activity.get(A+"exported") == "true", "Invalid callback target")
    require(rule.get(A+"autoVerify") == "true" and
            [x.get(A+"name") for x in rule.findall("action")] == ["android.intent.action.VIEW"] and
            {x.get(A+"name") for x in rule.findall("category")} ==
            {"android.intent.category.DEFAULT", "android.intent.category.BROWSABLE"},
            "Callback must be a verified browsable VIEW link")
    require(len(data) == 1 and data[0].attrib ==
            {A+"host": host, A+"scheme": "https", A+"path": ROUTE},
            "Expected exact HTTPS callback path")
    pins = {fingerprint(x) for x in approved}
    require(signer in pins, "Packaged certificate is not owner-approved")
    require(isinstance(statements, list), "Invalid assetlinks document")
    declared = set()
    for entry in statements:
        require(isinstance(entry, dict) and isinstance(entry.get("relation"), list)
                and isinstance(entry.get("target"), dict), "Expected direct association statements")
        target = entry["target"]
        if RELATION not in entry["relation"] or target.get("namespace") != "android_app":
            continue
        package = target.get("package_name")
        require(package not in (APP+".alpha", APP+".networklab"), "Remove lab app associations")
        if package == APP:
            values = target.get("sha256_cert_fingerprints")
            require(isinstance(values, list) and values, "Missing signing fingerprints")
            declared.update(fingerprint(x) for x in values)
    require(signer in declared and declared <= pins,
            "Missing app association or extra unapproved certificate")


def apk_signer(output):
    # SDK releases label the signer by number or signature scheme.
    # Never treat a public-key digest or source stamp as an app certificate.
    pins = set()
    for line in output.splitlines():
        if "certificate SHA-256 digest:" not in line:
            continue
        match = re.fullmatch(
            r"(?:Signer #\d+|V[1-4](?:\.\d+)? Signer:) certificate SHA-256 digest: ([a-fA-F0-9]{64})",
            line.strip())
        require(match, "Unrecognized signer metadata")
        pins.add(match.group(1).lower())
    require(len(pins) == 1, "Require a single verified APK signer")
    return pins.pop()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("assetlinks", type=Path)
    parser.add_argument("--approved", action="append", required=True)
    args = parser.parse_args()
    sdk = Path(os.environ["ANDROID_HOME"])
    versions = [p for p in (sdk / "build-tools").iterdir()
                if re.fullmatch(r"\d+\.\d+\.\d+", p.name) and (p / "apksigner").is_file()]
    require(versions, "Android SDK build tools missing")
    build = max(versions, key=lambda p: tuple(map(int, p.name.split("."))))
    certs = subprocess.check_output([build / "apksigner", "verify", "--print-certs", args.apk],
                                    text=True, timeout=90)
    signer = apk_signer(certs)
    manifest = subprocess.check_output([sdk / "cmdline-tools/latest/bin/apkanalyzer",
                                        "manifest", "print", args.apk], timeout=90)
    require(args.assetlinks.stat().st_size <= 1024 * 1024, "Association file too large")
    statements = json.loads(args.assetlinks.read_text(encoding="utf-8"), object_pairs_hook=unique)
    verify(ET.fromstring(manifest), statements, signer, args.approved,
           os.environ["ADDA_APP_LINK_HOST"], os.environ["OIDC_REDIRECT_URI"])
    print("PASS offline release consistency only. Verify hosting and Android domain status separately.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, ET.ParseError, subprocess.SubprocessError) as error:
        print("FAIL:", error, file=sys.stderr)
        sys.exit(1)
