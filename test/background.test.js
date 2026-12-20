import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const backgroundSource = readFileSync(
  new URL("../extension/background.js", import.meta.url),
  "utf8",
);

function createHarness({
  attached = false,
  beforeCommand,
  detachError = null,
  failOn = "",
} = {}) {
  const operations = [];
  let detachListener = null;
  let debuggerAttached = attached;
  const context = {
    console,
    setTimeout,
    clearTimeout,
    chrome: {
      action: {
        setBadgeBackgroundColor: async () => undefined,
        setBadgeText: async () => undefined,
      },
      debugger: {
        attach: async (target) => {
          operations.push(`attach:${target.tabId}`);
          if (debuggerAttached) {
            throw new Error("Another debugger is already attached to the tab");
          }
          debuggerAttached = true;
        },
        detach: async (target) => {
          operations.push(`detach:${target.tabId}`);
          if (detachError) throw detachError;
          if (!debuggerAttached) {
            throw new Error("Debugger is not attached to the tab");
          }
          debuggerAttached = false;
        },
        sendCommand: async (target, method, params) => {
          if (method === "Runtime.evaluate") {
            operations.push(`evaluate:${target.tabId}`);
            await beforeCommand?.(method, params);
            if (!debuggerAttached) throw new Error("not attached");
            return { result: { value: 1 } };
          }
          operations.push(
            `${params.type}:${target.tabId}:buttons=${params.buttons}`,
          );
          await beforeCommand?.(method, params);
          if (params.type === failOn) throw new Error("input command failed");
          return {};
        },
        onDetach: {
          addListener(listener) {
            detachListener = listener;
          },
        },
      },
      runtime: { onMessage: { addListener() {} } },
      storage: {
        local: { get: async () => ({}), set: async () => undefined },
        session: {
          get: async () => ({}),
          set: async () => undefined,
        },
      },
      tabs: {
        get: async () => ({ id: 17, active: true, windowId: 2 }),
        sendMessage: async () => undefined,
        onRemoved: { addListener() {} },
        onUpdated: { addListener() {} },
      },
    },
  };
  context.chrome.debugger.emitDetach = () => {
    debuggerAttached = false;
    detachListener?.({ tabId: 17 }, "canceled_by_user");
  };
  vm.createContext(context);
  vm.runInContext(backgroundSource, context, {
    filename: "extension/background.js",
  });
  return { context, operations };
}

test("attaches for a click and detaches after releasing the mouse", async () => {
  const { context, operations } = createHarness();

  const response = await vm.runInContext(
    'clickLobbyPoint(17, { x: 12, y: 34 }, "mode")',
    context,
  );

  assert.equal(response.ok, true);
  assert.deepEqual(operations, [
    "evaluate:17",
    "attach:17",
    "mousePressed:17:buttons=1",
    "mouseReleased:17:buttons=0",
    "detach:17",
  ]);
});

test("detaches an already attached debugger after the click", async () => {
  const { context, operations } = createHarness({ attached: true });

  await vm.runInContext(
    'clickLobbyPoint(17, { x: 12, y: 34 }, "mode")',
    context,
  );

  assert.deepEqual(operations, [
    "evaluate:17",
    "mousePressed:17:buttons=1",
    "mouseReleased:17:buttons=0",
    "detach:17",
  ]);
});

test("detaches when an input command fails", async () => {
  const { context, operations } = createHarness({ failOn: "mouseReleased" });

  await assert.rejects(
    vm.runInContext(
      'clickLobbyPoint(17, { x: 12, y: 34 }, "mode")',
      context,
    ),
    /input command failed/,
  );

  assert.deepEqual(
    operations.slice(-2),
    ["mouseReleased:17:buttons=0", "detach:17"],
  );
  assert.equal(vm.runInContext("activeDebuggerTabs.size", context), 0);
});

test("serializes clicks on one tab and keeps each debugger session separate", async () => {
  let firstPressed;
  const firstPressedPromise = new Promise((resolve) => {
    firstPressed = resolve;
  });
  let releaseFirst;
  const releaseFirstPromise = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let pressCount = 0;
  const { context, operations } = createHarness({
    beforeCommand: async (_method, params) => {
      if (params?.type !== "mousePressed") return;
      pressCount += 1;
      if (pressCount === 1) {
        firstPressed();
        await releaseFirstPromise;
      }
    },
  });

  const first = vm.runInContext(
    'clickLobbyPoint(17, { x: 10, y: 20 }, "mode")',
    context,
  );
  await firstPressedPromise;
  const second = vm.runInContext(
    'clickLobbyPoint(17, { x: 30, y: 40 }, "other")',
    context,
  );
  await Promise.resolve();
  await Promise.resolve();

  assert.deepEqual(operations, [
    "evaluate:17",
    "attach:17",
    "mousePressed:17:buttons=1",
  ]);

  releaseFirst();
  await Promise.all([first, second]);
  assert.deepEqual(operations, [
    "evaluate:17",
    "attach:17",
    "mousePressed:17:buttons=1",
    "mouseReleased:17:buttons=0",
    "detach:17",
    "evaluate:17",
    "attach:17",
    "mousePressed:17:buttons=1",
    "mouseReleased:17:buttons=0",
    "detach:17",
  ]);
});

test("keeps the 700 ms rate limit for repeated clicks of the same kind", async () => {
  const { context, operations } = createHarness();

  await vm.runInContext(
    'clickLobbyPoint(17, { x: 10, y: 20 }, "mode")',
    context,
  );
  const skipped = await vm.runInContext(
    'clickLobbyPoint(17, { x: 10, y: 20 }, "mode")',
    context,
  );

  assert.equal(skipped.skipped, true);
  assert.equal(operations.filter((item) => item === "attach:17").length, 1);
  assert.equal(operations.filter((item) => item === "detach:17").length, 1);
});

test("keeps the click result when the debugger was already detached", async () => {
  const { context } = createHarness({
    detachError: new Error("Debugger is not attached to the tab"),
  });

  const response = await vm.runInContext(
    'clickLobbyPoint(17, { x: 12, y: 34 }, "mode")',
    context,
  );

  assert.equal(response.ok, true);
});

test("cleans up when the user cancels the debugger during a click", async () => {
  let harness;
  harness = createHarness({
    attached: true,
    beforeCommand: async (_method, params) => {
      if (params?.type !== "mousePressed") return;
      harness.context.chrome.debugger.emitDetach();
      throw new Error("target closed");
    },
  });

  await assert.rejects(
    vm.runInContext(
      'clickLobbyPoint(17, { x: 12, y: 34 }, "mode")',
      harness.context,
    ),
    /target closed/,
  );
  assert.equal(
    vm.runInContext("activeDebuggerTabs.size", harness.context),
    0,
  );
});
