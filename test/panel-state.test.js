import assert from "node:assert/strict";
import test from "node:test";

await import("../extension/panel-state.js");

const {
  clampPanelPosition,
  normalizePanelState,
  normalizeRefreshInterval,
  shouldDisableAutoRefreshAfterRefresh,
  shouldRescheduleAutoRefreshAfterRefresh,
  shouldTryModeSwitch,
} = globalThis.SanGuoShaPanelState;

test("normalizes saved panel state without trusting malformed values", () => {
  assert.deepEqual(normalizePanelState(null), {
    left: null,
    top: null,
    collapsed: false,
  });
  assert.deepEqual(
    normalizePanelState({ left: "120", top: "invalid", collapsed: 1 }),
    {
      left: 120,
      top: null,
      collapsed: true,
    },
  );
});

test("keeps at least eight pixels of the panel inside the viewport", () => {
  const clamped = clampPanelPosition({
    left: 900,
    top: -20,
    panelWidth: 265,
    panelHeight: 150,
    viewportWidth: 800,
    viewportHeight: 600,
  });

  assert.deepEqual(clamped, { left: 792, top: 8 });
});

test("clamps panel coordinates to the visible viewport", () => {
  const clamped = clampPanelPosition({
    left: 500,
    top: 480,
    panelWidth: 200,
    panelHeight: 100,
    viewportWidth: 640,
    viewportHeight: 520,
  });

  assert.deepEqual(clamped, { left: 500, top: 480 });
});

test("limits automatic refresh interval to five through fifteen seconds", () => {
  assert.equal(normalizeRefreshInterval(undefined), 5);
  assert.equal(normalizeRefreshInterval(1), 5);
  assert.equal(normalizeRefreshInterval(5), 5);
  assert.equal(normalizeRefreshInterval(11.6), 12);
  assert.equal(normalizeRefreshInterval(20), 15);
});

test("disables automatic refresh only after an automatic run finds rooms", () => {
  assert.equal(
    shouldDisableAutoRefreshAfterRefresh({
      trigger: "auto",
      autoRefreshEnabled: true,
      matchingRoomCount: 1,
    }),
    true,
  );
  assert.equal(
    shouldDisableAutoRefreshAfterRefresh({
      trigger: "auto",
      autoRefreshEnabled: true,
      matchingRoomCount: 0,
    }),
    false,
  );
  assert.equal(
    shouldDisableAutoRefreshAfterRefresh({
      trigger: "auto",
      autoRefreshEnabled: true,
    }),
    false,
  );
  assert.equal(
    shouldDisableAutoRefreshAfterRefresh({
      trigger: "manual",
      autoRefreshEnabled: true,
      matchingRoomCount: 2,
    }),
    false,
  );
  assert.equal(
    shouldDisableAutoRefreshAfterRefresh({
      trigger: "auto",
      autoRefreshEnabled: false,
      matchingRoomCount: 1,
    }),
    false,
  );
});

test("reschedules after refresh whenever automatic refresh remains enabled", () => {
  assert.equal(
    shouldRescheduleAutoRefreshAfterRefresh({
      trigger: "auto",
      autoRefreshEnabled: true,
      matchingRoomCount: 0,
    }),
    true,
  );
  assert.equal(
    shouldRescheduleAutoRefreshAfterRefresh({
      trigger: "manual",
      autoRefreshEnabled: true,
      matchingRoomCount: 2,
    }),
    true,
  );
  assert.equal(
    shouldRescheduleAutoRefreshAfterRefresh({
      trigger: "auto",
      autoRefreshEnabled: true,
      matchingRoomCount: 1,
    }),
    false,
  );
  assert.equal(
    shouldRescheduleAutoRefreshAfterRefresh({
      trigger: "manual",
      autoRefreshEnabled: false,
      matchingRoomCount: 0,
    }),
    false,
  );
});

test("tries a mode switch only when non-empty rooms clearly show another mode", () => {
  assert.equal(shouldTryModeSwitch([], "身份标准"), false);
  assert.equal(
    shouldTryModeSwitch([{ name: "" }, { name: "   " }], "身份标准"),
    false,
  );
  assert.equal(
    shouldTryModeSwitch([{ name: "身份标准" }], "身份标准"),
    false,
  );
  assert.equal(
    shouldTryModeSwitch([{ name: "身份标准" }, { name: "国战" }], "身份标准"),
    false,
  );
  assert.equal(
    shouldTryModeSwitch([{ name: "国战" }], "身份标准"),
    true,
  );
  assert.equal(shouldTryModeSwitch(null, "身份标准"), false);
  assert.equal(shouldTryModeSwitch([{ name: "国战" }], ""), false);
});
