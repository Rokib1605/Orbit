"""Regression tests for the debug APK checks. Use Python's standard library."""
import importlib.util
from pathlib import Path
import unittest
import xml.etree.ElementTree as ET

path = Path(__file__).with_name("check-debug-apk.py")
spec = importlib.util.spec_from_file_location("debug_apk", path)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


def manifest():
    return ET.fromstring("""
      <manifest xmlns:android="http://schemas.android.com/apk/res/android"
          package="dev.orbit.friends.orbit.networklab">
        <uses-sdk android:targetSdkVersion="35"/>
        <application android:label="Adda Network Lab" android:allowBackup="false"
             android:debuggable="true" android:networkSecurityConfig="@xml/alpha_network">
          <provider android:exported="false"/>
        </application>
      </manifest>""")


def network():
    return ET.fromstring("""
      <network-security-config>
        <base-config cleartextTrafficPermitted="false"/>
        <domain-config cleartextTrafficPermitted="true">
          <domain includeSubdomains="false">127.0.0.1</domain>
        </domain-config>
      </network-security-config>""")


class DebugArtifactTests(unittest.TestCase):
    def validate(self, root):
        return check.manifest_checks(root, "ORBIT-Network-Lab.apk")

    def test_valid_debug_manifest(self):
        self.assertEqual(self.validate(manifest()), "@xml/alpha_network")

    def test_separate_installs(self):
        root = manifest()
        root.set("package", "dev.orbit.friends.orbit")
        self.assertRaises(ValueError, self.validate, root)

    def test_rejects_application_drift(self):
        for key, value in (("debuggable", "false"), ("allowBackup", "true"),
                           ("label", "Adda"), ("usesCleartextTraffic", "true"),
                           ("networkSecurityConfig", "")):
            with self.subTest(key=key):
                root = manifest()
                root.find("application").set(check.ANDROID + key, value)
                self.assertRaises(ValueError, self.validate, root)

    def test_explicit_backup_required(self):
        root = manifest()
        del root.find("application").attrib[check.ANDROID + "allowBackup"]
        self.assertRaises(ValueError, self.validate, root)

    def test_exported_provider(self):
        root = manifest()
        root.find("application/provider").set(check.ANDROID + "exported", "true")
        self.assertRaises(ValueError, self.validate, root)

    def test_only_expected_loopback(self):
        check.network_checks(network(), "127.0.0.1")
        self.assertRaises(ValueError, check.network_checks, network(), "localhost")

    def test_broadened_network_rules(self):
        for key, value in (("base-config", "true"), ("domain-config/domain", "true")):
            with self.subTest(key=key):
                root = network()
                attr = "includeSubdomains" if "/" in key else "cleartextTrafficPermitted"
                root.find(key).set(attr, value)
                self.assertRaises(ValueError, check.network_checks, root, "127.0.0.1")

    def test_missing_sdk_text_requires_exact_literal_in_tree(self):
        root = network()
        root.find("domain-config/domain").text = None
        tree = '    E: domain (line=4)\n      A: includeSubdomains=false\n      C: "127.0.0.1"\n'
        check.compiled_network_checks(root, tree, "127.0.0.1")
        for bad in ["", tree * 2, tree.replace("127.0.0.1", "example.invalid"),
                    tree.replace("E: domain", "E: base-config")]:
            self.assertRaises(ValueError, check.compiled_network_checks, network(), bad, "127.0.0.1")

    def test_extra_exception(self):
        root = network()
        ET.SubElement(root.find("domain-config"), "domain").text = "example.invalid"
        self.assertRaises(ValueError, check.network_checks, root, "127.0.0.1")


if __name__ == "__main__":
    unittest.main()
