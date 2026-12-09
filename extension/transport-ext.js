/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    extension/transport-ext.js
 * Purpose: Chrome/Edge Extension Transport Adapter (Tab-Context Fetch + chrome.storage.local)
 */

window.TelemetryTransport = (() => {
  const STORAGE_KEY = "pan_monitor_ng_ext_state";
  const HISTORY_LIMIT = 120;
  const POLL_INTERVAL_MS = 2000;

  let pollTimer = null;
  let messageHandler = null;

  async function loadState() {
    const res = await chrome.storage.local.get(STORAGE_KEY);
    return res[STORAGE_KEY] || { active_slots: 2, firewalls: [] };
  }

  async function saveState(state) {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  }

  async function directPanFetch(targetUrl) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let resp;
    try {
      resp = await fetch(targetUrl, { signal: controller.signal });
    } catch (err) {
      clearTimeout(timer);
      if (err.name === "AbortError") {
        throw new Error("Connection timed out (8s). Check that the firewall IP is reachable.");
      }
      let origin = targetUrl;
      try {
        origin = new URL(targetUrl).origin;
      } catch (_) {}
      throw new Error(
        `Browser blocked the firewall's self-signed HTTPS certificate. Open ${origin} in a new tab, click Advanced -> Proceed, then retry.`
      );
    }
    clearTimeout(timer);

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(text || `HTTP ${resp.status}`);
    }
    return text;
  }

  async function runPollCycle() {
    if (!messageHandler) return;
    const state = await loadState();
    if (!state.firewalls.length) return;

    const results = await Promise.all(
      state.firewalls.map((fw) => window.PanPollerCore.fetchMetrics(directPanFetch, fw))
    );

    const latestState = await loadState();
    for (const sample of results) {
      if (sample.status === "online") {
        const fw = latestState.firewalls.find((f) => f.fw_id === sample.fw_id);
        if (fw) {
          fw.history = [...(fw.history || []), sample].slice(-HISTORY_LIMIT);
        }
      }
    }
    await saveState(latestState);
    messageHandler({ type: "tick", firewalls: results });
  }

  return {
    mode: "browser-ext",

    async connect({ onOpen, onMessage }) {
      messageHandler = onMessage;
      if (onOpen) onOpen();

      const state = await loadState();
      if (onMessage) {
        onMessage({
          type: "init",
          active_slots: state.active_slots || 2,
          firewalls: state.firewalls,
        });
      }

      if (pollTimer) clearInterval(pollTimer);
      if (state.firewalls.length > 0) {
        runPollCycle();
      }
      pollTimer = setInterval(runPollCycle, POLL_INTERVAL_MS);
    },

    async addFirewall(payload) {
      const password = (payload.password || "").trim();
      let apiKey = (payload.api_key || "").trim();
      if (!password && !apiKey) {
        throw new Error("Authentication required: provide either a Password or an API Key.");
      }

      const hostname = (payload.hostname || "").trim();
      const name = (payload.name || hostname).trim();
      const username = (payload.username || "admin").trim();

      if (!apiKey) {
        apiKey = await window.PanPollerCore.keygen(directPanFetch, hostname, username, password);
        if (!apiKey) throw new Error("PAN-OS keygen returned empty API key");
      }

      const fwId = `fw-${Math.random().toString(16).slice(2, 8)}`;
      const newFw = { fw_id: fwId, name, hostname, api_key: apiKey, history: [] };

      const initialSample = await window.PanPollerCore.fetchMetrics(directPanFetch, newFw);
      if (initialSample.status !== "online") {
        throw new Error(initialSample.error || `Cannot connect to ${hostname}`);
      }

      newFw.history = [initialSample];
      const state = await loadState();
      state.firewalls.push(newFw);
      await saveState(state);

      if (messageHandler) {
        messageHandler({
          type: "fw_added",
          firewall: { fw_id: fwId, name, hostname, initial_sample: initialSample },
        });
      }

      return { status: "ok", fw_id: fwId };
    },

    async removeFirewall(fwId) {
      const state = await loadState();
      state.firewalls = state.firewalls.filter((f) => f.fw_id !== fwId);
      await saveState(state);

      if (messageHandler) {
        messageHandler({ type: "fw_removed", fw_id: fwId });
      }
      return { status: "ok", fw_id: fwId };
    },

    async clearSessions(fwId) {
      const state = await loadState();
      const fw = state.firewalls.find((f) => f.fw_id === fwId);
      if (!fw) throw new Error("Firewall not found");
      return await window.PanPollerCore.clearAllSessions(directPanFetch, fw);
    },

    async exportHistory(fwId, fwName) {
      const state = await loadState();
      const fw = state.firewalls.find((f) => f.fw_id === fwId);
      if (!fw) throw new Error("Firewall not found");

      const data = { fw_id: fwId, name: fw.name, samples: fw.history || [] };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const safeName = (fwName || fw.name || fwId).replace(/[^a-zA-Z0-9_-]/g, "_");
      link.href = url;
      link.download = `${safeName}_telemetry.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  };
})();