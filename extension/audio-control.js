(function initializeAudioControl(global) {
  "use strict";

  const DEFAULT_BGM_PATH = "res/runtime/pc/voice/bgm/BackGroundMusic01.mp3";
  const DEFAULT_MUTE_MS = 300;
  const MISSING_CONTROL_MESSAGE =
    "没有找到游戏的音频控制接口，请刷新游戏页面";

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function resolveBgmUrl(soundManager, locationLike) {
    const candidates = [
      soundManager?._bgMusic,
      soundManager?._musicChannel?.url,
    ];
    for (const candidate of candidates) {
      if (isNonEmptyString(candidate)) return candidate;
    }
    const href = locationLike?.href;
    if (!isNonEmptyString(href)) return DEFAULT_BGM_PATH;
    try {
      return new URL(DEFAULT_BGM_PATH, href).href;
    } catch {
      return DEFAULT_BGM_PATH;
    }
  }

  function defaultWait(milliseconds) {
    return new Promise((resolve) => global.setTimeout(resolve, milliseconds));
  }

  function errorDetail(error) {
    const message = error?.message;
    if (isNonEmptyString(message)) return message;
    const text = String(error ?? "");
    return text || "未知错误";
  }

  async function refreshAudio({
    soundManager = global.Laya?.SoundManager,
    location = global.location,
    wait = defaultWait,
    muteDurationMs = DEFAULT_MUTE_MS,
  } = {}) {
    if (
      typeof soundManager?.stopMusic !== "function" ||
      typeof soundManager?.playMusic !== "function"
    ) {
      throw new Error(MISSING_CONTROL_MESSAGE);
    }

    const url = resolveBgmUrl(soundManager, location);
    let stopped = false;
    let played = false;
    try {
      soundManager.muted = true;
      soundManager.stopMusic();
      stopped = true;
      await wait(muteDurationMs);
      soundManager.muted = false;
      soundManager.playMusic(url, 0);
      played = true;
    } catch (error) {
      try {
        soundManager.muted = false;
      } catch {
        // Recovery is best effort; the original failure is reported below.
      }
      if (stopped && !played) {
        try {
          soundManager.playMusic(url, 0);
        } catch {
          // Recovery is best effort; the original failure is reported below.
        }
      }
      throw new Error(`音频刷新失败：${errorDetail(error)}`, { cause: error });
    }
    return { ok: true, url };
  }

  global.SanGuoShaAudioControl = Object.freeze({
    DEFAULT_BGM_PATH,
    DEFAULT_MUTE_MS,
    refreshAudio,
    resolveBgmUrl,
  });
})(globalThis);
