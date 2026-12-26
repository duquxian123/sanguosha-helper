(function initializeBridgeClient(global) {
  "use strict";

  const BRIDGE_PREFIX = "__SGS_ROOMS_HELPER_V2__";
  const PROTOCOL_VERSION = 2;
  const MAIN_STATE_ATTR = "data-sgs-rooms-helper-main";
  const MAIN_ERROR_ATTR = "data-sgs-rooms-helper-main-error";
  const DEFAULT_HANDSHAKE_TIMEOUT_MS = 600;
  const DEFAULT_PROBE_TIMEOUT_MS = 400;
  const DEFAULT_REQUEST_TIMEOUT_MS = 2500;
  const STARTUP_REASON_TEXT = Object.freeze({
    data: "大厅数据脚本没加载",
    runtime: "大厅脚本启动异常",
  });

  function encode(message) {
    try {
      return BRIDGE_PREFIX + JSON.stringify({ v: PROTOCOL_VERSION, ...message });
    } catch {
      return null;
    }
  }

  function decode(raw) {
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

  function readMainMarker(root) {
    if (!root || typeof root.getAttribute !== "function") {
      return { state: "absent", error: null };
    }
    const state = root.getAttribute(MAIN_STATE_ATTR);
    if (state === "ready") return { state: "ready", error: null };
    if (state !== "error") return { state: "absent", error: null };
    let parsed = null;
    try {
      parsed = JSON.parse(root.getAttribute(MAIN_ERROR_ATTR) || "null");
    } catch {
      parsed = null;
    }
    const stage = typeof parsed?.stage === "string" ? parsed.stage : "runtime";
    const message =
      typeof parsed?.message === "string" && parsed.message
        ? parsed.message
        : "大厅脚本启动异常";
    return {
      state: "error",
      error: { stage, message, at: Number(parsed?.at) || 0 },
    };
  }

  function startupErrorText(error) {
    const reason =
      STARTUP_REASON_TEXT[error?.stage] || STARTUP_REASON_TEXT.runtime;
    return `大厅桥接启动失败：${reason}`;
  }

  function createBridgeError(reason, message, extra = {}) {
    const error = new Error(message);
    error.name = "BridgeError";
    error.reason = reason;
    Object.assign(error, extra);
    return error;
  }

  let activeClient = null;

  function buildBridgeClient(options = {}) {
    const win = options.window || global.window;
    const doc = options.document || global.document;
    const log = options.log || (() => undefined);
    const now = options.now || (() => Date.now());
    const setTimer =
      options.setTimeout || ((callback, ms) => setTimeout(callback, ms));
    const clearTimer =
      options.clearTimeout || ((id) => clearTimeout(id));
    const handshakeTimeoutMs =
      options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    const probeTimeoutMs =
      options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

    const pending = new Map();
    const probes = new Map();
    const updateListeners = new Set();
    let sequence = 0;
    let handshakePromise = null;
    let handshakeResolve = null;
    const state = {
      phase: "idle",
      reason: "",
      source: "",
      lastError: null,
      lastHelloAt: 0,
      lastPongAt: 0,
      lastResponseAt: 0,
      handshakeStartedAt: 0,
      handshakeFinishedAt: 0,
      marker: { state: "absent", error: null },
    };

    function send(message) {
      const raw = encode(message);
      if (!raw) return false;
      try {
        win.postMessage(raw, "*");
        return true;
      } catch {
        return false;
      }
    }

    function refreshMarker() {
      state.marker = readMainMarker(doc?.documentElement);
      return state.marker;
    }

    function finishHandshake(phase, reason, source) {
      if (state.phase === "ready" || state.phase === "startup-error") return;
      const recovered = state.phase === "not-injected" && phase === "ready";
      state.phase = phase;
      state.reason = reason || "";
      state.source = source || "";
      state.handshakeFinishedAt = now();
      log(recovered ? "bridge.recovered" : "bridge.handshake", {
        phase,
        reason: state.reason,
        source: state.source,
        elapsedMs: state.handshakeFinishedAt - state.handshakeStartedAt,
        marker: state.marker.state,
      });
      if (handshakeResolve) {
        const resolve = handshakeResolve;
        handshakeResolve = null;
        resolve(getDiagnostics());
      }
    }

    function markStartupError(error, source) {
      state.lastError = {
        stage: String(error?.stage || "runtime"),
        message: String(error?.message || "未知错误"),
        at: Number(error?.at) || now(),
      };
      refreshMarker();
      finishHandshake("startup-error", "startup-error", source);
    }

    function probe(timeoutMs) {
      return new Promise((resolve) => {
        const id = `probe-${++sequence}`;
        let settled = false;
        const finish = (kind, detail = {}) => {
          if (settled) return;
          settled = true;
          clearTimer(timer);
          probes.delete(id);
          resolve({ kind, ...detail });
        };
        const timer = setTimer(() => finish("timeout"), timeoutMs);
        probes.set(id, finish);
        if (!send({ kind: "ping", id })) finish("send-failed");
      });
    }

    function handshake() {
      if (handshakePromise) return handshakePromise;
      state.phase = "connecting";
      state.handshakeStartedAt = now();
      handshakePromise = new Promise((resolve) => {
        handshakeResolve = resolve;
      });
      const marker = refreshMarker();
      if (marker.state === "ready") {
        finishHandshake("ready", "", "marker");
        return handshakePromise;
      }
      if (marker.state === "error") {
        markStartupError(marker.error, "marker");
        return handshakePromise;
      }
      probe(handshakeTimeoutMs).then((result) => {
        if (state.phase === "ready" || state.phase === "startup-error") return;
        if (result.kind === "pong") {
          finishHandshake("ready", "", "pong");
          return;
        }
        if (result.kind === "startupError") {
          markStartupError(result.error, "message");
          return;
        }
        const latest = refreshMarker();
        if (latest.state === "ready") {
          finishHandshake("ready", "", "marker");
        } else if (latest.state === "error") {
          markStartupError(latest.error, "marker");
        } else {
          finishHandshake("not-injected", "not-injected", "timeout");
        }
      });
      return handshakePromise;
    }

    function handleMessage(event) {
      if (!event || event.source !== win) return;
      const message = decode(event.data);
      if (!message) return;
      if (message.kind === "hello") {
        state.lastHelloAt = now();
        if (state.phase !== "ready" && state.phase !== "startup-error") {
          finishHandshake("ready", "", "hello");
        }
        return;
      }
      if (message.kind === "pong") {
        state.lastPongAt = now();
        const finish = probes.get(message.id);
        if (finish) finish("pong", { at: Number(message.at) || 0 });
        if (state.phase === "connecting") {
          finishHandshake("ready", "", "pong");
        }
        return;
      }
      if (message.kind === "startupError") {
        const error = {
          stage: message.stage,
          message: message.message,
          at: message.at,
        };
        for (const finish of [...probes.values()]) {
          finish("startupError", { error });
        }
        if (state.phase !== "startup-error") {
          markStartupError(error, "message");
        }
        return;
      }
      if (message.kind === "response") {
        state.lastResponseAt = now();
        const entry = pending.get(message.id);
        if (!entry) {
          log("bridge.late-response", {
            id: message.id,
            ok: Boolean(message.ok),
          });
          return;
        }
        pending.delete(message.id);
        clearTimer(entry.timer);
        log("runtime.response", {
          id: message.id,
          ok: Boolean(message.ok),
          error: message.error || "",
        });
        if (message.ok) {
          entry.resolve(message);
        } else {
          entry.reject(
            createBridgeError(
              "command-failed",
              message.error || "大厅命令失败",
              { command: entry.command },
            ),
          );
        }
        return;
      }
      if (message.kind === "update") {
        for (const listener of [...updateListeners]) {
          try {
            listener(message.snapshot);
          } catch (error) {
            log("bridge.update-listener-error", error);
          }
        }
      }
    }

    async function handleTimeout(id, command, startedAt, reject) {
      const elapsedMs = now() - startedAt;
      const result = await probe(probeTimeoutMs);
      const marker = refreshMarker();
      let reason = "alive-unresponsive";
      let message = "大厅实时桥接没有响应";
      if (result.kind === "startupError" || marker.state === "error") {
        reason = "startup-error";
        const error =
          result.kind === "startupError" ? result.error : marker.error;
        state.lastError = {
          stage: String(error?.stage || "runtime"),
          message: String(error?.message || "未知错误"),
          at: Number(error?.at) || now(),
        };
        state.phase = "startup-error";
        message = startupErrorText(state.lastError);
      } else if (result.kind === "pong" || marker.state === "ready") {
        reason = "alive-unresponsive";
      } else {
        reason = "not-injected";
        state.phase = "not-injected";
        message = "大厅桥接未加载，请刷新游戏页面";
      }
      state.reason = reason;
      log("bridge.timeout", {
        id,
        command,
        elapsedMs,
        reason,
        probe: result.kind,
        marker: marker.state,
      });
      reject(createBridgeError(reason, message, { command, elapsedMs }));
    }

    async function request(command, payload = {}) {
      await handshake();
      if (state.phase === "startup-error") {
        throw createBridgeError(
          "startup-error",
          startupErrorText(state.lastError),
          { command },
        );
      }
      if (state.phase !== "ready") {
        throw createBridgeError(
          "not-injected",
          "大厅桥接未加载，请刷新游戏页面",
          { command },
        );
      }
      const id = payload.id;
      return new Promise((resolve, reject) => {
        const entry = {
          resolve,
          reject,
          command,
          startedAt: now(),
          timer: null,
        };
        entry.timer = setTimer(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          handleTimeout(id, command, entry.startedAt, reject).catch(() => {
            reject(
              createBridgeError(
                "alive-unresponsive",
                "大厅实时桥接没有响应",
                { command },
              ),
            );
          });
        }, requestTimeoutMs);
        pending.set(id, entry);
        if (!send({ kind: "command", ...payload })) {
          clearTimer(entry.timer);
          pending.delete(id);
          reject(
            createBridgeError("send-failed", "大厅命令发送失败", { command }),
          );
        }
      });
    }

    function onUpdate(listener) {
      if (typeof listener !== "function") return () => undefined;
      updateListeners.add(listener);
      return () => updateListeners.delete(listener);
    }

    function getDiagnostics() {
      return {
        phase: state.phase,
        reason: state.reason,
        source: state.source,
        marker: state.marker,
        lastError: state.lastError,
        lastHelloAt: state.lastHelloAt,
        lastPongAt: state.lastPongAt,
        lastResponseAt: state.lastResponseAt,
        handshakeMs: state.handshakeFinishedAt
          ? state.handshakeFinishedAt - state.handshakeStartedAt
          : null,
        pendingCommands: pending.size,
      };
    }

    if (typeof win?.addEventListener === "function") {
      win.addEventListener("message", handleMessage);
    }

    return {
      getDiagnostics,
      handshake,
      handleMessage,
      onUpdate,
      request,
    };
  }

  global.SanGuoShaBridgeClient = Object.freeze({
    BRIDGE_PREFIX,
    MAIN_ERROR_ATTR,
    MAIN_STATE_ATTR,
    PROTOCOL_VERSION,
    createBridgeClient(options) {
      activeClient = buildBridgeClient(options);
      return activeClient;
    },
    decode,
    encode,
    getDiagnostics() {
      return activeClient
        ? activeClient.getDiagnostics()
        : { phase: "not-created" };
    },
    readMainMarker,
    startupErrorText,
  });
})(globalThis);
