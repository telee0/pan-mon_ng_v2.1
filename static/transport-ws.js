/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    static/transport-ws.js
 * Purpose: WebSocket and REST transport adapter for the Python FastAPI backend.
 * Version: 2.1.0 [Dec 9, 2026]
 * Author:  Terence Lee <telee.hk@gmail.com>
 */

window.TelemetryTransport = {
  mode: "python-ws",

  connect({ onOpen, onMessage, onClose }) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => onOpen && onOpen();
    ws.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        onMessage && onMessage(payload);
      } catch (err) {
        console.error("Failed to parse WebSocket telemetry payload:", err);
      }
    };
    ws.onclose = () => onClose && onClose();
    return ws;
  },

  async addFirewall(payload) {
    const resp = await fetch("/api/firewalls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || `Failed to add firewall (HTTP ${resp.status})`);
    }
    return data;
  },

  async removeFirewall(fwId) {
    const resp = await fetch(`/api/firewalls/${encodeURIComponent(fwId)}`, {
      method: "DELETE",
    });
    if (!resp.ok) {
      let detail = `HTTP ${resp.status}`;
      try {
        const errData = await resp.json();
        if (errData.detail) detail = errData.detail;
      } catch (_) {}
      throw new Error(detail);
    }
    return { status: "ok", fw_id: fwId };
  },

  async clearSessions(fwId) {
    const resp = await fetch(`/api/firewalls/${encodeURIComponent(fwId)}/clear-sessions`, {
      method: "POST",
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.detail || "Failed to clear sessions");
    }
    return data;
  },

  async exportHistory(fwId, fwName) {
    const resp = await fetch(`/api/firewalls/${encodeURIComponent(fwId)}/export`);
    if (!resp.ok) {
      throw new Error(`Export failed (HTTP ${resp.status})`);
    }
    const data = await resp.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const safeName = (fwName || fwId).replace(/[^a-zA-Z0-9_-]/g, "_");
    link.href = url;
    link.download = `${safeName}_telemetry.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};