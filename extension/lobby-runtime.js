(function initializeLobbyRuntime() {
  "use strict";

  const BRIDGE_PREFIX = "__SGS_ROOMS_HELPER_V2__";
  const PROTOCOL_VERSION = 2;
  const MAIN_STATE_ATTR = "data-sgs-rooms-helper-main";
  const MAIN_ERROR_ATTR = "data-sgs-rooms-helper-main-error";
  const BOOT_KEY = "__sanGuoShaRoomsHelperRuntime";
  const TABLE_LIST_EVENT = "GET_TABLELIST";
  const markerProperty = "__sanGuoShaRoomsHighlight";

  function rootElement() {
    return document.documentElement || document;
  }

  function post(message) {
    try {
      window.postMessage(
        BRIDGE_PREFIX + JSON.stringify({ v: PROTOCOL_VERSION, ...message }),
        "*",
      );
    } catch {
      // The page may be tearing down; there is nowhere left to report.
    }
  }

  function parseMessage(raw) {
    if (typeof raw !== "string" || !raw.startsWith(BRIDGE_PREFIX)) return null;
    try {
      const message = JSON.parse(raw.slice(BRIDGE_PREFIX.length));
      if (!message || message.v !== PROTOCOL_VERSION) return null;
      if (typeof message.kind !== "string") return null;
      return message;
    } catch {
      return null;
    }
  }

  function reportStartupError(stage, error) {
    const message = String(error?.message || error || "未知错误").slice(0, 300);
    const at = Date.now();
    try {
      const root = rootElement();
      root.setAttribute(MAIN_STATE_ATTR, "error");
      root.setAttribute(MAIN_ERROR_ATTR, JSON.stringify({ stage, message, at }));
    } catch {
      // The DOM may not be ready yet; the message below is the fallback.
    }
    post({ kind: "startupError", stage, message, at });
  }

  try {
    if (globalThis[BOOT_KEY]?.isReady) {
      post({ kind: "hello", at: Date.now(), already: true });
      return;
    }

    const data = globalThis.SanGuoShaLobbyData;
    if (!data) {
      reportStartupError("data", "大厅数据脚本没有加载");
      return;
    }

    let adapter = null;
    let subscribedManager = null;
    let renderEnabled = false;
    let thresholdSeconds = 15;
    let filterSettings = data.DEFAULT_FILTERS;
    let fallbackTimer = null;
    let localPollTimer = null;
    let eventPublishQueued = false;
    let holdPublishUntil = 0;
    let holdPublishTimer = null;
    const listenerContext = {};

    function unsubscribe() {
      if (subscribedManager?.Ged?.off) {
        subscribedManager.Ged.off(
          TABLE_LIST_EVENT,
          listenerContext,
          handleTableList,
        );
      }
      subscribedManager = null;
    }

    function stopLocalPolling() {
      if (localPollTimer) clearInterval(localPollTimer);
      localPollTimer = null;
    }

    function startLocalPolling() {
      if (localPollTimer) return;
      localPollTimer = setInterval(() => {
        if (renderEnabled) publish();
      }, 250);
    }

    function clearHighlights() {
      for (const row of adapter?.rows || []) {
        const marker = row?.[markerProperty];
        if (!marker) continue;
        try {
          if (row.removeChild) row.removeChild(marker);
          if (!marker.destroyed) marker.destroy();
        } catch {
          // The game may already have recycled this row.
        }
        try {
          delete row[markerProperty];
        } catch {
          row[markerProperty] = null;
        }
      }
    }

    function ensureMarker(row) {
      if (row?.[markerProperty] && !row[markerProperty].destroyed) {
        return row[markerProperty];
      }
      if (!window.Laya?.Sprite) return null;
      const marker = new window.Laya.Sprite();
      marker.name = "rooms-helper-highlight";
      marker.mouseEnabled = false;
      marker.mouseThrough = true;
      marker.zOrder = 99999;
      marker[markerProperty] = true;
      row[markerProperty] = marker;
      if (typeof row.addChild === "function") row.addChild(marker);
      return marker;
    }

    function renderHighlights(snapshot) {
      if (!renderEnabled || !adapter) return;
      const eligibleIds = new Set(
        snapshot.highlights.map((room) => room.tableId),
      );
      for (const row of adapter.rows) {
        const tableId = String(row?.tableInfo?.TableID ?? "");
        const eligible = row?.visible && eligibleIds.has(tableId);
        const marker = eligible ? ensureMarker(row) : row?.[markerProperty];
        if (!marker || marker.destroyed) continue;
        marker.visible = eligible;
        if (!eligible) continue;
        marker.graphics.clear();
        marker.graphics.drawRect(
          0,
          0,
          Math.max(1, Number(row.width) || 1),
          Math.max(1, Number(row.height) || 1),
          "rgba(80,210,120,0.13)",
          "rgba(82,221,128,0.95)",
          2,
        );
      }
    }

    function publish() {
      if (!adapter) {
        post({
          kind: "update",
          snapshot: {
            available: false,
            roomCount: 0,
            rooms: [],
            highlights: [],
          },
        });
        return null;
      }
      const snapshot = data.buildSnapshot(adapter, {
        thresholdSeconds,
        filters: filterSettings,
      });
      snapshot.source = "runtime";
      snapshot.waitingOnly = Boolean(
        adapter.windowObject.isWaitCheckBox?.selected,
      );
      renderHighlights(snapshot);
      post({ kind: "update", snapshot });
      return snapshot;
    }

    function handleTableList() {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      const holdMs = holdPublishUntil - Date.now();
      if (holdMs > 0) {
        if (!holdPublishTimer) {
          holdPublishTimer = setTimeout(() => {
            holdPublishTimer = null;
            if (fallbackTimer) {
              clearTimeout(fallbackTimer);
              fallbackTimer = null;
            }
            publish();
          }, holdMs);
        }
        return;
      }
      if (eventPublishQueued) return;
      eventPublishQueued = true;
      queueMicrotask(() => {
        eventPublishQueued = false;
        publish();
      });
    }

    function subscribe(nextAdapter) {
      if (subscribedManager === nextAdapter.manager) return true;
      unsubscribe();
      const nextDispatcher = nextAdapter.manager.Ged;
      if (!nextDispatcher?.on) return false;
      nextDispatcher.on(TABLE_LIST_EVENT, listenerContext, handleTableList);
      subscribedManager = nextAdapter.manager;
      return true;
    }

    function discover() {
      const next = data.findAdapter(window.Laya?.stage);
      if (!next) return null;
      if (adapter?.windowObject !== next.windowObject) clearHighlights();
      adapter = next;
      if (subscribe(next)) stopLocalPolling();
      else startLocalPolling();
      return next;
    }

    async function ensureWaitingFilter() {
      const windowObject = adapter.windowObject;
      const manager = adapter.manager;
      const modeId =
        Number(windowObject.modeId) || Number(window.V2t?.GetModeType?.());
      const groupId =
        Number(windowObject.groupId) || Number(window.V2t?.GetGroupID?.());
      const checkbox = windowObject.isWaitCheckBox;
      if (!checkbox) {
        manager.EnterPageReq?.(modeId, groupId);
        return;
      }
      if (!checkbox.selected) {
        checkbox.selected = true;
        if (typeof windowObject.onChangeHandler === "function") {
          windowObject.onChangeHandler();
          return;
        }
        manager.EnterPageReq?.(modeId, groupId);
        return;
      }
      if (typeof windowObject.onChangeHandler !== "function") {
        manager.EnterPageReq?.(modeId, groupId);
        return;
      }

      holdPublishUntil = Date.now() + 750;
      checkbox.selected = false;
      windowObject.onChangeHandler();
      await new Promise((resolve) => setTimeout(resolve, 200));
      checkbox.selected = true;
      windowObject.onChangeHandler();
    }

    function response(id, payload) {
      post({ kind: "response", id, ...payload });
    }

    async function handleCommand(detail) {
      if (!detail || typeof detail.id !== "string") return;
      const type = detail.command;
      try {
        if (type === "refresh") {
          if (!discover()) {
            response(detail.id, {
              ok: false,
              error: "没有找到大厅房间列表",
            });
            return;
          }
          renderEnabled = true;
          if (holdPublishTimer) {
            clearTimeout(holdPublishTimer);
            holdPublishTimer = null;
          }
          holdPublishUntil = 0;
          await ensureWaitingFilter();
          const snapshot = data.buildSnapshot(adapter, {
            thresholdSeconds,
            filters: filterSettings,
          });
          snapshot.source = "runtime";
          renderHighlights(snapshot);
          if (fallbackTimer) clearTimeout(fallbackTimer);
          fallbackTimer = setTimeout(() => {
            fallbackTimer = null;
            publish();
          }, 900);
          response(detail.id, { ok: true, snapshot });
          return;
        }
        if (type === "setSettings") {
          thresholdSeconds = Math.max(
            1,
            Number(detail.settings?.thresholdSeconds) || thresholdSeconds,
          );
          filterSettings = data.normalizeFilters(detail.settings?.filters);
          discover();
          const snapshot = publish();
          response(detail.id, { ok: true, snapshot });
          return;
        }
        if (type === "stopRender") {
          renderEnabled = false;
          stopLocalPolling();
          clearHighlights();
          unsubscribe();
          adapter = null;
          response(detail.id, { ok: true });
          return;
        }
        if (type === "refreshAudio") {
          const audio = globalThis.SanGuoShaAudioControl;
          if (typeof audio?.refreshAudio !== "function") {
            response(detail.id, {
              ok: false,
              error: "音量刷新脚本没有加载，请刷新游戏页面",
            });
            return;
          }
          const result = await audio.refreshAudio();
          response(detail.id, { ok: true, audio: result });
          return;
        }
        response(detail.id, { ok: false, error: "未知的大厅命令" });
      } catch (error) {
        response(detail.id, {
          ok: false,
          error: error?.message || "大厅命令执行失败",
        });
      }
    }

    window.addEventListener("message", (event) => {
      if (event.source !== window) return;
      const message = parseMessage(event.data);
      if (!message) return;
      if (message.kind === "ping") {
        if (typeof message.id !== "string") return;
        post({ kind: "pong", id: message.id, at: Date.now() });
        return;
      }
      if (message.kind === "command") {
        handleCommand(message).catch((error) => {
          response(message.id, {
            ok: false,
            error: error?.message || "大厅命令执行失败",
          });
        });
      }
    });
    window.addEventListener("pagehide", () => {
      renderEnabled = false;
      stopLocalPolling();
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
      if (holdPublishTimer) {
        clearTimeout(holdPublishTimer);
        holdPublishTimer = null;
      }
      clearHighlights();
      unsubscribe();
    });

    const root = rootElement();
    root.setAttribute(MAIN_STATE_ATTR, "ready");
    root.removeAttribute(MAIN_ERROR_ATTR);
    globalThis[BOOT_KEY] = { isReady: true, version: PROTOCOL_VERSION };
    post({ kind: "hello", at: Date.now() });
  } catch (error) {
    reportStartupError("runtime", error);
  }
})();
