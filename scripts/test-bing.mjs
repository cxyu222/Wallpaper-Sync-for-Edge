import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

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
          for (const handler of this.listeners.get(message.method) || []) {
            try {
              handler(message.params);
            } catch {
              // Keep the protocol alive.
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

const edgePath = process.env.EDGE_PATH || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const extensionDir = resolve("extension");
const profileDir = resolve(".test-profile-bing");
const screenshotPath = resolve("test-output", "bing.png");
const debugPort = 9353;
const requestedUrl = process.argv.slice(2).find((arg) => arg.startsWith("https://"));
const searchUrl = requestedUrl || "https://cn.bing.com/search?q=test";
const internationalMode = process.argv.includes("--international");

rmSync(profileDir, { recursive: true, force: true });
mkdirSync(profileDir, { recursive: true });
mkdirSync(resolve("test-output"), { recursive: true });

let browser;
let cdp;
let browserStderr = "";
const networkEvents = [];
const navigationEvents = [];
const consoleEvents = [];
const failures = [];
let pageState = null;

try {
  const browserEnvironment = { ...process.env };
  if (!process.argv.includes("--use-env-debug")) {
    delete browserEnvironment.WE_SYNC_DEBUG_MEDIA;
  }

  browser = spawn(edgePath, [
    "--headless=new",
    "--disable-gpu",
    `--user-data-dir=${profileDir}`,
    `--load-extension=${extensionDir}`,
    `--remote-debugging-port=${debugPort}`,
    "--remote-allow-origins=*",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-component-update",
    "--lang=zh-CN",
    "--window-size=1440,900",
    searchUrl,
  ], {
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

  const page = await waitForPage(debugPort, 15000);
  cdp = new Cdp(page.webSocketDebuggerUrl);

  cdp.on("Network.responseReceived", (params) => {
    const response = params.response;
    if (response.url.includes("127.0.0.1") || response.url.startsWith("chrome-extension://")) {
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

  cdp.on("Page.frameNavigated", (params) => {
    if (!params.frame.parentId) {
      navigationEvents.push({ type: "frameNavigated", url: params.frame.url });
    }
  });

  cdp.on("Page.navigatedWithinDocument", (params) => {
    navigationEvents.push({ type: "navigatedWithinDocument", url: params.url });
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

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    pageState = await readPageState(cdp);
    if (pageState && pageState.themeClass) {
      break;
    }
    await sleep(500);
  }

  if (!pageState) {
    pageState = await readPageState(cdp);
  }

  let success = Boolean(pageState && pageState.themeClass && pageState.framePresent);
  const result = {
    searchUrl,
    success,
    page: pageState,
    networkEvents,
    navigationEvents,
    consoleEvents,
  };

  if (pageState) {
    const capture = await cdp.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    writeFileSync(screenshotPath, Buffer.from(capture.data, "base64"));
    result.screenshot = screenshotPath;
    result.menuTriggers = await evaluate(cdp, `(() => {
      const elements = Array.from(document.querySelectorAll('#b_header [aria-haspopup="true"], #b_header [aria-expanded], #b_header [role="button"], #b_header button'));
      return elements.slice(0, 30).map((el) => ({
        tag: el.tagName,
        id: el.id,
        className: typeof el.className === "string" ? el.className.slice(0, 120) : "",
        label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 80),
        haspopup: el.getAttribute("aria-haspopup") || "",
        expanded: el.getAttribute("aria-expanded") || "",
        controls: el.getAttribute("aria-controls") || "",
      }));
    })()`);

    if (internationalMode && pageState) {
      await cdp.send("Page.bringToFront");
      const beforeHref = pageState.href;
      const triggerRect = await evaluate(cdp, `(() => {
        const trigger = document.getElementById("est_en");
        if (!trigger) return null;
        const rect = trigger.getBoundingClientRect();
        return {
          x: rect.x + rect.width / 2,
          y: rect.y + rect.height / 2,
          width: rect.width,
          height: rect.height,
        };
      })()`);

      result.internationalTriggerRect = triggerRect;
      if (triggerRect) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: triggerRect.x,
          y: triggerRect.y,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          button: "left",
          x: triggerRect.x,
          y: triggerRect.y,
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          button: "left",
          x: triggerRect.x,
          y: triggerRect.y,
          clickCount: 1,
        });
      }

      await sleep(1000);
      let after = await readPageState(cdp);
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (
          after &&
          !after.evaluationError &&
          after.themeClass &&
          after.framePresent &&
          after.href !== beforeHref
        ) {
          break;
        }
        await sleep(500);
        after = await readPageState(cdp);
      }

      result.international = {
        beforeHref,
        after,
      };
      success = Boolean(after && after.themeClass && after.framePresent);
      result.success = success;

      if (after) {
        const intlCapture = await cdp.send("Page.captureScreenshot", {
          format: "png",
          captureBeyondViewport: false,
        });
        writeFileSync(resolve("test-output", "bing-international.png"), Buffer.from(intlCapture.data, "base64"));
        result.internationalScreenshot = resolve("test-output", "bing-international.png");

        try {
          await cdp.send("DOM.enable");
          const documentNode = await cdp.send("DOM.getDocument", { depth: -1, pierce: false });
          const ourFrames = await cdp.send("DOM.querySelectorAll", {
            nodeId: documentNode.root.nodeId,
            selector: "#we-sync-bing-frame",
          });
          const allFrames = await cdp.send("DOM.querySelectorAll", {
            nodeId: documentNode.root.nodeId,
            selector: "iframe",
          });
          result.afterDom = {
            ourFrameCount: ourFrames.nodeIds.length,
            iframeCount: allFrames.nodeIds.length,
          };
          if (ourFrames.nodeIds.length) {
            const outer = await cdp.send("DOM.getOuterHTML", { nodeId: ourFrames.nodeIds[0] });
            result.afterDom.ourFrameHtml = outer.outerHTML.slice(0, 500);
          }
        } catch (error) {
          result.afterDomError = String(error && error.message || error);
        }

        try {
          const frameTree = await cdp.send("Page.getFrameTree");
          const flatten = (tree) => [
            { id: tree.frame.id, url: tree.frame.url },
            ...(tree.childFrames || []).flatMap((child) => flatten(child)),
          ];
          result.afterFrameTree = flatten(frameTree.frameTree);
        } catch (error) {
          result.afterFrameTreeError = String(error && error.message || error);
        }
      }
    }

    if (!internationalMode && success) {
      await cdp.send("Page.bringToFront");
      const triggerRect = await evaluate(cdp, `(() => {
        const trigger = document.getElementById("id_l");
        if (!trigger) return null;
        const rect = trigger.getBoundingClientRect();
        return {
          x: rect.x + rect.width / 2,
          y: rect.y + rect.height / 2,
          width: rect.width,
          height: rect.height,
        };
      })()`);
      result.menuTriggerRect = triggerRect;

      if (triggerRect) {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: triggerRect.x,
          y: triggerRect.y,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          button: "left",
          x: triggerRect.x,
          y: triggerRect.y,
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          button: "left",
          x: triggerRect.x,
          y: triggerRect.y,
          clickCount: 1,
        });
      }
      await sleep(1000);
      result.menu = await evaluate(cdp, `(() => {
        const selectors = ["#id_d", "#rewid-f", "[role='menu']", "[role='listbox']", ".b_flyout", ".b_menu", ".b_dropdown", ".b_autosuggest", "#sw_as"];
        const seen = new Set();
        const items = [];
        for (const selector of selectors) {
          for (const element of document.querySelectorAll(selector)) {
            if (!(element instanceof HTMLElement) || seen.has(element)) continue;
            const style = getComputedStyle(element);
            if (style.display === "none" || style.visibility === "hidden") continue;
            const rect = element.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            seen.add(element);
            items.push({
              selector,
              id: element.id,
              className: typeof element.className === "string" ? element.className.slice(0, 140) : "",
              backgroundColor: style.backgroundColor,
              backdropFilter: style.backdropFilter || style.webkitBackdropFilter || "",
              borderRadius: style.borderRadius,
              text: (element.textContent || "").trim().slice(0, 100),
            });
          }
        }
        return items;
      })()`);
      result.headerHitTest = await evaluate(cdp, `(() => {
        return ["id_rh_w", "id_l"].map((id) => {
          const element = document.getElementById(id);
          if (!element) return { id, found: false };
          const rect = element.getBoundingClientRect();
          const x = rect.x + rect.width / 2;
          const y = rect.y + rect.height / 2;
          const stack = document.elementsFromPoint(x, y).slice(0, 6).map((candidate) => ({
            tag: candidate.tagName,
            id: candidate.id,
            className: typeof candidate.className === "string" ? candidate.className.slice(0, 100) : "",
          }));
          return {
            id,
            found: true,
            rect: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            topElement: stack[0] || null,
            stack,
            clickable: Boolean(stack[0] && (stack[0].id === id || element.contains(document.elementFromPoint(x, y)))),
          };
        });
      })()`);

      const menuCapture = await cdp.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: false,
      });
      writeFileSync(resolve("test-output", "bing-menu.png"), Buffer.from(menuCapture.data, "base64"));
      result.menuScreenshot = resolve("test-output", "bing-menu.png");

      result.menuAncestors = await evaluate(cdp, `(() => {
        const menu = document.getElementById("HBContent");
        if (!menu) return [];
        const chain = [];
        let element = menu;
        while (element && element !== document.documentElement) {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          chain.push({
            tag: element.tagName,
            id: element.id,
            className: typeof element.className === "string" ? element.className.slice(0, 140) : "",
            role: element.getAttribute("role") || "",
            backgroundColor: style.backgroundColor,
            backdropFilter: style.backdropFilter || style.webkitBackdropFilter || "",
            borderTop: style.borderTop,
            boxShadow: style.boxShadow,
            position: style.position,
            zIndex: style.zIndex,
            rect: {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          });
          element = element.parentElement;
        }
        return chain;
      })()`);
    }
  }

  console.log(JSON.stringify(result, null, 2));

  if (!success) {
    process.exitCode = 1;
    if (browserStderr) {
      console.error("--- browser stderr (tail) ---");
      console.error(browserStderr.slice(-4000));
    }
  }
} catch (error) {
  failures.push(error.stack || error.message);
  console.error(JSON.stringify({ failures, page: pageState, networkEvents, consoleEvents }, null, 2));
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
    spawnSync("taskkill.exe", ["/PID", String(browser.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitForPage(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await response.json();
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

async function evaluate(cdp, expression) {
  const response = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (response.exceptionDetails) {
    const description = response.exceptionDetails.exception && response.exceptionDetails.exception.description;
    throw new Error(description || response.exceptionDetails.text || "Evaluation failed");
  }
  return response.result.value;
}

async function readPageState(cdp) {
  try {
    return await evaluate(cdp, `(() => {
      const getComputed = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const style = getComputedStyle(el);
        return {
          backgroundColor: style.backgroundColor,
          backdropFilter: style.backdropFilter || style.webkitBackdropFilter || "",
          borderRadius: style.borderRadius,
          color: style.color,
        };
      };
      const frame = document.getElementById("we-sync-bing-frame");
      return {
        href: location.href,
        title: document.title,
        readyState: document.readyState,
        themeClass: document.documentElement.classList.contains("we-sync-bing"),
        scriptMarker: document.documentElement.dataset.weSyncBingInjected || "",
        backgroundCheck: document.documentElement.dataset.weSyncBingBackgroundCheck || "",
        backgroundInjected: document.documentElement.dataset.weSyncBingBackgroundInjected || "",
        debugState: document.documentElement.dataset.weSyncBingDebug || "",
        framePresent: Boolean(frame),
        frameConnected: frame ? frame.isConnected : false,
        frameSrc: frame ? frame.getAttribute("src") : "",
        iframeCount: document.querySelectorAll("iframe").length,
        bodyIncludesFrameId: Boolean(document.body && document.body.innerHTML.includes("we-sync-bing-frame")),
        domApi: {
          getElementById: document.getElementById.toString().slice(0, 220),
          querySelectorAll: document.querySelectorAll.toString().slice(0, 220),
        },
        iframeSummaries: Array.from(document.querySelectorAll("iframe")).slice(0, 10).map((item) => ({
          id: item.id,
          src: (item.getAttribute("src") || "").slice(0, 120),
          connected: item.isConnected,
        })),
        bodyBackground: getComputedStyle(document.body).backgroundColor,
        htmlBackground: getComputedStyle(document.documentElement).backgroundColor,
        resultCount: document.querySelectorAll("#b_results > li.b_algo").length,
        resultStyle: getComputed("#b_results > li.b_algo"),
        headerStyle: getComputed("#b_header"),
        searchStyle: getComputed(".b_searchboxForm"),
        footerStyle: getComputed("#b_footer"),
        tweenStyle: getComputed("#b_tween"),
        scrollHeight: document.documentElement.scrollHeight,
        viewportHeight: window.innerHeight,
      };
    })()`);
  } catch (error) {
    return {
      evaluationError: String(error && error.message || error),
    };
  }
}
