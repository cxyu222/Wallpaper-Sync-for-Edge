(() => {
  "use strict";

  const SETTING_KEY = "bingTheme";
  const FRAME_ID = "we-sync-bing-frame";

  if (document.getElementById(FRAME_ID)) {
    return;
  }
  const FRAME_PATH = "newtab.html?mode=background";
  const MESSAGE_SOURCE = "wallpaper-sync-bing";
  const THEME_CLASS = "we-sync-bing";

  document.documentElement.dataset.weSyncBingInjected = "1";

  let enabled = false;
  let frame = null;
  let ready = false;
  let debugTicks = 0;

  window.addEventListener("message", handleFrameMessage);
  window.setInterval(watchTheme, 1000);

  chrome.storage.local.get({ [SETTING_KEY]: true }, (stored) => {
    void chrome.runtime.lastError;
    enabled = stored[SETTING_KEY] !== false;
    if (enabled) {
      enableTheme();
    }
    publishDebug();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !Object.prototype.hasOwnProperty.call(changes, SETTING_KEY)) {
      return;
    }

    enabled = changes[SETTING_KEY].newValue !== false;
    if (enabled) {
      enableTheme();
    } else {
      disableTheme();
    }
  });

  function enableTheme() {
    if (!enabled || !document.body) {
      return;
    }

    if (frame) {
      if (document.contains(frame)) {
        return;
      }
      frame = null;
      ready = false;
    }

    document.documentElement.classList.remove(THEME_CLASS);

    frame = document.createElement("iframe");
    frame.id = FRAME_ID;
    frame.src = chrome.runtime.getURL(FRAME_PATH);
    frame.setAttribute("aria-hidden", "true");
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute("allow", "autoplay");
    frame.setAttribute("title", "");
    frame.referrerPolicy = "no-referrer";
    document.body.prepend(frame);
  }

  function disableTheme() {
    ready = false;
    document.documentElement.classList.remove(THEME_CLASS);
    if (frame) {
      frame.remove();
      frame = null;
    }
  }

  function watchTheme() {
    debugTicks += 1;
    if (!enabled) {
      publishDebug();
      return;
    }

    if (!frame || !document.contains(frame)) {
      frame = null;
      ready = false;
      document.documentElement.classList.remove(THEME_CLASS);
      enableTheme();
      publishDebug();
      return;
    }

    if (ready) {
      if (!document.documentElement.classList.contains(THEME_CLASS)) {
        document.documentElement.classList.add(THEME_CLASS);
      }
    } else {
      document.documentElement.classList.remove(THEME_CLASS);
    }
    publishDebug();
  }

  function publishDebug() {
    if (!document.documentElement) {
      return;
    }
    document.documentElement.dataset.weSyncBingDebug = JSON.stringify({
      enabled,
      frame: Boolean(frame),
      frameId: frame ? frame.id : "",
      frameSrc: frame ? frame.getAttribute("src") : "",
      frameById: Boolean(document.getElementById(FRAME_ID)),
      connected: Boolean(frame && frame.isConnected),
      docContains: Boolean(frame && document.contains(frame)),
      ownerDocIsCurrent: Boolean(frame && frame.ownerDocument === document),
      ready,
      body: Boolean(document.body),
      ticks: debugTicks,
    });
  }

  function handleFrameMessage(event) {
    if (!frame || event.source !== frame.contentWindow) {
      return;
    }

    if (event.origin !== "chrome-extension://" + chrome.runtime.id) {
      return;
    }

    const data = event.data;
    if (!data || data.source !== MESSAGE_SOURCE) {
      return;
    }

    if (data.type === "ready") {
      ready = true;
      document.documentElement.classList.add(THEME_CLASS);
      publishDebug();
    } else if (data.type === "unavailable") {
      ready = false;
      document.documentElement.classList.remove(THEME_CLASS);
      publishDebug();
    }
  }
})();
