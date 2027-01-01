import json
import unittest
from xml.etree import ElementTree as ET
from check_android_links import A, APP, RELATION, unique, verify, apk_signer

CERT = ":".join(["A1"] * 32)
OTHER = ":".join(["B2"] * 32)
HOST = "signin.example.org"


class ReleaseCheck(unittest.TestCase):
    def setUp(self):
        self.root = ET.fromstring("""<manifest package="dev.orbit.friends.orbit"
            xmlns:android="http://schemas.android.com/apk/res/android">
          <application android:allowBackup="false">
            <activity android:exported="true" android:name=".MainActivity">
              <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW"/>
                <category android:name="android.intent.category.DEFAULT"/>
                <category android:name="android.intent.category.BROWSABLE"/>
                <data android:scheme="https" android:host="signin.example.org" android:path="/auth/callback"/>
              </intent-filter>
            </activity>
          </application>
        </manifest>""")
        self.target = {"namespace":"android_app", "package_name":APP, "sha256_cert_fingerprints":[CERT]}
        self.entries = [{"relation":[RELATION], "target":self.target}]
        self.redirect = "https://signin.example.org/auth/callback"

    def check(self, approved=(CERT,)):
        verify(self.root, self.entries, "a1"*32, approved, HOST, self.redirect)

    def test_sdk_signer_formats(self):
        pin = "a1"*32
        legacy = "Signer #1 certificate SHA-256 digest: " + pin.upper()
        recent = "V2 Signer: certificate SHA-256 digest: " + pin
        for output in (legacy, recent, recent + "\n" + recent.replace("V2", "V3")):
            self.assertEqual(apk_signer(output), pin)
        for bad in ("", recent.replace("certificate", "public key"),
                    recent + "\n" + legacy.replace("A1", "B2"),
                    recent.replace("V2 Signer", "Source Stamp")):
            self.assertRaises(ValueError, apk_signer, bad)

    def test_matching(self):
        self.check()

    def test_explicit_rotation(self):
        self.target["sha256_cert_fingerprints"].append(OTHER)
        self.assertRaises(ValueError, self.check)
        self.check((CERT, OTHER))

    def test_unapproved_apk(self):
        self.assertRaises(ValueError, self.check, [OTHER])

    def test_wrong_association(self):
        self.target["package_name"] = "other.app"
        self.assertRaises(ValueError, self.check)

    def test_lab_association(self):
        self.entries.append({"relation":[RELATION], "target":dict(self.target, package_name=APP+".alpha")})
        self.assertRaises(ValueError, self.check)

    def test_debug(self):
        self.root.find("application").set(A+"debuggable", "true")
        self.assertRaises(ValueError, self.check)

    def test_callback(self):
        for value in ("https://signin.example.org/callback", self.redirect+"?code=x",
                      self.redirect+"/subpath", "https://other.example.org/auth/callback"):
            self.redirect = value
            self.assertRaises(ValueError, self.check)

    def test_broad_path(self):
        data = self.root.find(".//data")
        data.set(A+"pathPrefix", data.attrib.pop(A+"path"))
        self.assertRaises(ValueError, self.check)

    def test_duplicate_json(self):
        self.assertRaises(ValueError, json.loads, '{"a":1,"a":2}', object_pairs_hook=unique)

    def test_no_autoverify(self):
        self.root.find(".//intent-filter").set(A+"autoVerify", "false")
        self.assertRaises(ValueError, self.check)


if __name__ == "__main__":
    unittest.main()
