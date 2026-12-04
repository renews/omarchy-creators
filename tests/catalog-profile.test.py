"""Use fake cookie sources; never touch a real browser or YouTube."""
from importlib.machinery import SourceFileLoader
import contextlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

helper = SourceFileLoader("creators", str(Path(__file__).resolve().parents[1] / "creators")).load_module()


with TemporaryDirectory() as directory:
    cache = Path(directory) / "youtube-catalog.json"
    legacy = json.dumps({"fetchedAt": 9999999999, "channels": [{"id": "UClegacy"}]})
    cache.write_text(legacy)

    def catalog(browser, source, result):
        output = io.StringIO()
        with patch.multiple(helper, CACHE_DIR=directory, resolve_browser=lambda _: source,
                            run_capped=result, network_up=lambda: True), \
                patch.object(helper.shutil, "which", return_value="/fixture/yt-dlp"), \
                contextlib.redirect_stdout(output), contextlib.suppress(SystemExit):
            helper.youtube_catalog(SimpleNamespace(browser=browser, timeout=1))
        return json.loads(output.getvalue())

    def success(command, *_):
        actual = command[command.index("--cookies-from-browser") + 1]
        return json.dumps({"id": "UC" + actual.rsplit(":", 1)[1]}), "", False

    for profile in ("first", "second"):
        data = catalog("auto", ("firefox:" + profile, None), success)
        assert data["state"] == "ready" and [x["id"] for x in data["channels"]] == ["UC" + profile], data

    data = catalog("firefox:second", ("firefox:second", None), lambda *_: ("", "Please sign in", False))
    assert data["state"] == "signed-out" and data["channels"] == [], data
    data = catalog("auto", (None, "No browser profile"), lambda *_: None)
    assert data["channels"] == [], data
    assert cache.read_text() == legacy, "legacy catalog was replaced instead of ignored"

print("catalog-profile.test.py: profile changes and sign-in failures never reuse old subscriptions")
