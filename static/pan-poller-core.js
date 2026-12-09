/**
 * PAN Monitor NG — Shared Browser PAN-OS XML API Poller
 * File:    static/pan-poller-core.js
 * Purpose: 1-to-1 JS port of core/pan_api.py and AIHealthAnalyzer output schema.
 */

window.PanPollerCore = (() => {
  const MP_CPU_LINE_RE = /%Cpu\(s\):\s*([^\r\n]+)/;
  const MP_MEM_LINE_RE = /MiB Mem\s*:\s*([^\r\n]+)/;
  const MP_SWAP_LINE_RE = /MiB Swap\s*:\s*([^\r\n]+)/;
  const MP_PAIR_RE = /([\d.]+)\s+([a-zA-Z0-9_/.-]+)/g;

  function parseXml(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "text/xml");
    const parseErr = doc.querySelector("parsererror");
    if (parseErr) {
      throw new Error("Invalid XML response from PAN-OS firewall");
    }
    return doc;
  }

  function findText(node, selector) {
    const el = node ? node.querySelector(selector) : null;
    return el && el.textContent ? el.textContent.trim() : null;
  }

  async function keygen(fetchFn, hostname, username, password) {
    if (!password) return "";
    const url = `https://${hostname}/api/?type=keygen&user=${encodeURIComponent(username)}&password=${encodeURIComponent(password)}`;
    const xmlText = await fetchFn(url);
    const doc = parseXml(xmlText);
    const resp = doc.documentElement;
    if (resp.getAttribute("status") !== "success") {
      throw new Error(findText(resp, "msg") || "PAN-OS authentication failed");
    }
    return findText(resp, "result > key") || "";
  }

  async function op(fetchFn, hostname, apiKey, cmd) {
    const url = `https://${hostname}/api/?type=op&cmd=${encodeURIComponent(cmd)}&key=${encodeURIComponent(apiKey)}`;
    const xmlText = await fetchFn(url);
    const doc = parseXml(xmlText);
    const resp = doc.documentElement;
    if (resp.getAttribute("status") !== "success") {
      const msg = findText(resp, "msg") || xmlText;
      throw new Error(`PAN-OS API Error: ${msg}`);
    }
    return resp;
  }

  function parseSessionNode(node) {
    const getVal = (tag, suffix = "") => {
      const raw = findText(node, tag);
      if (!raw) return "-";
      const formatted = /^\d+$/.test(raw) ? Number(raw).toLocaleString("en-US") : raw;
      return suffix && !formatted.endsWith(suffix.trim()) ? `${formatted}${suffix}` : formatted;
    };

    const kbpsRaw = findText(node, "kbps");
    let throughputFmt;
    if (kbpsRaw && /^\d+$/.test(kbpsRaw)) {
      const kbpsNum = parseInt(kbpsRaw, 10);
      const mbps = (kbpsNum / 1000).toFixed(1).replace(/\.0$/, "");
      throughputFmt = `${kbpsNum.toLocaleString("en-US")} kbps (${Number(mbps).toLocaleString("en-US")} Mbps)`;
    } else {
      throughputFmt = getVal("kbps", " kbps");
    }

    return {
      throughput: throughputFmt,
      packet_rate: getVal("pps", "/s"),
      cps: getVal("cps", " cps"),
      counters: [
        { label: "Number of sessions supported", value: getVal("num-max") },
        { label: "Number of allocated sessions", value: getVal("num-active") },
        { label: "Number of active TCP sessions", value: getVal("num-tcp") },
        { label: "Number of active UDP sessions", value: getVal("num-udp") },
        { label: "Number of active ICMP sessions", value: getVal("num-icmp") },
        { label: "Number of active GTPc sessions", value: getVal("num-gtpc") },
        { label: "Number of active HTTP2-5gc sessions", value: getVal("num-http2-5gc") },
        { label: "Number of active GTPu sessions", value: getVal("num-gtpu") },
        { label: "Number of pending GTPu sessions", value: getVal("num-gtpu-pending") },
        { label: "Number of active BCAST sessions", value: getVal("num-bcast") },
        { label: "Number of active MCAST sessions", value: getVal("num-mcast") },
        { label: "Number of active predict sessions", value: getVal("num-predict") },
        { label: "Number of active SCTP sessions", value: getVal("num-sctp") },
        { label: "Number of active SCTP associations", value: getVal("num-sctp-assoc") },
        { label: "Number of active PFCP sessions", value: getVal("num-pfcp") },
        { label: "Number of active IMSI sessions", value: getVal("num-imsi") },
        { label: "Number of sessions created since bootup", value: getVal("num-installed") },
        { label: "Packet rate", value: getVal("pps", "/s") },
        { label: "Throughput", value: throughputFmt },
        { label: "New connection establish rate", value: getVal("cps", " cps") },
      ],
    };
  }

  async function fetchSessionInfo(fetchFn, hostname, apiKey) {
    try {
      const root = await op(fetchFn, hostname, apiKey, "<show><session><info></info></session></show>");
      const res = root.querySelector(":scope > result");
      if (!res) return {};

      const perDp = {};
      for (const elem of res.querySelectorAll("*")) {
        const tag = elem.tagName;
        if (tag.startsWith("dp") && /^\d+$/.test(tag.slice(2))) {
          if (elem.querySelector("num-max, num-active")) {
            perDp[tag] = parseSessionNode(elem);
          }
        }
      }
      if (Object.keys(perDp).length > 0) return perDp;

      for (const tagName of ["member", "entry"]) {
        const blocks = res.querySelectorAll(tagName);
        if (blocks.length > 0) {
          blocks.forEach((block, idx) => {
            if (block.querySelector("num-max, num-active")) {
              const dpLabel = findText(block, "dp") || block.getAttribute("name") || `dp${idx}`;
              let dpKey = dpLabel.trim().toLowerCase();
              if (!dpKey.startsWith("dp")) dpKey = `dp${idx}`;
              perDp[dpKey] = parseSessionNode(block);
            }
          });
          if (Object.keys(perDp).length > 0) return perDp;
        }
      }

      perDp.dp0 = parseSessionNode(res);
      return perDp;
    } catch (err) {
      return { error: err.message };
    }
  }

  async function fetchMpResources(fetchFn, hostname, apiKey) {
    try {
      const root = await op(fetchFn, hostname, apiKey, "<show><system><resources></resources></system></show>");
      const resEl = root.querySelector(":scope > result");
      if (!resEl) return { cpu: {}, mem: {} };

      const rawText = resEl.textContent || "";
      const cpu = {};
      const mem = {};

      const cpuLine = rawText.match(MP_CPU_LINE_RE);
      if (cpuLine) {
        for (const m of cpuLine[1].matchAll(MP_PAIR_RE)) {
          cpu[m[2].toLowerCase()] = Number(parseFloat(m[1]).toFixed(1));
        }
        if ("id" in cpu) {
          cpu.active = Number(Math.max(0.0, 100.0 - cpu.id).toFixed(1));
        }
      }

      const memLine = rawText.match(MP_MEM_LINE_RE);
      if (memLine) {
        for (const m of memLine[1].matchAll(MP_PAIR_RE)) {
          const normLabel = m[2].toLowerCase().startsWith("buff") ? "buff/cache" : m[2].toLowerCase();
          mem[normLabel] = Number(parseFloat(m[1]).toFixed(1));
        }
      }

      const swapLine = rawText.match(MP_SWAP_LINE_RE);
      if (swapLine) {
        const availMatch = swapLine[1].match(/([\d.]+)\s+avail\s+Mem/);
        if (availMatch) {
          mem.avail = Number(parseFloat(availMatch[1]).toFixed(1));
        }
      }

      if ((mem.total || 0) > 0 && "used" in mem) {
        mem.used_pct = Number(((mem.used / mem.total) * 100.0).toFixed(1));
      }

      return { cpu, mem };
    } catch (err) {
      return { cpu: {}, mem: {}, error: err.message };
    }
  }

  // Matches exact AIHealthAnalyzer schema expected by app.js:
  // { health_score, status_label: "HEALTHY"|"WARNING"|"CRITICAL", insights: string[] }
  function evaluateAiHealth(sample) {
    if (sample.status !== "online") {
      return {
        health_score: 0,
        status_label: "CRITICAL",
        insights: [sample.error || "Firewall is unreachable."],
      };
    }

    const dpKeys = sample.available_dps || [];
    let maxDpAvg = 0;
    let maxDpMax = 0;
    let maxPktBuf = 0;
    let maxSessUtil = 0;

    for (const k of dpKeys) {
      const dp = sample.dps?.[k];
      if (!dp) continue;
      maxDpAvg = Math.max(maxDpAvg, dp.cpu_avg || 0);
      maxDpMax = Math.max(maxDpMax, dp.cpu_max || 0);
      maxPktBuf = Math.max(maxPktBuf, dp.resources?.packet_buffer || 0);
      maxSessUtil = Math.max(maxSessUtil, dp.resources?.session || 0);
    }

    const mpCpu = sample.mp?.cpu?.active || 0;
    const mpMem = sample.mp?.mem?.used_pct || 0;
    const insights = [];
    let penalty = 0;

    if (maxDpAvg > 80) {
      insights.push(`Critical Dataplane CPU average (${maxDpAvg.toFixed(1)}%).`);
      penalty += 40;
    } else if (maxDpAvg > 60) {
      insights.push(`Elevated Dataplane CPU average (${maxDpAvg.toFixed(1)}%).`);
      penalty += 20;
    }

    if (maxDpMax > 90) {
      insights.push(`Dataplane core peak hit ${maxDpMax}% — check for elephant flows.`);
      penalty += 15;
    }

    if (maxPktBuf > 80) {
      insights.push(`Packet buffer utilization critical (${maxPktBuf}%).`);
      penalty += 30;
    } else if (maxPktBuf > 65) {
      insights.push(`Packet buffer utilization elevated (${maxPktBuf}%).`);
      penalty += 15;
    }

    if (maxSessUtil > 85) {
      insights.push(`Session table utilization high (${maxSessUtil}%).`);
      penalty += 25;
    }

    if (mpCpu > 85) {
      insights.push(`Management Plane CPU saturated (${mpCpu.toFixed(1)}%).`);
      penalty += 20;
    }
    if (mpMem > 88) {
      insights.push(`Management Plane memory high (${mpMem.toFixed(1)}%).`);
      penalty += 15;
    }

    const healthScore = Math.max(0, Math.min(100, Math.round(100 - penalty - maxDpAvg * 0.15)));
    let statusLabel = "HEALTHY";
    if (healthScore < 60 || penalty >= 40) {
      statusLabel = "CRITICAL";
    } else if (healthScore < 85 || penalty >= 15) {
      statusLabel = "WARNING";
    }

    if (insights.length === 0) {
      insights.push(
        `All ${dpKeys.length || 1} Dataplane(s) operating within normal baseline (Peak DP Avg: ${maxDpAvg.toFixed(1)}%, MP CPU: ${mpCpu.toFixed(1)}%).`
      );
    }

    return {
      health_score: healthScore,
      status_label: statusLabel,
      insights,
    };
  }

  function formatTimestamp() {
    const d = new Date();
    return d.toTimeString().slice(0, 8);
  }

  async function fetchMetrics(fetchFn, fw) {
    try {
      const cmd = "<show><running><resource-monitor><second><last>5</last></second></resource-monitor></running></show>";
      const root = await op(fetchFn, fw.hostname, fw.api_key, cmd);
      const dpList = root.querySelector(":scope > result > resource-monitor > data-processors");
      if (!dpList) {
        throw new Error("No data-processors node found in XML response");
      }

      const struct = {
        "cpu-load-average": ["coreid", "value"],
        "cpu-load-maximum": ["coreid", "value"],
        "resource-utilization": ["name", "value"],
      };

      const dpsNormalized = {};

      for (const dp of Array.from(dpList.children)) {
        const second = dp.querySelector(":scope > second");
        if (!second) continue;

        const tasks = {};
        const taskNode = second.querySelector(":scope > task");
        if (taskNode) {
          for (const item of Array.from(taskNode.children)) {
            if (item.textContent) {
              tasks[item.tagName] = parseInt(item.textContent.trim().replace("%", ""), 10) || 0;
            }
          }
        }

        const rawSections = {};
        for (const [section, [keyTag, valTag]] of Object.entries(struct)) {
          const secNode = second.querySelector(`:scope > ${section}`);
          if (!secNode) continue;
          rawSections[section] = {};
          for (const entry of Array.from(secNode.querySelectorAll(":scope > entry"))) {
            const k = findText(entry, keyTag);
            const valStr = findText(entry, valTag) || "0,0";
            rawSections[section][k] = valStr.split(",").map((v) => parseInt(v.trim(), 10) || 0);
          }
        }

        const avgCores = rawSections["cpu-load-average"] || {};
        const maxCores = rawSections["cpu-load-maximum"] || {};
        const sortedCoreIds = Object.keys(avgCores).sort((a, b) => Number(a) - Number(b));

        const perCoreAvg = sortedCoreIds.map((cid) => avgCores[cid][1] ?? 0);
        const perCoreMax = sortedCoreIds.map((cid) => (maxCores[cid] || [0, 0])[1] ?? 0);

        const overallAvg = perCoreAvg.length
          ? Number((perCoreAvg.reduce((s, v) => s + v, 0) / perCoreAvg.length).toFixed(1))
          : 0.0;
        const overallMax = perCoreMax.length ? Math.max(...perCoreMax) : 0;

        const resRaw = rawSections["resource-utilization"] || {};
        const resources = {
          session: (resRaw["session"] || [0, 0])[1] ?? 0,
          packet_buffer: (resRaw["packet buffer"] || [0, 0])[1] ?? 0,
          packet_descriptor: (resRaw["packet descriptor"] || [0, 0])[1] ?? 0,
          sw_tags_descriptor: (resRaw["sw tags descriptor"] || [0, 0])[1] ?? 0,
        };

        dpsNormalized[dp.tagName] = {
          cpu_avg: overallAvg,
          cpu_max: overallMax,
          core_labels: sortedCoreIds.map((cid) => `Core ${cid}`),
          per_core_avg: perCoreAvg,
          per_core_max: perCoreMax,
          resources,
          tasks,
        };
      }

      const [sessionInfo, mpInfo] = await Promise.all([
        fetchSessionInfo(fetchFn, fw.hostname, fw.api_key),
        fetchMpResources(fetchFn, fw.hostname, fw.api_key),
      ]);

      const sample = {
        fw_id: fw.fw_id,
        name: fw.name,
        hostname: fw.hostname,
        status: "online",
        timestamp: formatTimestamp(),
        available_dps: Object.keys(dpsNormalized).sort(),
        dps: dpsNormalized,
        session_info: sessionInfo,
        mp: mpInfo,
      };
      sample.ai = evaluateAiHealth(sample);
      return sample;
    } catch (exc) {
      const offline = {
        fw_id: fw.fw_id,
        name: fw.name,
        hostname: fw.hostname,
        status: "offline",
        timestamp: formatTimestamp(),
        error: exc.message || String(exc),
      };
      offline.ai = evaluateAiHealth(offline);
      return offline;
    }
  }

  async function clearAllSessions(fetchFn, fw) {
    const root = await op(fetchFn, fw.hostname, fw.api_key, "<clear><session><all></all></session></clear>");
    const msg = findText(root, ":scope > result") || "All sessions cleared";
    return { status: "ok", message: msg };
  }

  return { keygen, fetchMetrics, clearAllSessions };
})();