/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    static/transport-js.js
 * Purpose: Pure Browser-JS Transport Adapter (runs at http://127.0.0.1:8000/)
 */

window.TelemetryTransport = (() => {
  const STORAGE_KEY = "pan_monitor_ng_js_state";
  const HISTORY_LIMIT = 120;
  const POLL_INTERVAL_MS = 2000;

  let pollTimer = null;
  let messageHandler = null;

  function loadState() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || { active_slots: 2, firewalls: [] };
    } catch {
      return { active_slots: 2, firewalls: [] };
    }
  }

  function saveState(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  async function proxyFetch(targetUrl) {
    const resp = await fetch(`/api/pan-proxy?url=${encodeURIComponent(targetUrl)}`);
    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(text || `Proxy HTTP ${resp.status}`);
    }
    return text;
  }

  async function runPollCycle() {
    if (!messageHandler) return;
    const state = loadState();
    if (!state.firewalls.length) return;

    const results = await Promise.all(
      state.firewalls.map((fw) => window.PanPollerCore.fetchMetrics(proxyFetch, fw))
    );

    const latestState = loadState();
    for (const sample of results) {
      if (sample.status === "online") {
        const fw = latestState.firewalls.find((f) => f.fw_id === sample.fw_id);
        if (fw) {
          fw.history = [...(fw.history || []), sample].slice(-HISTORY_LIMIT);
        }
      }
    }
    saveState(latestState);
    messageHandler({ type: "tick", firewalls: results });
  }

  return {
    mode: "browser-js",

    async connect({ onOpen, onMessage }) {
      messageHandler = onMessage;
      if (onOpen) onOpen();

      let state = loadState();

      // Auto-seed from config.yaml via /api/config-seed when localStorage is empty (e.g. Incognito)
      if (!state.firewalls || state.firewalls.length === 0) {
        try {
          const resp = await fetch("/api/config-seed");
          if (resp.ok) {
            const seed = await resp.json();
            if (seed.firewalls && seed.firewalls.length > 0) {
              state = {
                active_slots: seed.active_slots || 2,
                firewalls: seed.firewalls,
              };
              saveState(state);
            }
          }
        } catch (err) {
          console.warn("Config seed unavailable, starting with empty inventory:", err);
        }
      }

      if (onMessage) {
        onMessage({
          type: "init",
          active_slots: state.active_slots || 2,
          firewalls: state.firewalls,
        });
      }

      if (pollTimer) clearInterval(pollTimer);
      if (state.firewalls && state.firewalls.length > 0) {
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
        apiKey = await window.PanPollerCore.keygen(proxyFetch, hostname, username, password);
        if (!apiKey) throw new Error("PAN-OS keygen returned empty API key");
      }

      const fwId = `fw-${Math.random().toString(16).slice(2, 8)}`;
      const newFw = { fw_id: fwId, name, hostname, api_key: apiKey, history: [] };

      const initialSample = await window.PanPollerCore.fetchMetrics(proxyFetch, newFw);
      if (initialSample.status !== "online") {
        throw new Error(`Cannot connect to ${hostname}: ${initialSample.error || "Authentication or connection failed"}`);
      }

      newFw.history = [initialSample];
      const state = loadState();
      state.firewalls.push(newFw);
      saveState(state);

      if (messageHandler) {
        messageHandler({
          type: "fw_added",
          firewall: { fw_id: fwId, name, hostname, initial_sample: initialSample },
        });
      }

      return { status: "ok", fw_id: fwId };
    },

    async removeFirewall(fwId) {
      const state = loadState();
      state.firewalls = state.firewalls.filter((f) => f.fw_id !== fwId);
      saveState(state);

      if (messageHandler) {
        messageHandler({ type: "fw_removed", fw_id: fwId });
      }
      return { status: "ok", fw_id: fwId };
    },

    async clearSessions(fwId) {
      const state = loadState();
      const fw = state.firewalls.find((f) => f.fw_id === fwId);
      if (!fw) throw new Error("Firewall not found");
      return await window.PanPollerCore.clearAllSessions(proxyFetch, fw);
    },

    async exportHistory(fwId, fwName) {
      const state = loadState();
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