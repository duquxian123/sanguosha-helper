import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

await import("../extension/lobby-data.js");

const audioSource = readFileSync(
  new URL("../extension/audio-control.js", import.meta.url),
  "utf8",
);
const runtimeSource = readFileSync(
  new URL("../extension/lobby-runtime.js", import.meta.url),
  "utf8",
);
const clientSource = readFileSync(
  new URL("../extension/bridge-client.js", import.meta.url),
  "utf8",
);
const BGM_URL =
  "https://web.sanguosha.com/220/h5_2/res/runtime/pc/voice/bgm/BackGroundMusic01.mp3";

function createElementStub() {
  const attributes = new Map();
  return {
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
  };
}

function createRealm(name) {
  const listeners = new Map();
  return {
    name,
    listeners,
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    deliver(event) {
      for (const handler of [...(listeners.get("message") || [])]) {
        handler(event);
      }
    },
  };
}

function createHarness({ loadAudioControl = true } = {}) {
  const documentElement = createElementStub();
  const mainRealm = createRealm("main");
  const isolatedRealm = createRealm("isolated");
  for (const [realm, other] of [
    [mainRealm, isolatedRealm],
    [isolatedRealm, mainRealm],
  ]) {
    realm.postMessage = (raw) => {
      queueMicrotask(() => {
        realm.deliver({ source: realm.global, data: raw });
        other.deliver({ source: other.global, data: raw });
      });
    };
  }

  const calls = [];
  let muted = false;
  const soundManager = {
    _bgMusic: BGM_URL,
    _musicChannel: { url: BGM_URL, isStopped: false },
    get muted() {
      return muted;
    },
    set muted(value) {
      muted = value;
      calls.push(`muted=${value}`);
    },
    stopMusic() {
      calls.push("stopMusic");
      this._bgMusic = null;
      this._musicChannel = { url: BGM_URL, isStopped: true };
    },
    playMusic(url, loops) {
      calls.push(`playMusic:${url}:${loops}`);
      this._bgMusic = url;
      this._musicChannel = { url, isStopped: false };
      return this._musicChannel;
    },
  };

  const mainContext = {
    console,
    Date,
    URL,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    document: { documentElement },
    location: {
      href: "https://web.sanguosha.com/220/h5_2/index_210000.php?key=test",
    },
    Laya: { SoundManager: soundManager },
    SanGuoShaLobbyData: globalThis.SanGuoShaLobbyData,
    addEventListener: mainRealm.addEventListener,
    postMessage: mainRealm.postMessage,
  };
  mainContext.window = mainContext;
  vm.createContext(mainContext);
  mainRealm.global = vm.runInContext("globalThis", mainContext);
  if (loadAudioControl) {
    vm.runInContext(audioSource, mainContext, {
      filename: "extension/audio-control.js",
    });
  }
  vm.runInContext(runtimeSource, mainContext, {
    filename: "extension/lobby-runtime.js",
  });

  const isolatedContext = {
    console,
    Date,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    addEventListener: isolatedRealm.addEventListener,
    postMessage: isolatedRealm.postMessage,
  };
  isolatedContext.window = isolatedContext;
  vm.createContext(isolatedContext);
  isolatedRealm.global = vm.runInContext("globalThis", isolatedContext);
  vm.runInContext(clientSource, isolatedContext, {
    filename: "extension/bridge-client.js",
  });
  const client = isolatedContext.SanGuoShaBridgeClient.createBridgeClient({
    window: isolatedRealm.global,
    document: { documentElement },
    handshakeTimeoutMs: 60,
    probeTimeoutMs: 40,
    requestTimeoutMs: 2000,
  });
  return { calls, client, soundManager };
}

function refreshAudioRequest(client, id) {
  return client.request("refreshAudio", { id, command: "refreshAudio" });
}

test("isolated client restarts the real audio control through the real bridge", async () => {
  const harness = createHarness();
  const response = await refreshAudioRequest(harness.client, "audio-1");

  assert.equal(response.ok, true);
  assert.equal(response.audio.ok, true);
  assert.equal(response.audio.url, BGM_URL);
  assert.deepEqual(harness.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic:${BGM_URL}:0`,
  ]);
  assert.equal(harness.soundManager.muted, false);
  assert.equal(harness.soundManager._bgMusic, BGM_URL);
  assert.equal(harness.soundManager._musicChannel.isStopped, false);
});

test("refreshAudio brings back BGM from a stopped music channel with no background track", async () => {
  const harness = createHarness();
  harness.soundManager._bgMusic = null;
  harness.soundManager._musicChannel = { url: BGM_URL, isStopped: true };

  const response = await refreshAudioRequest(harness.client, "audio-2");

  assert.equal(response.ok, true);
  assert.equal(response.audio.url, BGM_URL);
  assert.deepEqual(harness.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic:${BGM_URL}:0`,
  ]);
  assert.equal(harness.soundManager._musicChannel.isStopped, false);
});

test("refreshAudio over the bridge reports a missing audio script to the panel", async () => {
  const harness = createHarness({ loadAudioControl: false });

  await assert.rejects(
    refreshAudioRequest(harness.client, "audio-3"),
    (error) =>
      error.reason === "command-failed" &&
      error.message === "音量刷新脚本没有加载，请刷新游戏页面",
  );
  assert.deepEqual(harness.calls, []);
});

test("refreshAudio over the bridge reports playback failures after trying to recover", async () => {
  const harness = createHarness();
  let attempts = 0;
  harness.soundManager.playMusic = function playMusic(url) {
    attempts += 1;
    harness.calls.push(`playMusic#${attempts}:${url}`);
    throw new Error("播放被拒绝");
  };

  await assert.rejects(
    refreshAudioRequest(harness.client, "audio-4"),
    (error) =>
      error.reason === "command-failed" &&
      error.message === "音频刷新失败：播放被拒绝",
  );
  assert.equal(attempts, 2);
  assert.equal(harness.soundManager.muted, false);
  assert.equal(harness.soundManager._bgMusic, null);
});
