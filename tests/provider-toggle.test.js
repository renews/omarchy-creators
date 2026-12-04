import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

const source = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const service = source("Service.qml");
const panel = source("Panel.qml");
const Model = runInNewContext(source("CreatorsModel.js").replace(/^\.pragma library\s*$/m, "") +
  "; ({ normalizeIds, sameArray, clampInterval, normalizePosition, normalizeSize, catalogResult })");
const handlers = ["configure", "refreshYoutubeCatalog", "refreshTwitchCatalog",
  "connectTwitch", "pollTwitchLogin", "disconnectTwitch"].map(name => {
  const match = service.match(new RegExp(`^  function ${name}\\([^]*?^  }`, "m"));
  assert.ok(match, name);
  return match[0];
}).join("\n");
const logout = service.split("id: twitchLogoutProcess")[1];
const logoutExit = logout.match(/onExited: (function[^]*?^    })/m)[1];
const logoutRunning = logout.match(/onRunningChanged: ({[^]*?^    })/m)[1];
const twitchPanel = panel.split("// -------------------------------------------------------------- twitch")[1];
const twitchStatus = twitchPanel.match(/text: ({[^]*?^              })/m)[1];
const open = panel.match(/^  onOpenedChanged: ([^]*?^  })/m)[1];

function fixture() {
  const launches = [];
  const stops = [];
  const c = {
    Model, Qt: { callLater() {} },
    cookieBrowser: "auto", configured: false, youtubeEnabled: true, twitchEnabled: true,
    youtubeChannels: [], twitchChannels: [], youtubeCatalogState: "idle",
    twitchCatalogState: "idle", twitchAuthState: "idle", twitchDisconnected: false,
    get twitchDisconnecting() { return this.twitchAuthState === "disconnecting" },
    get twitchDisconnectFailed() { return this.twitchAuthState === "disconnect-error" },
    helperPath: "/fixture/no-real-credentials", catalogDeadline: ["timeout", "120s"],
    bundledYoutubeSound: "", bundledTwitchSound: "",
    setSoundVolume() {}, soundPath(value) { return value },
    checkNow() {}, clearUnseen() {}, opened: true, keyCatcher: {},
    get twitchReady() { return this.twitchClientId !== "" },
  };
  c.monitor = c;
  c.configureService = () => c.configure(c.settings);
  for (const name of ["youtubeCatalogProcess", "twitchCatalogProcess",
    "youtubeProcess", "twitchProcess", "twitchLoginProcess", "twitchPollProcess", "twitchLogoutProcess"]) {
    c[name] = {
      active: false,
      get running() { return this.active },
      set running(value) {
        if (value) launches.push([name, this.command.at(-1)]);
        else if (this.active) stops.push(name);
        this.active = value;
      }
    };
  }
  runInNewContext(handlers, c);
  return {
    c, launches, stops,
    configure(youtubeEnabled, twitchEnabled, cookieBrowser = "auto") {
      c.settings = { youtubeEnabled, twitchEnabled, cookieBrowser, twitchClientId: "fake-public-id" };
      c.configureService();
    },
    open() { runInNewContext(open, c) },
  };
}

const off = fixture();
off.configure(false, false);
off.open();
off.c.refreshYoutubeCatalog(true);
off.c.refreshTwitchCatalog();
off.c.connectTwitch();
off.c.pollTwitchLogin();
assert.deepEqual(off.launches, [], "off means no provider helpers on open or explicit reload");

const on = fixture();
on.configure(true, true);
assert.deepEqual(on.launches, [], "no private catalog read during startup settings hydration");
on.open();
assert.deepEqual(on.launches, [["youtubeCatalogProcess", "auto"], ["twitchCatalogProcess", "catalog"]]);
on.c.connectTwitch();
on.c.twitchAuthState = "pending";
on.c.pollTwitchLogin();
on.configure(false, false);
assert.deepEqual(on.stops, [
  "youtubeCatalogProcess", "twitchCatalogProcess", "twitchLoginProcess", "twitchPollProcess",
]);
const count = on.launches.length;
on.open();
assert.equal(on.launches.length, count, "reopening with both providers off does not restart them");
assert.equal(on.c.twitchAuthState, "idle", "turning off stops the sign-in polling state");
on.configure(false, true);
assert.deepEqual(on.launches.slice(count), [["twitchCatalogProcess", "catalog"]]);
on.configure(true, false);
assert.deepEqual(on.launches.slice(count + 1), [["youtubeCatalogProcess", "auto"]]);

console.log("provider-toggle.test.js: disabled providers do not start catalog or auth helpers");


const disconnect = fixture();
disconnect.configure(true, true);
disconnect.open();
disconnect.c.twitchProcess.command = ["check"];
disconnect.c.twitchProcess.running = true;
disconnect.c.twitchAuthState = "connected";
disconnect.c.live = [{ id: "fixture-stream" }];
disconnect.c.twitchCatalog = [{ id: "fixture-follow" }];
disconnect.c.disconnectTwitch();
assert.deepEqual(disconnect.stops, ["twitchProcess", "twitchCatalogProcess"]);
assert.equal(disconnect.c.twitchAuthState, "disconnecting");
assert.equal(runInNewContext("(() => " + twitchStatus + ")()", { root: disconnect.c }), "Disconnecting Twitch…");
assert.equal(disconnect.c.live.length, 0);
assert.equal(disconnect.c.twitchCatalog.length, 0);
assert.equal(disconnect.c.youtubeCatalogProcess.running, true, "YouTube stays active");
const disconnected = disconnect.launches.length;
disconnect.c.connectTwitch();
disconnect.c.refreshTwitchCatalog();
assert.equal(disconnect.launches.length, disconnected, "no Twitch work starts before logout finishes");
disconnect.c.disconnectTwitch();
assert.equal(disconnect.launches.length, disconnected, "pending logout cannot be launched twice");

function finishLogout(raw, code, status) {
  const ctx = { root: disconnect.c, twitchLogoutOut: { text: raw }, running: false, code, status };
  disconnect.c.twitchLogoutProcess.running = false;
  if (raw !== null) runInNewContext("(" + logoutExit + ")(code, status)", ctx);
  runInNewContext(logoutRunning, ctx);
}

for (const [output, code, status] of [
  [null, 0, 0], ['{"state":"error"}', 0, 0], ['{"state":"ready"}', 124, 0], ['', 0, 1],
]) {
  finishLogout(output, code, status);
  assert.equal(disconnect.c.twitchAuthState, "disconnect-error");
  assert.match(runInNewContext("(() => " + twitchStatus + ")()", { root: disconnect.c }), /Could not clear saved/);
  const beforeRetry = disconnect.launches.length;
  disconnect.configure(true, false);
  assert.equal(disconnect.c.twitchAuthState, "disconnect-error", "provider toggle cannot hide the error");
  disconnect.configure(true, true);
  disconnect.c.connectTwitch();
  disconnect.c.refreshTwitchCatalog();
  assert.equal(disconnect.launches.length, beforeRetry, "failed logout does not resume private reads or sign-in");
  disconnect.c.disconnectTwitch();
  assert.deepEqual(disconnect.launches.slice(beforeRetry), [["twitchLogoutProcess", "logout"]]);
  assert.equal(disconnect.c.twitchAuthState, "disconnecting");
}

finishLogout('{"state":"ready"}', 0, 0);
assert.equal(disconnect.c.twitchAuthState, "signed-out");
assert.equal(disconnect.c.twitchCatalogState, "signed-out");
assert.equal(runInNewContext("(() => " + twitchStatus + ")()", { root: disconnect.c }), "");
const settled = disconnect.launches.length;
disconnect.c.refreshTwitchCatalog();
assert.equal(disconnect.launches.length, settled, "no follow read until a fresh explicit sign-in");
disconnect.c.connectTwitch();
assert.deepEqual(disconnect.launches.slice(settled), [["twitchLoginProcess", "login"]]);

const youtube = service.split("id: youtubeCatalogProcess")[1].split("id: twitchCatalogProcess")[0];
const youtubeExit = youtube.match(/onExited: (function[^]*?^    })/m)[1];
const youtubeRunning = youtube.match(/onRunningChanged: ({[^]*?^    })/m)[1];
const profiles = fixture();
profiles.configure(true, false, "firefox:profile-a");
profiles.open();
profiles.c.youtubeCatalog = [{ id: "previous-preview" }];
profiles.configure(true, false, "firefox:profile-b");
assert.equal(profiles.c.youtubeCatalog.length, 0, "switching profiles clears the displayed list immediately");
const finishYoutube = (state, id) => {
  profiles.c.youtubeCatalogProcess.running = false;
  const data = JSON.stringify({ state, channels: [{ id }] });
  const ctx = { root: profiles.c, youtubeCatalogOut: { text: data }, Model,
    get running() { return profiles.c.youtubeCatalogProcess.running } };
  runInNewContext("(" + youtubeExit + ")(0, 0)", ctx);
  runInNewContext("(() => " + youtubeRunning + ")()", ctx);
};
finishYoutube("ready", "old-profile-result");
assert.equal(profiles.c.youtubeCatalog.length, 0, "a late result from the old profile is ignored");
assert.deepEqual(profiles.launches.at(-1), ["youtubeCatalogProcess", "firefox:profile-b"]);
finishYoutube("signed-out", "stale-account");
assert.equal(profiles.c.youtubeCatalog.length, 0, "failed profile reads do not display cached channels");
profiles.open();
finishYoutube("ready", "current-profile-result");
assert.equal(profiles.c.youtubeCatalog[0].id, "current-profile-result");
