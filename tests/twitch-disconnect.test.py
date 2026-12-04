#!/usr/bin/env python3
"""A helper started before logout cannot revive authorization."""

import importlib.machinery
import importlib.util
import os
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


class Result(Exception):
    def __init__(self, state="ready", message="", **fields):
        self.state, self.fields = state, fields


root = Path(__file__).resolve().parents[1]
requested = os.environ.get("CREATORS_HELPER_FIXTURE", str(root / "creators"))
with tempfile.TemporaryDirectory() as workspace:
    os.environ["XDG_STATE_HOME"] = os.path.join(workspace, "state")
    os.environ["XDG_CACHE_HOME"] = os.path.join(workspace, "cache")
    loader = importlib.machinery.SourceFileLoader("creators_helper", requested)
    spec = importlib.util.spec_from_loader(loader.name, loader)
    helper = importlib.util.module_from_spec(spec)
    loader.exec_module(helper)
    args = SimpleNamespace(client_id="fixture", login=["fixture"], commit=True)
    token = Path(helper.TOKEN_PATH)
    pending = token.with_name("twitch-device.json")
    epoch = token.with_name("twitch-logout.json")

    def run(fn):
        try:
            fn(args)
        except Result as result:
            return result
        raise AssertionError("helper did not emit")

    def fake_token(_url, **_kwargs):
        return {"access_token": "fixture-new-access", "refresh_token": "fixture-new-refresh"}, None

    def logout_mid_request(url, **kwargs):
        assert run(helper.twitch_logout).state == "ready"
        return fake_token(url, **kwargs)

    def capture_result(*args, **fields):
        raise Result(*args, **fields)

    with patch.object(helper, "emit", side_effect=capture_result):
        for helper_path in (helper.twitch_check, helper.twitch_catalog):
            helper.write_json(str(token), {
                "accessToken": "fixture-old-access", "refreshToken": "fixture-old-refresh",
                "expiresAt": time.time() - 1, "epoch": helper.read_json(str(epoch), None),
            })
            with patch.object(helper, "fetch_json", side_effect=logout_mid_request) as fetch, \
                    patch.object(helper, "helix", return_value=({"data": []}, None)) as helix, \
                    patch.object(helper, "network_up", return_value=True):
                result = run(helper_path)
                assert fetch.call_count == 1
                assert not token.exists(), "an in-flight refresh recreated the token after logout"
                assert result.state == "signed-out"
                helix.assert_not_called()

        helper.write_json(str(pending), {
            "deviceCode": "fixture-old-device", "expiresAt": time.time() + 300,
            "epoch": helper.read_json(str(epoch), None),
        })
        with patch.object(helper, "fetch_json", side_effect=logout_mid_request):
            assert run(helper.twitch_login_poll).state == "signed-out"
            assert not token.exists()

        device_response = {
            "device_code": "fixture-new-device", "user_code": "FIXTURE", "expires_in": 300,
        }

        def logout_during_login(_url, **_kwargs):
            assert run(helper.twitch_logout).state == "ready"
            return device_response, None

        with patch.object(helper, "fetch_json", side_effect=logout_during_login):
            assert run(helper.twitch_login).state == "signed-out"
            assert not pending.exists()

        with patch.object(helper, "fetch_json", return_value=(device_response, None)):
            assert run(helper.twitch_login).state == "ready"
        with patch.object(helper, "fetch_json", side_effect=fake_token):
            assert run(helper.twitch_login_poll).fields["authorized"]
            assert helper.load_token()["accessToken"] == "fixture-new-access"

print("Twitch disconnect blocks stale check, catalog and device login writes; fresh sign-in works")
