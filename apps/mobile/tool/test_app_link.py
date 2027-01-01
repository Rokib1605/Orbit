import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

from configure_app_link import configure

A = "{http://schemas.android.com/apk/res/android}"
BASE = """<manifest xmlns:android="http://schemas.android.com/apk/res/android">
<application android:label="Adda"><activity android:name=".Other"/>
<activity android:name=".MainActivity">
<intent-filter><action android:name="android.intent.action.MAIN"/></intent-filter>
%s</activity></application></manifest>"""
OLD = """<!-- adda-app-link -->
<intent-filter android:autoVerify="true">
<data android:scheme="https" android:host="old.example.org" android:pathPrefix="/auth/callback"/>
</intent-filter>"""


class AppLinks(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "AndroidManifest.xml"
        self.path.write_text(BASE % "")

    def verify(self, host):
        root = ET.parse(self.path)
        self.assertEqual(len(root.findall(".//activity")[0]), 0)
        actions = [a.get(A + "name") for a in root.findall(".//action")]
        self.assertEqual(actions.count("android.intent.action.MAIN"), 1)
        data = root.findall(".//data")
        if not host:
            self.assertEqual(data, [])
            return
        self.assertEqual(len(data), 1)
        self.assertEqual(data[0].attrib, {A+"host": host, A+"scheme": "https",
                                           A+"path": "/auth/callback"})
        self.assertEqual(actions.count("android.intent.action.VIEW"), 1)

    def test_change_repeat_and_unset(self):
        for host in ("auth.example.org", "next.example.org", ""):
            configure(self.path, host)
            self.verify(host)
            once = self.path.read_bytes()
            configure(self.path, host)
            self.assertEqual(self.path.read_bytes(), once)

    def test_migrate_and_clear_old_filter(self):
        for host in ("new.example.org", ""):
            self.path.write_text(BASE % OLD)
            configure(self.path, host)
            self.verify(host)
            self.assertNotIn("old.example.org", self.path.read_text())

    def test_reject_invalid_hosts_without_writing(self):
        for bad in ("user@auth.example.org", "x/y.net", "127.0.0.1", "a..b",
                    "x.test:1234", "a.0x7f", "a.test\n", "a"*64+".test"):
            before = self.path.read_bytes()
            self.assertRaises(ValueError, configure, self.path, bad)
            self.assertEqual(before, self.path.read_bytes())

    def test_preserve_unknown_blocks(self):
        for block in (OLD + OLD, OLD.replace("/auth/callback", "/another"),
                      "<!-- adda-app-link -->"):
            self.path.write_text(BASE % block)
            before = self.path.read_bytes()
            self.assertRaises(ValueError, configure, self.path, "")
            self.assertEqual(before, self.path.read_bytes())


if __name__ == "__main__":
    unittest.main()
