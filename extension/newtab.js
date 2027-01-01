(() => {
  "use strict";

  const HOST_NAME = "com.wallpapersync.we";
  const POLL_INTERVAL_MS = 5000;
  const REQUEST_TIMEOUT_MS = 15000;
  const RECONNECT_DELAY_MS = 12000;
  const MEDIA_LOAD_TIMEOUT_MS = 30000;
  const DRAWER_CLOSE_MS = 220;
  const BACKGROUND_MODE = new URLSearchParams(window.location.search).get("mode") === "background";
  const BACKGROUND_MESSAGE_SOURCE = "wallpaper-sync-bing";

  const DEFAULT_SETTINGS = Object.freeze({
    autoSync: true,
    showClock: true,
    showSearch: true,
    autoplayVideo: true,
    bingTheme: true,
  });

  const KIND_LABELS = Object.freeze({
    image: "图片",
    gif: "GIF",
    video: "视频",
  });

  const $ = (id) => document.getElementById(id);

  const mainElement = document.querySelector("main.page");
  const mediaStage = $("media-stage");
  const brand = $("brand");
  const statusText = $("status-text");
  const refreshButton = $("refresh-button");
  const settingsButton = $("settings-button");
  const hero = $("hero");
  const clockElement = $("clock");
  const dateElement = $("date");
  const searchForm = $("search-form");
  const searchInput = $("search-input");
  const statePanel = $("state-panel");
  const stateGlyph = $("state-glyph");
  const stateTitle = $("state-title");
  const stateDetail = $("state-detail");
  const stateSteps = $("state-steps");
  const stateStepList = $("state-step-list");
  const stateRetry = $("state-retry");
  const sourcePill = $("source-pill");
  const sourceTitle = $("source-title");
  const sourceKind = $("source-kind");
  const drawerBackdrop = $("drawer-backdrop");
  const settingsDrawer = $("settings-drawer");
  const settingsClose = $("settings-close");
  const drawerStatusDot = $("drawer-status-dot");
  const drawerStatusTitle = $("drawer-status-title");
  const drawerStatusDetail = $("drawer-status-detail");
  const drawerReconnect = $("drawer-reconnect");

  const settingInputs = {
    autoSync: $("setting-auto-sync"),
    showClock: $("setting-show-clock"),
    showSearch: $("setting-show-search"),
    autoplayVideo: $("setting-autoplay"),
    bingTheme: $("setting-bing-theme"),
  };

  const timeFormatter = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const syncTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "long",
  });

  let settings = { ...DEFAULT_SETTINGS };
  let nativePort = null;
  let connecting = false;
  let requestInFlight = false;
  let requestTimer = null;
  let reconnectTimer = null;
  let pollTimer = null;
  let clockTimer = null;
  let drawerCloseTimer = null;
  let closing = false;
  let drawerOpen = false;
  let lastFocusedBeforeDrawer = null;
  let lastSyncAt = null;
  let stateKey = null;
  let mediaLoadSerial = 0;
  let pendingMedia = null;
  let failedMediaId = null;
  let currentMedia = null;
  let activeSlot = null;
  const slots = [];

  initialize();

  async function initialize() {
    if (BACKGROUND_MODE) {
      document.body.classList.add("background-only");
    }
    buildMediaSlots();
    await loadSettings();
    applyDisplaySettings();
    bindEvents();
    updateClock();
    clockTimer = window.setInterval(updateClock, 1000);
    pollTimer = window.setInterval(poll, POLL_INTERVAL_MS);
    connectNative(false);
  }

  function buildMediaSlots() {
    for (let index = 0; index < 2; index += 1) {
      const root = document.createElement("div");
      root.className = "media-slot";

      const image = document.createElement("img");
      image.alt = "";
      image.decoding = "async";
      image.draggable = false;

      const video = document.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = "auto";
      video.disablePictureInPicture = true;
      video.setAttribute("muted", "");
      video.setAttribute("playsinline", "");
      video.setAttribute("loop", "");

      root.append(image, video);
      mediaStage.append(root);
      slots.push({
        root,
        image,
        video,
        kind: null,
        clearTimer: null,
      });
    }
  }

  function bindEvents() {
    refreshButton.addEventListener("click", () => requestRefresh(true));
    settingsButton.addEventListener("click", openDrawer);
    settingsClose.addEventListener("click", closeDrawer);
    drawerBackdrop.addEventListener("click", closeDrawer);
    drawerReconnect.addEventListener("click", () => {
      clearReconnectTimer();
      disconnectNative();
      connectNative(false);
    });
    stateRetry.addEventListener("click", () => requestRefresh(true));

    for (const [key, input] of Object.entries(settingInputs)) {
      input.addEventListener("change", () => {
        settings[key] = input.checked;
        saveSetting(key, input.checked);
        handleSettingChanged(key);
      });
    }

    document.addEventListener("keydown", handleDocumentKeyDown);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
  }

  async function loadSettings() {
    try {
      const stored = await storageGet(DEFAULT_SETTINGS);
      settings = { ...DEFAULT_SETTINGS, ...stored };
    } catch (error) {
      console.warn("Failed to load settings:", error);
      settings = { ...DEFAULT_SETTINGS };
    }

    for (const [key, input] of Object.entries(settingInputs)) {
      input.checked = Boolean(settings[key]);
    }
  }

  function saveSetting(key, value) {
    chrome.storage.local.set({ [key]: value }, () => {
      void chrome.runtime.lastError;
    });
  }

  function applyDisplaySettings() {
    document.body.classList.toggle("hide-clock", !settings.showClock);
    document.body.classList.toggle("hide-search", !settings.showSearch);
  }

  function handleSettingChanged(key) {
    if (key === "showClock" || key === "showSearch") {
      applyDisplaySettings();
      return;
    }

    if (key === "autoplayVideo") {
      applyVideoPlayback();
      return;
    }

    if (key === "autoSync") {
      if (!settings.autoSync) {
        clearReconnectTimer();
        return;
      }

      clearReconnectTimer();
      if (nativePort) {
        requestRefresh(false);
      } else {
        connectNative(false);
      }
    }
  }

  function updateClock() {
    const now = new Date();
    clockElement.textContent = timeFormatter.format(now);
    dateElement.textContent = dateFormatter.format(now).replace("星期", " · 星期");
  }

  function setConnectionStatus({
    brandState,
    brandText,
    drawerState,
    drawerTitle,
    drawerDetail,
  }) {
    brand.dataset.state = brandState;
    statusText.textContent = brandText;
    drawerStatusDot.dataset.state = drawerState;
    drawerStatusTitle.textContent = drawerTitle;
    drawerStatusDetail.textContent = drawerDetail;
  }

  function markSynced(kind) {
    lastSyncAt = new Date();
    const label = KIND_LABELS[kind] || "壁纸";
    setConnectionStatus({
      brandState: "ok",
      brandText: `已同步 · ${label}`,
      drawerState: "ok",
      drawerTitle: "已连接",
      drawerDetail: `最近同步 ${syncTimeFormatter.format(lastSyncAt)}`,
    });
    postBackgroundState("ready", kind);
  }

  function postBackgroundState(type, kind) {
    if (!BACKGROUND_MODE || window.parent === window) {
      return;
    }
    window.parent.postMessage(
      {
        source: BACKGROUND_MESSAGE_SOURCE,
        type,
        kind: kind || "",
      },
      "*"
    );
  }

  function setRefreshBusy(busy) {
    refreshButton.classList.toggle("is-busy", busy);
    refreshButton.disabled = busy;
    refreshButton.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function connectNative(silent) {
    if (nativePort || connecting || closing) {
      return;
    }

    clearReconnectTimer();
    connecting = true;
    failedMediaId = null;

    if (!silent) {
      setConnectionStatus({
        brandState: "connecting",
        brandText: "正在连接本地伴侣",
        drawerState: "syncing",
        drawerTitle: "正在连接",
        drawerDetail: "正在启动本地伴侣。",
      });
    }

    try {
      const port = chrome.runtime.connectNative(HOST_NAME);
      nativePort = port;
      connecting = false;

      port.onMessage.addListener((message) => {
        if (nativePort !== port) {
          return;
        }
        handleNativeMessage(message);
      });

      port.onDisconnect.addListener(() => {
        const runtimeError = chrome.runtime.lastError;
        if (nativePort !== port) {
          return;
        }

        nativePort = null;
        connecting = false;
        clearRequestState();

        if (closing) {
          return;
        }

        if (runtimeError) {
          console.warn("Native host disconnected:", runtimeError.message);
        }
        handleConnectionLost(false);
      });

      sendNativeCommand(port, "init", !silent);
    } catch (error) {
      connecting = false;
      clearReconnectTimer();
      console.warn("Failed to start native host:", error);
      handleConnectionLost(false);
    }
  }

  function sendNativeCommand(port, command, showBusy) {
    if (!port || requestInFlight) {
      return false;
    }

    requestInFlight = true;
    if (showBusy) {
      setRefreshBusy(true);
    }

    if (requestTimer !== null) {
      window.clearTimeout(requestTimer);
    }
    requestTimer = window.setTimeout(handleRequestTimeout, REQUEST_TIMEOUT_MS);

    try {
      port.postMessage({ cmd: command });
      return true;
    } catch (error) {
      console.warn("Native message failed:", error);
      clearRequestState();
      dropNativePort();
      handleConnectionLost(false);
      return false;
    }
  }

  function requestRefresh(manual) {
    if (closing) {
      return;
    }

    if (manual) {
      failedMediaId = null;
    }

    if (!nativePort) {
      clearReconnectTimer();
      connectNative(false);
      return;
    }

    if (requestInFlight) {
      return;
    }

    sendNativeCommand(nativePort, "refresh", manual);
  }

  function handleRequestTimeout() {
    if (!requestInFlight) {
      return;
    }

    clearRequestState();
    dropNativePort();
    handleConnectionLost(true);
  }

  function clearRequestState() {
    requestInFlight = false;
    if (requestTimer !== null) {
      window.clearTimeout(requestTimer);
      requestTimer = null;
    }
    setRefreshBusy(false);
  }

  function dropNativePort() {
    connecting = false;
    const port = nativePort;
    nativePort = null;
    if (port) {
      try {
        port.disconnect();
      } catch {
        // The port may already be gone.
      }
    }
  }

  function disconnectNative() {
    clearRequestState();
    dropNativePort();
  }

  function handleNativeMessage(message) {
    clearRequestState();

    if (!message || message.ok !== true) {
      handleNativeError(message || {});
      return;
    }

    if (
      !KIND_LABELS[message.kind] ||
      typeof message.url !== "string" ||
      !isLocalMediaUrl(message.url)
    ) {
      handleNativeError({ code: "BAD_RESPONSE" });
      return;
    }

    void applyMedia(message);
  }

  function isLocalMediaUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "http:" && url.hostname === "127.0.0.1";
    } catch {
      return false;
    }
  }

  function handleNativeError(message) {
    const code = typeof message.code === "string" ? message.code : "UNKNOWN";
    const sourceType = typeof message.sourceType === "string" ? message.sourceType : "";
    failedMediaId = null;

    if (code === "WE_NOT_RUNNING") {
      presentProblem({
        key: "we-not-running",
        title: "Wallpaper Engine 未运行",
        detail: "启动 Wallpaper Engine 后，这个页面会自动恢复同步。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "warn",
        brandText: "Wallpaper Engine 未运行",
        drawerState: "syncing",
        drawerTitle: "等待 Wallpaper Engine",
        drawerDetail: "启动后会自动同步当前壁纸。",
      });
      return;
    }

    if (code === "WE_NOT_FOUND") {
      presentProblem({
        key: "we-not-found",
        title: "未找到 Wallpaper Engine",
        detail: "请确认已安装 Steam 版的 Wallpaper Engine。安装后重新打开一个标签页。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "未找到 Wallpaper Engine",
        drawerState: "error",
        drawerTitle: "未找到 Wallpaper Engine",
        drawerDetail: "请确认 Steam 版 Wallpaper Engine 已安装。",
      });
      return;
    }

    if (code === "NO_WALLPAPER") {
      presentProblem({
        key: "no-wallpaper",
        title: "还没有设置壁纸",
        detail: "在 Wallpaper Engine 中应用一张图片、GIF 或视频壁纸，这里会自动开始同步。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "warn",
        brandText: "没有可同步的壁纸",
        drawerState: "syncing",
        drawerTitle: "等待壁纸",
        drawerDetail: "在 Wallpaper Engine 中应用一张壁纸即可。",
      });
      return;
    }

    if (code === "WALLPAPER_FILE_MISSING") {
      presentProblem({
        key: "file-missing",
        title: "找不到当前壁纸文件",
        detail: "它可能已经被移动，或从创意工坊中移除。重新应用一张壁纸后再试。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "壁纸文件不存在",
        drawerState: "error",
        drawerTitle: "壁纸文件不存在",
        drawerDetail: "请重新应用一张壁纸。",
      });
      return;
    }

    if (code === "UNSUPPORTED_TYPE") {
      let title = "当前壁纸类型暂不支持";
      let detail = "首版支持图片、GIF 和视频壁纸。";
      if (sourceType === "scene") {
        title = "场景壁纸暂不支持";
        detail = "首版支持图片、GIF 和视频壁纸；场景壁纸会在后续版本中处理。";
      } else if (sourceType === "web") {
        title = "网页壁纸暂不支持";
        detail = "首版支持图片、GIF 和视频壁纸。";
      }

      presentProblem({
        key: `unsupported:${sourceType}`,
        title,
        detail,
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "warn",
        brandText: "当前壁纸类型暂不支持",
        drawerState: "syncing",
        drawerTitle: "不支持当前壁纸",
        drawerDetail: detail,
      });
      return;
    }

    if (code === "UNSUPPORTED_VIDEO_FORMAT") {
      presentProblem({
        key: "unsupported-video",
        title: "这个视频格式 Edge 无法直接播放",
        detail: "首版支持 MP4、WebM、M4V 和 MOV 中的常见编码。请换用其他格式的视频壁纸。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "warn",
        brandText: "视频格式不受支持",
        drawerState: "syncing",
        drawerTitle: "不支持这个视频格式",
        drawerDetail: "请换用 MP4 或 WebM 等 Edge 支持的视频。",
      });
      return;
    }

    if (code === "CLI_FAILED" || code === "CLI_TIMEOUT") {
      presentProblem({
        key: "cli-failed",
        title: "读取当前壁纸失败",
        detail: "Wallpaper Engine 没有正常响应。请确认它正在运行，稍后这里会自动重试。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "读取壁纸失败",
        drawerState: "error",
        drawerTitle: "读取失败",
        drawerDetail: "Wallpaper Engine 没有正常响应，稍后会自动重试。",
      });
      return;
    }

    if (code === "DEBUG_MEDIA_NOT_FOUND") {
      presentProblem({
        key: "debug-media",
        title: "调试媒体不存在",
        detail: "环境变量 WE_SYNC_DEBUG_MEDIA 指向的文件不存在。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "调试媒体不存在",
        drawerState: "error",
        drawerTitle: "调试媒体不存在",
        drawerDetail: "请检查 WE_SYNC_DEBUG_MEDIA。",
      });
      return;
    }

    presentProblem({
      key: `host-error:${code}`,
      title: "同步失败",
      detail: `本地伴侣返回了错误代码：${code}。`,
      retryLabel: "重试",
    });
    setConnectionStatus({
      brandState: "error",
      brandText: "同步失败",
      drawerState: "error",
      drawerTitle: "同步失败",
      drawerDetail: `错误代码：${code}`,
    });
  }

  function handleConnectionLost(timedOut) {
    clearReconnectTimer();

    if (timedOut) {
      presentProblem({
        key: "helper-timeout",
        title: "本地伴侣没有响应",
        detail: "它可能被系统挂起了。稍后会自动重试，也可以先点「重试」。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "本地伴侣无响应",
        drawerState: "error",
        drawerTitle: "连接超时",
        drawerDetail: "本地伴侣没有及时响应，稍后会自动重试。",
      });
    } else {
      presentProblem({
        key: "helper-missing",
        title: "连接本地伴侣",
        detail: "扩展需要本地伴侣程序来读取 Wallpaper Engine 的当前壁纸。安装完成后，这里会自动连接。",
        steps: [
          "在项目文件夹中双击 install.cmd（或运行 install.ps1）。",
          "安装完成后点击「重试」。",
          "如果仍然没有反应，重新打开一个 Edge 标签页。",
        ],
        retryLabel: "重新连接",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "本地伴侣未连接",
        drawerState: "error",
        drawerTitle: "未连接",
        drawerDetail: "请先安装本地伴侣。",
      });
    }

    scheduleReconnect();
  }

  function scheduleReconnect() {
    if (!settings.autoSync || closing || nativePort || connecting || reconnectTimer !== null) {
      return;
    }

    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      connectNative(true);
    }, RECONNECT_DELAY_MS);
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function poll() {
    if (closing || document.hidden || !settings.autoSync) {
      return;
    }

    if (nativePort) {
      if (!requestInFlight) {
        requestRefresh(false);
      }
      return;
    }

    if (!connecting && reconnectTimer === null) {
      connectNative(true);
    }
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      pauseActiveVideo();
      return;
    }

    applyVideoPlayback();

    if (settings.autoSync) {
      if (nativePort) {
        if (!requestInFlight) {
          requestRefresh(false);
        }
      } else if (!connecting && reconnectTimer === null) {
        connectNative(true);
      }
    }
  }

  async function applyMedia(media) {
    const id = media.id || media.url;
    const kind = media.kind;

    if (
      currentMedia &&
      currentMedia.id === id &&
      currentMedia.kind === kind &&
      currentMedia.url === media.url &&
      activeSlot
    ) {
      currentMedia.title = media.title;
      updateSourcePill(media);
      markSynced(kind);
      return;
    }

    if (failedMediaId === id) {
      return;
    }

    if (pendingMedia && pendingMedia.id === id && pendingMedia.url === media.url) {
      return;
    }

    const nextSlot = activeSlot === slots[0] ? slots[1] : slots[0];
    prepareSlot(nextSlot, kind);
    pendingMedia = { id, url: media.url };
    const serial = ++mediaLoadSerial;

    setConnectionStatus({
      brandState: "syncing",
      brandText: "正在加载壁纸",
      drawerState: "syncing",
      drawerTitle: "正在同步",
      drawerDetail: "正在读取当前壁纸文件。",
    });

    try {
      await loadMediaIntoSlot(nextSlot, media);
    } catch (error) {
      if (serial !== mediaLoadSerial) {
        return;
      }

      pendingMedia = null;
      failedMediaId = id;
      const isImage = kind === "image" || kind === "gif";
      presentProblem({
        key: `media-load:${id}:${isImage ? "image" : "video"}`,
        title: isImage ? "图片壁纸加载失败" : "视频壁纸播放失败",
        detail: isImage
          ? "文件可能已损坏，或读取时出了错。请换一张壁纸，或稍后点击「重试」。"
          : "视频编码可能不受 Edge 支持。请换一张 H.264/VP9 视频壁纸，或稍后点击「重试」。",
        retryLabel: "重试",
      });
      setConnectionStatus({
        brandState: "error",
        brandText: "壁纸加载失败",
        drawerState: "error",
        drawerTitle: "加载失败",
        drawerDetail: isImage ? "图片文件加载失败。" : "视频文件无法在 Edge 中播放。",
      });
      return;
    }

    if (serial !== mediaLoadSerial) {
      return;
    }

    pendingMedia = null;
    failedMediaId = null;
    const oldSlot = activeSlot;

    nextSlot.root.classList.add("is-visible");
    activeSlot = nextSlot;
    currentMedia = {
      id,
      url: media.url,
      kind,
      title: media.title || "",
    };

    if (oldSlot && oldSlot !== nextSlot) {
      oldSlot.root.classList.remove("is-visible");
      oldSlot.video.pause();
      oldSlot.clearTimer = window.setTimeout(() => {
        if (oldSlot !== activeSlot) {
          resetSlot(oldSlot);
        }
      }, 900);
    }

    updateSourcePill(media);
    showMediaUi();
    applyVideoPlayback();
    markSynced(kind);
  }

  function prepareSlot(slot, kind) {
    resetSlot(slot);
    const isVideo = kind === "video";
    slot.kind = kind;
    slot.image.classList.toggle("is-active", !isVideo);
    slot.video.classList.toggle("is-active", isVideo);
    slot.root.classList.remove("is-visible");
  }

  function resetSlot(slot) {
    if (slot.clearTimer !== null) {
      window.clearTimeout(slot.clearTimer);
      slot.clearTimer = null;
    }

    slot.root.classList.remove("is-visible");
    slot.image.classList.remove("is-active");
    slot.video.classList.remove("is-active");
    slot.image.removeAttribute("src");
    slot.video.pause();
    slot.video.removeAttribute("src");
    try {
      slot.video.load();
    } catch {
      // The element may already be in a loading transition.
    }
    slot.kind = null;
  }

  function loadMediaIntoSlot(slot, media) {
    return new Promise((resolve, reject) => {
      const image = slot.image;
      const video = slot.video;
      let settled = false;

      const timer = window.setTimeout(() => {
        finish(new Error("load-timeout"));
      }, MEDIA_LOAD_TIMEOUT_MS);

      function finish(error) {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timer);
        image.removeEventListener("load", onImageLoad);
        image.removeEventListener("error", onImageError);
        video.removeEventListener("loadeddata", onVideoLoaded);
        video.removeEventListener("error", onVideoError);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      }

      function onImageLoad() {
        finish();
      }

      function onImageError() {
        finish(new Error("image-error"));
      }

      function onVideoLoaded() {
        finish();
      }

      function onVideoError() {
        finish(new Error("video-error"));
      }

      if (media.kind === "video") {
        video.addEventListener("loadeddata", onVideoLoaded);
        video.addEventListener("error", onVideoError);
        video.src = media.url;
        video.load();
      } else {
        image.addEventListener("load", onImageLoad);
        image.addEventListener("error", onImageError);
        image.src = media.url;
      }
    });
  }

  function showMediaUi() {
    document.body.classList.remove("has-state");
    document.body.classList.remove("no-media");
    document.body.classList.add("has-media");
    hero.hidden = false;
    statePanel.hidden = true;
    stateKey = null;
    sourcePill.hidden = false;
  }

  function updateSourcePill(media) {
    const title = media.title || "Wallpaper Engine";
    sourceTitle.textContent = title;
    sourceTitle.title = title;
    sourceKind.textContent = KIND_LABELS[media.kind] || "壁纸";
  }

  function presentProblem(problem) {
    if (!statePanel.hidden && stateKey === problem.key) {
      return;
    }

    clearMedia();
    stateKey = problem.key;

    stateGlyph.textContent = "!";
    stateTitle.textContent = problem.title;
    stateDetail.textContent = problem.detail;
    stateRetry.textContent = problem.retryLabel || "重试";
    stateStepList.replaceChildren();

    if (problem.steps && problem.steps.length > 0) {
      for (const step of problem.steps) {
        const item = document.createElement("li");
        item.textContent = step;
        stateStepList.append(item);
      }
      stateSteps.hidden = false;
    } else {
      stateSteps.hidden = true;
    }

    hero.hidden = true;
    statePanel.hidden = false;
    document.body.classList.add("has-state", "no-media");
    document.body.classList.remove("has-media");
  }

  function clearMedia() {
    mediaLoadSerial += 1;
    pendingMedia = null;
    for (const slot of slots) {
      resetSlot(slot);
    }
    activeSlot = null;
    currentMedia = null;
    sourcePill.hidden = true;
    sourceTitle.textContent = "";
    sourceKind.textContent = "";
    document.body.classList.remove("has-media");
    document.body.classList.add("no-media");
    postBackgroundState("unavailable");
  }

  function applyVideoPlayback() {
    if (!activeSlot || activeSlot.kind !== "video") {
      return;
    }

    const video = activeSlot.video;
    const shouldPlay = settings.autoplayVideo && !document.hidden;

    if (shouldPlay) {
      const playResult = video.play();
      if (playResult && typeof playResult.catch === "function") {
        playResult.catch(() => {
          // Muted autoplay is generally allowed; if the browser refuses,
          // the first frame stays visible and the user can retry.
        });
      }
    } else {
      video.pause();
    }
  }

  function pauseActiveVideo() {
    if (activeSlot && activeSlot.kind === "video") {
      activeSlot.video.pause();
    }
  }

  function openDrawer() {
    if (drawerOpen) {
      return;
    }

    drawerOpen = true;
    lastFocusedBeforeDrawer = document.activeElement;
    if (drawerCloseTimer !== null) {
      window.clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }

    drawerBackdrop.hidden = false;
    settingsDrawer.hidden = false;
    void settingsDrawer.offsetWidth;
    window.requestAnimationFrame(() => {
      if (!drawerOpen) {
        return;
      }
      drawerBackdrop.classList.add("is-open");
      settingsDrawer.classList.add("is-open");
    });

    settingsButton.setAttribute("aria-expanded", "true");
    mainElement.inert = true;
    settingsClose.focus();
  }

  function closeDrawer() {
    if (!drawerOpen) {
      return;
    }

    drawerOpen = false;
    settingsDrawer.classList.remove("is-open");
    drawerBackdrop.classList.remove("is-open");
    settingsButton.setAttribute("aria-expanded", "false");
    mainElement.inert = false;

    if (drawerCloseTimer !== null) {
      window.clearTimeout(drawerCloseTimer);
    }
    drawerCloseTimer = window.setTimeout(() => {
      drawerCloseTimer = null;
      if (!drawerOpen) {
        settingsDrawer.hidden = true;
        drawerBackdrop.hidden = true;
      }
    }, DRAWER_CLOSE_MS);

    if (
      lastFocusedBeforeDrawer &&
      typeof lastFocusedBeforeDrawer.focus === "function"
    ) {
      lastFocusedBeforeDrawer.focus();
    }
  }

  function handleDocumentKeyDown(event) {
    if (drawerOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        closeDrawer();
        return;
      }

      if (event.key === "Tab") {
        trapDrawerFocus(event);
      }
      return;
    }

    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }

    if (event.key !== "/") {
      return;
    }

    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) {
      return;
    }

    if (!settings.showSearch || statePanel.hidden === false) {
      return;
    }

    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  }

  function trapDrawerFocus(event) {
    const focusable = Array.from(
      settingsDrawer.querySelectorAll(
        "button, input, a[href], select, textarea, [tabindex]:not([tabindex='-1'])"
      )
    ).filter((element) => !element.disabled && element.offsetParent !== null);

    if (focusable.length === 0) {
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (!settingsDrawer.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
      return;
    }

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handlePageHide() {
    closing = true;
    if (clockTimer !== null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    clearReconnectTimer();
    if (drawerCloseTimer !== null) {
      window.clearTimeout(drawerCloseTimer);
      drawerCloseTimer = null;
    }
    clearRequestState();
    dropNativePort();
    pauseActiveVideo();
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (result) => {
        void chrome.runtime.lastError;
        resolve(result || {});
      });
    });
  }
})();
