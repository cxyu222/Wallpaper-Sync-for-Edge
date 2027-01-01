import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

async function main() {
const edgePath = process.env.EDGE_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const projectRoot = resolve(".");
const extensionDir = resolve("extension");
const mediaArgument = process.argv[2];
const label = process.argv[3];
if (!mediaArgument || !label) {
  console.error("Usage: node scripts/test-extension.mjs <media-file> <image|gif|video> [--no-debug] [--settings] [--headed]");
  process.exit(1);
}
if (!["image", "gif", "video"].includes(label)) {
  console.error("The second argument must be one of: image, gif, video");
  process.exit(1);
}
const mediaPath = resolve(mediaArgument);
const headed = process.argv.includes("--headed");
const useDebugMedia = !process.argv.includes("--no-debug");
const expectState = process.argv.includes("--expect-state");
const profileDir = resolve(`.test-profile-${label}`);
const screenshotPath = resolve("test-output", `${label}.png`);
const debugPort = headed ? 9341 : 9333;

if (!existsSync(mediaPath)) {
  console.error(`Test media not found: ${mediaPath}`);
  process.exit(1);
}

rmSync(profileDir, { recursive: true, force: true });
mkdirSync(profileDir, { recursive: true });
mkdirSync(resolve("test-output"), { recursive: true });

const edgeArgs = [
  `--user-data-dir=${profileDir}`,
  `--load-extension=${extensionDir}`,
  `--remote-debugging-port=${debugPort}`,
  "--remote-allow-origins=*",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-component-update",
  "--window-size=1440,900",
  "edge://newtab",
];

if (headed) {
  edgeArgs.push("--window-position=20,20");
} else {
  edgeArgs.unshift("--headless=new", "--disable-gpu");
}

let browser;
let cdp;
let browserStderr = "";
const networkEvents = [];
const consoleEvents = [];
const failures = [];
let result;

try {
  const browserEnvironment = { ...process.env };
  if (useDebugMedia) {
    browserEnvironment.WE_SYNC_DEBUG_MEDIA = mediaPath;
  } else {
    delete browserEnvironment.WE_SYNC_DEBUG_MEDIA;
  }

  browser = spawn(edgePath, edgeArgs, {
    env: browserEnvironment,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });

  browser.stderr.setEncoding("utf8");
  browser.stderr.on("data", (chunk) => {
    if (browserStderr.length < 16000) {
      browserStderr += chunk;
    }
  });

  browser.on("error", (error) => {
    failures.push(`Browser spawn error: ${error.message}`);
  });

  const page = await waitForPage(debugPort, 15000);
  cdp = new Cdp(page.webSocketDebuggerUrl);

  cdp.on("Network.responseReceived", (params) => {
    const response = params.response;
    if (response.url.includes("127.0.0.1")) {
      networkEvents.push({
        type: "response",
        url: response.url.replace(/token=[^&]+/, "token=<redacted>"),
        status: response.status,
        mimeType: response.mimeType,
      });
    }
  });

  cdp.on("Network.loadingFailed", (params) => {
    networkEvents.push({
      type: "failed",
      errorText: params.errorText,
      blockedReason: params.blockedReason || "",
      requestId: params.requestId,
    });
  });

  cdp.on("Runtime.exceptionThrown", (params) => {
    consoleEvents.push({
      type: "exception",
      text: params.exceptionDetails.text,
      description: params.exceptionDetails.exception && params.exceptionDetails.exception.description,
    });
  });

  cdp.on("Runtime.consoleAPICalled", (params) => {
    consoleEvents.push({
      type: params.type,
      args: params.args.map((arg) => arg.value ?? arg.description).join(" "),
    });
  });

  cdp.on("Log.entryAdded", (params) => {
    const entry = params.entry;
    consoleEvents.push({
      type: "log",
      level: entry.level,
      text: entry.text,
      source: entry.source,
      url: entry.url,
    });
  });

  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.enable");

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  await navigate(cdp, "edge://newtab");
  await sleep(800);

  const deadline = Date.now() + 35000;
  let state = null;
  let timedOut = true;

  while (Date.now() < deadline) {
    state = await readPageState(cdp);
    if (state && state.statusText.startsWith("已同步")) {
      const mediaReady = isMediaReady(state, label);
      if (mediaReady) {
        timedOut = false;
        break;
      }
    }

    if (state && state.statePanelHidden === false && state.statusText !== "正在连接本地伴侣") {
      break;
    }

    await sleep(300);
  }

  if (!state) {
    state = await readPageState(cdp);
  }

  if (state) {
    result = {
      label,
      timedOut,
      page: state,
      networkEvents,
      consoleEvents
    };
  } else {
    result = { label, timedOut, page: null, networkEvents, consoleEvents };
  }

  if (state && (state.statusText.startsWith("已同步") || expectState)) {
    const capture = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    writeFileSync(screenshotPath, Buffer.from(capture.data, "base64"));
    result.screenshot = screenshotPath;
  }

  if (process.argv.includes("--settings") && state) {
    await evaluate(cdp, `document.getElementById("settings-button").click()`);
    await sleep(350);
    result.settings = await readSettingsState(cdp);

    if (result.settings && result.settings.open) {
      const settingsCapture = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      const settingsPath = resolve("test-output", `${label}-settings.png`);
      writeFileSync(settingsPath, Buffer.from(settingsCapture.data, "base64"));
      result.settingsScreenshot = settingsPath;
    }
  }

  const videoRequirement = label === "video" || /\.mp4$/i.test(mediaPath) || /\.webm$/i.test(mediaPath);
  const mediaSuccess = Boolean(
    state &&
      state.statusText.startsWith("已同步") &&
      state.statePanelHidden &&
      (videoRequirement ? state.activeVideo && state.activeVideo.videoWidth > 0 : state.activeImage && state.activeImage.naturalWidth > 0)
  );
  const expectedStateSuccess = Boolean(
    state &&
      state.statePanelHidden === false &&
      state.stateTitle &&
      state.statusText !== "正在连接本地伴侣"
  );
  const success = expectState ? expectedStateSuccess : mediaSuccess;

  console.log(JSON.stringify(result, null, 2));

  if (!success) {
    process.exitCode = 1;
    if (browserStderr) {
      console.error("--- browser stderr (tail) ---");
      console.error(browserStderr.slice(-4000));
    }
  } else if (state.statusText && state.activeVideo && state.activeVideo.paused) {
    console.warn("NOTE: video is loaded but currently paused.");
  }
} catch (error) {
  failures.push(error.stack || error.message);
  console.error(JSON.stringify({ label, failures, page: result?.page ?? null, networkEvents, consoleEvents }, null, 2));
  if (browserStderr) {
    console.error("--- browser stderr (tail) ---");
    console.error(browserStderr.slice(-4000));
  }
  process.exitCode = 1;
} finally {
  if (cdp) {
    try {
      await cdp.close();
    } catch {
      // Ignore close errors.
    }
  }

  if (browser && browser.pid) {
    try {
      spawnSync("taskkill.exe", ["/PID", String(browser.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // Ignore cleanup errors.
    }
  }
}
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function isMediaReady(state, label) {
  if (label === "video") {
    return Boolean(state.activeVideo && state.activeVideo.readyState >= 2 && state.activeVideo.videoWidth > 0);
  }
  if (label === "gif") {
    return Boolean(state.activeImage && state.activeImage.naturalWidth > 0);
  }
  if (label === "image") {
    return Boolean(state.activeImage && state.activeImage.naturalWidth > 0);
  }
  return Boolean(
    (state.activeImage && state.activeImage.naturalWidth > 0) ||
      (state.activeVideo && state.activeVideo.readyState >= 2)
  );
}

async function waitForPage(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const listResponse = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await listResponse.json();
      const page = list.find((target) => target.type === "page");
      if (page) {
        return page;
      }
      lastError = new Error("No page target found");
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`DevTools endpoint did not become ready: ${lastError && lastError.message}`);
}

async function navigate(cdp, url) {
  try {
    await cdp.send("Page.navigate", { url });
  } catch (error) {
    // The target may already be navigating; still wait for the page.
    console.warn(`Page.navigate failed: ${error.message}`);
  }
  await sleep(600);
}

async function evaluate(cdp, expression) {
  const response = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.text || "Evaluation failed");
  }
  return response.result.value;
}

async function readSettingsState(cdp) {
  const expression = `(() => {
    const drawer = document.getElementById("settings-drawer");
    const backdrop = document.getElementById("drawer-backdrop");
    const main = document.querySelector("main.page");
    const active = document.activeElement;
    return {
      open: Boolean(drawer && !drawer.hidden && drawer.classList.contains("is-open")),
      drawerHidden: drawer ? drawer.hidden : null,
      backdropHidden: backdrop ? backdrop.hidden : null,
      ariaExpanded: document.getElementById("settings-button")?.getAttribute("aria-expanded") || "",
      mainInert: Boolean(main && main.inert),
      activeElementId: active ? active.id : "",
      drawerStatusTitle: document.getElementById("drawer-status-title")?.textContent || "",
      drawerStatusDetail: document.getElementById("drawer-status-detail")?.textContent || "",
    };
  })()`;
  return evaluate(cdp, expression);
}

async function readPageState(cdp) {
  const expression = `(() => {
    const getText = (id) => {
      const element = document.getElementById(id);
      return element ? element.textContent || "" : null;
    };
    const statePanel = document.getElementById("state-panel");
    const activeSlot = document.querySelector(".media-slot.is-visible");
    const activeVideoElement = activeSlot ? activeSlot.querySelector("video.is-active") : null;
    const activeImageElement = activeSlot ? activeSlot.querySelector("img.is-active") : null;
    return {
      href: location.href,
      readyState: document.readyState,
      title: document.title,
      bodyClass: document.body.className,
      statusText: getText("status-text"),
      brandState: document.getElementById("brand")?.dataset.state || "",
      statePanelHidden: statePanel ? statePanel.hidden : null,
      stateTitle: getText("state-title"),
      stateDetail: getText("state-detail"),
      sourceTitle: getText("source-title"),
      sourceKind: getText("source-kind"),
      activeImage: activeImageElement ? {
        complete: activeImageElement.complete,
        naturalWidth: activeImageElement.naturalWidth,
        naturalHeight: activeImageElement.naturalHeight,
        src: activeImageElement.currentSrc ? "(local media)" : "",
      } : null,
      activeVideo: activeVideoElement ? {
        readyState: activeVideoElement.readyState,
        videoWidth: activeVideoElement.videoWidth,
        videoHeight: activeVideoElement.videoHeight,
        paused: activeVideoElement.paused,
        muted: activeVideoElement.muted,
        currentTime: activeVideoElement.currentTime,
        duration: activeVideoElement.duration,
      } : null,
      documentHidden: document.hidden,
    };
  })()`;

  try {
    const response = await cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) {
      return null;
    }
    return response.result.value;
  } catch {
    return null;
  }
}

class Cdp {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.webSocket = null;
    this.connection = null;
  }

  connect() {
    if (this.connection) {
      return this.connection;
    }

    this.connection = new Promise((resolveConnect, rejectConnect) => {
      this.webSocket = new WebSocket(this.webSocketUrl);

      this.webSocket.addEventListener("open", () => resolveConnect());

      this.webSocket.addEventListener("error", (event) => {
        rejectConnect(new Error(`WebSocket error: ${event.message || "unknown"}`));
      });

      this.webSocket.addEventListener("message", (event) => {
        let message;
        try {
          message = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8"));
        } catch {
          return;
        }

        if (message.id) {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          if (message.error) {
            pending.reject(new Error(`${pending.method}: ${message.error.message}`));
          } else {
            pending.resolve(message.result);
          }
          return;
        }

        if (message.method) {
          const handlers = this.listeners.get(message.method) || [];
          for (const handler of handlers) {
            try {
              handler(message.params);
            } catch {
              // Keep protocol events flowing.
            }
          }
        }
      });

      this.webSocket.addEventListener("close", () => {
        for (const pending of this.pending.values()) {
          pending.reject(new Error("DevTools connection closed"));
        }
        this.pending.clear();
      });
    });

    return this.connection;
  }

  on(method, handler) {
    if (!this.listeners.has(method)) {
      this.listeners.set(method, []);
    }
    this.listeners.get(method).push(handler);
  }

  async send(method, params = {}) {
    await this.connect();
    const id = this.nextId++;
    return new Promise((resolveSend, rejectSend) => {
      this.pending.set(id, { resolve: resolveSend, reject: rejectSend, method });
      this.webSocket.send(JSON.stringify({ id, method, params }));
    });
  }

  async close() {
    if (!this.webSocket) {
      return;
    }
    const socket = this.webSocket;
    this.webSocket = null;
    await new Promise((resolveClose) => {
      socket.addEventListener("close", () => resolveClose(), { once: true });
      socket.close();
      setTimeout(resolveClose, 500);
    });
  }
}

await main();
