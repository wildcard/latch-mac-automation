#!/usr/bin/env python3
"""Read-only macOS permission report for the Latch Mac toolchain.

The report describes which permission names apply and what the local probes
saw. It does not change settings, write a TCC database, or grant access.
"""

import argparse
import json
import os
import pwd
import subprocess
import sys
import tempfile

CHECKS_LEGACY = ("Accessibility", "Screen Recording")
CHECKS_CURRENT = ("Device Control", "Data Access", "Screen & System Audio Recording")
NOTES = (
    "Full Disk Access is NOT required.",
    "Playwright CDP is the browser and DOM path.",
    "System Events drives native dialogs. Direct Chrome AppleEvents may report 0 windows.",
    "The System Events probe can raise a one-time Automation consent prompt.",
    "screencapture -x is for visual inspection, with Playwright CDP screenshots as the fallback.",
)
SCREEN_NOTE = "screencapture failed; use Playwright CDP screenshots for visual inspection"
SCREEN_FAIL = "Screen & System Audio Recording is not granted"
HEADLESS_CONSOLE_OWNERS = frozenset({"", "root", "loginwindow"})
AX_SCRIPT = (
    'ObjC.import("ApplicationServices");\n'
    "function run() {\n"
    '  return $.AXIsProcessTrusted() ? "true" : "false";\n'
    "}\n"
)
SYSTEM_EVENTS_SCRIPT = 'tell application "System Events" to return "reachable"'


class ProbeError(Exception):
    pass


def major_version(text):
    line = str(text).strip().splitlines()
    if not line:
        raise ProbeError("product version unavailable")
    part = line[0].strip().split(".")[0]
    if not part.isdigit():
        raise ProbeError("product version unavailable")
    return int(part)


def checks_for_major(major):
    if major >= 27:
        return CHECKS_CURRENT
    return CHECKS_LEGACY


def default_run(args):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=20, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return subprocess.CompletedProcess(args, 127, "", "")


def probe_ax(run):
    completed = run(["osascript", "-l", "JavaScript", "-e", AX_SCRIPT])
    trusted = completed.returncode == 0 and completed.stdout.strip() == "true"
    return {
        "name": "AXIsProcessTrusted",
        "ok": trusted,
        "trusted": trusted,
        "hardFail": False,
        "note": "" if trusted else "AXIsProcessTrusted is false for this process",
    }


def probe_system_events(run):
    completed = run(["osascript", "-e", SYSTEM_EVENTS_SCRIPT])
    ok = completed.returncode == 0 and "reachable" in completed.stdout
    note = "" if ok else "System Events is not reachable. Direct Chrome AppleEvents may report 0 windows."
    return {"name": "system_events", "ok": ok, "hardFail": False, "note": note}


def console_owner():
    try:
        uid = os.stat("/dev/console").st_uid
    except OSError:
        return ""
    try:
        return pwd.getpwuid(uid).pw_name
    except KeyError:
        return ""


def is_headed(owner):
    return owner not in HEADLESS_CONSOLE_OWNERS


def probe_screencapture(run, headed=False, major=0):
    fd, path = tempfile.mkstemp(prefix="toolchain-screen-", suffix=".png")
    os.close(fd)
    ok = False
    try:
        completed = run(["screencapture", "-x", path])
        ok = completed.returncode == 0 and os.path.isfile(path) and os.path.getsize(path) > 0
    except OSError:
        ok = False
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
    if ok:
        return {"name": "screencapture", "ok": True, "hardFail": False, "note": ""}
    if headed and major >= 27:
        return {"name": "screencapture", "ok": False, "hardFail": True, "note": SCREEN_FAIL}
    return {"name": "screencapture", "ok": False, "hardFail": False, "note": SCREEN_NOTE}


def collect_report(run=default_run, console_owner_fn=None):
    completed = run(["sw_vers", "-productVersion"])
    if completed.returncode != 0 or not completed.stdout.strip():
        raise ProbeError("product version unavailable")
    product_version = completed.stdout.strip().splitlines()[0].strip()
    major = major_version(product_version)
    owner_fn = console_owner_fn or console_owner
    headed = is_headed(owner_fn())
    probes = [probe_ax(run), probe_system_events(run), probe_screencapture(run, headed, major)]
    return {
        "productVersion": product_version,
        "major": major,
        "fullDiskAccessRequired": False,
        "checks": list(checks_for_major(major)),
        "probes": probes,
        "notes": list(NOTES),
    }


def render_text(report):
    lines = [
        "Latch permissions doctor (read-only)",
        "Product version: {0} (major {1})".format(report["productVersion"], report["major"]),
        "Permission set: " + "; ".join(report["checks"]),
    ]
    for probe in report["probes"]:
        if probe["name"] == "AXIsProcessTrusted":
            lines.append("AXIsProcessTrusted: {0}".format("true" if probe["trusted"] else "false"))
        elif probe["name"] == "system_events":
            lines.append("System Events: {0}".format("reachable" if probe["ok"] else "unreachable"))
        elif probe["ok"]:
            lines.append("screencapture: ok")
        elif probe["hardFail"]:
            lines.append("screencapture: FAIL: {0}".format(probe["note"]))
        else:
            lines.append("screencapture: note: {0}".format(probe["note"]))
        if probe["note"] and probe["name"] != "screencapture":
            lines.append(probe["note"])
    lines.extend(report["notes"])
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description="Read-only macOS permission report.")
    parser.add_argument("--json", action="store_true", help="print the report as JSON")
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return int(exc.code) if exc.code is not None else 2
    try:
        report = collect_report()
    except ProbeError as err:
        sys.stderr.write(str(err) + "\n")
        return 1
    if args.json:
        sys.stdout.write(json.dumps(report, indent=2, sort_keys=True) + "\n")
    else:
        sys.stdout.write(render_text(report))
    if any(probe.get("hardFail") for probe in report["probes"]):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
