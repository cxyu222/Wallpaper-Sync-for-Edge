"use strict";

const BING_URL = /^https:\/\/(?:www\.|cn\.)?bing\.com\//;
const pendingByTab = new Map();

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") {
    return;
  }

  const url = tab.url || changeInfo.url || "";
  if (!BING_URL.test(url)) {
    return;
  }

  const previous = pendingByTab.get(tabId);
  if (previous) {
    clearTimeout(previous);
  }

  const timer = setTimeout(() => {
    pendingByTab.delete(tabId);
    ensureBingTheme(tabId).catch(() => {});
  }, 1500);
  pendingByTab.set(tabId, timer);
});

async function ensureBingTheme(tabId) {
  const stored = await chrome.storage.local.get({ bingTheme: true });
  if (stored.bingTheme === false) {
    return;
  }

  const check = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: () => {
      document.documentElement.dataset.weSyncBingBackgroundCheck = String(Date.now());
      return Boolean(document.getElementById("we-sync-bing-frame"));
    },
  });
  if (check.length > 0 && check[0].result === true) {
    return;
  }

  await chrome.scripting
    .insertCSS({
      target: { tabId, frameIds: [0] },
      files: ["bing.css"],
    })
    .catch(() => {});

  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    files: ["bing.js"],
  });

  await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [0] },
      func: () => {
        document.documentElement.dataset.weSyncBingBackgroundInjected = String(Date.now());
      },
    })
    .catch(() => {});
}
