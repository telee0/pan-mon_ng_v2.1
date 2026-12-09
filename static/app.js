/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    static/app.js
 * Purpose: Telemetry stream consumer, 2D/3D Chart.js & Plotly rendering, and multi-panel UI logic.
 * Version: 2.1.0 [Dec 9, 2026]
 * Author:  Terence Lee <telee.hk@gmail.com>
 *
 * Quick Start:
 *   Loaded by static/transport-loader.js (start server via: uvicorn main:app --host 127.0.0.1 --port 8000)
 */

const MAX_POINTS = 120;

const fwStore = {};
const slots = {};
const deletedFwIds = new Set();
let activeSlotCount = 2;
let isPaused = false;
let isAIEnabled = localStorage.getItem("panmon_ai_enabled") !== "false";

const MP_CPU_META = {
  active: { label: "Active CPU Total",  color: "#0ea5e9", defaultOn: true,  order: 0 },
  us:     { label: "User Space (us)",   color: "#fa582d", defaultOn: true,  order: 1 },
  sy:     { label: "Kernel System (sy)",color: "#10b981", defaultOn: true,  order: 2 },
  wa:     { label: "I/O Wait (wa)",     color: "#f59e0b", defaultOn: true,  order: 3 },
  si:     { label: "Software IRQ (si)", color: "#a855f7", defaultOn: false, order: 4 },
  hi:     { label: "Hardware IRQ (hi)", color: "#f43f5e", defaultOn: false, order: 5 },
  ni:     { label: "Nice Priority (ni)",color: "#14b8a6", defaultOn: false, order: 6 },
  st:     { label: "Steal Time (st)",   color: "#eab308", defaultOn: false, order: 7 },
  id:     { label: "Idle (id)",         color: "#64748b", defaultOn: false, order: 8 },
};

const MP_MEM_META = {
  "used":       { label: "Used Memory",      color: "#fa582d", defaultOn: true,  order: 0 },
  "buff/cache": { label: "Buffer / Cache",   color: "#0ea5e9", defaultOn: true,  order: 1 },
  "avail":      { label: "Available Memory", color: "#10b981", defaultOn: true,  order: 2 },
  "free":       { label: "Free Memory",      color: "#a855f7", defaultOn: false, order: 3 },
  "total":      { label: "Total Memory",     color: "#64748b", defaultOn: false, order: 4 },
};

const FALLBACK_SERIES_COLORS = [
  "#0ea5e9", "#fa582d", "#10b981", "#f59e0b", "#a855f7", "#f43f5e", "#14b8a6", "#eab308", "#38bdf8",
];

const DP_PALETTES = {
  default: [
    { line: "#0ea5e9", fill: "rgba(14, 165, 233, 0.32)" },
    { line: "#10b981", fill: "rgba(16, 185, 129, 0.32)" },
    { line: "#f59e0b", fill: "rgba(245, 158, 11, 0.32)" },
    { line: "#a855f7", fill: "rgba(168, 85, 247, 0.32)" },
    { line: "#f43f5e", fill: "rgba(244, 63, 94, 0.32)" },
    { line: "#14b8a6", fill: "rgba(20, 184, 166, 0.32)" },
  ],
  pan: [
    { line: "#fa582d", fill: "rgba(250, 88, 45, 0.34)" },
    { line: "#00a8b5", fill: "rgba(0, 168, 181, 0.30)" },
    { line: "#f59e0b", fill: "rgba(245, 158, 11, 0.30)" },
    { line: "#e11d48", fill: "rgba(225, 29, 72, 0.28)" },
    { line: "#7c3aed", fill: "rgba(124, 58, 237, 0.28)" },
    { line: "#0284c7", fill: "rgba(2, 132, 199, 0.28)" },
  ],
};

const CAMERA_PRESETS = {
  default: { eye: { x: 1.75, y: -1.85, z: 0.90 }, up: { x: 0, y: 0, z: 1 } },
  side:    { eye: { x: 0.01, y: -2.55, z: 0.30 }, up: { x: 0, y: 0, z: 1 } },
  front:   { eye: { x: 2.55, y: 0.01,  z: 0.35 }, up: { x: 0, y: 0, z: 1 } },
  top:     { eye: { x: 0.01, y: -0.01, z: 2.60 }, up: { x: 0, y: 1, z: 0 } },
};

function syncAIButtonUI() {
  const btn = document.getElementById("ai-toggle-btn");
  if (!btn) return;
  btn.textContent = isAIEnabled ? "AI Analyzer: ON" : "AI Analyzer: OFF";
  if (isAIEnabled) {
    btn.className = "btn-accent-solid px-3 py-1.5 rounded border border-transparent text-xs font-medium transition";
  } else {
    btn.className = "app-control px-3 py-1.5 rounded border text-xs font-medium transition opacity-75";
  }
}

function applyAIVisibilityToAllSlots() {
  Object.entries(slots).forEach(([idxStr, slotObj]) => {
    const slotIdx = parseInt(idxStr, 10);
    const fw = fwStore[slotObj.selectedFwId];
    const isOffline = fw?.latestSample?.status === "offline";
    const banner = document.getElementById(`ai-banner-${slotIdx}`);
    const scoreWrap = document.getElementById(`ai-score-wrap-${slotIdx}`);
    if (banner) banner.classList.toggle("hidden", !isAIEnabled && !isOffline);
    if (scoreWrap) scoreWrap.classList.toggle("hidden", !isAIEnabled && !isOffline);
  });
}

function toggleAIAnalyzer() {
  isAIEnabled = !isAIEnabled;
  localStorage.setItem("panmon_ai_enabled", String(isAIEnabled));
  syncAIButtonUI();
  applyAIVisibilityToAllSlots();

  if (isAIEnabled) {
    Object.entries(slots).forEach(([idxStr, slotObj]) => {
      const fw = fwStore[slotObj.selectedFwId];
      if (fw?.latestSample) {
        renderSampleToSlot(parseInt(idxStr, 10), fw.latestSample, false);
      }
    });
  }
}

function getCurrentThemeName() {
  const cls = document.documentElement.className;
  if (cls.includes("theme-light")) return "light";
  if (cls.includes("theme-pan")) return "pan";
  return "dark";
}

function getChartTheme() {
  const mode = getCurrentThemeName();

  if (mode === "light") {
    return {
      mode,
      tickColor: "#475569",
      coreTickColor: "#334155",
      gridColor: "#e2e8f0",
      legendColor: "#334155",
      maxBarBg: "rgba(100, 116, 139, 0.18)",
      shadowColor: "rgba(15, 23, 42, 0.18)",
      plotlyText: "#334155",
      plotlyGrid: "#cbd5e1",
      plotlyBgWall: "rgba(241, 245, 249, 0.65)",
      legendBg: "rgba(255, 255, 255, 0.88)",
      cpuAvgLine: "#0284c7",
      cpuAvgFill: "rgba(2, 132, 199, 0.24)",
      cpuMaxLine: "#f43f5e",
      cpuMaxFill: "rgba(244, 63, 94, 0.18)",
      barNormal: "#059669",
      barWarn: "#d97706",
      barCrit: "#e11d48",
      dpPalette: DP_PALETTES.default,
    };
  }

  if (mode === "pan") {
    return {
      mode,
      tickColor: "#52525b",
      coreTickColor: "#27272a",
      gridColor: "#e5ded7",
      legendColor: "#27272a",
      maxBarBg: "rgba(113, 113, 122, 0.18)",
      shadowColor: "rgba(24, 24, 27, 0.18)",
      plotlyText: "#27272a",
      plotlyGrid: "#cfc5bc",
      plotlyBgWall: "rgba(245, 241, 237, 0.85)",
      legendBg: "rgba(255, 255, 255, 0.90)",
      cpuAvgLine: "#fa582d",
      cpuAvgFill: "rgba(250, 88, 45, 0.26)",
      cpuMaxLine: "#00a8b5",
      cpuMaxFill: "rgba(0, 168, 181, 0.20)",
      barNormal: "#fa582d",
      barWarn: "#d97706",
      barCrit: "#dc2626",
      dpPalette: DP_PALETTES.pan,
    };
  }

  return {
    mode,
    tickColor: "#64748b",
    coreTickColor: "#cbd5e1",
    gridColor: "#1e293b",
    legendColor: "#cbd5e1",
    maxBarBg: "rgba(148, 163, 184, 0.22)",
    shadowColor: "rgba(0, 0, 0, 0.65)",
    plotlyText: "#cbd5e1",
    plotlyGrid: "#334155",
    plotlyBgWall: "rgba(15, 23, 42, 0.45)",
    legendBg: "rgba(15, 23, 42, 0.78)",
    cpuAvgLine: "#0ea5e9",
    cpuAvgFill: "rgba(14, 165, 233, 0.28)",
    cpuMaxLine: "#f43f5e",
    cpuMaxFill: "rgba(244, 63, 94, 0.22)",
    barNormal: "#059669",
    barWarn: "#d97706",
    barCrit: "#e11d48",
    dpPalette: DP_PALETTES.default,
  };
}

function syncThemeButtonsUI() {
  const current = getCurrentThemeName();
  const styles = {
    dark: "w-4 h-4 rounded-full bg-[#090d16] border border-slate-500 transition-transform",
    light: "w-4 h-4 rounded-full bg-white border border-slate-400 transition-transform",
    pan: "w-4 h-4 rounded-full bg-[#fa582d] border border-[#ff8a6b] transition-transform",
  };

  ["dark", "light", "pan"].forEach((name) => {
    const btn = document.getElementById(`theme-btn-${name}`);
    if (!btn) return;
    if (name === current) {
      if (name === "pan") {
        btn.className = `${styles[name]} scale-110 ring-2 ring-offset-1 ring-[#fa582d] ring-offset-transparent`;
      } else {
        btn.className = `${styles[name]} scale-110 ring-2 ring-offset-1 ring-cyan-400 ring-offset-transparent`;
      }
    } else {
      btn.className = `${styles[name]} opacity-70 hover:opacity-100 hover:scale-105`;
    }
  });
}

function setTheme(themeName) {
  document.documentElement.className = `theme-${themeName}`;
  localStorage.setItem("panmon_theme", themeName);
  syncThemeButtonsUI();
  applyThemeToAllCharts();
}

function applyThemeToAllCharts() {
  const t = getChartTheme();
  Object.entries(slots).forEach(([slotIdx, slotObj]) => {
    const { cpu2dChart, coresChart, resChart, mpCpuChart, mpMemChart } = slotObj;

    cpu2dChart.data.datasets[0].borderColor = t.cpuAvgLine;
    cpu2dChart.data.datasets[0].backgroundColor = t.cpuAvgFill;
    cpu2dChart.data.datasets[1].borderColor = t.cpuMaxLine;
    cpu2dChart.data.datasets[1].backgroundColor = t.cpuMaxFill;

    [cpu2dChart, resChart, mpCpuChart, mpMemChart].forEach((c) => {
      if (!c) return;
      c.options.scales.x.ticks.color = t.tickColor;
      c.options.scales.x.grid.color = t.gridColor;
      c.options.scales.y.ticks.color = t.tickColor;
      c.options.scales.y.grid.color = t.gridColor;
      c.options.plugins.legend.labels.color = t.legendColor;
      c.update("none");
    });

    coresChart.options.scales.x.ticks.color = t.coreTickColor;
    coresChart.options.scales.y.ticks.color = t.tickColor;
    coresChart.options.scales.y.grid.color = t.gridColor;
    coresChart.options.plugins.legend.labels.color = t.legendColor;
    coresChart.data.datasets[1].backgroundColor = t.maxBarBg;
    coresChart.update("none");

    const fw = fwStore[slotObj.selectedFwId];
    if (fw && slotObj.viewMode === "3d") {
      renderTopCpuChart(parseInt(slotIdx, 10), fw);
    }
  });
}

const bar3DAndValuePlugin = {
  id: "bar3DAndValue",
  beforeDatasetDraw(chart, args) {
    if (chart.config.type !== "bar" || args.index !== 0) return;
    const { ctx } = chart;
    const t = getChartTheme();
    ctx.save();
    ctx.shadowColor = t.shadowColor;
    ctx.shadowBlur = 7;
    ctx.shadowOffsetX = 4;
    ctx.shadowOffsetY = 3;
  },
  afterDatasetDraw(chart, args) {
    if (chart.config.type !== "bar" || args.index !== 0) return;
    const { ctx } = chart;
    ctx.restore();

    const meta = chart.getDatasetMeta(0);
    const dataset = chart.data.datasets[0];
    const mode = getCurrentThemeName();
    const totalBars = dataset.data.length;
    const isHighDensity = totalBars > 48;

    let peakIndices = null;
    if (isHighDensity) {
      peakIndices = new Set(
        dataset.data
          .map((v, i) => ({ v: v || 0, i }))
          .filter((item) => item.v > 0)
          .sort((a, b) => b.v - a.v)
          .slice(0, 8)
          .map((item) => item.i)
      );
    }

    ctx.save();
    meta.data.forEach((bar, idx) => {
      const val = dataset.data[idx];
      if (val === undefined || val === null) return;

      const x = bar.x;
      const y = bar.y;
      const w = bar.width;
      const h = bar.base - y;
      const left = x - w / 2;

      if (h > 2 && w > 2) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
        ctx.fillRect(left, y, w, Math.min(3, h));

        if (w > 4) {
          ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
          ctx.fillRect(left, y, Math.min(2.5, w * 0.2), h);
        }
      }

      if (isHighDensity && !peakIndices.has(idx)) return;

      if (mode === "light") {
        ctx.fillStyle = val > 85 ? "#be123c" : val > 65 ? "#b45309" : "#1e293b";
      } else if (mode === "pan") {
        ctx.fillStyle = val > 85 ? "#be123c" : val > 65 ? "#b45309" : "#18181b";
      } else {
        ctx.fillStyle = val > 85 ? "#fda4af" : val > 65 ? "#fde68a" : "#e2e8f0";
      }

      ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${val}`, x, Math.max(y - 3, 12));
    });
    ctx.restore();
  },
};

Chart.register(bar3DAndValuePlugin);

function togglePause() {
  isPaused = !isPaused;
  const btn = document.getElementById("pause-btn");
  btn.textContent = isPaused ? "Resume Stream" : "Pause Stream";
  if (isPaused) {
    btn.classList.add("btn-accent-solid");
    btn.classList.remove("app-control");
  } else {
    btn.classList.remove("btn-accent-solid");
    btn.classList.add("app-control");
  }
}

async function clearFirewallSessions(slotIdx) {
  const slotObj = slots[slotIdx];
  const fw = fwStore[slotObj?.selectedFwId];
  if (!slotObj || !fw) return;

  const confirmed = window.confirm(
    `WARNING: This will execute "clear session all" on ${fw.name} (${fw.hostname}) and clear all active sessions across all DPs.\n\nProceed?`
  );
  if (!confirmed) return;

  const btn = document.getElementById(`clear-sess-btn-${slotIdx}`);
  const tbody = document.getElementById(`session-tbody-${slotIdx}`);
  const originalText = btn ? btn.textContent : "Clear Sessions (All DPs)";

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Clearing...";
  }

  try {
    const data = await window.TelemetryTransport.clearSessions(fw.fw_id);

    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="2" class="py-3 px-3 text-center text-kpi-emerald font-sans font-medium">${data.message || "All sessions cleared."} Refreshing on next tick...</td></tr>`;
    }
    document.getElementById(`kpi-tp-${slotIdx}`).textContent = "0 kbps";
    document.getElementById(`kpi-pps-${slotIdx}`).textContent = "0/s";
    document.getElementById(`kpi-cps-${slotIdx}`).textContent = "0 cps";
    document.getElementById(`kpi-util-${slotIdx}`).textContent = "0%";
  } catch (err) {
    alert(`Clear sessions failed on ${fw.name}: ${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }
}

async function exportSlotHistory(slotIdx) {
  const slotObj = slots[slotIdx];
  const fw = fwStore[slotObj?.selectedFwId];
  if (!fw) return;
  try {
    await window.TelemetryTransport.exportHistory(fw.fw_id, fw.name);
  } catch (err) {
    alert(`Export failed: ${err.message}`);
  }
}

async function capturePanelScreenshot(slotIdx) {
  const slotObj = slots[slotIdx];
  const panelEl = document.getElementById(`slot-panel-${slotIdx}`);
  const btn = document.getElementById(`snap-btn-${slotIdx}`);
  const tableWrap = document.getElementById(`session-table-wrap-${slotIdx}`);
  if (!slotObj || !panelEl || typeof html2canvas === "undefined") return;

  const originalHtml = btn.innerHTML;
  const prevTableClass = tableWrap ? tableWrap.className : "";
  btn.innerHTML = "...";
  btn.disabled = true;

  let tempImg = null;
  const chart3dEl = document.getElementById(`chart-3d-${slotIdx}`);

  try {
    if (slotObj.viewMode === "3d" && chart3dEl && typeof Plotly !== "undefined") {
      const rect = chart3dEl.getBoundingClientRect();
      const dataUrl = await Plotly.toImage(chart3dEl, {
        format: "png",
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      });
      tempImg = document.createElement("img");
      tempImg.src = dataUrl;
      tempImg.style.cssText = "position:absolute; inset:0; width:100%; height:100%; z-index:10; pointer-events:none;";
      chart3dEl.style.position = "relative";
      chart3dEl.appendChild(tempImg);
    }

    if (tableWrap) {
      tableWrap.className = "app-border rounded-lg border overflow-x-auto";
    }

    await new Promise((r) => requestAnimationFrame(r));

    const bgColor = getComputedStyle(panelEl).backgroundColor || "#0f172a";
    const fullWidth = Math.ceil(panelEl.offsetWidth);
    const fullHeight = Math.ceil(panelEl.offsetHeight);

    const canvas = await html2canvas(panelEl, {
      backgroundColor: bgColor,
      scale: 2,
      useCORS: true,
      logging: false,
      width: fullWidth,
      height: fullHeight,
      windowWidth: Math.max(document.documentElement.scrollWidth, fullWidth + 48),
      windowHeight: Math.max(document.documentElement.scrollHeight, fullHeight + 200),
      scrollX: 0,
      scrollY: 0,
      ignoreElements: (el) => el.dataset?.noCapture === "true",
      onclone: (clonedDoc) => {
        const header = clonedDoc.querySelector("header");
        if (header) header.style.display = "none";

        const clonedPanel = clonedDoc.getElementById(`slot-panel-${slotIdx}`);
        if (!clonedPanel) return;

        clonedPanel.style.height = "auto";
        clonedPanel.style.maxHeight = "none";
        clonedPanel.style.overflow = "visible";

        const clonedTableWrap = clonedDoc.getElementById(`session-table-wrap-${slotIdx}`);
        if (clonedTableWrap) {
          clonedTableWrap.style.maxHeight = "none";
          clonedTableWrap.style.overflow = "visible";
        }

        ["tp", "pps", "cps", "util"].forEach((k) => {
          const kpiEl = clonedDoc.getElementById(`kpi-${k}-${slotIdx}`);
          if (kpiEl) {
            kpiEl.style.overflow = "visible";
            kpiEl.style.whiteSpace = "normal";
            kpiEl.style.lineHeight = "1.35";
            kpiEl.style.paddingBottom = "2px";
          }
        });

        clonedPanel.querySelectorAll("button, span.app-control, #badge-" + slotIdx).forEach((el) => {
          const cs = getComputedStyle(el);
          if (cs.display.includes("flex") || cs.display === "inline-block") {
            el.style.display = "inline-block";
            el.style.verticalAlign = "middle";
            el.style.lineHeight = "1.2";
            el.style.textAlign = "center";
          }
        });

        clonedPanel.querySelectorAll("select").forEach((sel) => {
          const selectedText = sel.options[sel.selectedIndex]?.text || sel.value || "";
          const computed = getComputedStyle(sel);
          const isDpSelect = sel.id.startsWith("dp-select-");

          const pill = clonedDoc.createElement("span");
          pill.textContent = selectedText;
          pill.className = sel.className;

          pill.style.display = "inline-block";
          pill.style.verticalAlign = "middle";
          pill.style.whiteSpace = "nowrap";
          pill.style.textAlign = "center";
          pill.style.lineHeight = "1.2";
          pill.style.height = "auto";
          pill.style.boxSizing = "border-box";
          pill.style.padding = isDpSelect ? "1px 4px" : "5px 12px";
          pill.style.fontSize = computed.fontSize;
          pill.style.fontWeight = computed.fontWeight;
          pill.style.fontFamily = computed.fontFamily;
          pill.style.color = computed.color;
          pill.style.backgroundColor = computed.backgroundColor;
          pill.style.borderColor = computed.borderColor;
          pill.style.borderWidth = computed.borderWidth;
          pill.style.borderStyle = computed.borderStyle;
          pill.style.borderRadius = computed.borderRadius;

          sel.replaceWith(pill);
        });
      },
    });

    const fw = fwStore[slotObj.selectedFwId];
    const safeName = (fw?.name || `panel-${slotIdx + 1}`).replace(/[^a-zA-Z0-9_-]/g, "_");
    const dpTag = slotObj.selectedDp || "dp0";
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

    const link = document.createElement("a");
    link.download = `${safeName}_${dpTag}_${ts}.png`;
    link.href = canvas.toDataURL("image/png");
    link.click();
  } catch (err) {
    console.error("Panel screenshot failed:", err);
  } finally {
    if (tableWrap) tableWrap.className = prevTableClass;
    if (tempImg) tempImg.remove();
    btn.innerHTML = originalHtml;
    btn.disabled = false;
  }
}

function setTopChartMode(slotIdx, mode) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;
  slotObj.viewMode = mode;

  const btn2d = document.getElementById(`mode-2d-${slotIdx}`);
  const btn3d = document.getElementById(`mode-3d-${slotIdx}`);
  const wrap2d = document.getElementById(`wrap-2d-${slotIdx}`);
  const wrap3d = document.getElementById(`wrap-3d-${slotIdx}`);
  const controls3d = document.getElementById(`controls-3d-${slotIdx}`);
  const titleEl = document.getElementById(`top-chart-title-${slotIdx}`);

  const activeCls = "btn-accent-solid px-2 py-0.5 text-[11px] rounded transition font-semibold";
  const inactiveCls = "px-2 py-0.5 text-[11px] rounded transition text-secondary-theme hover:opacity-80";

  if (mode === "2d") {
    btn2d.className = activeCls;
    btn3d.className = inactiveCls;
    wrap2d.classList.remove("hidden");
    wrap3d.classList.add("hidden");
    controls3d.classList.add("hidden");
    const dpLabel = (slotObj.selectedDp || "dp0").toUpperCase();
    titleEl.textContent = `DP CPU Utilization (${dpLabel} — Avg & Max)`;
  } else {
    btn3d.className = activeCls;
    btn2d.className = inactiveCls;
    wrap3d.classList.remove("hidden");
    wrap2d.classList.add("hidden");
    controls3d.classList.remove("hidden");
    titleEl.textContent = "3D DP CPU Utilization (All DPs)";
  }

  const fw = fwStore[slotObj.selectedFwId];
  if (fw) renderTopCpuChart(slotIdx, fw);
}

function set3DMetric(slotIdx, metricKey) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;
  slotObj.metric3D = metricKey;

  const btnAvg = document.getElementById(`m3d-avg-${slotIdx}`);
  const btnMax = document.getElementById(`m3d-max-${slotIdx}`);
  const activeCls = "btn-accent-solid px-2 py-0.5 rounded transition font-semibold";
  const inactiveCls = "px-2 py-0.5 rounded transition text-secondary-theme hover:opacity-80";

  if (metricKey === "cpu_avg") {
    btnAvg.className = activeCls;
    btnMax.className = inactiveCls;
  } else {
    btnMax.className = activeCls;
    btnAvg.className = inactiveCls;
  }

  const fw = fwStore[slotObj.selectedFwId];
  if (fw) renderTopCpuChart(slotIdx, fw);
}

function set3DCameraPreset(slotIdx, presetName) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;

  slotObj.cameraRevision = (slotObj.cameraRevision || 0) + 1;
  slotObj.activeCamera = JSON.parse(JSON.stringify(CAMERA_PRESETS[presetName] || CAMERA_PRESETS.default));

  const fw = fwStore[slotObj.selectedFwId];
  if (fw) renderTopCpuChart(slotIdx, fw);
}

function nudge3DCamera(slotIdx, action) {
  const slotObj = slots[slotIdx];
  const container = document.getElementById(`chart-3d-${slotIdx}`);
  if (!slotObj || !container) return;

  const currentEye = container._fullLayout?.scene?.camera?.eye || slotObj.activeCamera.eye;
  let { x, y, z } = currentEye;

  if (action === "rotLeft" || action === "rotRight") {
    const angle = (action === "rotLeft" ? 18 : -18) * (Math.PI / 180);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const nx = x * cos - y * sin;
    const ny = x * sin + y * cos;
    x = nx;
    y = ny;
  } else if (action === "tiltUp") {
    z = Math.min(2.8, z + 0.25);
  } else if (action === "tiltDown") {
    z = Math.max(0.05, z - 0.25);
  } else if (action === "zoomIn") {
    x *= 0.85;
    y *= 0.85;
    z *= 0.85;
  } else if (action === "zoomOut") {
    x *= 1.18;
    y *= 1.18;
    z *= 1.18;
  }

  slotObj.cameraRevision = (slotObj.cameraRevision || 0) + 1;
  slotObj.activeCamera = { eye: { x, y, z }, up: { x: 0, y: 0, z: 1 } };

  const fw = fwStore[slotObj.selectedFwId];
  if (fw) renderTopCpuChart(slotIdx, fw);
}

function toggleHideZeroSessions(slotIdx) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;
  slotObj.hideZeros = !slotObj.hideZeros;
  const fw = fwStore[slotObj.selectedFwId];
  if (fw?.latestSample) {
    renderSessionTable(slotIdx, fw.latestSample);
  }
}

/* ============================================================================
 * Management Plane (MP) Helpers
 * ==========================================================================*/

function toggleMpSection(slotIdx) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;
  slotObj.mpExpanded = !slotObj.mpExpanded;

  const body = document.getElementById(`mp-body-${slotIdx}`);
  const chevron = document.getElementById(`mp-chevron-${slotIdx}`);
  const toggleBtn = document.getElementById(`mp-toggle-btn-${slotIdx}`);

  if (body) body.classList.toggle("hidden", !slotObj.mpExpanded);
  if (chevron) chevron.classList.toggle("rotate-90", slotObj.mpExpanded);
  if (toggleBtn) toggleBtn.setAttribute("aria-expanded", String(slotObj.mpExpanded));

  if (slotObj.mpExpanded) {
    slotObj.mpCpuChart.update("none");
    slotObj.mpMemChart.update("none");
  }
}

function toggleMpCounterSeries(slotIdx, group, counterKey, isChecked) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;

  const visMap = group === "cpu" ? slotObj.mpCpuVisibility : slotObj.mpMemVisibility;
  visMap[counterKey] = isChecked;

  const chart = group === "cpu" ? slotObj.mpCpuChart : slotObj.mpMemChart;
  const dsIdx = chart.data.datasets.findIndex((d) => d._mpKey === counterKey);
  if (dsIdx !== -1) {
    chart.setDatasetVisibility(dsIdx, isChecked);
    chart.update("none");
  }
}

function getSortedMpKeys(keys, metaMap) {
  return [...keys].sort((a, b) => {
    const oa = metaMap[a]?.order ?? 99;
    const ob = metaMap[b]?.order ?? 99;
    if (oa !== ob) return oa - ob;
    return a.localeCompare(b);
  });
}

function syncMpChartDatasets(slotObj, group, availableKeys, historySamples) {
  const isCpu = group === "cpu";
  const chart = isCpu ? slotObj.mpCpuChart : slotObj.mpMemChart;
  const metaMap = isCpu ? MP_CPU_META : MP_MEM_META;
  const visMap = isCpu ? slotObj.mpCpuVisibility : slotObj.mpMemVisibility;
  const sortedKeys = getSortedMpKeys(availableKeys, metaMap);

  const existingKeys = chart.data.datasets.map((d) => d._mpKey).join(",");
  if (existingKeys !== sortedKeys.join(",")) {
    chart.data.datasets = sortedKeys.map((key, idx) => {
      const meta = metaMap[key];
      const defaultVis = meta ? meta.defaultOn : idx < 3;
      if (visMap[key] === undefined) {
        visMap[key] = defaultVis;
      }
      const isVisible = Boolean(visMap[key]);
      const color = meta?.color || FALLBACK_SERIES_COLORS[idx % FALLBACK_SERIES_COLORS.length];

      return {
        _mpKey: key,
        label: meta?.label || key,
        data: [],
        borderColor: color,
        backgroundColor: color,
        tension: 0.25,
        pointRadius: 0,
        borderWidth: 2,
        hidden: !isVisible,
      };
    });
  }

  chart.data.labels = historySamples.map((s) => s.timestamp);
  chart.data.datasets.forEach((ds) => {
    ds.data = historySamples.map((s) => {
      const bucket = isCpu ? s.mp?.cpu : s.mp?.mem;
      const val = bucket?.[ds._mpKey];
      return val !== undefined && val !== null ? val : null;
    });
    const desiredHidden = !Boolean(visMap[ds._mpKey]);
    if (ds.hidden !== desiredHidden) {
      ds.hidden = desiredHidden;
    }
  });
}

function renderMpSection(slotIdx, fw, sample, triggerUpdate = true) {
  const slotObj = slots[slotIdx];
  if (!slotObj || !fw || !sample) return;

  const mp = sample.mp || {};
  const cpu = mp.cpu || {};
  const mem = mp.mem || {};

  const cpuKeys = getSortedMpKeys(Object.keys(cpu), MP_CPU_META);
  const memKeys = getSortedMpKeys(
    Object.keys(mem).filter((k) => k !== "used_pct"),
    MP_MEM_META
  );

  const activeVal = cpu.active !== undefined
    ? cpu.active
    : (cpu.id !== undefined ? Math.max(0, 100 - cpu.id) : undefined);
  const activePct = activeVal !== undefined ? `${activeVal.toFixed(1)}%` : "--%";

  let memSummary = "--";
  if (mem.used !== undefined && mem.total !== undefined) {
    const pctStr = mem.used_pct !== undefined ? ` (${mem.used_pct}%)` : "";
    memSummary = `${mem.used.toFixed(0)} / ${mem.total.toFixed(0)} MiB${pctStr}`;
  } else if (mem.used !== undefined) {
    memSummary = `${mem.used.toFixed(0)} MiB used`;
  }

  document.getElementById(`mp-summary-${slotIdx}`).textContent = `CPU: ${activePct} | Mem: ${memSummary}`;
  document.getElementById(`mp-cpu-now-${slotIdx}`).textContent = activePct;
  document.getElementById(`mp-mem-now-${slotIdx}`).textContent = memSummary;

  const onlineHistory = fw.history.filter((s) => s.status === "online");
  if (cpuKeys.length > 0) {
    syncMpChartDatasets(slotObj, "cpu", cpuKeys, onlineHistory);
  }
  if (memKeys.length > 0) {
    syncMpChartDatasets(slotObj, "mem", memKeys, onlineHistory);
  }

  if (triggerUpdate) {
    const cpuTbody = document.getElementById(`mp-cpu-tbody-${slotIdx}`);
    if (cpuTbody) {
      if (cpuKeys.length === 0) {
        cpuTbody.innerHTML = `<tr><td colspan="3" class="py-2 px-2.5 text-center text-muted-theme font-sans">${mp.error || "No MP CPU counters reported"}</td></tr>`;
      } else {
        cpuTbody.innerHTML = cpuKeys
          .map((key) => {
            const label = MP_CPU_META[key]?.label || key;
            const val = cpu[key] !== undefined ? `${cpu[key].toFixed(1)}%` : "-";
            const checked = slotObj.mpCpuVisibility[key] ? "checked" : "";
            return `
              <tr class="hover:opacity-90">
                <td class="py-0.5 px-2.5 text-center">
                  <input type="checkbox" ${checked} data-action="mp-plot" data-slot="${slotIdx}" data-group="cpu" data-key="${key}" class="app-checkbox rounded cursor-pointer" />
                </td>
                <td class="py-0.5 px-2.5 font-sans text-secondary-theme">${label}</td>
                <td class="py-0.5 px-2.5 text-right text-primary-theme font-semibold">${val}</td>
              </tr>`;
          })
          .join("");
      }
    }

    const memTbody = document.getElementById(`mp-mem-tbody-${slotIdx}`);
    if (memTbody) {
      if (memKeys.length === 0) {
        memTbody.innerHTML = `<tr><td colspan="3" class="py-2 px-2.5 text-center text-muted-theme font-sans">${mp.error || "No MP memory counters reported"}</td></tr>`;
      } else {
        memTbody.innerHTML = memKeys
          .map((key) => {
            const label = MP_MEM_META[key]?.label || key;
            const val = mem[key] !== undefined ? `${mem[key].toFixed(1)} MiB` : "-";
            const checked = slotObj.mpMemVisibility[key] ? "checked" : "";
            return `
              <tr class="hover:opacity-90">
                <td class="py-0.5 px-2.5 text-center">
                  <input type="checkbox" ${checked} data-action="mp-plot" data-slot="${slotIdx}" data-group="mem" data-key="${key}" class="app-checkbox rounded cursor-pointer" />
                </td>
                <td class="py-0.5 px-2.5 font-sans text-secondary-theme">${label}</td>
                <td class="py-0.5 px-2.5 text-right text-primary-theme font-semibold">${val}</td>
              </tr>`;
          })
          .join("");
      }
    }

    if (slotObj.mpExpanded) {
      slotObj.mpCpuChart.update("none");
      slotObj.mpMemChart.update("none");
    }
  }
}

/* ============================================================================
 * Inventory Modal & Firewall Add/Remove
 * ==========================================================================*/

function hideTlsCertBanner() {
  const banner = document.getElementById("tls-cert-banner");
  if (banner) banner.classList.add("hidden");
}

function openInventoryModal() {
  hideTlsCertBanner();
  renderInventoryList();
  document.getElementById("inv-modal").classList.replace("hidden", "flex");
}
function closeInventoryModal() {
  hideTlsCertBanner();
  document.getElementById("inv-modal").classList.replace("flex", "hidden");
}

function renderInventoryList() {
  const listEl = document.getElementById("inventory-list");
  const fws = Object.values(fwStore);
  document.getElementById("inventory-count").textContent = `${fws.length} Firewall${fws.length === 1 ? "" : "s"}`;

  if (fws.length === 0) {
    listEl.innerHTML = `<div class="p-4 text-center text-xs text-muted-theme">No firewalls configured. Add one below.</div>`;
    return;
  }

  listEl.innerHTML = fws
    .map(
      (fw) => `
      <div class="app-sub flex items-center justify-between px-4 py-2.5 text-xs">
        <div>
          <span class="font-semibold text-primary-theme">${fw.name}</span>
          <span class="font-mono text-muted-theme ml-2">${fw.hostname}</span>
        </div>
        <button type="button" data-action="delete-fw" data-fw-id="${fw.fw_id}" class="text-rose-500 hover:text-rose-400 px-2 py-1 rounded transition">
          Remove
        </button>
      </div>
    `
    )
    .join("");
}

async function submitAddFirewall(e) {
  e.preventDefault();
  hideTlsCertBanner();

  const form = e.target;
  const submitBtn = form.querySelector('button[type="submit"]');
  const originalText = submitBtn ? submitBtn.textContent : "Add Firewall";

  const fd = new FormData(form);
  const payload = {
    name: fd.get("name"),
    hostname: fd.get("hostname"),
    username: fd.get("username"),
    password: fd.get("password"),
    api_key: fd.get("api_key"),
    save_to_config: fd.get("save_to_config") === "on",
  };

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Testing connection...";
  }

  try {
    await window.TelemetryTransport.addFirewall(payload);
    form.reset();
    closeInventoryModal();
  } catch (err) {
    const errMsg = err?.message || String(err);
    const tlsBanner = document.getElementById("tls-cert-banner");
    const tlsOpenLink = document.getElementById("tls-cert-open-link");
    const isExtTlsBlock =
      window.TelemetryTransport?.mode === "browser-ext" &&
      (errMsg.includes("self-signed") || errMsg.includes("TLS_UNTRUSTED") || errMsg.includes("Failed to fetch"));

    if (isExtTlsBlock && tlsBanner && tlsOpenLink) {
      const cleanHost = String(payload.hostname || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
      tlsOpenLink.href = `https://${cleanHost}`;
      tlsBanner.classList.remove("hidden");
    } else {
      alert(errMsg);
    }
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = originalText;
    }
  }
}

function clearSlotDisplay(slotIdx) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;

  slotObj.selectedFwId = "";
  slotObj.selectedDp = "";

  const badge = document.getElementById(`badge-${slotIdx}`);
  if (badge) {
    badge.textContent = "INIT";
    badge.className = "app-control text-xs font-bold px-2.5 py-0.5 rounded border";
  }
  const scoreEl = document.getElementById(`score-${slotIdx}`);
  if (scoreEl) scoreEl.textContent = "Score: --";

  const aiList = document.getElementById(`ai-list-${slotIdx}`);
  if (aiList) aiList.innerHTML = `<li>No firewall configured. Add one in Manage Firewalls.</li>`;

  const dpSelect = document.getElementById(`dp-select-${slotIdx}`);
  if (dpSelect) {
    dpSelect.innerHTML = `<option value="dp0" class="app-option">dp0</option>`;
  }

  document.getElementById(`meta-${slotIdx}`).textContent = "No firewall selected. Add one in Manage Firewalls.";
  document.getElementById(`cpu-now-${slotIdx}`).textContent = "Avg: --% | Max: --%";
  document.getElementById(`tasks-now-${slotIdx}`).textContent = "Tasks: --";
  document.getElementById(`res-now-${slotIdx}`).textContent = "Buf: --% | Sess: --%";
  document.getElementById(`kpi-tp-${slotIdx}`).textContent = "--";
  document.getElementById(`kpi-pps-${slotIdx}`).textContent = "--";
  document.getElementById(`kpi-cps-${slotIdx}`).textContent = "--";
  document.getElementById(`kpi-util-${slotIdx}`).textContent = "--";
  document.getElementById(`session-tbody-${slotIdx}`).innerHTML =
    `<tr><td colspan="2" class="py-3 px-3 text-center text-muted-theme font-sans">No firewall configured</td></tr>`;

  document.getElementById(`mp-summary-${slotIdx}`).textContent = "CPU: --% | Mem: --";
  document.getElementById(`mp-cpu-now-${slotIdx}`).textContent = "--%";
  document.getElementById(`mp-mem-now-${slotIdx}`).textContent = "-- MiB";
  document.getElementById(`mp-cpu-tbody-${slotIdx}`).innerHTML = "";
  document.getElementById(`mp-mem-tbody-${slotIdx}`).innerHTML = "";

  [slotObj.cpu2dChart, slotObj.coresChart, slotObj.resChart, slotObj.mpCpuChart, slotObj.mpMemChart].forEach((chart) => {
    if (!chart) return;
    chart.data.labels = [];
    chart.data.datasets.forEach((d) => (d.data = []));
    chart.update("none");
  });

  if (typeof Plotly !== "undefined") {
    const container = document.getElementById(`chart-3d-${slotIdx}`);
    if (container) Plotly.purge(container);
  }
}

function handleFirewallRemoved(fwId) {
  deletedFwIds.add(fwId);
  delete fwStore[fwId];
  renderInventoryList();
  refreshAllSlotDropdowns();

  Object.entries(slots).forEach(([idx, slotObj]) => {
    const slotIdx = parseInt(idx, 10);
    if (slotObj.selectedFwId === fwId || !fwStore[slotObj.selectedFwId]) {
      const remainingIds = Object.keys(fwStore);
      const nextFwId = remainingIds[slotIdx % remainingIds.length] || "";
      if (nextFwId) {
        loadFirewallIntoSlot(slotIdx, nextFwId);
      } else {
        clearSlotDisplay(slotIdx);
      }
    }
  });
}

async function deleteFirewall(fwId) {
  deletedFwIds.add(fwId);
  try {
    await window.TelemetryTransport.removeFirewall(fwId);
    handleFirewallRemoved(fwId);
  } catch (err) {
    deletedFwIds.delete(fwId);
    alert(`Failed to remove firewall (${fwId}): ${err.message}`);
  }
}

function setSlotCount(count) {
  activeSlotCount = count;
  const grid = document.getElementById("panels-grid");
  grid.className =
    count === 1
      ? "p-6 grid grid-cols-1 gap-6"
      : "p-6 grid grid-cols-1 xl:grid-cols-2 gap-6";

  Object.keys(slots).forEach((idxStr) => {
    const idx = parseInt(idxStr, 10);
    if (idx >= count) {
      document.getElementById(`slot-panel-${idx}`)?.remove();
      delete slots[idx];
    }
  });

  const fwIds = Object.keys(fwStore);
  for (let i = 0; i < count; i++) {
    if (!slots[i]) {
      const defaultFwId = fwIds[i] || fwIds[0] || "";
      createSlotPanel(i, defaultFwId);
      if (defaultFwId) {
        loadFirewallIntoSlot(i, defaultFwId);
      } else {
        clearSlotDisplay(i);
      }
    }
  }
}

function refreshAllSlotDropdowns() {
  const fws = Object.values(fwStore);
  Object.entries(slots).forEach(([slotIdx, slotObj]) => {
    const select = document.getElementById(`fw-select-${slotIdx}`);
    if (!select) return;

    if (fws.length === 0) {
      slotObj.selectedFwId = "";
      select.innerHTML = `<option value="" class="app-option">No firewalls configured</option>`;
      return;
    }

    if (!slotObj.selectedFwId || !fwStore[slotObj.selectedFwId]) {
      slotObj.selectedFwId = fws[parseInt(slotIdx, 10) % fws.length].fw_id;
    }

    select.innerHTML = fws
      .map(
        (fw) =>
          `<option value="${fw.fw_id}" class="app-option" ${fw.fw_id === slotObj.selectedFwId ? "selected" : ""}>${fw.name} (${fw.hostname})</option>`
      )
      .join("");
  });
}

function onSlotFirewallChange(slotIdx, newFwId) {
  if (!newFwId) {
    clearSlotDisplay(slotIdx);
    return;
  }
  loadFirewallIntoSlot(slotIdx, newFwId);
}

function onSlotDpChange(slotIdx, newDp) {
  const slotObj = slots[slotIdx];
  if (!slotObj) return;
  slotObj.selectedDp = newDp;
  if (slotObj.viewMode === "2d") {
    document.getElementById(`top-chart-title-${slotIdx}`).textContent =
      `DP CPU Utilization (${newDp.toUpperCase()} — Avg & Max)`;
  }
  loadFirewallIntoSlot(slotIdx, slotObj.selectedFwId, newDp);
}

function createSlotPanel(slotIdx, initialFwId) {
  const grid = document.getElementById("panels-grid");
  const card = document.createElement("section");
  card.id = `slot-panel-${slotIdx}`;
  card.className = "app-card border rounded-xl p-5 flex flex-col gap-4 transition-colors";

  card.innerHTML = `
    <!-- Panel Header: Firewall Selector + DP Selector -->
    <div class="app-border flex flex-wrap items-center justify-between gap-2 border-b pb-3">
      <div class="flex flex-wrap items-center gap-2">
        <span class="app-control text-[11px] font-bold uppercase tracking-wider px-2 py-1 rounded border">
          Panel ${slotIdx + 1}
        </span>
        <select id="fw-select-${slotIdx}" data-action="select-fw" data-slot="${slotIdx}"
          class="app-input font-semibold text-sm rounded-lg px-3 py-1.5 border outline-none transition cursor-pointer">
        </select>
        <div class="app-control flex items-center gap-1 border rounded-lg px-2 py-1">
          <span class="text-[11px] text-muted-theme">DP:</span>
          <select id="dp-select-${slotIdx}" data-action="select-dp" data-slot="${slotIdx}"
            class="bg-transparent text-accent-theme text-xs font-mono font-bold outline-none cursor-pointer">
            <option value="dp0" class="app-option">dp0</option>
          </select>
        </div>
      </div>

      <div class="flex items-center gap-2">
        <div id="ai-score-wrap-${slotIdx}" class="text-right ${isAIEnabled ? "" : "hidden"}">
          <span id="badge-${slotIdx}" class="app-control text-xs font-bold px-2.5 py-0.5 rounded border">INIT</span>
          <div class="text-[11px] text-muted-theme mt-0.5" id="score-${slotIdx}">Score: --</div>
        </div>
        <button
          id="snap-btn-${slotIdx}"
          type="button"
          data-no-capture="true"
          data-action="snap-panel"
          data-slot="${slotIdx}"
          title="Download Panel Screenshot (PNG)"
          class="app-control text-xs px-2.5 py-1.5 rounded border transition flex items-center gap-1"
        >
          &#128247; PNG
        </button>
        <button
          id="export-btn-${slotIdx}"
          type="button"
          data-no-capture="true"
          data-action="export-json"
          data-slot="${slotIdx}"
          title="Export JSON"
          class="app-control text-xs px-2.5 py-1.5 rounded border transition"
        >
          JSON
        </button>
      </div>
    </div>

    <div class="flex justify-between items-center text-xs text-muted-theme -mt-2">
      <span id="meta-${slotIdx}">Waiting for telemetry...</span>
    </div>

    <!-- AI Diagnostic Banner -->
    <div id="ai-banner-${slotIdx}" class="app-sub border rounded-lg p-3 text-xs flex items-start gap-2 ${isAIEnabled ? "" : "hidden"}">
      <span class="font-bold uppercase tracking-wider text-accent-theme shrink-0">[AI]</span>
      <ul id="ai-list-${slotIdx}" class="space-y-1 text-secondary-theme">
        <li>Initializing baseline model...</li>
      </ul>
    </div>

    <!-- 1. Dataplane CPU Utilization (Selectable 2D vs 3D) -->
    <div>
      <div class="flex flex-wrap justify-between items-center gap-2 mb-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <h3 id="top-chart-title-${slotIdx}" class="text-xs font-semibold uppercase tracking-wider text-muted-theme">
            DP CPU Utilization (DP0 — Avg &amp; Max)
          </h3>

          <!-- 2D / 3D Segmented Toggle -->
          <div class="app-sub inline-flex rounded-md p-0.5 border">
            <button id="mode-2d-${slotIdx}" type="button" data-action="chart-mode" data-slot="${slotIdx}" data-mode="2d"
              class="btn-accent-solid px-2 py-0.5 text-[11px] rounded transition font-semibold">
              2D
            </button>
            <button id="mode-3d-${slotIdx}" type="button" data-action="chart-mode" data-slot="${slotIdx}" data-mode="3d"
              class="px-2 py-0.5 text-[11px] rounded transition text-secondary-theme hover:opacity-80">
              3D
            </button>
          </div>
        </div>
        <span class="text-xs font-mono text-accent-theme" id="cpu-now-${slotIdx}">Avg: --% | Max: --%</span>
      </div>

      <!-- 3D Interactive Camera & Metric Control Bar -->
      <div id="controls-3d-${slotIdx}" class="app-sub hidden flex-wrap items-center justify-between gap-2 mb-2 px-2.5 py-1.5 rounded-lg border text-[11px]">
        <div class="flex items-center gap-1.5">
          <span class="text-muted-theme">Metric:</span>
          <div class="app-card inline-flex rounded p-0.5 border app-border">
            <button id="m3d-avg-${slotIdx}" type="button" data-action="metric-3d" data-slot="${slotIdx}" data-metric="cpu_avg"
              class="btn-accent-solid px-2 py-0.5 rounded transition font-semibold">
              Avg %
            </button>
            <button id="m3d-max-${slotIdx}" type="button" data-action="metric-3d" data-slot="${slotIdx}" data-metric="cpu_max"
              class="px-2 py-0.5 rounded transition text-secondary-theme hover:opacity-80">
              Max %
            </button>
          </div>
        </div>

        <div class="flex items-center gap-1">
          <span class="text-muted-theme mr-0.5">Orbit:</span>
          <button type="button" data-action="nudge-3d" data-slot="${slotIdx}" data-nudge="rotLeft" title="Rotate Left" class="app-control px-1.5 py-0.5 rounded border">&#8634;</button>
          <button type="button" data-action="nudge-3d" data-slot="${slotIdx}" data-nudge="rotRight" title="Rotate Right" class="app-control px-1.5 py-0.5 rounded border">&#8635;</button>
          <button type="button" data-action="nudge-3d" data-slot="${slotIdx}" data-nudge="tiltUp" title="Tilt Camera Up" class="app-control px-1.5 py-0.5 rounded border">&#9650;</button>
          <button type="button" data-action="nudge-3d" data-slot="${slotIdx}" data-nudge="tiltDown" title="Tilt Camera Down" class="app-control px-1.5 py-0.5 rounded border">&#9660;</button>
          <button type="button" data-action="nudge-3d" data-slot="${slotIdx}" data-nudge="zoomIn" title="Zoom In" class="app-control px-1.5 py-0.5 rounded border">+</button>
          <button type="button" data-action="nudge-3d" data-slot="${slotIdx}" data-nudge="zoomOut" title="Zoom Out" class="app-control px-1.5 py-0.5 rounded border">&minus;</button>
        </div>

        <div class="flex items-center gap-1">
          <button type="button" data-action="preset-3d" data-slot="${slotIdx}" data-preset="default" title="Reset 3D Isometric View"
            class="bg-accent-soft px-2 py-0.5 rounded border font-medium transition">
            Reset
          </button>
          <button type="button" data-action="preset-3d" data-slot="${slotIdx}" data-preset="side" title="Time-Series Side Profile" class="app-control px-1.5 py-0.5 rounded border">Side</button>
          <button type="button" data-action="preset-3d" data-slot="${slotIdx}" data-preset="front" title="Front DP Height Comparison" class="app-control px-1.5 py-0.5 rounded border">Front</button>
          <button type="button" data-action="preset-3d" data-slot="${slotIdx}" data-preset="top" title="Top-Down Overview" class="app-control px-1.5 py-0.5 rounded border">Top</button>
        </div>
      </div>

      <!-- 2D Container -->
      <div id="wrap-2d-${slotIdx}" class="h-48 w-full">
        <canvas id="chart-2d-${slotIdx}"></canvas>
      </div>

      <!-- 3D Container -->
      <div id="wrap-3d-${slotIdx}" class="app-border hidden h-[430px] w-full rounded-lg border overflow-hidden">
        <div id="chart-3d-${slotIdx}" class="h-full w-full"></div>
      </div>
    </div>

    <!-- 2. Individual Core Utilization -->
    <div>
      <div class="flex justify-between items-center mb-1">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-theme">DP Per-Core Utilization (Core 0 &rarr; Core X)</h3>
        <span class="text-xs font-mono text-muted-theme" id="tasks-now-${slotIdx}">Tasks: --</span>
      </div>
      <div class="h-48"><canvas id="chart-cores-${slotIdx}"></canvas></div>
    </div>

    <!-- 3. System Resources & Counters Over Time -->
    <div>
      <div class="flex justify-between items-center mb-1">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-theme">DP System Resources &amp; Buffers (Auto-Scaled %)</h3>
        <span class="text-xs font-mono text-accent2-theme" id="res-now-${slotIdx}">Buf: --% | Sess: --%</span>
      </div>
      <div class="h-44"><canvas id="chart-res-${slotIdx}"></canvas></div>
    </div>

    <!-- 4. Session Info Counters Table -->
    <div class="app-border border-t pt-3">
      <div class="flex flex-wrap justify-between items-center gap-2 mb-2">
        <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-theme">DP Session &amp; Throughput Counters</h3>
        <div class="flex items-center gap-1.5">
          <button type="button" data-action="toggle-zeros" data-slot="${slotIdx}" id="zero-toggle-${slotIdx}"
            class="app-control text-[11px] px-2 py-0.5 rounded border transition">
            Show all rows
          </button>
          <button
            id="clear-sess-btn-${slotIdx}"
            type="button"
            data-no-capture="true"
            data-action="clear-sessions"
            data-slot="${slotIdx}"
            title="Execute 'clear session all' across all DPs on this firewall"
            class="status-badge-crit text-[11px] px-2 py-0.5 rounded border hover:opacity-85 transition font-medium"
          >
            Clear Sessions (All DPs)
          </button>
        </div>
      </div>

      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2.5 text-xs">
        <div class="app-sub border rounded-lg px-2.5 py-2">
          <div class="text-[10px] uppercase text-muted-theme leading-tight mb-0.5">Throughput</div>
          <div class="font-mono font-semibold text-accent-theme leading-snug break-words" id="kpi-tp-${slotIdx}">--</div>
        </div>
        <div class="app-sub border rounded-lg px-2.5 py-2">
          <div class="text-[10px] uppercase text-muted-theme leading-tight mb-0.5">Packet Rate</div>
          <div class="font-mono font-semibold text-kpi-emerald leading-snug" id="kpi-pps-${slotIdx}">--</div>
        </div>
        <div class="app-sub border rounded-lg px-2.5 py-2">
          <div class="text-[10px] uppercase text-muted-theme leading-tight mb-0.5">Conn Establish</div>
          <div class="font-mono font-semibold text-accent2-theme leading-snug" id="kpi-cps-${slotIdx}">--</div>
        </div>
        <div class="app-sub border rounded-lg px-2.5 py-2">
          <div class="text-[10px] uppercase text-muted-theme leading-tight mb-0.5">Session Table Util</div>
          <div class="font-mono font-semibold text-kpi-purple leading-snug" id="kpi-util-${slotIdx}">--</div>
        </div>
      </div>

      <div id="session-table-wrap-${slotIdx}" class="app-border rounded-lg border overflow-x-auto">
        <table class="w-full text-left border-collapse text-xs">
          <thead class="app-sub text-muted-theme sticky top-0">
            <tr>
              <th class="app-border py-1.5 px-3 font-semibold border-b">Counter</th>
              <th class="app-border py-1.5 px-3 font-semibold text-right border-b">Value</th>
            </tr>
          </thead>
          <tbody id="session-tbody-${slotIdx}" class="app-divider font-mono">
            <tr><td colspan="2" class="py-3 px-3 text-center text-muted-theme font-sans">Waiting for session counters...</td></tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 5. Management Plane (MP) Resources (Collapsed by Default, PAN-OS Disclosure Triangle) -->
    <div class="app-border border-t pt-3">
      <button
        id="mp-toggle-btn-${slotIdx}"
        type="button"
        aria-expanded="false"
        data-action="toggle-mp"
        data-slot="${slotIdx}"
        class="w-full flex flex-wrap justify-between items-center gap-2 text-left group cursor-pointer select-none focus:outline-none"
      >
        <div class="flex flex-wrap items-center gap-2">
          <svg
            id="mp-chevron-${slotIdx}"
            viewBox="0 0 12 12"
            class="w-3 h-3 text-muted-theme group-hover:text-accent-theme transition-transform duration-150 shrink-0 pointer-events-none"
            fill="currentColor"
            aria-hidden="true"
          >
            <polygon points="3,1.5 10.5,6 3,10.5" />
          </svg>
          <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-theme group-hover:text-primary-theme transition-colors pointer-events-none">
            MP CPU &amp; Memory Utilization
          </h3>
          <span id="mp-summary-${slotIdx}" class="text-xs font-mono text-accent-theme pointer-events-none">
            CPU: --% | Mem: --
          </span>
        </div>
      </button>

      <div id="mp-body-${slotIdx}" class="hidden mt-3 space-y-4">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3 items-stretch">
          <div class="app-border rounded-lg border overflow-hidden">
            <table class="w-full text-left border-collapse text-xs">
              <thead class="app-sub text-muted-theme">
                <tr>
                  <th class="app-border py-1 px-2.5 font-semibold border-b w-10 text-center">Plot</th>
                  <th class="app-border py-1 px-2.5 font-semibold border-b">MP CPU Counter</th>
                  <th class="app-border py-1 px-2.5 font-semibold text-right border-b">Value</th>
                </tr>
              </thead>
              <tbody id="mp-cpu-tbody-${slotIdx}" class="app-divider font-mono">
                <tr><td colspan="3" class="py-2 px-2.5 text-center text-muted-theme font-sans">Waiting for MP telemetry...</td></tr>
              </tbody>
            </table>
          </div>

          <div class="app-border rounded-lg border overflow-hidden flex flex-col justify-between">
            <table class="w-full text-left border-collapse text-xs">
              <thead class="app-sub text-muted-theme">
                <tr>
                  <th class="app-border py-1 px-2.5 font-semibold border-b w-10 text-center">Plot</th>
                  <th class="app-border py-1 px-2.5 font-semibold border-b">MP Memory Counter</th>
                  <th class="app-border py-1 px-2.5 font-semibold text-right border-b">Value</th>
                </tr>
              </thead>
              <tbody id="mp-mem-tbody-${slotIdx}" class="app-divider font-mono">
                <tr><td colspan="3" class="py-2 px-2.5 text-center text-muted-theme font-sans">Waiting for MP telemetry...</td></tr>
              </tbody>
            </table>

            <div class="app-sub app-border border-t px-2.5 py-1.5 text-[10px] leading-snug space-y-0.5">
              <div class="font-semibold uppercase tracking-wider text-muted-theme text-[9px]">
                Memory Equations (Validated by Counters)
              </div>
              <div class="font-mono text-primary-theme">
                Total &approx; Used + Free + Buff/Cache
              </div>
              <div class="font-mono text-primary-theme">
                Net Reclaimable = Available &minus; Free &le; Buff/Cache
              </div>
            </div>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div>
            <div class="flex justify-between items-center mb-1">
              <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-theme">MP CPU Utilization (%)</h3>
              <span id="mp-cpu-now-${slotIdx}" class="text-xs font-mono text-accent-theme">--%</span>
            </div>
            <div class="h-44"><canvas id="chart-mp-cpu-${slotIdx}"></canvas></div>
          </div>

          <div>
            <div class="flex justify-between items-center mb-1">
              <h3 class="text-xs font-semibold uppercase tracking-wider text-muted-theme">MP Memory Utilization (MiB)</h3>
              <span id="mp-mem-now-${slotIdx}" class="text-xs font-mono text-accent2-theme">-- MiB</span>
            </div>
            <div class="h-44"><canvas id="chart-mp-mem-${slotIdx}"></canvas></div>
          </div>
        </div>
      </div>
    </div>
  `;

  grid.appendChild(card);

  const t = getChartTheme();

  const cpu2dChart = new Chart(document.getElementById(`chart-2d-${slotIdx}`), {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          label: "cpu-load-average",
          data: [],
          borderColor: t.cpuAvgLine,
          backgroundColor: t.cpuAvgFill,
          fill: "origin",
          tension: 0.25,
          pointRadius: 0,
          borderWidth: 2,
          order: 1,
        },
        {
          label: "cpu-load-maximum",
          data: [],
          borderColor: t.cpuMaxLine,
          backgroundColor: t.cpuMaxFill,
          fill: "origin",
          tension: 0.25,
          pointRadius: 0,
          borderWidth: 2,
          order: 2,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ticks: { color: t.tickColor, maxTicksLimit: 8 }, grid: { color: t.gridColor } },
        y: { min: 0, max: 100, ticks: { color: t.tickColor }, grid: { color: t.gridColor } },
      },
      plugins: { legend: { labels: { color: t.legendColor, boxWidth: 12, font: { size: 11 } } } },
    },
  });

  const coresChart = new Chart(document.getElementById(`chart-cores-${slotIdx}`), {
    type: "bar",
    data: {
      labels: [],
      datasets: [
        {
          label: "Core Avg %",
          data: [],
          backgroundColor: (ctx) => {
            const val = ctx.raw || 0;
            const theme = getChartTheme();
            if (val > 85) return theme.barCrit;
            if (val > 65) return theme.barWarn;
            return theme.barNormal;
          },
          borderColor: "rgba(255,255,255,0.22)",
          borderWidth: 1,
          borderRadius: { topLeft: 4, topRight: 4 },
        },
        {
          label: "Core Max %",
          data: [],
          backgroundColor: t.maxBarBg,
          borderRadius: { topLeft: 3, topRight: 3 },
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 120 },
      layout: { padding: { top: 18 } },
      interaction: { mode: "index", intersect: false },
      scales: {
        x: {
          ticks: {
            color: t.coreTickColor,
            font: { size: 10, family: "ui-monospace, monospace" },
            maxRotation: 0,
            minRotation: 0,
            autoSkip: false,
            callback: function (value, index) {
              const labels = this.chart.data.labels || [];
              const count = labels.length;
              const rawLabel = labels[index] ?? "";
              if (count <= 24) return rawLabel;
              const step = Math.ceil(count / 16);
              if (index % step !== 0 && index !== count - 1) return "";
              return String(rawLabel).replace(/^Core\s+/i, "");
            },
          },
          grid: { display: false },
        },
        y: {
          min: 0,
          max: 100,
          ticks: { color: t.tickColor },
          grid: { color: t.gridColor },
        },
      },
      plugins: {
        legend: { labels: { color: t.legendColor, boxWidth: 12, font: { size: 11 } } },
      },
    },
  });

  const resChart = new Chart(document.getElementById(`chart-res-${slotIdx}`), {
    type: "line",
    data: {
      labels: [],
      datasets: [
        { label: "Session", data: [], borderColor: "#a855f7", tension: 0.25, pointRadius: 0 },
        { label: "Packet Buffer", data: [], borderColor: "#fa582d", tension: 0.25, pointRadius: 0 },
        { label: "Packet Descriptor", data: [], borderColor: "#10b981", tension: 0.25, pointRadius: 0 },
        { label: "SW Tags Descriptor", data: [], borderColor: "#f59e0b", tension: 0.25, pointRadius: 0 },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ticks: { color: t.tickColor, maxTicksLimit: 8 }, grid: { color: t.gridColor } },
        y: {
          beginAtZero: true,
          suggestedMax: 5,
          grace: "15%",
          ticks: {
            color: t.tickColor,
            precision: 1,
            callback: (value) => `${value}%`,
          },
          grid: { color: t.gridColor },
        },
      },
      plugins: { legend: { labels: { color: t.legendColor, boxWidth: 12, font: { size: 11 } } } },
    },
  });

  const mpCpuChart = new Chart(document.getElementById(`chart-mp-cpu-${slotIdx}`), {
    type: "line",
    data: { labels: [], datasets: [] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ticks: { color: t.tickColor, maxTicksLimit: 6 }, grid: { color: t.gridColor } },
        y: {
          beginAtZero: true,
          suggestedMax: 100,
          ticks: {
            color: t.tickColor,
            callback: (value) => `${value}%`,
          },
          grid: { color: t.gridColor },
        },
      },
      plugins: {
        legend: {
          labels: {
            color: t.legendColor,
            boxWidth: 10,
            font: { size: 10 },
            filter: (item, data) => !data.datasets[item.datasetIndex]?.hidden,
          },
        },
      },
    },
  });

  const mpMemChart = new Chart(document.getElementById(`chart-mp-mem-${slotIdx}`), {
    type: "line",
    data: { labels: [], datasets: [] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { ticks: { color: t.tickColor, maxTicksLimit: 6 }, grid: { color: t.gridColor } },
        y: {
          beginAtZero: true,
          grace: "10%",
          ticks: {
            color: t.tickColor,
            callback: (value) => `${Math.round(value)}`,
          },
          grid: { color: t.gridColor },
        },
      },
      plugins: {
        legend: {
          labels: {
            color: t.legendColor,
            boxWidth: 10,
            font: { size: 10 },
            filter: (item, data) => !data.datasets[item.datasetIndex]?.hidden,
          },
        },
      },
    },
  });

  slots[slotIdx] = {
    selectedFwId: initialFwId,
    selectedDp: "",
    viewMode: "2d",
    metric3D: "cpu_avg",
    cameraRevision: 1,
    activeCamera: JSON.parse(JSON.stringify(CAMERA_PRESETS.default)),
    hideZeros: true,
    mpExpanded: false,
    mpCpuVisibility: {},
    mpMemVisibility: {},
    cpu2dChart,
    coresChart,
    resChart,
    mpCpuChart,
    mpMemChart,
  };

  refreshAllSlotDropdowns();
}

function build3DCurtainMesh(dpName, yPos, zVals, fillColor) {
  const m = zVals.length;
  if (m < 2) return null;

  const vx = [];
  const vy = [];
  const vz = [];

  for (let i = 0; i < m; i++) {
    vx.push(i);
    vy.push(yPos);
    vz.push(zVals[i]);
  }
  for (let i = 0; i < m; i++) {
    vx.push(i);
    vy.push(yPos);
    vz.push(0);
  }

  const ti = [];
  const tj = [];
  const tk = [];
  for (let i = 0; i < m - 1; i++) {
    const topLeft = i;
    const topRight = i + 1;
    const botLeft = m + i;
    const botRight = m + i + 1;

    ti.push(topLeft, topRight);
    tj.push(botLeft, botLeft);
    tk.push(topRight, botRight);
  }

  return {
    type: "mesh3d",
    name: `${dpName}-fill`,
    showlegend: false,
    hoverinfo: "skip",
    x: vx,
    y: vy,
    z: vz,
    i: ti,
    j: tj,
    k: tk,
    color: fillColor,
    flatshading: true,
    lighting: { ambient: 1.0, diffuse: 0.0, specular: 0.0 },
  };
}

function renderTopCpuChart(slotIdx, fw) {
  const slotObj = slots[slotIdx];
  if (!slotObj || !fw || fw.history.length === 0) return;

  const latest = fw.history[fw.history.length - 1];
  const dpNames = (latest.available_dps || Object.keys(latest.dps || {})).sort();
  if (dpNames.length === 0) return;

  if (slotObj.viewMode === "2d") {
    const activeDp = (slotObj.selectedDp && latest.dps?.[slotObj.selectedDp])
      ? slotObj.selectedDp
      : dpNames[0];
    const latestDp = latest.dps?.[activeDp];
    if (latestDp) {
      document.getElementById(`cpu-now-${slotIdx}`).textContent =
        `Avg: ${latestDp.cpu_avg.toFixed(1)}% | Max: ${latestDp.cpu_max.toFixed(1)}%`;
    }

    slotObj.cpu2dChart.data.labels = fw.history.map((s) => s.timestamp);
    slotObj.cpu2dChart.data.datasets[0].data = fw.history.map(
      (s) => (s.dps?.[activeDp] || Object.values(s.dps || {})[0])?.cpu_avg ?? 0
    );
    slotObj.cpu2dChart.data.datasets[1].data = fw.history.map(
      (s) => (s.dps?.[activeDp] || Object.values(s.dps || {})[0])?.cpu_max ?? 0
    );
    slotObj.cpu2dChart.update("none");
    return;
  }

  const metricKey = slotObj.metric3D || "cpu_avg";
  const summaryParts = dpNames.map((dp) => {
    const val = latest.dps?.[dp]?.[metricKey] ?? 0;
    return `${dp}: ${val.toFixed(1)}%`;
  });
  document.getElementById(`cpu-now-${slotIdx}`).textContent = summaryParts.join(" | ");

  const container = document.getElementById(`chart-3d-${slotIdx}`);
  if (!container) return;

  const t = getChartTheme();
  const traces = [];
  const n = dpNames.length;
  const timestamps = fw.history.map((s) => s.timestamp);
  const xIndices = timestamps.map((_, i) => i);

  dpNames.forEach((dpName, idx) => {
    const palette = t.dpPalette[idx % t.dpPalette.length];
    const yPos = n - 1 - idx;

    const yVals = [];
    const zVals = [];
    const textLabels = [];

    fw.history.forEach((sample, sIdx) => {
      const dpObj = sample.dps?.[dpName];
      const val = dpObj ? dpObj[metricKey] : 0;
      yVals.push(yPos);
      zVals.push(val);
      textLabels.push(sIdx === fw.history.length - 1 ? `${val.toFixed(1)}%` : "");
    });

    const latestVal = zVals[zVals.length - 1] ?? 0;

    const curtainMesh = build3DCurtainMesh(dpName, yPos, zVals, palette.fill);
    if (curtainMesh) {
      traces.push(curtainMesh);
    }

    traces.push({
      type: "scatter3d",
      mode: "lines+text",
      name: `${dpName} (${latestVal.toFixed(1)}%)`,
      x: xIndices,
      y: yVals,
      z: zVals,
      customdata: timestamps,
      text: textLabels,
      textposition: "top right",
      textfont: {
        color: palette.line,
        size: 11,
        family: "ui-monospace, monospace",
      },
      line: {
        color: palette.line,
        width: 4,
      },
      hovertemplate: `<b>${dpName}</b><br>Time: %{customdata}<br>${metricKey === "cpu_avg" ? "Avg" : "Max"} Util: %{z:.1f}%<extra></extra>`,
    });
  });

  const m = timestamps.length;
  const step = Math.max(1, Math.floor(m / 5));
  const xTickVals = [];
  const xTickText = [];
  for (let i = 0; i < m; i += step) {
    xTickVals.push(i);
    xTickText.push(timestamps[i]);
  }

  const layout = {
    margin: { l: 0, r: 0, t: 8, b: 0 },
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    uirevision: `${fw.fw_id}-cam-${slotObj.cameraRevision}`,
    showlegend: true,
    legend: {
      x: 0.01,
      y: 0.99,
      bgcolor: t.legendBg,
      bordercolor: t.plotlyGrid,
      borderwidth: 1,
      font: { color: t.plotlyText, size: 10 },
    },
    scene: {
      dragmode: "turntable",
      aspectmode: "manual",
      aspectratio: { x: 1.55, y: Math.max(1.15, n * 0.5), z: 1.15 },
      camera: slotObj.activeCamera,
      xaxis: {
        title: { text: "Time", font: { color: t.plotlyText, size: 10 } },
        tickvals: xTickVals,
        ticktext: xTickText,
        tickfont: { color: t.plotlyText, size: 9 },
        gridcolor: t.plotlyGrid,
        showbackground: true,
        backgroundcolor: t.plotlyBgWall,
      },
      yaxis: {
        title: { text: "DP", font: { color: t.plotlyText, size: 10 } },
        tickvals: dpNames.map((_, idx) => n - 1 - idx),
        ticktext: dpNames,
        tickfont: { color: t.plotlyText, size: 10 },
        gridcolor: t.plotlyGrid,
        showbackground: true,
        backgroundcolor: t.plotlyBgWall,
        range: [-0.4, Math.max(0.4, n - 0.6)],
      },
      zaxis: {
        title: { text: "Util %", font: { color: t.plotlyText, size: 10 } },
        range: [0, 100],
        tickfont: { color: t.plotlyText, size: 9 },
        gridcolor: t.plotlyGrid,
        showbackground: true,
        backgroundcolor: t.plotlyBgWall,
      },
    },
  };

  Plotly.react(container, traces, layout, {
    displayModeBar: true,
    modeBarButtonsToRemove: ["toImage", "sendDataToCloud"],
    displaylogo: false,
    responsive: true,
  });
}

function renderSessionTable(slotIdx, sample) {
  const slotObj = slots[slotIdx];
  const allSessionInfo = sample.session_info;
  const tbody = document.getElementById(`session-tbody-${slotIdx}`);
  const toggleBtn = document.getElementById(`zero-toggle-${slotIdx}`);
  const tableWrap = document.getElementById(`session-table-wrap-${slotIdx}`);
  if (!slotObj || !tbody) return;

  if (toggleBtn) {
    toggleBtn.textContent = slotObj.hideZeros ? "Show all rows" : "Hide 0-value rows";
  }
  if (tableWrap) {
    tableWrap.className = slotObj.hideZeros
      ? "app-border rounded-lg border overflow-x-auto"
      : "app-border max-h-[440px] overflow-y-auto rounded-lg border";
  }

  if (!allSessionInfo || allSessionInfo.error) {
    tbody.innerHTML = `<tr><td colspan="2" class="py-2 px-3 text-rose-500 font-sans">${allSessionInfo?.error || "Session info unavailable"}</td></tr>`;
    return;
  }

  const availDps = Object.keys(sample.dps || {}).sort();
  const activeDp = (slotObj.selectedDp && sample.dps?.[slotObj.selectedDp])
    ? slotObj.selectedDp
    : (availDps[0] || "dp0");
  const sInfo = allSessionInfo[activeDp] || allSessionInfo["dp0"] || Object.values(allSessionInfo)[0];
  if (!sInfo) return;

  const dpData = sample.dps?.[activeDp] || Object.values(sample.dps || {})[0];
  const utilPct = dpData?.resources?.session !== undefined ? `${dpData.resources.session}%` : "-";

  document.getElementById(`kpi-tp-${slotIdx}`).textContent = sInfo.throughput || "-";
  document.getElementById(`kpi-pps-${slotIdx}`).textContent = sInfo.packet_rate || "-";
  document.getElementById(`kpi-cps-${slotIdx}`).textContent = sInfo.cps || "-";
  document.getElementById(`kpi-util-${slotIdx}`).textContent = utilPct;

  const rows = [];
  for (const item of sInfo.counters || []) {
    if (item.label === "Number of sessions created since bootup") {
      rows.push({ label: "Session table utilization", value: utilPct });
    }
    rows.push(item);
  }

  const filtered = slotObj.hideZeros
    ? rows.filter((r) => r.value !== "0" && r.value !== "-")
    : rows;

  tbody.innerHTML = filtered
    .map((r) => {
      const isZero = r.value === "0";
      const valStyle = isZero ? "color: var(--badge-text-zero);" : "color: var(--text-primary); font-weight: 600;";
      return `
        <tr class="hover:opacity-90">
          <td class="py-1 px-3 font-sans text-secondary-theme">${r.label}</td>
          <td class="py-1 px-3 text-right" style="${valStyle}">${r.value}</td>
        </tr>
      `;
    })
    .join("");
}

function loadFirewallIntoSlot(slotIdx, fwId, dpOverride = null) {
  const slotObj = slots[slotIdx];
  const fw = fwStore[fwId];
  if (!slotObj || !fw) {
    clearSlotDisplay(slotIdx);
    return;
  }

  slotObj.selectedFwId = fwId;
  slotObj.selectedDp = dpOverride || "";

  slotObj.resChart.data.labels = [];
  slotObj.resChart.data.datasets.forEach((d) => (d.data = []));
  slotObj.coresChart.data.labels = [];
  slotObj.coresChart.data.datasets.forEach((d) => (d.data = []));
  slotObj.mpCpuChart.data.labels = [];
  slotObj.mpCpuChart.data.datasets = [];
  slotObj.mpMemChart.data.labels = [];
  slotObj.mpMemChart.data.datasets = [];

  fw.history.forEach((sample) => renderSampleToSlot(slotIdx, sample, false));
  slotObj.coresChart.update("none");
  slotObj.resChart.update("none");
  renderTopCpuChart(slotIdx, fw);

  if (fw.latestSample) {
    if (fw.latestSample.status !== "online") {
      renderSampleToSlot(slotIdx, fw.latestSample, true);
    } else {
      renderSessionTable(slotIdx, fw.latestSample);
      renderMpSection(slotIdx, fw, fw.latestSample, true);
    }
  } else {
    document.getElementById(`meta-${slotIdx}`).textContent =
      `Host: ${fw.hostname} | Waiting for initial poll...`;
    document.getElementById(`session-tbody-${slotIdx}`).innerHTML =
      `<tr><td colspan="2" class="py-3 px-3 text-center text-muted-theme font-sans">Waiting for session counters...</td></tr>`;
  }
}

function renderSampleToSlot(slotIdx, sample, triggerUpdate = true) {
  const slotObj = slots[slotIdx];
  if (!slotObj || slotObj.selectedFwId !== sample.fw_id) return;

  const badge = document.getElementById(`badge-${slotIdx}`);
  const scoreEl = document.getElementById(`score-${slotIdx}`);
  const aiList = document.getElementById(`ai-list-${slotIdx}`);
  const banner = document.getElementById(`ai-banner-${slotIdx}`);
  const scoreWrap = document.getElementById(`ai-score-wrap-${slotIdx}`);

  if (sample.status !== "online") {
    const errMsg = sample.error || "Connection lost";
    document.getElementById(`meta-${slotIdx}`).textContent =
      `Host: ${sample.hostname} | OFFLINE: ${errMsg}`;
    document.getElementById(`session-tbody-${slotIdx}`).innerHTML =
      `<tr><td colspan="2" class="py-3 px-3 text-center text-rose-500 font-sans">${errMsg}</td></tr>`;

    if (scoreWrap) scoreWrap.classList.remove("hidden");
    if (banner) banner.classList.remove("hidden");
    badge.textContent = "OFFLINE";
    badge.className = "status-badge-crit text-xs font-bold px-2.5 py-0.5 rounded border";
    scoreEl.textContent = "Score: --";

    // In browser extension mode, offer a direct link to trust self-signed PAN-OS management certs
    const certHelp = window.TelemetryTransport?.mode === "browser-ext"
      ? ` <a href="https://${sample.hostname}" target="_blank" rel="noopener noreferrer" class="underline font-semibold text-accent-theme ml-1">Trust Firewall Certificate &rarr;</a>`
      : "";
    aiList.innerHTML = `<li class="text-rose-500 font-medium">${errMsg}${certHelp}</li>`;
    return;
  }

  if (scoreWrap) scoreWrap.classList.toggle("hidden", !isAIEnabled);
  if (banner) banner.classList.toggle("hidden", !isAIEnabled);

  const ai = sample.ai;
  if (ai && isAIEnabled) {
    scoreEl.textContent = `Score: ${ai.health_score}/100`;
    badge.textContent = ai.status_label;
    badge.className =
      ai.status_label === "HEALTHY"
        ? "status-badge-ok text-xs font-bold px-2.5 py-0.5 rounded border"
        : ai.status_label === "WARNING"
        ? "status-badge-warn text-xs font-bold px-2.5 py-0.5 rounded border"
        : "status-badge-crit text-xs font-bold px-2.5 py-0.5 rounded border";

    aiList.innerHTML = ai.insights.map((msg) => `<li>&bull; ${msg}</li>`).join("");
  }

  const availDps = (sample.available_dps && sample.available_dps.length)
    ? sample.available_dps
    : Object.keys(sample.dps || {}).sort();

  if (availDps.length > 0 && !sample.dps[slotObj.selectedDp]) {
    slotObj.selectedDp = availDps[0];
    if (slotObj.viewMode === "2d") {
      const titleEl = document.getElementById(`top-chart-title-${slotIdx}`);
      if (titleEl) {
        titleEl.textContent = `DP CPU Utilization (${slotObj.selectedDp.toUpperCase()} — Avg & Max)`;
      }
    }
  }

  const dpSelect = document.getElementById(`dp-select-${slotIdx}`);
  const currentOptions = Array.from(dpSelect.options).map((o) => o.value).join(",");
  if (availDps.length > 0 && currentOptions !== availDps.join(",")) {
    dpSelect.innerHTML = availDps
      .map((dp) => `<option value="${dp}" class="app-option" ${dp === slotObj.selectedDp ? "selected" : ""}>${dp}</option>`)
      .join("");
  }
  dpSelect.value = slotObj.selectedDp;

  const dpData = sample.dps[slotObj.selectedDp] || Object.values(sample.dps || {})[0];
  if (!dpData) return;

  const dpCount = availDps.length || 1;
  document.getElementById(`meta-${slotIdx}`).textContent =
    `Host: ${sample.hostname} | Updated: ${sample.timestamp} | Active DPs: ${dpCount} | Detail: ${slotObj.selectedDp.toUpperCase()} (${dpData.core_labels.length} cores)`;
  document.getElementById(`res-now-${slotIdx}`).textContent =
    `Buf: ${dpData.resources.packet_buffer}% | Sess: ${dpData.resources.session}%`;

  const topTasks = Object.entries(dpData.tasks || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, v]) => `${k}:${v}%`)
    .join(" ");
  document.getElementById(`tasks-now-${slotIdx}`).textContent = topTasks ? `Tasks: ${topTasks}` : "";

  slotObj.coresChart.data.labels = dpData.core_labels;
  slotObj.coresChart.data.datasets[0].data = dpData.per_core_avg;
  slotObj.coresChart.data.datasets[1].data = dpData.per_core_max;

  slotObj.resChart.data.labels.push(sample.timestamp);
  slotObj.resChart.data.datasets[0].data.push(dpData.resources.session);
  slotObj.resChart.data.datasets[1].data.push(dpData.resources.packet_buffer);
  slotObj.resChart.data.datasets[2].data.push(dpData.resources.packet_descriptor);
  slotObj.resChart.data.datasets[3].data.push(dpData.resources.sw_tags_descriptor);
  if (slotObj.resChart.data.labels.length > MAX_POINTS) {
    slotObj.resChart.data.labels.shift();
    slotObj.resChart.data.datasets.forEach((d) => d.data.shift());
  }

  const allResValues = slotObj.resChart.data.datasets.flatMap((d) => d.data);
  const peakRes = allResValues.length ? Math.max(...allResValues) : 5;
  slotObj.resChart.options.scales.y.max = peakRes <= 5 ? Math.max(2, Math.ceil(peakRes + 1)) : Math.min(100, Math.ceil(peakRes * 1.2));

  if (triggerUpdate) {
    const fw = fwStore[sample.fw_id];
    if (fw) {
      renderTopCpuChart(slotIdx, fw);
      renderMpSection(slotIdx, fw, sample, true);
    }
    slotObj.coresChart.update("none");
    slotObj.resChart.update("none");
    renderSessionTable(slotIdx, sample);
  }
}

function ingestSample(sample) {
  if (deletedFwIds.has(sample.fw_id)) return;

  if (!fwStore[sample.fw_id]) {
    fwStore[sample.fw_id] = {
      fw_id: sample.fw_id,
      name: sample.name,
      hostname: sample.hostname,
      history: [],
      latestSample: null,
    };
    refreshAllSlotDropdowns();
    renderInventoryList();
  }

  const fw = fwStore[sample.fw_id];
  fw.latestSample = sample;

  if (sample.status === "online") {
    fw.history.push(sample);
    if (fw.history.length > MAX_POINTS) fw.history.shift();
  }

  if (!isPaused) {
    Object.keys(slots).forEach((idxStr) => {
      renderSampleToSlot(parseInt(idxStr, 10), sample, true);
    });
  }
}

/* ============================================================================
 * CSP-Compliant Event Delegation (Zero inline onclick/onchange attributes)
 * ==========================================================================*/

function bindGlobalEvents() {
  document.getElementById("slot-count-select")?.addEventListener("change", (e) => {
    setSlotCount(parseInt(e.target.value, 10));
  });

  document.getElementById("ai-toggle-btn")?.addEventListener("click", toggleAIAnalyzer);
  document.getElementById("pause-btn")?.addEventListener("click", togglePause);
  document.getElementById("manage-fw-btn")?.addEventListener("click", openInventoryModal);
  document.getElementById("close-inv-btn")?.addEventListener("click", closeInventoryModal);
  document.getElementById("add-fw-form")?.addEventListener("submit", submitAddFirewall);

  document.querySelectorAll("[data-theme]").forEach((btn) => {
    btn.addEventListener("click", () => setTheme(btn.dataset.theme));
  });

  document.getElementById("inventory-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action='delete-fw']");
    if (btn) deleteFirewall(btn.dataset.fwId);
  });

  const grid = document.getElementById("panels-grid");
  grid?.addEventListener("click", (e) => {
    const target = e.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const slotIdx = parseInt(target.dataset.slot, 10);

    if (action === "snap-panel") capturePanelScreenshot(slotIdx);
    else if (action === "export-json") exportSlotHistory(slotIdx);
    else if (action === "chart-mode") setTopChartMode(slotIdx, target.dataset.mode);
    else if (action === "metric-3d") set3DMetric(slotIdx, target.dataset.metric);
    else if (action === "nudge-3d") nudge3DCamera(slotIdx, target.dataset.nudge);
    else if (action === "preset-3d") set3DCameraPreset(slotIdx, target.dataset.preset);
    else if (action === "toggle-zeros") toggleHideZeroSessions(slotIdx);
    else if (action === "clear-sessions") clearFirewallSessions(slotIdx);
    else if (action === "toggle-mp") toggleMpSection(slotIdx);
  });

  grid?.addEventListener("change", (e) => {
    const target = e.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    const slotIdx = parseInt(target.dataset.slot, 10);

    if (action === "select-fw") onSlotFirewallChange(slotIdx, target.value);
    else if (action === "select-dp") onSlotDpChange(slotIdx, target.value);
    else if (action === "mp-plot") {
      toggleMpCounterSeries(slotIdx, target.dataset.group, target.dataset.key, target.checked);
    }
  });
}

function connectStream() {
  const statusEl = document.getElementById("ws-status");
  const indicator = document.getElementById("ws-indicator");

  if (window.TelemetryTransport?.mode === "browser-ext") {
    const saveLabel = document.getElementById("save-config-label");
    if (saveLabel) {
      saveLabel.lastChild.textContent = " Save permanently to browser storage";
    }
  }

  window.TelemetryTransport.connect({
    onOpen: () => {
      statusEl.textContent = "Live Stream Connected";
      indicator.title = "Live Stream Connected";
      indicator.className = "logo-status-online flex items-center justify-center shrink-0 transition-all duration-300";
    },
    onMessage: (payload) => {
      if (payload.type === "init") {
        activeSlotCount = payload.active_slots || 2;
        document.getElementById("slot-count-select").value = String(activeSlotCount);

        payload.firewalls.forEach((fw) => {
          deletedFwIds.delete(fw.fw_id);
          fwStore[fw.fw_id] = {
            fw_id: fw.fw_id,
            name: fw.name,
            hostname: fw.hostname,
            history: fw.history || [],
            latestSample: fw.history?.length ? fw.history[fw.history.length - 1] : null,
          };
        });

        renderInventoryList();
        setSlotCount(activeSlotCount);
        refreshAllSlotDropdowns();
      } else if (payload.type === "tick") {
        payload.firewalls.forEach((sample) => ingestSample(sample));
      } else if (payload.type === "fw_added") {
        const fw = payload.firewall;
        deletedFwIds.delete(fw.fw_id);
        const initSample = fw.initial_sample || null;
        fwStore[fw.fw_id] = {
          fw_id: fw.fw_id,
          name: fw.name,
          hostname: fw.hostname,
          history: initSample && initSample.status === "online" ? [initSample] : [],
          latestSample: initSample,
        };
        renderInventoryList();
        refreshAllSlotDropdowns();

        const emptyIdx = Object.keys(slots).find((idx) => !slots[idx].selectedFwId);
        const targetSlot = emptyIdx !== undefined ? parseInt(emptyIdx, 10) : 0;
        if (slots[targetSlot]) {
          loadFirewallIntoSlot(targetSlot, fw.fw_id);
          refreshAllSlotDropdowns();
        }
      } else if (payload.type === "fw_removed") {
        handleFirewallRemoved(payload.fw_id);
      }
    },
    onClose: () => {
      statusEl.textContent = "Disconnected — Reconnecting...";
      indicator.title = "Disconnected — Reconnecting...";
      indicator.className = "logo-status-offline flex items-center justify-center shrink-0 transition-all duration-300";
      setTimeout(connectStream, 2000);
    },
  });
}

syncAIButtonUI();
syncThemeButtonsUI();
bindGlobalEvents();
connectStream();