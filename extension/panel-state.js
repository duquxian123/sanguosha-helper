(function initializePanelState(global) {
  "use strict";

  const MIN_VISIBLE_PX = 8;
  const DEFAULT_REFRESH_INTERVAL_SECONDS = 5;
  const MIN_REFRESH_INTERVAL_SECONDS = 5;
  const MAX_REFRESH_INTERVAL_SECONDS = 15;

  function finiteOrNull(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function normalizePanelState(rawState) {
    return {
      left: finiteOrNull(rawState?.left),
      top: finiteOrNull(rawState?.top),
      collapsed: Boolean(rawState?.collapsed),
    };
  }

  function clampPanelPosition({
    left,
    top,
    panelWidth,
    panelHeight,
    viewportWidth,
    viewportHeight,
    margin = MIN_VISIBLE_PX,
  }) {
    const safeViewportWidth = Math.max(0, Number(viewportWidth) || 0);
    const safeViewportHeight = Math.max(0, Number(viewportHeight) || 0);
    const safePanelWidth = Math.max(1, Number(panelWidth) || 1);
    const safePanelHeight = Math.max(1, Number(panelHeight) || 1);
    const safeMargin = Math.max(0, Number(margin) || 0);
    const maxLeft = Math.max(safeMargin, safeViewportWidth - safeMargin);
    const maxTop = Math.max(safeMargin, safeViewportHeight - safeMargin);

    return {
      left: Math.min(
        Math.max(safeMargin, Number(left) || 0),
        Math.max(safeMargin, maxLeft),
      ),
      top: Math.min(
        Math.max(safeMargin, Number(top) || 0),
        Math.max(safeMargin, maxTop),
      ),
    };
  }

  function normalizeRefreshInterval(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return DEFAULT_REFRESH_INTERVAL_SECONDS;
    return Math.min(
      MAX_REFRESH_INTERVAL_SECONDS,
      Math.max(MIN_REFRESH_INTERVAL_SECONDS, Math.round(number)),
    );
  }

  function shouldDisableAutoRefreshAfterRefresh({
    trigger,
    autoRefreshEnabled,
    matchingRoomCount,
  } = {}) {
    const count = Number(matchingRoomCount);
    return (
      trigger === "auto" &&
      Boolean(autoRefreshEnabled) &&
      Number.isFinite(count) &&
      count > 0
    );
  }

  function shouldRescheduleAutoRefreshAfterRefresh(options = {}) {
    return (
      Boolean(options.autoRefreshEnabled) &&
      !shouldDisableAutoRefreshAfterRefresh(options)
    );
  }

  function shouldTryModeSwitch(rooms, targetMode) {
    if (!Array.isArray(rooms) || typeof targetMode !== "string") return false;
    const mode = targetMode.trim();
    if (!mode) return false;
    const names = rooms
      .map((room) => room?.name)
      .filter((name) => typeof name === "string")
      .map((name) => name.trim())
      .filter(Boolean);
    return names.length > 0 && !names.some((name) => name.includes(mode));
  }

  global.SanGuoShaPanelState = Object.freeze({
    DEFAULT_REFRESH_INTERVAL_SECONDS,
    MAX_REFRESH_INTERVAL_SECONDS,
    MIN_REFRESH_INTERVAL_SECONDS,
    MIN_VISIBLE_PX,
    clampPanelPosition,
    normalizeRefreshInterval,
    normalizePanelState,
    shouldDisableAutoRefreshAfterRefresh,
    shouldRescheduleAutoRefreshAfterRefresh,
    shouldTryModeSwitch,
  });
})(globalThis);
