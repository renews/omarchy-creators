import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

const source = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
const service = source("Service.qml");
const panel = source("Panel.qml");
const Model = runInNewContext(source("CreatorsModel.js").replace(/^\.pragma library\s*$/m, "") +
  "; ({ normalizeIds, sameArray, clampInterval, normalizePosition, normalizeSize })");
const handlers = ["configure", "refreshYoutubeCatalog", "refreshTwitchCatalog",
  "connectTwitch", "pollTwitchLogin", "disconnectTwitch"].map(name => {
  const match = service.match(new RegExp(`^  function ${name}\\([^]*?^  }`, "m"));
  assert.ok(match, name);
  return match[0];
}).join("\n");
const open = panel.match(/^  onOpenedChanged: ([^]*?^  })/m)[1];

function fixture() {
  const launches = [];
  const stops = [];
  const c = {
    Model, Qt: { callLater() {} },
    configured: false, youtubeEnabled: true, twitchEnabled: true,
    youtubeChannels: [], twitchChannels: [], youtubeCatalogState: "idle",
    twitchCatalogState: "idle", twitchAuthState: "idle", twitchDisconnected: false,
    get twitchDisconnecting() { return this.twitchLogoutProcess.running },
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
    configure(youtubeEnabled, twitchEnabled) {
      c.settings = { youtubeEnabled, twitchEnabled, twitchClientId: "fake-public-id" };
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
assert.equal(disconnect.c.twitchAuthState, "signed-out");
assert.equal(disconnect.c.live.length, 0);
assert.equal(disconnect.c.twitchCatalog.length, 0);
assert.equal(disconnect.c.youtubeCatalogProcess.running, true, "YouTube stays active");
const disconnected = disconnect.launches.length;
disconnect.c.connectTwitch();
disconnect.c.refreshTwitchCatalog();
assert.equal(disconnect.launches.length, disconnected, "no Twitch work starts before logout finishes");
disconnect.c.twitchLogoutProcess.running = false;
disconnect.c.refreshTwitchCatalog();
assert.equal(disconnect.launches.length, disconnected, "no follow read until a fresh explicit sign-in");
disconnect.c.connectTwitch();
assert.deepEqual(disconnect.launches.slice(disconnected), [["twitchLoginProcess", "login"]]);
