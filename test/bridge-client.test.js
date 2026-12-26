import assert from "node:assert/strict";
import test from "node:test";

await import("../extension/bridge-client.js");

const {
  BRIDGE_PREFIX,
  MAIN_ERROR_ATTR,
  MAIN_STATE_ATTR,
  createBridgeClient,
  decode,
  encode,
  readMainMarker,
  startupErrorText,
} = globalThis.SanGuoShaBridgeClient;

function createClock() {
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(callback, ms) {
      const id = nextId++;
      timers.set(id, { callback, at: now + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at > target) continue;
          if (
            !next ||
            timer.at < next.timer.at ||
            (timer.at === next.timer.at && id < next.id)
          ) {
            next = { id, timer };
          }
        }
        if (!next) break;
        timers.delete(next.id);
        now = next.timer.at;
        next.timer.callback();
      }
      now = target;
    },
    pendingCount: () => timers.size,
  };
}

function createHarness({
  marker = null,
  errorAttr = null,
  handshakeTimeoutMs = 600,
  probeTimeoutMs = 400,
  requestTimeoutMs = 2500,
} = {}) {
  const clock = createClock();
  const posted = [];
  const logs = [];
  const listeners = new Map();
  const attributes = new Map();
  if (marker) attributes.set(MAIN_STATE_ATTR, marker);
  if (errorAttr) attributes.set(MAIN_ERROR_ATTR, errorAttr);
  const documentElement = {
    getAttribute: (name) =>
      attributes.has(name) ? attributes.get(name) : null,
    setAttribute: (name, value) => attributes.set(name, String(value)),
    removeAttribute: (name) => attributes.delete(name),
  };
  const win = {
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
    postMessage(raw, target) {
      posted.push({ raw, target, message: decode(raw) });
    },
  };
  const client = createBridgeClient({
    window: win,
    document: { documentElement },
    log: (event, detail) => logs.push({ event, detail }),
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    handshakeTimeoutMs,
    probeTimeoutMs,
    requestTimeoutMs,
  });
  return {
    attributes,
    client,
    clock,
    logs,
    posted,
    sent(kind) {
      return posted
        .map((entry) => entry.message)
        .filter((message) => message && message.kind === kind);
    },
    receive(message, source = win) {
      const raw =
        typeof message === "string" ? message : encode(message);
      for (const handler of listeners.get("message") || []) {
        handler({ source, data: raw });
      }
    },
  };
}

async function flush() {
  for (let index = 0; index < 8; index += 1) {
    await Promise.resolve();
  }
}

test("encode and decode round-trip bridge messages and reject junk", () => {
  const raw = encode({ kind: "ping", id: "probe-1" });
  assert.equal(typeof raw, "string");
  assert.ok(raw.startsWith(BRIDGE_PREFIX));
  assert.deepEqual(decode(raw), { v: 2, kind: "ping", id: "probe-1" });

  assert.equal(decode(null), null);
  assert.equal(decode(123), null);
  assert.equal(decode("plain text"), null);
  assert.equal(decode(`${BRIDGE_PREFIX}{broken`), null);
  assert.equal(decode(`${BRIDGE_PREFIX}${JSON.stringify({ v: 1, kind: "ping" })}`), null);
  assert.equal(decode(`${BRIDGE_PREFIX}${JSON.stringify({ v: 2 })}`), null);
  assert.equal(decode(`${BRIDGE_PREFIX}${JSON.stringify({ v: 2, kind: 5 })}`), null);
  assert.equal(encode({ kind: "x", bad: 1n }), null);
});

test("readMainMarker reports ready, error and absent states", () => {
  const makeRoot = (attributes) => ({
    getAttribute: (name) =>
      Object.hasOwn(attributes, name) ? attributes[name] : null,
  });

  assert.deepEqual(readMainMarker(makeRoot({})), {
    state: "absent",
    error: null,
  });
  assert.deepEqual(readMainMarker(makeRoot({ [MAIN_STATE_ATTR]: "ready" })), {
    state: "ready",
    error: null,
  });
  assert.deepEqual(
    readMainMarker(
      makeRoot({
        [MAIN_STATE_ATTR]: "error",
        [MAIN_ERROR_ATTR]: JSON.stringify({
          stage: "data",
          message: "大厅数据脚本没有加载",
          at: 123,
        }),
      }),
    ),
    {
      state: "error",
      error: { stage: "data", message: "大厅数据脚本没有加载", at: 123 },
    },
  );
  assert.deepEqual(
    readMainMarker(
      makeRoot({ [MAIN_STATE_ATTR]: "error", [MAIN_ERROR_ATTR]: "{broken" }),
    ),
    {
      state: "error",
      error: { stage: "runtime", message: "大厅脚本启动异常", at: 0 },
    },
  );
  assert.deepEqual(readMainMarker(null), { state: "absent", error: null });
});

test("handshake finishes immediately when the main marker is ready", async () => {
  const harness = createHarness({ marker: "ready" });
  const diagnostics = await harness.client.handshake();

  assert.equal(diagnostics.phase, "ready");
  assert.equal(diagnostics.source, "marker");
  assert.equal(harness.sent("ping").length, 0);
  assert.equal(harness.clock.pendingCount(), 0);
});

test("handshake reports a startup error from the main marker", async () => {
  const harness = createHarness({
    marker: "error",
    errorAttr: JSON.stringify({
      stage: "data",
      message: "大厅数据脚本没有加载",
      at: 5,
    }),
  });
  const diagnostics = await harness.client.handshake();

  assert.equal(diagnostics.phase, "startup-error");
  assert.equal(diagnostics.lastError.stage, "data");
  assert.equal(
    startupErrorText(diagnostics.lastError),
    "大厅桥接启动失败：大厅数据脚本没加载",
  );
  await assert.rejects(
    harness.client.request("setSettings", { id: "cmd-1" }),
    (error) =>
      error.reason === "startup-error" &&
      error.message === "大厅桥接启动失败：大厅数据脚本没加载",
  );
});

test("handshake probes with ping and becomes ready on pong", async () => {
  const harness = createHarness();
  const pending = harness.client.handshake();
  await flush();

  const pings = harness.sent("ping");
  assert.equal(pings.length, 1);
  harness.receive({ kind: "pong", id: pings[0].id, at: 2000 });
  const diagnostics = await pending;

  assert.equal(diagnostics.phase, "ready");
  assert.equal(diagnostics.source, "pong");
  assert.equal(diagnostics.lastPongAt, 1000);
  assert.equal(
    harness.logs.some((entry) => entry.event === "bridge.handshake"),
    true,
  );
});

test("handshake becomes ready when the main world announces hello", async () => {
  const harness = createHarness();
  const pending = harness.client.handshake();
  await flush();

  harness.receive({ kind: "hello", at: 2000 });
  const diagnostics = await pending;

  assert.equal(diagnostics.phase, "ready");
  assert.equal(diagnostics.source, "hello");
  assert.equal(diagnostics.lastHelloAt, 1000);
});

test("handshake reports startup errors delivered as messages", async () => {
  const harness = createHarness();
  const pending = harness.client.handshake();
  await flush();

  harness.receive({
    kind: "startupError",
    stage: "runtime",
    message: "boom",
    at: 2000,
  });
  const diagnostics = await pending;

  assert.equal(diagnostics.phase, "startup-error");
  assert.equal(diagnostics.lastError.message, "boom");
  assert.equal(diagnostics.source, "message");
});

test("handshake times out as not-injected and requests fail fast", async () => {
  const harness = createHarness();
  const pending = harness.client.handshake();
  await flush();
  harness.clock.advance(600);
  const diagnostics = await pending;

  assert.equal(diagnostics.phase, "not-injected");
  assert.equal(diagnostics.reason, "not-injected");

  const startedAt = harness.clock.now();
  await assert.rejects(
    harness.client.request("setSettings", { id: "cmd-fast" }),
    (error) =>
      error.reason === "not-injected" &&
      error.message === "大厅桥接未加载，请刷新游戏页面",
  );
  assert.equal(harness.clock.now(), startedAt);
  assert.equal(harness.sent("command").length, 0);
});

test("requests resolve with ok responses and reject failed commands", async () => {
  const harness = createHarness({ marker: "ready" });
  const first = harness.client.request("setSettings", {
    id: "cmd-1",
    command: "setSettings",
    settings: { thresholdSeconds: 15 },
  });
  await flush();

  const commands = harness.sent("command");
  assert.equal(commands.length, 1);
  assert.equal(commands[0].id, "cmd-1");
  assert.equal(commands[0].command, "setSettings");
  assert.deepEqual(commands[0].settings, { thresholdSeconds: 15 });

  harness.receive({
    kind: "response",
    id: "cmd-1",
    ok: true,
    snapshot: { available: true, rooms: [], highlights: [] },
  });
  const response = await first;
  assert.equal(response.ok, true);
  assert.equal(response.snapshot.available, true);
  assert.equal(
    harness.logs.some(
      (entry) => entry.event === "runtime.response" && entry.detail.ok === true,
    ),
    true,
  );

  const second = harness.client.request("refresh", { id: "cmd-2", command: "refresh" });
  await flush();
  harness.receive({
    kind: "response",
    id: "cmd-2",
    ok: false,
    error: "没有找到大厅房间列表",
  });
  await assert.rejects(
    second,
    (error) =>
      error.reason === "command-failed" &&
      error.message === "没有找到大厅房间列表",
  );
});

test("timed-out commands probe the main world and report alive-unresponsive", async () => {
  const harness = createHarness({ marker: "ready" });
  const request = harness.client.request("refresh", {
    id: "cmd-slow",
    command: "refresh",
  });
  await flush();

  harness.clock.advance(2500);
  await flush();
  const probes = harness.sent("ping");
  assert.equal(probes.length, 1);

  harness.receive({ kind: "pong", id: probes[0].id, at: harness.clock.now() });
  await assert.rejects(
    request,
    (error) =>
      error.reason === "alive-unresponsive" &&
      error.message === "大厅实时桥接没有响应" &&
      error.command === "refresh" &&
      error.elapsedMs === 2500,
  );
  const timeoutLog = harness.logs.find((entry) => entry.event === "bridge.timeout");
  assert.equal(timeoutLog.detail.reason, "alive-unresponsive");
  assert.equal(timeoutLog.detail.probe, "pong");
});

test("timed-out commands without any main-world response become not-injected", async () => {
  const harness = createHarness({ marker: "ready" });
  const request = harness.client.request("refresh", {
    id: "cmd-gone",
    command: "refresh",
  });
  await flush();
  harness.attributes.delete(MAIN_STATE_ATTR);

  harness.clock.advance(2500);
  await flush();
  harness.clock.advance(400);
  await assert.rejects(
    request,
    (error) =>
      error.reason === "not-injected" &&
      error.message === "大厅桥接未加载，请刷新游戏页面",
  );
  assert.equal(harness.client.getDiagnostics().phase, "not-injected");

  await assert.rejects(
    harness.client.request("setSettings", { id: "cmd-after" }),
    (error) => error.reason === "not-injected",
  );
  assert.equal(harness.sent("command").length, 1);
});

test("late responses after a timeout are ignored and logged", async () => {
  const harness = createHarness({ marker: "ready" });
  const request = harness.client.request("refresh", {
    id: "cmd-late",
    command: "refresh",
  });
  await flush();
  harness.clock.advance(2500);
  await flush();
  harness.clock.advance(400);
  await assert.rejects(request, (error) => error.reason === "alive-unresponsive");

  harness.receive({ kind: "response", id: "cmd-late", ok: true });
  assert.equal(
    harness.logs.some((entry) => entry.event === "bridge.late-response"),
    true,
  );
});

test("update messages reach listeners and listener errors are isolated", async () => {
  const harness = createHarness({ marker: "ready" });
  const received = [];
  harness.client.onUpdate(() => {
    throw new Error("listener boom");
  });
  harness.client.onUpdate((snapshot) => received.push(snapshot));
  await harness.client.handshake();

  const snapshot = { available: true, rooms: [], highlights: [] };
  harness.receive({ kind: "update", snapshot });

  assert.deepEqual(received, [snapshot]);
  assert.equal(
    harness.logs.some((entry) => entry.event === "bridge.update-listener-error"),
    true,
  );
});

test("messages from another window and malformed messages are ignored", async () => {
  const harness = createHarness({ marker: "ready" });
  const received = [];
  harness.client.onUpdate((snapshot) => received.push(snapshot));
  await harness.client.handshake();

  harness.receive({ kind: "update", snapshot: { available: true } }, {});
  harness.receive("garbage");
  harness.receive(`${BRIDGE_PREFIX}{broken`);
  harness.receive({ kind: "update", snapshot: { available: true } });

  assert.equal(received.length, 1);
});

test("a late hello recovers a client that previously timed out", async () => {
  const harness = createHarness();
  const pending = harness.client.handshake();
  await flush();
  harness.clock.advance(600);
  await pending;
  assert.equal(harness.client.getDiagnostics().phase, "not-injected");

  harness.receive({ kind: "hello", at: 5000 });
  assert.equal(harness.client.getDiagnostics().phase, "ready");
  assert.equal(
    harness.logs.some((entry) => entry.event === "bridge.recovered"),
    true,
  );

  const request = harness.client.request("setSettings", {
    id: "cmd-recovered",
    command: "setSettings",
  });
  await flush();
  harness.receive({ kind: "response", id: "cmd-recovered", ok: true });
  assert.equal((await request).ok, true);
});
