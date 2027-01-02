(function initializeLobbyData(global) {
  "use strict";

  function finiteNumberOrNull(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "string" && value.trim() === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function cleanText(value) {
    return String(value ?? "")
      .replace(/\s+/g, " ")
      .trim();
  }

  const DEFAULT_FILTERS = Object.freeze({
    playerMin: 1,
    playerMax: 8,
    seatMode: "random",
    password: "any",
    chat: "any",
    items: "any",
  });
  const FILTER_VALUES = Object.freeze({
    seatMode: new Set(["any", "random", "fixed", "team"]),
    password: new Set(["any", "none", "has"]),
    chat: new Set(["any", "allowed", "forbidden"]),
    items: new Set(["any", "allowed", "banned"]),
  });
  // Game room attribute RandSeat: 1 随机模式, 2 固定模式, 3 团队模式, 4-7 其他玩法模式.
  const SEAT_MODE_VALUES = Object.freeze({
    random: 1,
    fixed: 2,
    team: 3,
  });
  const MIN_PLAYERS = 1;
  const MAX_PLAYERS = 8;

  function clampPlayerCount(value, fallback) {
    const number = finiteNumberOrNull(value);
    if (number === null) return fallback;
    return Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Math.round(number)));
  }

  function childNodes(node) {
    if (Array.isArray(node?._children)) return node._children;
    if (Array.isArray(node?.children)) return node.children;
    if (typeof node?.numChildren === "number" && typeof node?.getChildAt === "function") {
      return Array.from(
        { length: node.numChildren },
        (_, index) => node.getChildAt(index),
      );
    }
    return [];
  }

  function findAdapter(root) {
    if (!root) return null;
    const stack = [root];
    const visited = new Set();
    let best = null;
    let bestScore = -1;
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object" || visited.has(node)) continue;
      visited.add(node);
      if (
        Array.isArray(node.roomUIS) &&
        node.hallManager &&
        (Array.isArray(node.hallManager.tableList) ||
          typeof node.hallManager.EnterPageReq === "function")
      ) {
        const candidate = {
          windowObject: node,
          manager: node.hallManager,
          rows: node.roomUIS,
        };
        const score =
          (node.visible === false ? 0 : 1000) +
          node.roomUIS.filter((row) => row?.visible).length * 10 +
          (Array.isArray(node.hallManager.tableList)
            ? node.hallManager.tableList.length
            : 0);
        if (score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
      const children = childNodes(node);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        stack.push(children[index]);
      }
    }
    return best;
  }

  function roomFromTable(table) {
    const stats = finiteNumberOrNull(table?.TableNowStats);
    const seconds = finiteNumberOrNull(table?.TableGameTimer);
    const currentPlayers = finiteNumberOrNull(table?.TableNowPlayer);
    const maxPlayers = finiteNumberOrNull(table?.TableMaxPlayer);
    const hasPassword =
      typeof table?.HasPass === "boolean" ? table.HasPass : null;
    const forbidChat =
      typeof table?.ForbidChat === "boolean" ? table.ForbidChat : null;
    const banItem =
      typeof table?.IsBanItem === "boolean" ? table.IsBanItem : null;
    const seatMode = finiteNumberOrNull(table?.RandSeat ?? table?.randSeat);
    return {
      tableId: cleanText(table?.TableID ?? table?.id),
      name: cleanText(table?.TableName ?? table?.Name ?? table?.name),
      seconds,
      currentPlayers,
      maxPlayers,
      seatMode,
      status: stats === 1 ? "等待中" : stats === null ? "未知" : "游戏中",
      full:
        Number.isInteger(currentPlayers) && Number.isInteger(maxPlayers)
          ? currentPlayers >= maxPlayers
          : null,
      hasPassword,
      forbidChat,
      banItem,
    };
  }

  function normalizeFilters(rawFilters = {}) {
    const filters = Object.fromEntries(
      Object.entries(DEFAULT_FILTERS).map(([key, fallback]) => {
        const value = rawFilters?.[key];
        if (FILTER_VALUES[key]) {
          return [key, FILTER_VALUES[key].has(value) ? value : fallback];
        }
        return [key, value];
      }),
    );
    filters.playerMin = clampPlayerCount(
      rawFilters?.playerMin,
      DEFAULT_FILTERS.playerMin,
    );
    filters.playerMax = clampPlayerCount(
      rawFilters?.playerMax,
      DEFAULT_FILTERS.playerMax,
    );
    if (filters.playerMin > filters.playerMax) {
      filters.playerMin = filters.playerMax;
    }
    return filters;
  }

  function hasActiveExtraFilters(rawFilters = {}) {
    const filters = normalizeFilters(rawFilters);
    return (
      filters.playerMin !== DEFAULT_FILTERS.playerMin ||
      filters.playerMax !== DEFAULT_FILTERS.playerMax ||
      filters.seatMode !== DEFAULT_FILTERS.seatMode ||
      filters.password !== "any" ||
      filters.chat !== "any" ||
      filters.items !== "any"
    );
  }

  function matchesFilters(room, rawSettings = {}) {
    const thresholdSeconds =
      typeof rawSettings === "number"
        ? rawSettings
        : Number(rawSettings.thresholdSeconds ?? 15);
    const filters =
      typeof rawSettings === "number"
        ? DEFAULT_FILTERS
        : normalizeFilters(rawSettings.filters);
    if (
      room.status !== "等待中" ||
      !Number.isFinite(room.seconds) ||
      room.seconds > thresholdSeconds
    ) {
      return false;
    }
    if (
      !Number.isInteger(room.currentPlayers) ||
      room.currentPlayers < filters.playerMin ||
      room.currentPlayers > filters.playerMax
    ) {
      return false;
    }
    if (filters.seatMode !== "any") {
      if (room.seatMode !== SEAT_MODE_VALUES[filters.seatMode]) return false;
    }
    if (filters.password !== "any") {
      if (room.hasPassword === null) return false;
      if (filters.password === "none" && room.hasPassword) return false;
      if (filters.password === "has" && !room.hasPassword) return false;
    }
    if (filters.chat !== "any") {
      if (room.forbidChat === null) return false;
      if (filters.chat === "allowed" && room.forbidChat) return false;
      if (filters.chat === "forbidden" && !room.forbidChat) return false;
    }
    if (filters.items !== "any") {
      if (room.banItem === null) return false;
      if (filters.items === "allowed" && room.banItem) return false;
      if (filters.items === "banned" && !room.banItem) return false;
    }
    return true;
  }

  function isEligible(room, settings) {
    return matchesFilters(room, settings);
  }

  function buildSnapshot(adapter, rawSettings = {}) {
    const settings =
      typeof rawSettings === "number"
        ? { thresholdSeconds: rawSettings, filters: DEFAULT_FILTERS }
        : {
            thresholdSeconds: Number(rawSettings.thresholdSeconds ?? 15),
            filters: normalizeFilters(rawSettings.filters),
          };
    if (!adapter?.manager || !adapter?.windowObject) {
      return {
        available: false,
        roomCount: 0,
        rooms: [],
      };
    }
    const tableList = Array.isArray(adapter.manager.tableList)
      ? adapter.manager.tableList
      : [];
    const rooms = tableList
      .map(roomFromTable)
      .filter((room) => room.tableId)
      .map((room) => ({
        ...room,
        eligible: isEligible(room, settings),
      }));
    const windowObject = adapter.windowObject;
    return {
      available: true,
      modeId: finiteNumberOrNull(windowObject.modeId),
      groupId: finiteNumberOrNull(windowObject.groupId),
      waitingOnly: Boolean(windowObject.isWaitCheckBox?.selected),
      roomCount: rooms.length,
      rooms,
      highlights: rooms.filter((room) => room.eligible),
    };
  }

  global.SanGuoShaLobbyData = Object.freeze({
    buildSnapshot,
    DEFAULT_FILTERS,
    findAdapter,
    hasActiveExtraFilters,
    isEligible,
    MAX_PLAYERS,
    matchesFilters,
    MIN_PLAYERS,
    normalizeFilters,
    roomFromTable,
  });
})(globalThis);
