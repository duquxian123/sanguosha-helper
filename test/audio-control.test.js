import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(
  new URL("../extension/audio-control.js", import.meta.url),
  "utf8",
);
const BGM_PATH = "res/runtime/pc/voice/bgm/BackGroundMusic01.mp3";
const BGM_URL =
  "https://game.example.com/play/res/runtime/pc/voice/bgm/BackGroundMusic01.mp3";
const GAME_LOCATION = { href: "https://game.example.com/play/index.html" };
const MISSING_API_MESSAGE = "没有找到游戏的音频控制接口，请刷新游戏页面";
const CUSTOM_BGM = "res/bgm/custom.mp3";

function loadAudioControl({
  Laya,
  location,
  setTimeout: setTimeoutImpl,
} = {}) {
  const context = { URL };
  if (Laya !== undefined) context.Laya = Laya;
  if (location !== undefined) context.location = location;
  if (setTimeoutImpl !== undefined) context.setTimeout = setTimeoutImpl;
  vm.createContext(context);
  vm.runInContext(source, context, {
    filename: "extension/audio-control.js",
  });
  return { context, api: context.SanGuoShaAudioControl };
}

function createSoundManager({
  bgMusic,
  channelUrl,
  withChannel = true,
  initialMuted = true,
} = {}) {
  const calls = [];
  let muted = initialMuted;
  const soundManager = {
    calls,
    stopMusic() {
      calls.push("stopMusic");
    },
    playMusic(url, loop) {
      calls.push(`playMusic:${url}:${loop}`);
    },
  };
  if (bgMusic !== undefined) soundManager._bgMusic = bgMusic;
  if (withChannel && channelUrl !== undefined) {
    soundManager._musicChannel = { url: channelUrl };
  }
  Object.defineProperty(soundManager, "muted", {
    configurable: true,
    enumerable: true,
    get() {
      return muted;
    },
    set(value) {
      muted = value;
      calls.push(`muted=${value}`);
    },
  });
  return soundManager;
}

async function rejectionOf(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected refreshAudio to reject");
}

test("exposes the frozen audio control API with the contract constants", () => {
  const { api } = loadAudioControl();

  assert.equal(Object.isFrozen(api), true);
  assert.deepEqual(Object.keys(api).sort(), [
    "DEFAULT_BGM_PATH",
    "DEFAULT_MUTE_MS",
    "refreshAudio",
    "resolveBgmUrl",
  ]);
  assert.equal(api.DEFAULT_BGM_PATH, BGM_PATH);
  assert.equal(api.DEFAULT_MUTE_MS, 300);
  assert.equal(typeof api.refreshAudio, "function");
  assert.equal(typeof api.resolveBgmUrl, "function");
});

test("resolveBgmUrl prefers _bgMusic over the music channel URL", () => {
  const { api } = loadAudioControl();
  const soundManager = {
    _bgMusic: "res/bgm/current.mp3",
    _musicChannel: { url: "res/bgm/channel.mp3" },
  };

  assert.equal(
    api.resolveBgmUrl(soundManager, GAME_LOCATION),
    "res/bgm/current.mp3",
  );
});

test("resolveBgmUrl falls through to _musicChannel.url when _bgMusic is unusable", () => {
  const { api } = loadAudioControl();

  for (const bgMusic of [undefined, null, "", "   ", 0, false, {}, []]) {
    const soundManager = {
      _bgMusic: bgMusic,
      _musicChannel: { url: "res/bgm/channel.mp3" },
    };
    assert.equal(
      api.resolveBgmUrl(soundManager, GAME_LOCATION),
      "res/bgm/channel.mp3",
    );
  }
});

test("resolveBgmUrl ignores unusable channel URLs and resolves the default path", () => {
  const { api } = loadAudioControl();

  assert.equal(api.resolveBgmUrl({}, GAME_LOCATION), BGM_URL);
  assert.equal(api.resolveBgmUrl(null, GAME_LOCATION), BGM_URL);
  assert.equal(api.resolveBgmUrl(undefined, GAME_LOCATION), BGM_URL);
  assert.equal(
    api.resolveBgmUrl({ _musicChannel: null }, GAME_LOCATION),
    BGM_URL,
  );
  for (const channelUrl of [undefined, null, "", "   ", 12, {}]) {
    const soundManager = { _bgMusic: "  ", _musicChannel: { url: channelUrl } };
    assert.equal(api.resolveBgmUrl(soundManager, GAME_LOCATION), BGM_URL);
  }
});

test("resolveBgmUrl resolves the default path against a directory location", () => {
  const { api } = loadAudioControl();

  assert.equal(
    api.resolveBgmUrl({}, { href: "https://game.example.com/play/" }),
    BGM_URL,
  );
});

test("resolveBgmUrl returns DEFAULT_BGM_PATH when location is unavailable", () => {
  const { api } = loadAudioControl();
  const unusableLocations = [
    undefined,
    null,
    {},
    { href: "" },
    { href: "   " },
    { href: 42 },
    { href: "about:blank" },
    { href: "not a url" },
  ];

  for (const locationLike of unusableLocations) {
    assert.equal(api.resolveBgmUrl({}, locationLike), BGM_PATH);
  }
});

test("refreshAudio mutes, stops, waits, unmutes and replays the known BGM from the start", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  const { api } = loadAudioControl({
    Laya: { SoundManager: soundManager },
    location: GAME_LOCATION,
  });
  const waitCalls = [];
  const wait = async (milliseconds) => {
    waitCalls.push(milliseconds);
  };

  const result = await api.refreshAudio({ wait });

  assert.equal(result.ok, true);
  assert.equal(result.url, CUSTOM_BGM);
  assert.deepEqual(Object.keys(result), ["ok", "url"]);
  assert.deepEqual(waitCalls, [300]);
  assert.equal(soundManager.muted, false);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic:${CUSTOM_BGM}:0`,
  ]);
});

test("refreshAudio awaits the default setTimeout delay before resuming playback", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  const timers = [];
  const { api } = loadAudioControl({
    Laya: { SoundManager: soundManager },
    location: GAME_LOCATION,
    setTimeout(callback, milliseconds) {
      timers.push({ callback, milliseconds });
      return timers.length;
    },
  });
  let settled = false;
  const pending = api.refreshAudio().then((result) => {
    settled = true;
    return result;
  });
  await Promise.resolve();

  assert.deepEqual(soundManager.calls, ["muted=true", "stopMusic"]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].milliseconds, 300);
  assert.equal(settled, false);

  timers[0].callback();
  const result = await pending;

  assert.equal(result.ok, true);
  assert.equal(result.url, CUSTOM_BGM);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic:${CUSTOM_BGM}:0`,
  ]);
});

test("refreshAudio uses explicit dependencies and a custom mute duration without page globals", async () => {
  const soundManager = createSoundManager({ channelUrl: "res/bgm/channel.mp3" });
  const { api } = loadAudioControl();
  const waitCalls = [];

  const result = await api.refreshAudio({
    soundManager,
    location: GAME_LOCATION,
    wait(milliseconds) {
      waitCalls.push(milliseconds);
      return Promise.resolve();
    },
    muteDurationMs: 0,
  });

  assert.equal(result.ok, true);
  assert.equal(result.url, "res/bgm/channel.mp3");
  assert.deepEqual(waitCalls, [0]);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    "playMusic:res/bgm/channel.mp3:0",
  ]);
});

test("refreshAudio passes a custom mute duration through to wait", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  const { api } = loadAudioControl();
  const waitCalls = [];

  const result = await api.refreshAudio({
    soundManager,
    location: GAME_LOCATION,
    wait: async (milliseconds) => {
      waitCalls.push(milliseconds);
    },
    muteDurationMs: 75,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(waitCalls, [75]);
});

test("refreshAudio reads Laya.SoundManager and location at call time", async () => {
  const { context, api } = loadAudioControl();
  const soundManager = createSoundManager({ bgMusic: "res/bgm/late.mp3" });
  context.Laya = { SoundManager: soundManager };
  context.location = GAME_LOCATION;

  const result = await api.refreshAudio({ wait: async () => {} });

  assert.equal(result.ok, true);
  assert.equal(result.url, "res/bgm/late.mp3");
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    "playMusic:res/bgm/late.mp3:0",
  ]);
});

test("refreshAudio replays the resolved default URL when no track is known", async () => {
  const soundManager = createSoundManager();
  const { api } = loadAudioControl({
    Laya: { SoundManager: soundManager },
    location: GAME_LOCATION,
  });

  const result = await api.refreshAudio({ wait: async () => {} });

  assert.equal(result.ok, true);
  assert.equal(result.url, BGM_URL);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic:${BGM_URL}:0`,
  ]);
});

test("refreshAudio replays DEFAULT_BGM_PATH when location is unavailable", async () => {
  const soundManager = createSoundManager();
  const { api } = loadAudioControl({ Laya: { SoundManager: soundManager } });

  const result = await api.refreshAudio({ wait: async () => {} });

  assert.equal(result.ok, true);
  assert.equal(result.url, BGM_PATH);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic:${BGM_PATH}:0`,
  ]);
});

test("refreshAudio rejects with the Chinese guidance when Laya or its music methods are missing", async () => {
  const { api: withoutLaya } = loadAudioControl();

  await assert.rejects(withoutLaya.refreshAudio(), (error) => {
    assert.equal(error.message, MISSING_API_MESSAGE);
    return true;
  });

  const brokenManagers = [
    undefined,
    null,
    {},
    { stopMusic() {} },
    { playMusic() {} },
    { stopMusic: true, playMusic() {} },
    { stopMusic() {}, playMusic: "play" },
  ];
  for (const SoundManager of brokenManagers) {
    const { api } = loadAudioControl({
      Laya: { SoundManager },
      location: GAME_LOCATION,
    });
    await assert.rejects(api.refreshAudio(), (error) => {
      assert.equal(error.message, MISSING_API_MESSAGE);
      return true;
    });
  }
});

test("refreshAudio validates an explicit soundManager before touching playback state", async () => {
  const calls = [];
  const soundManager = {
    stopMusic() {
      calls.push("stopMusic");
    },
    set muted(value) {
      calls.push(`muted=${value}`);
    },
  };
  const { api } = loadAudioControl({
    Laya: { SoundManager: createSoundManager({ bgMusic: CUSTOM_BGM }) },
    location: GAME_LOCATION,
  });
  const wait = async () => {};

  await assert.rejects(
    api.refreshAudio({ soundManager, location: GAME_LOCATION, wait }),
    (error) => {
      assert.equal(error.message, MISSING_API_MESSAGE);
      return true;
    },
  );
  await assert.rejects(
    api.refreshAudio({ soundManager: null, location: GAME_LOCATION, wait }),
    (error) => {
      assert.equal(error.message, MISSING_API_MESSAGE);
      return true;
    },
  );
  assert.deepEqual(calls, []);
});

test("refreshAudio restores muted=false when muting throws and never touches playback", async () => {
  const calls = [];
  const soundManager = {
    _bgMusic: CUSTOM_BGM,
    set muted(value) {
      calls.push(`muted=${value}`);
      throw new Error("mute exploded");
    },
    stopMusic() {
      calls.push("stopMusic");
    },
    playMusic(url, loop) {
      calls.push(`playMusic:${url}:${loop}`);
    },
  };
  const { api } = loadAudioControl();
  const waitCalls = [];

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async (milliseconds) => {
        waitCalls.push(milliseconds);
      },
    }),
  );

  assert.equal(error.message, "音频刷新失败：mute exploded");
  assert.deepEqual(calls, ["muted=true", "muted=false"]);
  assert.deepEqual(waitCalls, []);
});

test("refreshAudio keeps the original failure when unmuting in recovery also throws", async () => {
  const calls = [];
  let attempts = 0;
  const soundManager = {
    _bgMusic: CUSTOM_BGM,
    set muted(value) {
      calls.push(`muted=${value}`);
      attempts += 1;
      throw new Error(`mute failure ${attempts}`);
    },
    stopMusic() {
      calls.push("stopMusic");
    },
    playMusic(url, loop) {
      calls.push(`playMusic:${url}:${loop}`);
    },
  };
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async () => {},
    }),
  );

  assert.equal(error.message, "音频刷新失败：mute failure 1");
  assert.deepEqual(calls, ["muted=true", "muted=false"]);
});

test("refreshAudio restores muted=false when stopMusic throws without replaying", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  soundManager.stopMusic = () => {
    soundManager.calls.push("stopMusic");
    throw new Error("stop exploded");
  };
  const { api } = loadAudioControl();
  const waitCalls = [];

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async (milliseconds) => {
        waitCalls.push(milliseconds);
      },
    }),
  );

  assert.equal(error.message, "音频刷新失败：stop exploded");
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
  ]);
  assert.deepEqual(waitCalls, []);
  assert.equal(soundManager.muted, false);
});

test("refreshAudio unmutes and resumes playback when wait rejects", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async (milliseconds) => {
        soundManager.calls.push(`wait:${milliseconds}`);
        throw new Error("wait exploded");
      },
    }),
  );

  assert.equal(error.message, "音频刷新失败：wait exploded");
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "wait:300",
    "muted=false",
    `playMusic:${CUSTOM_BGM}:0`,
  ]);
  assert.equal(soundManager.muted, false);
});

test("refreshAudio unmutes and resumes playback when wait throws synchronously", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait() {
        soundManager.calls.push("wait");
        throw new Error("sync wait exploded");
      },
    }),
  );

  assert.equal(error.message, "音频刷新失败：sync wait exploded");
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "wait",
    "muted=false",
    `playMusic:${CUSTOM_BGM}:0`,
  ]);
});

test("refreshAudio retries unmuting and resumes playback when the unmute step throws", async () => {
  const calls = [];
  let unmuteAttempts = 0;
  const soundManager = {
    _bgMusic: CUSTOM_BGM,
    set muted(value) {
      calls.push(`muted=${value}`);
      if (value === false) {
        unmuteAttempts += 1;
        if (unmuteAttempts === 1) throw new Error("unmute exploded");
      }
    },
    stopMusic() {
      calls.push("stopMusic");
    },
    playMusic(url, loop) {
      calls.push(`playMusic:${url}:${loop}`);
    },
  };
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async (milliseconds) => {
        calls.push(`wait:${milliseconds}`);
      },
    }),
  );

  assert.equal(error.message, "音频刷新失败：unmute exploded");
  assert.deepEqual(calls, [
    "muted=true",
    "stopMusic",
    "wait:300",
    "muted=false",
    "muted=false",
    `playMusic:${CUSTOM_BGM}:0`,
  ]);
});

test("refreshAudio retries playMusic in recovery after the main playback call throws", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  let playAttempts = 0;
  soundManager.playMusic = (url, loop) => {
    playAttempts += 1;
    soundManager.calls.push(`playMusic#${playAttempts}:${url}:${loop}`);
    if (playAttempts === 1) throw new Error("play exploded");
  };
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async () => {},
    }),
  );

  assert.equal(error.message, "音频刷新失败：play exploded");
  assert.equal(playAttempts, 2);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic#1:${CUSTOM_BGM}:0`,
    "muted=false",
    `playMusic#2:${CUSTOM_BGM}:0`,
  ]);
});

test("refreshAudio reports the original error even when every recovery step throws", async () => {
  const calls = [];
  let unmuteAttempts = 0;
  let playAttempts = 0;
  const soundManager = {
    _bgMusic: CUSTOM_BGM,
    set muted(value) {
      calls.push(`muted=${value}`);
      if (value === false) {
        unmuteAttempts += 1;
        if (unmuteAttempts > 1) throw new Error("unmute recovery exploded");
      }
    },
    stopMusic() {
      calls.push("stopMusic");
    },
    playMusic(url, loop) {
      playAttempts += 1;
      calls.push(`playMusic#${playAttempts}:${url}:${loop}`);
      if (playAttempts === 1) throw new Error("main play exploded");
      throw new Error("recovery play exploded");
    },
  };
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async () => {},
    }),
  );

  assert.equal(error.message, "音频刷新失败：main play exploded");
  assert.deepEqual(calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic#1:${CUSTOM_BGM}:0`,
    "muted=false",
    `playMusic#2:${CUSTOM_BGM}:0`,
  ]);
});

test("refreshAudio keeps the message of thrown non-Error values", async () => {
  const soundManager = createSoundManager({ bgMusic: CUSTOM_BGM });
  let playAttempts = 0;
  soundManager.playMusic = (url, loop) => {
    playAttempts += 1;
    soundManager.calls.push(`playMusic#${playAttempts}:${url}:${loop}`);
    throw "字符串故障";
  };
  const { api } = loadAudioControl();

  const error = await rejectionOf(
    api.refreshAudio({
      soundManager,
      location: GAME_LOCATION,
      wait: async () => {},
    }),
  );

  assert.equal(error.message, "音频刷新失败：字符串故障");
  assert.equal(playAttempts, 2);
  assert.deepEqual(soundManager.calls, [
    "muted=true",
    "stopMusic",
    "muted=false",
    `playMusic#1:${CUSTOM_BGM}:0`,
    "muted=false",
    `playMusic#2:${CUSTOM_BGM}:0`,
  ]);
});
