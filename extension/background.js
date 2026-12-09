/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    extension/background.js
 * Purpose: Chrome/Edge Manifest V3 Service Worker (Launches Dashboard Tab)
 */

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL("static/index.html") });
});