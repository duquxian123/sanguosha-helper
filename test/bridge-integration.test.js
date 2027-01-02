import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

await import("../extension/lobby-data.js");

const runtimeSource = readFileSync(
  new URL("../extension/lobby-runtime.js", import.meta.url),
  "utf8",
);
const clientSource = readFileSync(
  new URL("../extension/bridge-client.js", import.meta.url),
  "utf8",
);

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

function createRealm(name) {
  const listeners = new Map();
  const realm = {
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
  return realm;
}

function createTwoWorldHarness({ loadMainRuntime = true, includeLobbyData = true } = {}) {
  const documentElement = createElementStub();
  const mainRealm = createRealm("main");
  const isolatedRealm = createRealm("isolated");

  function wirePostMessage(realm, otherRealm) {
    realm.postMessage = (raw) => {
      queueMicrotask(() => {
        // Both worlds share one window, so each side sees event.source as its
        // own window object.
        realm.deliver({ source: realm.global, data: raw });
        otherRealm.deliver({ source: otherRealm.global, data: raw });
      });
    };
  }
  wirePostMessage(mainRealm, isolatedRealm);
  wirePostMessage(isolatedRealm, mainRealm);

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
    ],
    Ged: { on() {}, off() {} },
    EnterPageReq() {},
  };
  const rows = manager.tableList.map((table) => ({
    tableInfo: table,
    visible: true,
    width: 900,
    height: 28,
    addChild() {},
    removeChild() {},
  }));
  const roomWindow = {
    roomUIS: rows,
    hallManager: manager,
    isWaitCheckBox: { selected: true },
    modeId: 31,
    groupId: 1,
    onChangeHandler() {},
  };
  class Sprite {
    constructor() {
      this.destroyed = false;
      this.visible = true;
      this.graphics = { clear() {}, drawRect() {} };
    }
    destroy() {
      this.destroyed = true;
    }
  }

  const mainContext = {
    console,
    Date,
    queueMicrotask,
    setTimeout: (callback) => {
      callback();
      return 1;
    },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    document: { documentElement },
    Laya: { stage: { _children: [roomWindow] }, Sprite },
    addEventListener: mainRealm.addEventListener,
    postMessage: mainRealm.postMessage,
  };
  if (includeLobbyData) {
    mainContext.SanGuoShaLobbyData = globalThis.SanGuoShaLobbyData;
  }
  mainContext.window = mainContext;
  vm.createContext(mainContext);
  mainRealm.global = vm.runInContext("globalThis", mainContext);
  if (loadMainRuntime) {
    vm.runInContext(runtimeSource, mainContext, {
      filename: "extension/lobby-runtime.js",
    });
  }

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
  const logs = [];
  const client = isolatedContext.SanGuoShaBridgeClient.createBridgeClient({
    window: isolatedRealm.global,
    document: { documentElement },
    log: (event, detail) => logs.push({ event, detail }),
    handshakeTimeoutMs: 60,
    probeTimeoutMs: 40,
    requestTimeoutMs: 300,
  });

  return { client, documentElement, logs, rows };
}

test("isolated client talks to the main world runtime across separate realms", async () => {
  const harness = createTwoWorldHarness();
  const diagnostics = await harness.client.handshake();
  assert.equal(diagnostics.phase, "ready");

  const updates = [];
  harness.client.onUpdate((snapshot) => updates.push(snapshot));

  const settingsResponse = await harness.client.request("setSettings", {
    id: "rooms-1",
    command: "setSettings",
    settings: { thresholdSeconds: 15, filters: {} },
  });
  assert.equal(settingsResponse.ok, true);
  assert.equal(settingsResponse.snapshot.available, true);
  assert.equal(settingsResponse.snapshot.highlights.length, 1);

  const refreshResponse = await harness.client.request("refresh", {
    id: "rooms-2",
    command: "refresh",
    settings: { thresholdSeconds: 15, filters: {} },
  });
  assert.equal(refreshResponse.ok, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(updates.length >= 1, true);
  assert.equal(harness.rows[0].__sanGuoShaRoomsHighlight.visible, true);

  const stopResponse = await harness.client.request("stopRender", {
    id: "rooms-3",
    command: "stopRender",
  });
  assert.equal(stopResponse.ok, true);
  assert.equal(
    harness.logs.some((entry) => entry.event === "runtime.response"),
    true,
  );
});

test("isolated client reports a main-world startup failure", async () => {
  const harness = createTwoWorldHarness({ includeLobbyData: false });
  const diagnostics = await harness.client.handshake();

  assert.equal(diagnostics.phase, "startup-error");
  assert.equal(diagnostics.lastError.stage, "data");
  await assert.rejects(
    harness.client.request("setSettings", { id: "rooms-1", command: "setSettings" }),
    (error) =>
      error.reason === "startup-error" &&
      error.message === "大厅桥接启动失败：大厅数据脚本没加载",
  );
});

test("isolated client reports a missing main-world runtime", async () => {
  const harness = createTwoWorldHarness({ loadMainRuntime: false });
  const diagnostics = await harness.client.handshake();

  assert.equal(diagnostics.phase, "not-injected");
  await assert.rejects(
    harness.client.request("setSettings", { id: "rooms-1", command: "setSettings" }),
    (error) =>
      error.reason === "not-injected" &&
      error.message === "大厅桥接未加载，请刷新游戏页面",
  );
});
