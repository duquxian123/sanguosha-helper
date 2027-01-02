(function initializeRoomsHelper() {
  "use strict";

  const ROOT_ID = "san-guo-sha-rooms-helper-root";
  const SETTINGS_KEY = "roomsHelperSettings";
  const PANEL_STATE_KEY = "roomsHelperPanelState";
  const DEFAULT_SETTINGS = Object.freeze({
    targetMode: "身份标准",
    thresholdSeconds: 15,
    autoRefreshEnabled: false,
    refreshIntervalSeconds: 5,
    filters: {
      playerMin: 1,
      playerMax: 8,
      seatMode: "random",
      password: "any",
      chat: "any",
      items: "any",
    },
  });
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
  const SEAT_MODE_VALUES = Object.freeze({
    random: 1,
    fixed: 2,
    team: 3,
  });
  const MIN_PLAYERS = 1;
  const MAX_PLAYERS = 8;
  const SETTINGS_SAVE_DELAY_MS = 1000;
  const diagnostics = globalThis.RoomsHelperDiagnostics;
  diagnostics?.log("content.dependencies", {
    panelState: Boolean(globalThis.SanGuoShaPanelState),
    lobbyData: Boolean(globalThis.SanGuoShaLobbyData),
    bridgeClient: Boolean(globalThis.SanGuoShaBridgeClient),
  });
  if (
    !globalThis.SanGuoShaPanelState ||
    !globalThis.SanGuoShaBridgeClient
  ) {
    const failure = document.createElement("div");
    failure.id = ROOT_ID;
    failure.textContent = "房间助手脚本未完整加载，请刷新游戏页面";
    Object.assign(failure.style, {
      position: "fixed",
      right: "16px",
      bottom: "18px",
      zIndex: "2147483647",
      padding: "10px 12px",
      border: "1px solid #b66",
      background: "rgba(24, 12, 12, 0.96)",
      color: "#ffd2d2",
      font: "12px sans-serif",
    });
    document.documentElement.append(failure);
    diagnostics?.log("content.incomplete", {
      panelState: Boolean(globalThis.SanGuoShaPanelState),
      bridgeClient: Boolean(globalThis.SanGuoShaBridgeClient),
    });
    return;
  }
  if (
    document.getElementById(ROOT_ID)
  ) {
    diagnostics?.log("content.already-mounted");
    return;
  }

  const {
    clampPanelPosition,
    normalizePanelState,
    normalizeRefreshInterval,
    shouldDisableAutoRefreshAfterRefresh,
    shouldRescheduleAutoRefreshAfterRefresh,
    shouldTryModeSwitch,
  } =
    globalThis.SanGuoShaPanelState;

  function normalizeFilters(rawFilters = {}) {
    const normalized =
      globalThis.SanGuoShaLobbyData?.normalizeFilters?.(rawFilters);
    if (normalized) return normalized;
    const filters = Object.fromEntries(
      Object.entries(DEFAULT_FILTERS).map(([key, fallback]) => {
        const value = rawFilters?.[key];
        if (FILTER_VALUES[key]) {
          return [key, FILTER_VALUES[key].has(value) ? value : fallback];
        }
        return [key, value];
      }),
    );
    const clamp = (value, fallback) => {
      const number = Number(value);
      if (!Number.isFinite(number)) return fallback;
      return Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, Math.round(number)));
    };
    filters.playerMin = clamp(rawFilters?.playerMin, DEFAULT_FILTERS.playerMin);
    filters.playerMax = clamp(rawFilters?.playerMax, DEFAULT_FILTERS.playerMax);
    if (filters.playerMin > filters.playerMax) {
      filters.playerMin = filters.playerMax;
    }
    return filters;
  }

  function matchesFilters(room, rawSettings = {}) {
    const fallbackMatcher = globalThis.SanGuoShaLobbyData?.matchesFilters;
    if (fallbackMatcher) return fallbackMatcher(room, rawSettings);
    const thresholdSeconds = Number(rawSettings.thresholdSeconds ?? 15);
    const filters = normalizeFilters(rawSettings.filters);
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
  const host = document.createElement("div");
  host.id = ROOT_ID;
  document.documentElement.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; }
    .root {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      pointer-events: none;
      font: 13px/1.45 "Microsoft YaHei UI", "PingFang SC", sans-serif;
    }
    .panel {
      position: fixed;
      right: 12px;
      bottom: 12px;
      display: flex;
      width: min(212px, calc(100vw - 16px));
      max-height: calc(100vh - 20px);
      flex-direction: column;
      overflow: hidden;
      border: 1px solid rgba(203, 168, 94, 0.45);
      border-radius: 4px;
      background: linear-gradient(180deg, #1d1814 0%, #141110 100%);
      box-shadow:
        0 18px 46px rgba(0, 0, 0, 0.58),
        0 0 0 1px rgba(0, 0, 0, 0.65),
        inset 0 1px 0 rgba(243, 221, 166, 0.08);
      color: #ede3ce;
      pointer-events: auto;
      user-select: none;
      transition: width 150ms ease;
    }
    .panel::before {
      content: "";
      position: absolute;
      inset: 3px;
      pointer-events: none;
      background:
        linear-gradient(#c9a45c, #c9a45c) left top / 9px 1px,
        linear-gradient(#c9a45c, #c9a45c) left top / 1px 9px,
        linear-gradient(#c9a45c, #c9a45c) right top / 9px 1px,
        linear-gradient(#c9a45c, #c9a45c) right top / 1px 9px,
        linear-gradient(#c9a45c, #c9a45c) left bottom / 9px 1px,
        linear-gradient(#c9a45c, #c9a45c) left bottom / 1px 9px,
        linear-gradient(#c9a45c, #c9a45c) right bottom / 9px 1px,
        linear-gradient(#c9a45c, #c9a45c) right bottom / 1px 9px;
      background-repeat: no-repeat;
      opacity: 0.5;
    }
    .panel.dragging {
      box-shadow:
        0 22px 60px rgba(0, 0, 0, 0.7),
        0 0 0 1px rgba(201, 164, 92, 0.35);
    }
    .panel-head {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 42px;
      padding: 9px 9px 9px 12px;
      box-sizing: border-box;
      border-bottom: 1px solid rgba(203, 168, 94, 0.22);
      background: linear-gradient(
        95deg,
        rgba(201, 164, 92, 0.16) 0%,
        rgba(201, 164, 92, 0.05) 55%,
        rgba(178, 58, 38, 0.05) 100%
      );
      cursor: grab;
      touch-action: none;
    }
    .panel.dragging .panel-head { cursor: grabbing; }
    .panel.collapsed .panel-head {
      min-height: 38px;
      padding: 7px 7px 7px 12px;
      border-bottom: 0;
    }
    .panel.collapsed .body,
    .panel.collapsed .panel-footer { display: none; }
    .panel-title,
    .panel-actions {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .panel-title { flex: 1; }
    .seal {
      display: inline-grid;
      width: 20px;
      height: 20px;
      flex: 0 0 20px;
      place-items: center;
      border-radius: 3px;
      background: linear-gradient(145deg, #be422b, #9e2f1d);
      box-shadow:
        inset 0 0 0 1px rgba(255, 230, 200, 0.28),
        0 1px 3px rgba(0, 0, 0, 0.45);
      color: #fbebd2;
      font: 700 13px/1 "KaiTi", "STKaiti", "楷体", serif;
    }
    .title {
      overflow: hidden;
      color: #f3dda6;
      font: 700 16px/1.1 "KaiTi", "STKaiti", "楷体", serif;
      letter-spacing: 2px;
      text-overflow: ellipsis;
      text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
      white-space: nowrap;
    }
    .error-dot {
      width: 6px;
      height: 6px;
      flex: 0 0 6px;
      border-radius: 50%;
      background: #e35b45;
      box-shadow: 0 0 0 3px rgba(227, 91, 69, 0.16);
    }
    .error-dot[hidden] { display: none; }
    .collapse {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      width: auto;
      height: 24px;
      box-sizing: border-box;
      padding: 0 8px;
      border: 1px solid rgba(203, 168, 94, 0.42);
      border-radius: 4px;
      background: rgba(201, 164, 92, 0.08);
      color: #e9cc8a;
      font: 11px/1 "Microsoft YaHei UI", sans-serif;
      letter-spacing: 0.5px;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background 120ms ease,
        border-color 120ms ease,
        color 120ms ease;
    }
    .collapse:hover {
      border-color: rgba(243, 221, 166, 0.8);
      background: rgba(201, 164, 92, 0.18);
      color: #fff0c7;
    }
    .collapse:focus-visible,
    .refresh:focus-visible,
    .audio-refresh:focus-visible,
    select:focus-visible,
    input[type="number"]:focus-visible {
      outline: 2px solid #e8c87a;
      outline-offset: 1px;
    }
    .body {
      min-height: 0;
      overflow-y: auto;
      padding: 10px;
      box-sizing: border-box;
    }
    .section-caption {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 7px;
      color: #c4a063;
      font-size: 10.5px;
      letter-spacing: 2px;
      white-space: nowrap;
    }
    .section-caption::after {
      content: "";
      flex: 1;
      height: 1px;
      background: linear-gradient(90deg, rgba(201, 164, 92, 0.28), transparent);
    }
    .filters-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .filter-row {
      display: grid;
      grid-template-columns: 70px minmax(0, 1fr);
      align-items: center;
      gap: 6px;
      min-width: 0;
      margin: 0;
    }
    label.filter-row { cursor: pointer; }
    .filter-row > span:first-child {
      color: #b9af9d;
      font-size: 11.5px;
      white-space: nowrap;
    }
    select {
      width: 100%;
      height: 28px;
      box-sizing: border-box;
      padding: 0 22px 0 8px;
      appearance: none;
      -webkit-appearance: none;
      border: 1px solid rgba(203, 168, 94, 0.24);
      border-radius: 3px;
      outline: none;
      background: #120f0d;
      color: #efe4cb;
      font: 12px "Microsoft YaHei UI", sans-serif;
      cursor: pointer;
      transition: border-color 120ms ease;
    }
    select:hover { border-color: rgba(203, 168, 94, 0.42); }
    option { background: #1c1714; color: #efe4cb; }
    .select-wrap {
      position: relative;
      display: block;
      min-width: 0;
    }
    .select-wrap::after {
      content: "";
      position: absolute;
      top: 50%;
      right: 9px;
      width: 5px;
      height: 5px;
      border-right: 1.5px solid #c9a45c;
      border-bottom: 1.5px solid #c9a45c;
      transform: translateY(-68%) rotate(45deg);
      pointer-events: none;
    }
    input[type="number"] {
      height: 28px;
      box-sizing: border-box;
      border: 1px solid rgba(203, 168, 94, 0.24);
      border-radius: 3px;
      outline: none;
      background: #120f0d;
      color: #f0e4c8;
      font: 12px "Microsoft YaHei UI", sans-serif;
      appearance: textfield;
      -moz-appearance: textfield;
      transition: border-color 120ms ease, background 120ms ease;
    }
    input[type="number"]:hover { border-color: rgba(203, 168, 94, 0.42); }
    input[type="number"]:focus {
      border-color: #d6b267;
      background: #17120f;
    }
    input[type="number"]::-webkit-inner-spin-button,
    input[type="number"]::-webkit-outer-spin-button {
      margin: 0;
      -webkit-appearance: none;
    }
    .num-field {
      position: relative;
      display: inline-block;
      justify-self: end;
      width: 62px;
    }
    .num-field input {
      width: 100%;
      padding: 0 23px 0 6px;
      text-align: right;
    }
    .num-field .unit {
      position: absolute;
      top: 50%;
      right: 7px;
      color: #9c8b6c;
      font-size: 10.5px;
      transform: translateY(-50%);
      pointer-events: none;
    }
    .range-filter {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 4px;
      min-width: 0;
    }
    .range-filter input {
      width: 38px;
      padding: 0 4px;
      text-align: center;
    }
    .range-sep,
    .range-unit {
      color: #9c8b6c;
      font-size: 10.5px;
    }
    .range-unit { margin-left: 1px; }
    .segmented {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 2px;
      padding: 2px;
      border: 1px solid rgba(203, 168, 94, 0.22);
      border-radius: 4px;
      background: #0f0c0b;
    }
    .segmented button {
      min-width: 0;
      height: 23px;
      padding: 0 2px;
      border: 0;
      border-radius: 3px;
      background: transparent;
      color: #928d82;
      font: 11.5px "Microsoft YaHei UI", sans-serif;
      cursor: pointer;
      transition: background 120ms ease, color 120ms ease;
      white-space: nowrap;
    }
    .segmented button:hover {
      background: rgba(201, 164, 92, 0.09);
      color: #e5d4ab;
    }
    .segmented button[aria-pressed="true"] {
      background: linear-gradient(
        180deg,
        rgba(87, 199, 139, 0.26),
        rgba(87, 199, 139, 0.14)
      );
      box-shadow: inset 0 0 0 1px rgba(87, 199, 139, 0.38);
      color: #c6f5d5;
      font-weight: 700;
    }
    .segmented button:focus-visible {
      outline: 2px solid #e8c87a;
      outline-offset: 1px;
    }
    .segmented.segmented-four {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 1px;
    }
    .segmented.segmented-four button {
      padding: 0;
      font-size: 11px;
    }
    .interval-row {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid rgba(203, 168, 94, 0.14);
    }
    .error-banner {
      margin-top: 10px;
      padding: 6px 9px;
      overflow: hidden;
      border: 1px solid rgba(200, 68, 46, 0.26);
      border-left: 3px solid #c8442e;
      border-radius: 3px;
      background: rgba(178, 58, 38, 0.15);
      color: #f4b5a7;
      font-size: 11px;
      line-height: 1.45;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .error-banner[hidden] { display: none; }
    .panel-footer {
      flex: 0 0 auto;
      padding: 8px 4px 7px;
      border-top: 1px solid rgba(203, 168, 94, 0.2);
      background: rgba(11, 9, 8, 0.55);
    }
    .footer-row {
      display: flex;
      align-items: stretch;
      gap: 4px;
    }
    .progress-area {
      display: flex;
      align-items: center;
      gap: 3px;
      flex: 1 1 auto;
      min-width: 0;
      padding: 3px;
      border: 1px solid rgba(87, 199, 139, 0.28);
      border-radius: 5px;
      background: linear-gradient(
        160deg,
        rgba(87, 199, 139, 0.1),
        rgba(18, 15, 13, 0.6)
      );
      transition: border-color 150ms ease, background 150ms ease;
    }
    .progress-ring {
      position: relative;
      width: 28px;
      height: 28px;
      flex: 0 0 28px;
    }
    .progress-ring svg {
      display: block;
      width: 100%;
      height: 100%;
      transform: rotate(-90deg);
    }
    .progress-ring-track,
    .progress-ring-fill {
      fill: none;
      stroke-width: 3.6;
    }
    .progress-ring-track { stroke: rgba(203, 168, 94, 0.18); }
    .progress-ring-fill {
      stroke: #57c78b;
      stroke-linecap: round;
      stroke-dasharray: 100.53;
      stroke-dashoffset: 0;
      filter: drop-shadow(0 0 3px rgba(87, 199, 139, 0.35));
      transition: stroke-dashoffset 120ms linear, stroke 150ms ease;
    }
    .progress-ring-number {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      color: #f5e3b8;
      font: 700 13px/1 Georgia, "Times New Roman", serif;
      font-variant-numeric: tabular-nums;
    }
    .auto-toggle {
      position: relative;
      display: flex;
      align-items: center;
      gap: 3px;
      cursor: pointer;
      white-space: nowrap;
    }
    .auto-toggle input {
      position: absolute;
      top: 50%;
      left: 0;
      width: 1px;
      height: 1px;
      margin: 0;
      opacity: 0;
    }
    .switch-track {
      position: relative;
      display: inline-block;
      width: 30px;
      height: 17px;
      flex: 0 0 30px;
      box-sizing: border-box;
      border: 1px solid rgba(203, 168, 94, 0.3);
      border-radius: 999px;
      background: #241d18;
      transition: background 150ms ease, border-color 150ms ease;
    }
    .switch-thumb {
      position: absolute;
      top: 2px;
      left: 2px;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: #8d7b60;
      transition: transform 150ms ease, background 150ms ease;
    }
    .auto-toggle input:checked + .switch-track {
      border-color: rgba(87, 199, 139, 0.65);
      background: rgba(87, 199, 139, 0.28);
    }
    .auto-toggle input:checked + .switch-track .switch-thumb {
      background: #6ee7a0;
      box-shadow: 0 0 5px rgba(110, 231, 160, 0.5);
      transform: translateX(15px);
    }
    .auto-toggle input:focus-visible + .switch-track {
      outline: 2px solid #e8c87a;
      outline-offset: 2px;
    }
    .auto-toggle-text {
      color: #e3d7be;
      font-size: 12px;
      font-weight: 700;
      line-height: 1.2;
      white-space: nowrap;
    }
    .progress-area.is-paused {
      border-color: rgba(216, 178, 102, 0.36);
      background: linear-gradient(
        160deg,
        rgba(216, 178, 102, 0.1),
        rgba(18, 15, 13, 0.6)
      );
    }
    .progress-area.is-paused .progress-ring-fill {
      stroke: #d8b266;
      filter: drop-shadow(0 0 3px rgba(216, 178, 102, 0.3));
    }
    .progress-area.is-off {
      border-color: rgba(203, 168, 94, 0.14);
      background: rgba(18, 15, 13, 0.5);
    }
    .progress-area.is-off .progress-ring-track { stroke: rgba(140, 130, 112, 0.2); }
    .progress-area.is-off .progress-ring-fill {
      stroke: transparent;
      filter: none;
    }
    .progress-area.is-off .progress-ring-number { color: #6e6454; }
    .progress-area.is-off .auto-toggle-text { color: #8d8270; font-weight: 400; }
    .refresh {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      flex: 0 0 auto;
      min-height: 48px;
      margin: 0;
      padding: 0 4px;
      border: 1px solid #e3c077;
      border-radius: 5px;
      background: linear-gradient(180deg, #dab468 0%, #b4873c 100%);
      box-shadow:
        inset 0 1px 0 rgba(255, 244, 214, 0.4),
        0 2px 8px rgba(0, 0, 0, 0.32);
      color: #261a08;
      font: 700 13px/1 "Microsoft YaHei UI", sans-serif;
      letter-spacing: 0.5px;
      cursor: pointer;
      transition: filter 120ms ease, transform 80ms ease, opacity 120ms ease;
      white-space: nowrap;
    }
    .refresh:hover:not(:disabled) { filter: brightness(1.08); }
    .refresh:active:not(:disabled) { transform: translateY(1px); }
    .refresh:disabled {
      cursor: wait;
      opacity: 0.8;
    }
    .refresh:disabled::before {
      content: "";
      width: 11px;
      height: 11px;
      flex: 0 0 11px;
      box-sizing: border-box;
      border: 1.5px solid rgba(38, 26, 8, 0.3);
      border-top-color: #261a08;
      border-radius: 50%;
      animation: sgs-refresh-spin 0.8s linear infinite;
    }
    @keyframes sgs-refresh-spin {
      to { transform: rotate(360deg); }
    }
    .audio-refresh {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      width: 100%;
      min-height: 32px;
      margin: 6px 0 0;
      padding: 0 8px;
      box-sizing: border-box;
      border: 1px solid rgba(203, 168, 94, 0.46);
      border-radius: 5px;
      background: linear-gradient(180deg, #3a2d20 0%, #221a14 100%);
      box-shadow:
        inset 0 1px 0 rgba(243, 221, 166, 0.12),
        0 1px 4px rgba(0, 0, 0, 0.32);
      color: #e9cc8a;
      font: 700 12px/1 "Microsoft YaHei UI", sans-serif;
      letter-spacing: 1px;
      white-space: nowrap;
      cursor: pointer;
      transition:
        border-color 120ms ease,
        color 120ms ease,
        filter 120ms ease,
        transform 80ms ease,
        opacity 120ms ease;
    }
    .audio-refresh:hover:not(:disabled) {
      border-color: rgba(243, 221, 166, 0.8);
      color: #fff0c7;
      filter: brightness(1.12);
    }
    .audio-refresh:active:not(:disabled) { transform: translateY(1px); }
    .audio-refresh:disabled {
      cursor: default;
      opacity: 0.78;
    }
    .audio-refresh.is-busy:disabled { cursor: wait; }
    .audio-refresh.is-busy::before {
      content: "";
      width: 11px;
      height: 11px;
      flex: 0 0 11px;
      box-sizing: border-box;
      border: 1.5px solid rgba(233, 204, 138, 0.28);
      border-top-color: #e9cc8a;
      border-radius: 50%;
      animation: sgs-refresh-spin 0.8s linear infinite;
    }
    .audio-refresh.is-success:disabled {
      border-color: rgba(87, 199, 139, 0.55);
      background: linear-gradient(
        180deg,
        rgba(87, 199, 139, 0.2) 0%,
        rgba(30, 28, 20, 0.94) 100%
      );
      color: #c6f5d5;
      opacity: 1;
    }
    .footer-meta {
      display: flex;
      justify-content: flex-end;
      margin-top: 6px;
      margin-right: 3px;
      color: #77684f;
      font-size: 9.5px;
      letter-spacing: 0.5px;
    }
    @media (prefers-reduced-motion: reduce) {
      .panel,
      .collapse,
      .refresh,
      .audio-refresh,
      .progress-ring-fill,
      .progress-area,
      .switch-track,
      .switch-thumb,
      .segmented button {
        transition: none;
      }
      .refresh:disabled::before,
      .audio-refresh.is-busy::before { animation: none; }
    }
  `;

  const root = document.createElement("div");
  root.className = "root";
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.innerHTML = `
    <div class="panel-head" data-drag-handle>
      <div class="panel-title">
        <span class="seal" aria-hidden="true">监</span>
        <span class="title">房间监控</span>
        <span class="error-dot" data-error-dot hidden title="出现错误"></span>
      </div>
      <div class="panel-actions">
        <button
          class="collapse"
          type="button"
          data-collapse
          aria-expanded="true"
          aria-label="收起房间监控"
          title="收缩"
        >收缩</button>
      </div>
    </div>
    <div class="body">
      <div class="section-caption">筛选条件</div>
      <div class="filters-grid">
        <label class="filter-row">
          <span>玩法</span>
          <span class="select-wrap">
            <select data-target-mode>
              <option value="身份标准">身份标准</option>
            </select>
          </span>
        </label>
        <label class="filter-row">
          <span>最大出手时间</span>
          <span class="num-field">
            <input
              data-threshold
              type="number"
              min="1"
              max="99"
              step="1"
              aria-label="最大出手时间"
            />
            <span class="unit" aria-hidden="true">秒</span>
          </span>
        </label>
        <label class="filter-row">
          <span>人数</span>
          <span class="range-filter" role="group" aria-label="当前人数筛选">
            <input data-player-min type="number" min="1" max="8" step="1" aria-label="最少人数" />
            <span class="range-sep">至</span>
            <input data-player-max type="number" min="1" max="8" step="1" aria-label="最多人数" />
            <span class="range-unit">人</span>
          </span>
        </label>
        <div class="filter-row">
          <span>座位模式</span>
          <div class="segmented segmented-four" role="group" aria-label="座位模式筛选">
            <button type="button" data-filter="seatMode" data-value="any" aria-pressed="false">不限</button>
            <button type="button" data-filter="seatMode" data-value="random" aria-pressed="true">随机</button>
            <button type="button" data-filter="seatMode" data-value="fixed" aria-pressed="false">固定</button>
            <button type="button" data-filter="seatMode" data-value="team" aria-pressed="false">团队</button>
          </div>
        </div>
        <div class="filter-row">
          <span>密码</span>
          <div class="segmented" role="group" aria-label="密码筛选">
            <button type="button" data-filter="password" data-value="any" aria-pressed="true">不限</button>
            <button type="button" data-filter="password" data-value="none" aria-pressed="false">无</button>
            <button type="button" data-filter="password" data-value="has" aria-pressed="false">有</button>
          </div>
        </div>
        <div class="filter-row">
          <span>禁聊</span>
          <div class="segmented" role="group" aria-label="禁聊筛选">
            <button type="button" data-filter="chat" data-value="any" aria-pressed="true">不限</button>
            <button type="button" data-filter="chat" data-value="allowed" aria-pressed="false">允许</button>
            <button type="button" data-filter="chat" data-value="forbidden" aria-pressed="false">禁止</button>
          </div>
        </div>
        <div class="filter-row">
          <span>道具</span>
          <div class="segmented" role="group" aria-label="道具筛选">
            <button type="button" data-filter="items" data-value="any" aria-pressed="true">不限</button>
            <button type="button" data-filter="items" data-value="allowed" aria-pressed="false">允许</button>
            <button type="button" data-filter="items" data-value="banned" aria-pressed="false">禁用</button>
          </div>
        </div>
      </div>
      <label class="filter-row interval-row" title="自动刷新的间隔，5～15 秒">
        <span>刷新间隔</span>
        <span class="num-field">
          <input
            data-refresh-interval
            type="number"
            min="5"
            max="15"
            step="1"
            aria-label="自动刷新间隔（秒）"
          />
          <span class="unit" aria-hidden="true">秒</span>
        </span>
      </label>
      <div class="error-banner" data-error role="status" aria-live="polite" hidden></div>
    </div>
    <div class="panel-footer">
      <div class="footer-row">
        <div class="progress-area" data-progress-area>
          <span
            class="progress-ring"
            data-progress
            role="progressbar"
            aria-label="自动刷新倒计时"
            aria-valuemin="0"
            aria-valuemax="5"
            aria-valuenow="5"
          >
            <svg viewBox="0 0 40 40" focusable="false" aria-hidden="true">
              <circle class="progress-ring-track" cx="20" cy="20" r="16"></circle>
              <circle
                class="progress-ring-fill"
                data-progress-fill
                cx="20"
                cy="20"
                r="16"
              ></circle>
            </svg>
            <span class="progress-ring-number" data-progress-seconds>5</span>
          </span>
          <label class="auto-toggle">
            <input data-auto-refresh type="checkbox" />
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
            <span class="auto-toggle-text">自动刷新</span>
          </label>
        </div>
        <button class="refresh" type="button" data-refresh>刷新并检测</button>
      </div>
      <button class="audio-refresh" type="button" data-audio-refresh>刷新音量</button>
      <div class="footer-meta">
        <span data-version></span>
      </div>
    </div>
  `;
  root.append(panel);
  shadow.append(style, root);
  diagnostics?.log("content.panel-created", {
    version: chrome.runtime.getManifest().version,
  });

  const refs = {
    audioRefreshButton: shadow.querySelector("[data-audio-refresh]"),
    autoRefresh: shadow.querySelector("[data-auto-refresh]"),
    collapse: shadow.querySelector("[data-collapse]"),
    dragHandle: shadow.querySelector("[data-drag-handle]"),
    errorBanner: shadow.querySelector("[data-error]"),
    errorDot: shadow.querySelector("[data-error-dot]"),
    filterButtons: [...shadow.querySelectorAll("[data-filter]")],
    playerMax: shadow.querySelector("[data-player-max]"),
    playerMin: shadow.querySelector("[data-player-min]"),
    progress: shadow.querySelector("[data-progress]"),
    progressArea: shadow.querySelector("[data-progress-area]"),
    progressFill: shadow.querySelector("[data-progress-fill]"),
    progressNumber: shadow.querySelector("[data-progress-seconds]"),
    refreshButton: shadow.querySelector("[data-refresh]"),
    refreshInterval: shadow.querySelector("[data-refresh-interval]"),
    targetMode: shadow.querySelector("[data-target-mode]"),
    threshold: shadow.querySelector("[data-threshold]"),
    version: shadow.querySelector("[data-version]"),
  };
  refs.version.textContent = `v${chrome.runtime.getManifest().version}`;

  let settings = { ...DEFAULT_SETTINGS };
  let panelState = normalizePanelState(null);
  let dragState = null;
  let resizeSaveTimer = null;
  let manualBusy = false;
  let audioRefreshBusy = false;
  let audioRefreshResetTimer = null;
  let lastRuntimeSnapshot = null;
  let pendingRuntimeRefresh = null;
  let runtimeCommandSequence = 0;
  let autoRefreshTimer = null;
  let settingsSaveTimer = null;
  let settingsSavePromise = Promise.resolve();
  let progressTimer = null;
  let nextRefreshAt = 0;
  let pausedRemainingMs = null;

  const bridge = globalThis.SanGuoShaBridgeClient.createBridgeClient({
    window,
    document,
    log: (event, detail) => diagnostics?.log(event, detail),
  });
  const bridgeReady = bridge.handshake();
  bridge.onUpdate((snapshot) => {
    diagnostics?.log("runtime.update", {
      available: Boolean(snapshot?.available),
      rooms: snapshot?.rooms?.length || 0,
      highlights: snapshot?.highlights?.length || 0,
    });
    if (!snapshot?.available) {
      if (pendingRuntimeRefresh) {
        pendingRuntimeRefresh.resolve(snapshot);
      }
      return;
    }
    if (pendingRuntimeRefresh) {
      pendingRuntimeRefresh.resolve(snapshot);
      return;
    }
    if (lastRuntimeSnapshot || snapshot.source === "runtime") {
      renderRuntimeSnapshot(snapshot);
    }
  });

  function setError(message = "") {
    const hasError = Boolean(message);
    refs.errorDot.hidden = !hasError;
    refs.errorBanner.hidden = !hasError;
    refs.errorBanner.textContent = hasError ? String(message) : "";
    refs.errorBanner.title = hasError ? String(message) : "";
  }

  function sendMessage(message) {
    return chrome.runtime.sendMessage(message).catch((error) => ({
      ok: false,
      error: error?.message || "扩展后台连接失败",
    }));
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function visible(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number(style.opacity || 1) > 0 &&
      rect.width > 400 &&
      rect.height > 300
    );
  }

  function gameCanvas() {
    return [...document.querySelectorAll("canvas")]
      .filter(visible)
      .sort((left, right) => {
        const leftRect = left.getBoundingClientRect();
        const rightRect = right.getBoundingClientRect();
        return rightRect.width * rightRect.height - leftRect.width * leftRect.height;
      })[0] || null;
  }

  function gameRect() {
    const canvas = gameCanvas();
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      return {
        left: Math.max(0, rect.left),
        top: Math.max(0, rect.top),
        width: Math.min(window.innerWidth - Math.max(0, rect.left), rect.width),
        height: Math.min(window.innerHeight - Math.max(0, rect.top), rect.height),
      };
    }
    return { left: 0, top: 0, width: innerWidth, height: innerHeight };
  }

  function pointFromAnalysis(_analysis, kind) {
    const game = gameRect();
    const fallback = {
      mode: { x: 0.54, y: 0.066 },
      filter: { x: 0.136, y: 0.748 },
      refresh: { x: 0.105, y: 0.748 },
    }[kind];
    return {
      x: game.left + game.width * fallback.x,
      y: game.top + game.height * fallback.y,
    };
  }

  async function click(kind, analysis) {
    const point = pointFromAnalysis(analysis, kind);
    const response = await sendMessage({
      type: "ROOMS_HELPER_CLICK",
      point,
      kind,
    });
    if (!response?.ok) {
      const target = document.elementFromPoint(point.x, point.y);
      target?.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          clientX: point.x,
          clientY: point.y,
          button: 0,
        }),
      );
    }
  }

  function applyPanelStyles(nextState) {
    panelState = normalizePanelState(nextState);
    panel.classList.toggle("collapsed", panelState.collapsed);
    if (
      Number.isFinite(panelState.left) &&
      Number.isFinite(panelState.top)
    ) {
      const clamped = clampPanelPosition({
        left: panelState.left,
        top: panelState.top,
        panelWidth: panel.offsetWidth,
        panelHeight: panel.offsetHeight,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      });
      panel.style.left = `${clamped.left}px`;
      panel.style.top = `${clamped.top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panelState.left = clamped.left;
      panelState.top = clamped.top;
    } else {
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("right");
      panel.style.removeProperty("bottom");
    }
    refs.collapse.textContent = panelState.collapsed ? "展开" : "收缩";
    refs.collapse.setAttribute("aria-expanded", String(!panelState.collapsed));
    refs.collapse.setAttribute(
      "aria-label",
      panelState.collapsed ? "展开房间监控" : "收起房间监控",
    );
    refs.collapse.title = panelState.collapsed ? "展开" : "收缩";
  }

  function currentPanelState() {
    const rect = panel.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      collapsed: panel.classList.contains("collapsed"),
    };
  }

  async function savePanelState() {
    panelState = currentPanelState();
    await chrome.storage.local.set({
      [PANEL_STATE_KEY]: panelState,
    });
  }

  async function loadPanelState() {
    const stored = await chrome.storage.local.get(PANEL_STATE_KEY);
    // 浮窗每次打开默认展开，只恢复位置。
    applyPanelStyles({ ...(stored[PANEL_STATE_KEY] || {}), collapsed: false });
  }

  function setCollapsed(collapsed) {
    if (!panel.style.left && !panel.style.top) {
      const rect = panel.getBoundingClientRect();
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
    }
    panel.classList.toggle("collapsed", collapsed);
    refs.collapse.textContent = collapsed ? "展开" : "收缩";
    refs.collapse.setAttribute("aria-expanded", String(!collapsed));
    refs.collapse.setAttribute(
      "aria-label",
      collapsed ? "展开房间监控" : "收起房间监控",
    );
    refs.collapse.title = collapsed ? "展开" : "收缩";
    const rect = panel.getBoundingClientRect();
    const clamped = clampPanelPosition({
      left: rect.left,
      top: rect.top,
      panelWidth: rect.width,
      panelHeight: rect.height,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    });
    panel.style.left = `${clamped.left}px`;
    panel.style.top = `${clamped.top}px`;
    savePanelState().catch(() => undefined);
  }

  function clearAutoTimers() {
    if (autoRefreshTimer) clearTimeout(autoRefreshTimer);
    if (progressTimer) clearInterval(progressTimer);
    autoRefreshTimer = null;
    progressTimer = null;
    nextRefreshAt = 0;
  }

  const PROGRESS_RING_RADIUS = 16;
  const PROGRESS_RING_LENGTH = 2 * Math.PI * PROGRESS_RING_RADIUS;

  function setProgressRing(ratio) {
    refs.progressFill.style.strokeDashoffset = String(
      PROGRESS_RING_LENGTH * (1 - Math.max(0, Math.min(1, ratio))),
    );
  }

  function updateAutoProgress() {
    const enabled = Boolean(settings.autoRefreshEnabled);
    refs.progressArea.classList.toggle("is-off", !enabled);
    refs.progressArea.classList.toggle(
      "is-paused",
      enabled && !manualBusy && document.visibilityState !== "visible",
    );
    if (!enabled) {
      setProgressRing(0);
      refs.progressNumber.textContent = "—";
      refs.progress.setAttribute("aria-valuenow", "0");
      refs.progress.setAttribute("aria-valuetext", "自动刷新已关闭");
      return;
    }

    const intervalMs = settings.refreshIntervalSeconds * 1000;
    refs.progress.setAttribute("aria-valuemax", String(settings.refreshIntervalSeconds));
    if (manualBusy) {
      setProgressRing(0);
      refs.progressNumber.textContent = "…";
      refs.progress.setAttribute("aria-valuenow", "0");
      refs.progress.setAttribute("aria-valuetext", "正在刷新");
      return;
    }
    let remainingMs;
    if (document.visibilityState !== "visible") {
      remainingMs =
        pausedRemainingMs ??
        (nextRefreshAt > 0 ? Math.max(0, nextRefreshAt - Date.now()) : intervalMs);
    } else if (nextRefreshAt > 0) {
      remainingMs = Math.max(0, nextRefreshAt - Date.now());
    } else {
      remainingMs = intervalMs;
    }
    const seconds = Math.max(0, Math.ceil(remainingMs / 1000));
    setProgressRing(remainingMs / intervalMs);
    refs.progressNumber.textContent = String(seconds);
    refs.progress.setAttribute("aria-valuenow", String(seconds));
    refs.progress.setAttribute(
      "aria-valuetext",
      document.visibilityState !== "visible"
        ? `已暂停 · 剩余 ${seconds} 秒`
        : `下次刷新 ${seconds} 秒`,
    );
  }

  function scheduleAutoRefresh(delayMs = settings.refreshIntervalSeconds * 1000) {
    clearAutoTimers();
    pausedRemainingMs = null;
    if (!settings.autoRefreshEnabled) {
      updateAutoProgress();
      return;
    }
    if (document.visibilityState !== "visible") {
      pausedRemainingMs = Math.max(0, delayMs);
      updateAutoProgress();
      return;
    }
    nextRefreshAt = Date.now() + delayMs;
    updateAutoProgress();
    progressTimer = setInterval(updateAutoProgress, 100);
    autoRefreshTimer = setTimeout(() => {
      clearAutoTimers();
      manualRefresh({ trigger: "auto" }).catch(() => undefined);
    }, delayMs);
  }

  async function disableAutoRefreshAfterMatch() {
    await flushSettingsSave();
    settings = { ...settings, autoRefreshEnabled: false };
    refs.autoRefresh.checked = false;
    clearAutoTimers();
    pausedRemainingMs = null;
    updateAutoProgress();
    diagnostics?.log("auto-refresh.stopped-after-match", {
      matchingRooms: lastRuntimeSnapshot?.highlights?.length || 0,
    });
    await chrome.storage.local
      .set({ [SETTINGS_KEY]: settings })
      .catch(() => undefined);
  }

  function restartAutoRefresh() {
    clearAutoTimers();
    pausedRemainingMs = null;
    if (!settings.autoRefreshEnabled) {
      updateAutoProgress();
      return;
    }
    scheduleAutoRefresh(settings.refreshIntervalSeconds * 1000);
  }

  function filteredRuntimeSnapshot(snapshot) {
    const rooms = Array.isArray(snapshot?.rooms) ? snapshot.rooms : [];
    const highlights = rooms.filter((room) => matchesFilters(room, settings));
    return { ...snapshot, rooms, highlights };
  }

  function renderRuntimeSnapshot(snapshot) {
    const filtered = filteredRuntimeSnapshot(snapshot);
    lastRuntimeSnapshot = filtered;
    setError("");
    sendMessage({
      type: "ROOMS_HELPER_STATUS",
    });
    return filtered;
  }

  function runtimeCommand(command, extra = {}) {
    const id = `rooms-${Date.now()}-${++runtimeCommandSequence}`;
    diagnostics?.log("runtime.command", { id, command });
    return bridge.request(command, { id, command, settings, ...extra });
  }

  function waitForRuntimeSnapshot(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pendingRuntimeRefresh = null;
        reject(new Error("刷新后没有收到大厅实时数据"));
      }, timeoutMs);
      pendingRuntimeRefresh = {
        resolve(snapshot) {
          clearTimeout(timeout);
          pendingRuntimeRefresh = null;
          resolve(snapshot);
        },
      };
    });
  }

  async function ensureRuntimeMode() {
    let response = await runtimeCommand("setSettings");
    if (!response?.ok) return response?.snapshot || null;
    let snapshot = response.snapshot;
    if (
      snapshot?.available &&
      shouldTryModeSwitch(snapshot.rooms, settings.targetMode)
    ) {
      await click("mode", null);
      await delay(500);
      response = await runtimeCommand("setSettings");
      snapshot = response?.snapshot || snapshot;
    }
    return snapshot;
  }

  async function manualRefresh({ trigger = "manual" } = {}) {
    if (manualBusy) return;
    manualBusy = true;
    await flushSettingsSave();
    const stoppedAutoForManual =
      trigger === "manual" && settings.autoRefreshEnabled;
    if (stoppedAutoForManual) {
      settings = { ...settings, autoRefreshEnabled: false };
      refs.autoRefresh.checked = false;
    }
    clearAutoTimers();
    pausedRemainingMs = null;
    diagnostics?.log(`${trigger}-refresh.start`, settings);
    refs.refreshButton.disabled = true;
    refs.refreshButton.textContent = "刷新中…";
    setError("");
    updateAutoProgress();
    if (stoppedAutoForManual) {
      diagnostics?.log("auto-refresh.stopped-for-manual", settings);
      await chrome.storage.local
        .set({ [SETTINGS_KEY]: settings })
        .catch(() => undefined);
    }
    let matchingRoomCount = 0;
    try {
      const current = await ensureRuntimeMode();
      if (!current?.available) throw new Error("游戏运行态暂不可用");
      const response = await runtimeCommand("refresh");
      if (!response?.ok) throw new Error(response?.error || "实时刷新失败");
      const snapshotWait = waitForRuntimeSnapshot();
      const snapshot = await snapshotWait;
      if (!snapshot?.available) {
        throw new Error("刷新后没有获得大厅运行态");
      }
      const filtered = renderRuntimeSnapshot(snapshot);
      matchingRoomCount = filtered.highlights.length;
      diagnostics?.log(`${trigger}-refresh.runtime-complete`, {
        rooms: snapshot.rooms.length,
        highlights: snapshot.highlights.length,
      });
    } catch (runtimeError) {
      pendingRuntimeRefresh = null;
      diagnostics?.log(`${trigger}-refresh.runtime-error`, runtimeError);
      lastRuntimeSnapshot = null;
      if (
        runtimeError?.reason !== "not-injected" &&
        runtimeError?.reason !== "startup-error"
      ) {
        runtimeCommand("stopRender").catch(() => undefined);
      }
      setError(
        `${runtimeError?.message || "实时读取失败"}，请点击扩展图标复制 Log`,
      );
      await sendMessage({
        type: "ROOMS_HELPER_STATUS",
        error: "刷新失败",
      });
    } finally {
      manualBusy = false;
      refs.refreshButton.disabled = false;
      refs.refreshButton.textContent = "刷新并检测";
      const scheduling = {
        trigger,
        autoRefreshEnabled: settings.autoRefreshEnabled,
        matchingRoomCount,
      };
      if (shouldRescheduleAutoRefreshAfterRefresh(scheduling)) {
        scheduleAutoRefresh(settings.refreshIntervalSeconds * 1000);
      } else if (shouldDisableAutoRefreshAfterRefresh(scheduling)) {
        await disableAutoRefreshAfterMatch();
      } else {
        updateAutoProgress();
      }
    }
  }

  const AUDIO_REFRESH_SUCCESS_MS = 1500;

  async function refreshAudio() {
    if (audioRefreshBusy) return;
    audioRefreshBusy = true;
    if (audioRefreshResetTimer) {
      clearTimeout(audioRefreshResetTimer);
      audioRefreshResetTimer = null;
    }
    const button = refs.audioRefreshButton;
    button.disabled = true;
    button.classList.remove("is-success");
    button.classList.add("is-busy");
    button.setAttribute("aria-busy", "true");
    button.textContent = "刷新中…";
    setError("");
    try {
      const response = await runtimeCommand("refreshAudio");
      if (!response?.ok) throw new Error(response?.error || "刷新音量失败");
      button.classList.remove("is-busy");
      button.removeAttribute("aria-busy");
      button.classList.add("is-success");
      button.textContent = "已刷新";
      audioRefreshResetTimer = setTimeout(() => {
        audioRefreshResetTimer = null;
        audioRefreshBusy = false;
        button.disabled = false;
        button.classList.remove("is-success");
        button.textContent = "刷新音量";
      }, AUDIO_REFRESH_SUCCESS_MS);
    } catch (error) {
      audioRefreshBusy = false;
      button.disabled = false;
      button.classList.remove("is-busy");
      button.removeAttribute("aria-busy");
      button.textContent = "刷新音量";
      setError(error?.message || "刷新音量失败");
    }
  }

  function setFilterValue(key, value) {
    for (const button of refs.filterButtons) {
      if (button.dataset.filter !== key) continue;
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.value === value),
      );
    }
  }

  function filterValue(key) {
    return (
      refs.filterButtons.find(
        (button) =>
          button.dataset.filter === key &&
          button.getAttribute("aria-pressed") === "true",
      )?.dataset.value || "any"
    );
  }

  function renderSettings() {
    refs.targetMode.value = settings.targetMode;
    refs.threshold.value = String(settings.thresholdSeconds);
    refs.autoRefresh.checked = settings.autoRefreshEnabled;
    refs.refreshInterval.value = String(settings.refreshIntervalSeconds);
    refs.playerMin.value = String(settings.filters.playerMin);
    refs.playerMax.value = String(settings.filters.playerMax);
    setFilterValue("seatMode", settings.filters.seatMode);
    setFilterValue("password", settings.filters.password);
    setFilterValue("chat", settings.filters.chat);
    setFilterValue("items", settings.filters.items);
  }

  async function saveSettings() {
    const previousAutoRefreshEnabled = settings.autoRefreshEnabled;
    const previousRefreshIntervalSeconds = settings.refreshIntervalSeconds;
    settings = {
      targetMode: refs.targetMode.value || DEFAULT_SETTINGS.targetMode,
      thresholdSeconds: Math.min(
        99,
        Math.max(1, Number(refs.threshold.value) || 15),
      ),
      autoRefreshEnabled: refs.autoRefresh.checked,
      refreshIntervalSeconds: normalizeRefreshInterval(
        refs.refreshInterval.value,
      ),
      filters: normalizeFilters({
        playerMin: refs.playerMin.value,
        playerMax: refs.playerMax.value,
        seatMode: filterValue("seatMode"),
        password: filterValue("password"),
        chat: filterValue("chat"),
        items: filterValue("items"),
      }),
    };
    diagnostics?.log("settings.changed", settings);
    renderSettings();
    await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    if (lastRuntimeSnapshot) {
      renderRuntimeSnapshot(lastRuntimeSnapshot);
    }
    if (
      previousAutoRefreshEnabled !== settings.autoRefreshEnabled ||
      previousRefreshIntervalSeconds !== settings.refreshIntervalSeconds
    ) {
      restartAutoRefresh();
    } else {
      updateAutoProgress();
    }
    await runtimeCommand("setSettings").catch(() => undefined);
  }

  function startSaveSettings() {
    const run = () => saveSettings().catch(() => undefined);
    settingsSavePromise = settingsSavePromise.then(run, run);
    return settingsSavePromise;
  }

  function scheduleSaveSettings() {
    if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(() => {
      settingsSaveTimer = null;
      startSaveSettings();
    }, SETTINGS_SAVE_DELAY_MS);
  }

  async function flushSettingsSave() {
    if (settingsSaveTimer) {
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = null;
      startSaveSettings();
    }
    await settingsSavePromise;
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    settings = { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
    settings.thresholdSeconds = Math.min(
      99,
      Math.max(1, Number(settings.thresholdSeconds) || 15),
    );
    settings.autoRefreshEnabled = settings.autoRefreshEnabled === true;
    settings.refreshIntervalSeconds = normalizeRefreshInterval(
      settings.refreshIntervalSeconds,
    );
    settings.filters = normalizeFilters(settings.filters);
    renderSettings();
  }

  refs.collapse.addEventListener("click", (event) => {
    event.stopPropagation();
    setCollapsed(!panel.classList.contains("collapsed"));
  });

  refs.refreshButton.addEventListener("click", () => {
    manualRefresh().catch(() => undefined);
  });

  refs.audioRefreshButton.addEventListener("click", () => {
    refreshAudio().catch(() => undefined);
  });

  refs.targetMode.addEventListener("change", () => {
    scheduleSaveSettings();
  });
  refs.threshold.addEventListener("change", () => {
    scheduleSaveSettings();
  });
  refs.threshold.addEventListener("input", () => {
    scheduleSaveSettings();
  });
  refs.autoRefresh.addEventListener("change", () => {
    scheduleSaveSettings();
  });
  refs.refreshInterval.addEventListener("change", () => {
    scheduleSaveSettings();
  });
  refs.refreshInterval.addEventListener("input", () => {
    scheduleSaveSettings();
  });
  refs.playerMin.addEventListener("change", () => {
    scheduleSaveSettings();
  });
  refs.playerMin.addEventListener("input", () => {
    scheduleSaveSettings();
  });
  refs.playerMax.addEventListener("change", () => {
    scheduleSaveSettings();
  });
  refs.playerMax.addEventListener("input", () => {
    scheduleSaveSettings();
  });
  for (const button of refs.filterButtons) {
    button.addEventListener("click", () => {
      setFilterValue(button.dataset.filter, button.dataset.value);
      scheduleSaveSettings();
    });
  }

  const numericInputs = new Set([
    refs.threshold,
    refs.playerMin,
    refs.playerMax,
    refs.refreshInterval,
  ]);

  function handleNumberWheel(event) {
    if (!event.deltaY || event.ctrlKey) return;
    const target = event.composedPath?.()[0] || event.target;
    if (
      !numericInputs.has(target) ||
      shadow.activeElement !== target
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const step = Number(target.step) || 1;
    const min = Number(target.min);
    const max = Number(target.max);
    const current = Number(target.value);
    const base = target.value !== "" && Number.isFinite(current)
      ? Math.round(current)
      : Number.isFinite(min) ? min : 0;
    const direction = event.deltaY < 0 ? 1 : -1;
    let next = base + direction * step;
    if (Number.isFinite(max)) next = Math.min(max, next);
    if (Number.isFinite(min)) next = Math.max(min, next);
    if (String(next) === target.value) return;
    target.value = String(next);
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }

  window.addEventListener("wheel", handleNumberWheel, {
    capture: true,
    passive: false,
  });

  refs.dragHandle.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest("button")) return;
    const rect = panel.getBoundingClientRect();
    dragState = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    panel.classList.add("dragging");
    refs.dragHandle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  refs.dragHandle.addEventListener("pointermove", (event) => {
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    const clamped = clampPanelPosition({
      left: event.clientX - dragState.offsetX,
      top: event.clientY - dragState.offsetY,
      panelWidth: panel.offsetWidth,
      panelHeight: panel.offsetHeight,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    });
    panel.style.left = `${clamped.left}px`;
    panel.style.top = `${clamped.top}px`;
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  });
  function finishDrag(event) {
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    dragState = null;
    panel.classList.remove("dragging");
    if (refs.dragHandle.hasPointerCapture(event.pointerId)) {
      refs.dragHandle.releasePointerCapture(event.pointerId);
    }
    savePanelState().catch(() => undefined);
  }
  refs.dragHandle.addEventListener("pointerup", finishDrag);
  refs.dragHandle.addEventListener("pointercancel", finishDrag);

  window.addEventListener("pagehide", () => {
    if (!settingsSaveTimer) return;
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
    startSaveSettings();
  });

  window.addEventListener("resize", () => {
    if (!panel.style.left && !panel.style.top) return;
    const rect = panel.getBoundingClientRect();
    const clamped = clampPanelPosition({
      left: rect.left,
      top: rect.top,
      panelWidth: rect.width,
      panelHeight: rect.height,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
    });
    panel.style.left = `${clamped.left}px`;
    panel.style.top = `${clamped.top}px`;
    clearTimeout(resizeSaveTimer);
    resizeSaveTimer = setTimeout(
      () => savePanelState().catch(() => undefined),
      180,
    );
  });

  document.addEventListener("visibilitychange", () => {
    if (
      !settings.autoRefreshEnabled ||
      manualBusy
    ) {
      return;
    }
    if (document.visibilityState !== "visible") {
      pausedRemainingMs =
        nextRefreshAt > 0
          ? Math.max(0, nextRefreshAt - Date.now())
          : settings.refreshIntervalSeconds * 1000;
      clearAutoTimers();
      updateAutoProgress();
      return;
    }
    scheduleAutoRefresh(
      pausedRemainingMs ?? settings.refreshIntervalSeconds * 1000,
    );
  });

  (async () => {
    await Promise.all([loadSettings(), loadPanelState(), bridgeReady]);
    restartAutoRefresh();
  })().catch((error) => setError(error?.message || "初始化失败"));
})();
