# -*- coding: utf-8 -*-
"""Generate golden byte streams from the OLD driveboardapp code (Python 2.7 only).

    C:\\Python27\\python.exe -B agent\\tests\\golden\\make_golden.py [--old PATH] [--out DIR]

For every greenhill-job in cases/*.json this builds the equivalent .dba job dict,
runs the unmodified old `driveboard.job_laser()` on it with SerialLoop replaced by
a capture stub (nothing touches a serial port), and writes the bytes it queued to
expected/<case>.bin.

The old code optimised path order at import time (jobimport/pathoptimizer.py),
not in job_laser, so this script runs the old `sort_by_seektime` on each pass's
polylines first, starting where the previous pass ended - which is what the new
compiler does. `-B` keeps Python 2 from writing .pyc files into the old repo, and
os.makedirs is disabled while importing the old config.py so importing it has no
side effects on this machine.
"""

import copy
import glob
import json
import os
import sys

DEFAULT_OLD = os.path.join(
    os.path.expanduser("~"), "OneDrive - Greenhill School", "Documents", "Python Projects",
    "Lasersaur", "driveboardapp-master")
HERE = os.path.dirname(os.path.abspath(__file__))


def import_old(old_root):
    backend = os.path.join(old_root, "backend")
    sys.path.insert(0, os.path.join(backend, "jobimport"))  # for pathoptimizer + kdtree only
    sys.path.insert(0, backend)
    real_makedirs = os.makedirs
    os.makedirs = lambda *a, **k: None  # config.py creates %APPDATA% dirs on import
    try:
        import config  # noqa: F401
        import driveboard
        import pathoptimizer
    finally:
        os.makedirs = real_makedirs
    return driveboard, pathoptimizer


def make_capture_loop(driveboard):
    class CaptureLoop(driveboard.SerialLoopClass):
        """Real send_command/send_param/send_data, but the thread is never started."""
        pass
    return CaptureLoop()


def to_dba(job, pathoptimizer):
    """greenhill-job v1 -> equivalent old .dba job dict."""
    air = job.get("airAssist", True)
    dba = {"head": {}, "passes": [], "items": [], "defs": []}
    pos = [0.0, 0.0]
    for ps in job["passes"]:
        t = ps["type"]
        dpass = {"items": [], "feedrate": ps["speed"], "intensity": ps["power"],
                 "air_assist": "pass" if air else "off"}
        if "pxsize" in ps:
            dpass["pxsize"] = ps["pxsize"]
        if t in ("cut", "score"):
            path = copy.deepcopy(ps["polylines"])
            pathoptimizer.sort_by_seektime(path, start=list(pos))
            dba["defs"].append({"kind": "path", "data": path})
            if path:
                pos = list(path[-1][-1])
        elif t == "engrave-image":
            for img in ps["images"]:
                dba["defs"].append({"kind": "image", "data": img["data"],
                                    "pos": [img["x"], img["y"]],
                                    "size": [img["width"], img["height"]]})
        else:
            raise SystemExit("golden cases cannot contain %s passes" % t)
        first = len(dba["items"])
        for d in range(first, len(dba["defs"])):
            dba["items"].append({"def": d})
        idxs = list(range(first, len(dba["items"])))
        dpass["items"] = idxs * ps.get("repeat", 1)
        dba["passes"].append(dpass)
    return dba


def main():
    old = DEFAULT_OLD
    out = os.path.join(HERE, "expected")
    args = sys.argv[1:]
    while args:
        a = args.pop(0)
        if a == "--old":
            old = args.pop(0)
        elif a == "--out":
            out = args.pop(0)
        else:
            raise SystemExit("unknown argument %s" % a)
    if sys.version_info[0] != 2:
        raise SystemExit("run this with Python 2.7 (it imports the old code)")
    driveboard, pathoptimizer = import_old(old)
    if not os.path.isdir(out):
        os.mkdir(out)
    for path in sorted(glob.glob(os.path.join(HERE, "cases", "*.json"))):
        name = os.path.splitext(os.path.basename(path))[0]
        with open(path) as f:
            job = json.load(f)
        dba = to_dba(job, pathoptimizer)
        driveboard.SerialLoop = make_capture_loop(driveboard)
        driveboard.job_laser(dba)
        data = "".join(driveboard.SerialLoop.tx_buffer)
        with open(os.path.join(out, name + ".bin"), "wb") as f:
            f.write(data)
        print("%s: %d bytes" % (name, len(data)))


if __name__ == "__main__":
    main()
