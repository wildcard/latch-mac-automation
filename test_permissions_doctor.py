import importlib.util
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(ROOT, "modules", "permissions-doctor", "permissions-doctor.py")
NEEDLE = "tccutil" + " reset"
EXECUTABLE_EXT = {".py", ".sh", ".js", ".mjs"}
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".latch-local"}


def load_doctor():
    spec = importlib.util.spec_from_file_location("permissions_doctor", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


DOCTOR = load_doctor()


def write_exe(path, text):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.chmod(path, stat.S_IRWXU)


def stub_bin(directory):
    write_exe(os.path.join(directory, "sw_vers"), """#!/usr/bin/env python3
import os
print(os.environ.get("SW_VERS_STUB", "27.0"))
""")
    write_exe(os.path.join(directory, "osascript"), """#!/usr/bin/env python3
import os, sys
blob = "\\n".join(sys.argv)
if "ApplicationServices" in blob:
    print("true" if os.environ.get("AX_STUB", "true") == "true" else "false")
    raise SystemExit(0)
if "System Events" in blob:
    if os.environ.get("SE_STUB", "ok") == "ok":
        print("reachable")
        raise SystemExit(0)
    raise SystemExit(1)
raise SystemExit(1)
""")
    write_exe(os.path.join(directory, "screencapture"), """#!/usr/bin/env python3
import os, sys
path = sys.argv[-1]
with open(os.environ["CAPTURE_LOG"], "a", encoding="utf-8") as handle:
    handle.write(path + "\\n")
if os.environ.get("CAPTURE_MODE", "fail") == "ok":
    with open(path, "wb") as handle:
        handle.write(b"png")
    raise SystemExit(0)
raise SystemExit(1)
""")


class PermissionsDoctorTest(unittest.TestCase):
    def test_version_sets(self):
        self.assertEqual(DOCTOR.major_version("27.1.1"), 27)
        self.assertEqual(DOCTOR.major_version("26.6.2"), 26)
        self.assertEqual(DOCTOR.checks_for_major(27), DOCTOR.CHECKS_CURRENT)
        self.assertEqual(DOCTOR.checks_for_major(26), DOCTOR.CHECKS_LEGACY)
        report = DOCTOR.collect_report(self._fake_run(27))
        self.assertFalse(report["fullDiskAccessRequired"])
        screen = [probe for probe in report["probes"] if probe["name"] == "screencapture"][0]
        self.assertFalse(screen["hardFail"])

    def _fake_run(self, major):
        def run(args):
            if args[0] == "sw_vers":
                return subprocess.CompletedProcess(args, 0, "{0}.0\n".format(major), "")
            if args[0] == "osascript" and "ApplicationServices" in " ".join(args):
                return subprocess.CompletedProcess(args, 0, "true\n", "")
            if args[0] == "osascript":
                return subprocess.CompletedProcess(args, 0, "reachable\n", "")
            if args[0] == "screencapture":
                with open(args[-1], "wb") as handle:
                    handle.write(b"")
                return subprocess.CompletedProcess(args, 1, "", "")
            return subprocess.CompletedProcess(args, 127, "", "")
        return run

    def test_cli_macos_27_headless_capture(self):
        report, paths = self._cli(sw="27.1", capture="fail")
        self.assertEqual(report["major"], 27)
        self.assertEqual(report["checks"], list(DOCTOR.CHECKS_CURRENT))
        self.assertNotIn("Accessibility", report["checks"])
        self.assertFalse(report["fullDiskAccessRequired"])
        self.assertIn("Full Disk Access is NOT required.", report["notes"])
        screen = [probe for probe in report["probes"] if probe["name"] == "screencapture"][0]
        self.assertFalse(screen["ok"])
        self.assertFalse(screen["hardFail"])
        self.assertEqual(screen["note"], DOCTOR.SCREEN_NOTE)
        self.assertTrue(paths)
        for path in paths:
            self.assertFalse(os.path.exists(path))

    def test_cli_macos_26_capture_removed(self):
        report, paths = self._cli(sw="26.6.2", capture="ok")
        self.assertEqual(report["checks"], ["Accessibility", "Screen Recording"])
        self.assertNotIn("Device Control", report["checks"])
        screen = [probe for probe in report["probes"] if probe["name"] == "screencapture"][0]
        self.assertTrue(screen["ok"])
        self.assertFalse(screen["hardFail"])
        for path in paths:
            self.assertFalse(os.path.exists(path))

    def test_human_output_states_disk_access_and_legacy_names(self):
        text, _paths = self._cli(sw="14.6.1", capture="fail", json_mode=False)
        self.assertEqual(text.count("Full Disk Access is NOT required."), 1)
        self.assertIn("Accessibility", text)
        self.assertIn("Screen Recording", text)
        self.assertIn(DOCTOR.SCREEN_NOTE, text)
        self.assertIn("Automation consent", text)
        self.assertNotIn("Device Control", text)

    def test_headed_macos_27_capture_is_a_failure(self):
        report = DOCTOR.collect_report(self._fake_run(27), console_owner_fn=lambda: "exampleuser")
        screen = [probe for probe in report["probes"] if probe["name"] == "screencapture"][0]
        self.assertTrue(screen["hardFail"])
        self.assertFalse(screen["ok"])
        self.assertEqual(screen["note"], DOCTOR.SCREEN_FAIL)
        text = DOCTOR.render_text(report)
        self.assertIn("screencapture: FAIL:", text)
        self.assertEqual(text.count("Full Disk Access is NOT required."), 1)

    def test_headless_capture_stays_a_note(self):
        for owner in ("", "root", "loginwindow"):
            report = DOCTOR.collect_report(self._fake_run(27), console_owner_fn=lambda owner=owner: owner)
            screen = [probe for probe in report["probes"] if probe["name"] == "screencapture"][0]
            self.assertFalse(screen["hardFail"])
            self.assertEqual(screen["note"], DOCTOR.SCREEN_NOTE)

    def test_executable_code_has_no_reset_command(self):
        hits = []
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [name for name in dirnames if name not in SKIP_DIRS]
            for name in filenames:
                if os.path.splitext(name)[1] not in EXECUTABLE_EXT:
                    continue
                path = os.path.join(dirpath, name)
                with open(path, "r", encoding="utf-8", errors="replace") as handle:
                    if NEEDLE in handle.read():
                        hits.append(os.path.relpath(path, ROOT))
        self.assertEqual(hits, [])

    def _cli(self, sw, capture, json_mode=True):
        extra = ["--json"] if json_mode else []
        with tempfile.TemporaryDirectory() as tmp:
            bindir = os.path.join(tmp, "bin")
            os.makedirs(bindir)
            stub_bin(bindir)
            log = os.path.join(tmp, "captures")
            env = os.environ.copy()
            env["PATH"] = bindir + os.pathsep + env.get("PATH", "")
            env["SW_VERS_STUB"] = sw
            env["CAPTURE_MODE"] = capture
            env["CAPTURE_LOG"] = log
            proc = subprocess.run(
                [sys.executable, SCRIPT] + extra,
                cwd=tmp,
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            paths = []
            if os.path.exists(log):
                with open(log, "r", encoding="utf-8") as handle:
                    paths = [line.strip() for line in handle if line.strip()]
            if json_mode:
                return json.loads(proc.stdout), paths
            return proc.stdout, paths


if __name__ == "__main__":
    unittest.main()
