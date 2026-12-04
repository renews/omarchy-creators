"""Exercise the real catalog entrypoints after their QML timeout process dies."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
WORKER = """
from importlib.machinery import SourceFileLoader
import os
from pathlib import Path
import sys
import time

helper = SourceFileLoader("creators", sys.argv.pop(1)).load_module()
helper.CATALOG_DEADLINE_SECONDS = float(os.environ.get("WORKER_DEADLINE", "1.5"))
ready = Path(os.environ["CATALOG_READY"])
helper.resolve_browser = lambda _: ("firefox:test", None)
helper.twitch_headers = lambda _: ({}, helper.twitch_epoch(), None)

def helix(*args):
    if os.environ.get("SLOW_CATALOG"):
        ready.write_text(str(os.getpid()))
        time.sleep(30)
    return {"data": [{"id": "test"}]} if args[1] == "users" else {"data": []}, None

helper.helix = helix
helper.main()
"""


def wait_for(predicate, message):
    for _ in range(120):
        if predicate():
            return
        time.sleep(0.025)
    raise AssertionError(message)


def running(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except FileNotFoundError:
        return False


with tempfile.TemporaryDirectory() as temp:
    scratch = Path(temp)
    ready = scratch / "ready"
    stub = scratch / "yt-dlp"
    stub.write_text("""#!/usr/bin/env python3
import json, os, subprocess, sys
from pathlib import Path
if os.environ.get("SLOW_CATALOG"):
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    Path(os.environ["CATALOG_READY"]).write_text(f"{os.getppid()} {os.getpid()} {child.pid}")
else:
    print(json.dumps({"channel_id": "UCfixture", "title": "Test channel"}))
""")
    stub.chmod(0o755)
    env = dict(os.environ, PATH=f"{scratch}:{os.environ['PATH']}",
               XDG_STATE_HOME=str(scratch / "state"), XDG_CACHE_HOME=str(scratch / "cache"),
               CATALOG_READY=str(ready), PYTHONDONTWRITEBYTECODE="1")

    for provider in ("youtube", "twitch"):
        command = ["timeout", "--kill-after=2s", "120s", sys.executable, "-c", WORKER,
                   str(ROOT / "creators"), provider, "catalog"]
        # Quickshell kills the wrapper on removal and terminates it on toggle-off.
        for stop, deadline in ((signal.SIGKILL, "1.5"), (signal.SIGTERM, "30")):
            pids = []
            with subprocess.Popen(command, env=dict(env, SLOW_CATALOG="1", WORKER_DEADLINE=deadline),
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as monitor:
                try:
                    wait_for(lambda: ready.exists() and ready.stat().st_size, f"{provider}: no slow fetch")
                    pids = list(map(int, ready.read_text().split()))
                    monitor.send_signal(stop)
                    monitor.wait(timeout=1)
                    wait_for(lambda: not any(map(running, pids)), f"{provider}: catalog outlived deadline")
                finally:
                    for pid in pids:
                        if running(pid):
                            os.kill(pid, signal.SIGKILL)
            ready.unlink()

        # The next opening can immediately fetch again and return usable JSON.
        result = subprocess.run(command, env=env, capture_output=True, check=True, timeout=3)
        data = json.loads(result.stdout)
        assert data["state"] == "ready" and isinstance(data["channels"], list), data
        if provider == "youtube":
            assert data["channels"][0]["id"] == "UCfixture", data

print("youtube and twitch catalog workers expired after forced monitor removal; both reopened")
