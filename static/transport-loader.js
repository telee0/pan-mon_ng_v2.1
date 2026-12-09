/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    static/transport-loader.js
 * Purpose: Loads the active transport adapter and app.js in strict execution order
 */

(function () {
  const isExtension = window.location.protocol === "chrome-extension:";
  const isPythonMode = !isExtension && window.location.pathname.startsWith("/py");

  const scripts = [];
  if (isExtension) {
    scripts.push(chrome.runtime.getURL("static/pan-poller-core.js"));
    scripts.push(chrome.runtime.getURL("extension/transport-ext.js"));
    scripts.push(chrome.runtime.getURL("static/app.js"));
  } else if (isPythonMode) {
    scripts.push("/static/transport-ws.js");
    scripts.push("/static/app.js");
  } else {
    scripts.push("/static/pan-poller-core.js");
    scripts.push("/static/transport-js.js");
    scripts.push("/static/app.js");
  }

  for (const src of scripts) {
    const tag = document.createElement("script");
    tag.src = src;
    tag.async = false;
    document.body.appendChild(tag);
  }
})();