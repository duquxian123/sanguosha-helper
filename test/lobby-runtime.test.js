import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

await import("../extension/lobby-data.js");

const runtimeSource = readFileSync(
  new URL("../extension/lobby-runtime.js", import.meta.url),
  "utf8",
);
const BRIDGE_PREFIX = "__SGS_ROOMS_HELPER_V2__";

function createElementStub() {
  const attributes = new Map();
  return {
    attributes,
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

function createHarness({
  waitingSelected = false,
  includeLobbyData = true,
  lobbyDataOverride = null,
  audioControl = null,
} = {}) {
  const listeners = new Map();
  const posted = [];
  const filterSelections = [];
  let tableListHandler = null;
  let enterPageRequests = 0;
  class Sprite {
    constructor() {
      this.destroyed = false;
      this.visible = true;
      this.graphics = {
        operations: [],
        clear() {
          this.operations.length = 0;
        },
        drawRect(...args) {
          this.operations.push(args);
        },
      };
    }

    destroy() {
      this.destroyed = true;
    }
  }

  const manager = {
    tableList: [
      {
        TableID: 63645,
        TableName: "身份标准",
        TableGameTimer: 10,
        TableNowPlayer: 8,
        TableMaxPlayer: 8,
        TableNowStats: 1,
        RandSeat: 1,
      },
      {
        TableID: 63832,
        TableName: "身份标准",
        TableGameTimer: 20,
        TableNowPlayer: 5,
        TableMaxPlayer: 8,
        TableNowStats: 1,
        RandSeat: 1,
      },
    ],
    Ged: {
      on(_type, _context, handler) {
        tableListHandler = handler;
      },
      off() {
        tableListHandler = null;
      },
    },
    EnterPageReq() {
      enterPageRequests += 1;
    },
  };
  const rows = manager.tableList.map((table) => ({
    tableInfo: table,
    visible: true,
    width: 900,
    height: 28,
    children: [],
    addChild(child) {
      this.children.push(child);
    },
    removeChild(child) {
      this.children = this.children.filter((item) => item !== child);
    },
  }));
  const roomWindow = {
    roomUIS: rows,
    hallManager: manager,
    isWaitCheckBox: { selected: waitingSelected },
    modeId: 31,
    groupId: 1,
    onChangeHandler() {
      filterSelections.push(this.isWaitCheckBox.selected);
      manager.EnterPageReq();
    },
  };
  const documentElement = createElementStub();
  const context = {
    console,
    setTimeout: (callback) => {
      callback();
      return 1;
    },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    queueMicrotask,
    Date,
    document: { documentElement },
    Laya: {
      stage: { _children: [roomWindow] },
      Sprite,
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    postMessage(raw) {
      if (typeof raw !== "string" || !raw.startsWith(BRIDGE_PREFIX)) return;
      posted.push(JSON.parse(raw.slice(BRIDGE_PREFIX.length)));
    },
  };
  if (includeLobbyData) {
    context.SanGuoShaLobbyData =
      lobbyDataOverride || globalThis.SanGuoShaLobbyData;
  }
  if (audioControl) context.SanGuoShaAudioControl = audioControl;
  context.window = context;
  vm.createContext(context);
  const vmGlobal = vm.runInContext("globalThis", context);
  vm.runInContext(runtimeSource, context, {
    filename: "extension/lobby-runtime.js",
  });
  return {
    context,
    vmGlobal,
    documentElement,
    manager,
    posted,
    filterSelections,
    roomWindow,
    rows,
    runAgain() {
      vm.runInContext(runtimeSource, context, {
        filename: "extension/lobby-runtime.js",
      });
    },
    send(message) {
      const raw =
        typeof message === "string"
          ? message
          : BRIDGE_PREFIX + JSON.stringify({ v: 2, ...message });
      for (const handler of listeners.get("message") || []) {
        handler({ source: vmGlobal, data: raw });
      }
    },
    emitTableList() {
      tableListHandler?.();
    },
    enterPageRequests() {
      return enterPageRequests;
    },
    ofKind(kind) {
      return posted.filter((message) => message.kind === kind);
    },
  };
}

async function flushAsync() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

test("manual refresh enables waiting filter and renders runtime highlights", async () => {
  const harness = createHarness();
  harness.send({
    kind: "command",
    id: "refresh-1",
    command: "refresh",
    settings: { thresholdSeconds: 15 },
  });
  await flushAsync();

  assert.equal(harness.roomWindow.isWaitCheckBox.selected, true);
  assert.equal(harness.enterPageRequests(), 1);
  assert.equal(harness.ofKind("response")[0].ok, true);
  assert.equal(harness.rows[0].__sanGuoShaRoomsHighlight.visible, true);
  assert.equal(
    harness.rows[0].__sanGuoShaRoomsHighlight.graphics.operations[0][5],
    "rgba(82,221,128,0.95)",
  );
  assert.equal(harness.rows[1].__sanGuoShaRoomsHighlight, undefined);
});

test("checked waiting filter is cancelled and checked again before refresh", async () => {
  const harness = createHarness({ waitingSelected: true });
  harness.send({
    kind: "command",
    id: "refresh-checked",
    command: "refresh",
    settings: { thresholdSeconds: 15 },
  });
  await flushAsync();

  assert.deepEqual(harness.filterSelections, [false, true]);
  assert.equal(harness.roomWindow.isWaitCheckBox.selected, true);
  assert.equal(harness.enterPageRequests(), 2);
  assert.equal(harness.ofKind("response")[0].ok, true);
});

test("room-list events update highlights without another refresh request", async () => {
  const harness = createHarness();
  harness.send({
    kind: "command",
    id: "refresh-2",
    command: "refresh",
    settings: { thresholdSeconds: 15 },
  });
  await flushAsync();
  const requestsAfterRefresh = harness.enterPageRequests();

  harness.manager.tableList[0].TableGameTimer = 20;
  harness.manager.tableList[1].TableGameTimer = 5;
  harness.emitTableList();
  await Promise.resolve();

  assert.equal(harness.enterPageRequests(), requestsAfterRefresh);
  assert.equal(harness.rows[0].__sanGuoShaRoomsHighlight.visible, false);
  assert.equal(harness.rows[1].__sanGuoShaRoomsHighlight.visible, true);
});

test("startup marks the page ready, announces hello and answers ping with pong", () => {
  const harness = createHarness();

  assert.equal(
    harness.documentElement.getAttribute("data-sgs-rooms-helper-main"),
    "ready",
  );
  assert.equal(harness.documentElement.getAttribute("data-sgs-rooms-helper-main-error"), null);
  assert.equal(harness.posted[0].kind, "hello");

  harness.send({ kind: "ping", id: "probe-1" });
  const pongs = harness.ofKind("pong");
  assert.equal(pongs.length, 1);
  assert.equal(pongs[0].id, "probe-1");
  assert.equal(typeof pongs[0].at, "number");
});

test("setSettings, stopRender and unknown commands answer with responses", async () => {
  const harness = createHarness();

  harness.send({
    kind: "command",
    id: "settings-1",
    command: "setSettings",
    settings: {
      thresholdSeconds: 10,
      filters: { playerMin: 1, playerMax: 8, password: "any" },
    },
  });
  await flushAsync();
  const settingsResponse = harness
    .ofKind("response")
    .find((message) => message.id === "settings-1");
  assert.equal(settingsResponse.ok, true);
  assert.equal(settingsResponse.snapshot.available, true);
  assert.deepEqual(
    settingsResponse.snapshot.highlights.map((room) => room.tableId),
    ["63645"],
  );

  harness.send({ kind: "command", id: "stop-1", command: "stopRender" });
  await flushAsync();
  const stopResponse = harness
    .ofKind("response")
    .find((message) => message.id === "stop-1");
  assert.equal(stopResponse.ok, true);

  harness.send({ kind: "command", id: "unknown-1", command: "dance" });
  await flushAsync();
  const unknownResponse = harness
    .ofKind("response")
    .find((message) => message.id === "unknown-1");
  assert.equal(unknownResponse.ok, false);
  assert.equal(unknownResponse.error, "未知的大厅命令");
});

test("refresh without a lobby room list answers with a clear error", async () => {
  const harness = createHarness();
  harness.context.Laya.stage._children = [];
  harness.send({ kind: "command", id: "refresh-empty", command: "refresh" });
  await flushAsync();

  const response = harness
    .ofKind("response")
    .find((message) => message.id === "refresh-empty");
  assert.equal(response.ok, false);
  assert.equal(response.error, "没有找到大厅房间列表");
});

test("missing lobby data reports a startup error instead of staying silent", () => {
  const harness = createHarness({ includeLobbyData: false });

  assert.equal(
    harness.documentElement.getAttribute("data-sgs-rooms-helper-main"),
    "error",
  );
  const error = JSON.parse(
    harness.documentElement.getAttribute("data-sgs-rooms-helper-main-error"),
  );
  assert.equal(error.stage, "data");
  const startupErrors = harness.ofKind("startupError");
  assert.equal(startupErrors.length, 1);
  assert.equal(startupErrors[0].stage, "data");

  harness.send({ kind: "command", id: "after-error", command: "setSettings" });
  assert.equal(
    harness.ofKind("response").some((message) => message.id === "after-error"),
    false,
  );
});

test("unexpected startup exceptions are reported as runtime errors", () => {
  const brokenData = {};
  Object.defineProperty(brokenData, "DEFAULT_FILTERS", {
    get() {
      throw new Error("boom");
    },
  });
  const harness = createHarness({ lobbyDataOverride: brokenData });

  assert.equal(
    harness.documentElement.getAttribute("data-sgs-rooms-helper-main"),
    "error",
  );
  const error = JSON.parse(
    harness.documentElement.getAttribute("data-sgs-rooms-helper-main-error"),
  );
  assert.equal(error.stage, "runtime");
  assert.equal(error.message, "boom");
  assert.equal(harness.ofKind("startupError")[0].stage, "runtime");
});

test("running the runtime twice does not register duplicate listeners", () => {
  const harness = createHarness();
  harness.runAgain();

  const hellos = harness.ofKind("hello");
  assert.equal(hellos.length, 2);
  assert.equal(hellos[1].already, true);

  harness.send({ kind: "ping", id: "probe-dup" });
  assert.equal(
    harness.ofKind("pong").filter((message) => message.id === "probe-dup").length,
    1,
  );
});

test("refreshAudio delegates to SanGuoShaAudioControl and returns its result", async () => {
  const audioResult = {
    ok: true,
    url: "https://example.test/res/runtime/pc/voice/bgm/BackGroundMusic01.mp3",
  };
  let calls = 0;
  let receivedArgs = null;
  const harness = createHarness({
    audioControl: {
      async refreshAudio(...args) {
        calls += 1;
        receivedArgs = args;
        return audioResult;
      },
    },
  });
  harness.send({ kind: "command", id: "audio-1", command: "refreshAudio" });
  await flushAsync();

  const response = harness
    .ofKind("response")
    .find((message) => message.id === "audio-1");
  assert.equal(response.ok, true);
  assert.deepEqual(response.audio, audioResult);
  assert.equal(calls, 1);
  assert.deepEqual(receivedArgs, []);
  assert.equal(harness.roomWindow.isWaitCheckBox.selected, false);
  assert.equal(harness.enterPageRequests(), 0);
  assert.equal(harness.rows[0].__sanGuoShaRoomsHighlight, undefined);
});

test("refreshAudio without the audio control script answers with a clear error", async () => {
  for (const audioControl of [null, {}, { refreshAudio: "not a function" }]) {
    const harness = createHarness({ audioControl });
    harness.send({ kind: "command", id: "audio-missing", command: "refreshAudio" });
    await flushAsync();

    const responses = harness.ofKind("response");
    assert.equal(responses.length, 1);
    assert.equal(responses[0].id, "audio-missing");
    assert.equal(responses[0].ok, false);
    assert.equal(responses[0].error, "音量刷新脚本没有加载，请刷新游戏页面");
  }
});

test("refreshAudio passes through the error thrown by the audio control", async () => {
  const harness = createHarness({
    audioControl: {
      async refreshAudio() {
        throw new Error("背景音乐播放失败，请稍后重试");
      },
    },
  });
  harness.send({ kind: "command", id: "audio-fail", command: "refreshAudio" });
  await flushAsync();

  const responses = harness.ofKind("response");
  assert.equal(responses.length, 1);
  assert.equal(responses[0].id, "audio-fail");
  assert.equal(responses[0].ok, false);
  assert.equal(responses[0].error, "背景音乐播放失败，请稍后重试");
  assert.equal("audio" in responses[0], false);
});

test("malformed bridge messages are ignored safely", async () => {
  const harness = createHarness();
  const before = harness.posted.length;

  harness.send("not a bridge message");
  harness.send("__SGS_ROOMS_HELPER_V2__{broken json");
  harness.send("__SGS_ROOMS_HELPER_V2__" + JSON.stringify({ v: 1, kind: "ping", id: "old" }));
  harness.send({ kind: "ping" });
  harness.send({ kind: "command", id: 42, command: "setSettings" });
  harness.send({ kind: "hello", id: "ignored" });
  await flushAsync();

  assert.equal(harness.posted.length, before);
});
