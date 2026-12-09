"""
PAN Monitor NG — Multi-Firewall Telemetry Dashboard
File:    core/pan_api.py
Purpose: PAN-OS XML API client for Dataplane (DP), Session, and Management Plane (MP) metrics.
Version: 2.1.0 [Dec 9, 2026]
Author:  Terence Lee <telee.hk@gmail.com>

Quick Start:
    Imported by main.py (start server via: uvicorn main:app --host 127.0.0.1 --port 8000)
"""

from datetime import datetime
import re
import xml.etree.ElementTree as ET
import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

MP_CPU_LINE_RE = re.compile(r"%Cpu\(s\):\s*([^\r\n]+)")
MP_MEM_LINE_RE = re.compile(r"MiB Mem\s*:\s*([^\r\n]+)")
MP_SWAP_LINE_RE = re.compile(r"MiB Swap\s*:\s*([^\r\n]+)")
MP_PAIR_RE = re.compile(r"([\d.]+)\s+([a-zA-Z0-9_/.-]+)")


class PanAPI:
    def __init__(self, fw_config: dict):
        self.fw_id = fw_config["id"]
        self.name = fw_config.get("name", fw_config["hostname"])
        self.host = fw_config["hostname"]
        self.user = fw_config.get("username", "admin")
        self.password = fw_config.get("password", "")
        self.session = requests.Session()
        self.session.verify = False
        self.api_key = fw_config.get("api_key") or self.keygen()

    def keygen(self) -> str:
        if not self.password:
            return ""
        url = f"https://{self.host}/api/?type=keygen"
        response = self.session.post(
            url,
            data={"user": self.user, "password": self.password},
            timeout=5,
        )
        response.raise_for_status()
        root = ET.fromstring(response.content)
        if root.attrib.get("status") != "success":
            msg = root.findtext(".//msg") or "PAN-OS authentication failed"
            raise RuntimeError(msg)
        key_el = root.find("result/key")
        return key_el.text.strip() if key_el is not None and key_el.text else ""

    def op(self, cmd: str) -> ET.Element:
        if not self.api_key:
            self.api_key = self.keygen()
        if not self.api_key:
            raise RuntimeError("Missing API key or invalid credentials")

        r = self.session.get(
            f"https://{self.host}/api/",
            params={"type": "op", "cmd": cmd, "key": self.api_key},
            timeout=5,
        )
        r.raise_for_status()
        root = ET.fromstring(r.text)
        if root.attrib.get("status") != "success":
            msg = root.findtext(".//msg") or r.text
            raise RuntimeError(f"PAN-OS API Error: {msg}")
        return root

    def clear_all_sessions(self) -> dict:
        """Executes global 'clear session all' across all DPs via PAN-OS XML API."""
        root = self.op("<clear><session><all></all></session></clear>")
        msg = (root.findtext("./result") or "All sessions cleared").strip()
        return {"status": "ok", "message": msg}

    def _parse_session_node(self, node: ET.Element) -> dict:
        def get_val(tag: str, suffix: str = "") -> str:
            el = node.find(f".//{tag}")
            if el is None or el.text is None:
                return "-"
            val = el.text.strip()
            if val.isdigit():
                val = f"{int(val):,}"
            return f"{val}{suffix}" if suffix and not val.endswith(suffix.strip()) else val

        kbps_el = node.find(".//kbps")
        throughput_raw = kbps_el.text if kbps_el is not None else None
        if throughput_raw and throughput_raw.strip().isdigit():
            kbps_num = int(throughput_raw.strip())
            mbps = round(kbps_num / 1000, 1)
            throughput_fmt = f"{kbps_num:,} kbps ({mbps:,} Mbps)"
        else:
            throughput_fmt = get_val("kbps", " kbps")

        return {
            "throughput": throughput_fmt,
            "packet_rate": get_val("pps", "/s"),
            "cps": get_val("cps", " cps"),
            "counters": [
                {"label": "Number of sessions supported", "value": get_val("num-max")},
                {"label": "Number of allocated sessions", "value": get_val("num-active")},
                {"label": "Number of active TCP sessions", "value": get_val("num-tcp")},
                {"label": "Number of active UDP sessions", "value": get_val("num-udp")},
                {"label": "Number of active ICMP sessions", "value": get_val("num-icmp")},
                {"label": "Number of active GTPc sessions", "value": get_val("num-gtpc")},
                {"label": "Number of active HTTP2-5gc sessions", "value": get_val("num-http2-5gc")},
                {"label": "Number of active GTPu sessions", "value": get_val("num-gtpu")},
                {"label": "Number of pending GTPu sessions", "value": get_val("num-gtpu-pending")},
                {"label": "Number of active BCAST sessions", "value": get_val("num-bcast")},
                {"label": "Number of active MCAST sessions", "value": get_val("num-mcast")},
                {"label": "Number of active predict sessions", "value": get_val("num-predict")},
                {"label": "Number of active SCTP sessions", "value": get_val("num-sctp")},
                {"label": "Number of active SCTP associations", "value": get_val("num-sctp-assoc")},
                {"label": "Number of active PFCP sessions", "value": get_val("num-pfcp")},
                {"label": "Number of active IMSI sessions", "value": get_val("num-imsi")},
                {"label": "Number of sessions created since bootup", "value": get_val("num-installed")},
                {"label": "Packet rate", "value": get_val("pps", "/s")},
                {"label": "Throughput", "value": throughput_fmt},
                {"label": "New connection establish rate", "value": get_val("cps", " cps")},
            ],
        }

    def fetch_session_info(self) -> dict:
        """Fetches <show><session><info></info></session></show> across all PAN-OS XML layouts."""
        try:
            root = self.op("<show><session><info></info></session></show>")
        except Exception as e:
            return {"error": str(e)}

        res = root.find("./result")
        if res is None:
            return {}

        per_dp = {}

        for elem in res.iter():
            if elem.tag.startswith("dp") and elem.tag[2:].isdigit():
                if elem.find(".//num-max") is not None or elem.find(".//num-active") is not None:
                    per_dp[elem.tag] = self._parse_session_node(elem)

        if per_dp:
            return per_dp

        for tag_name in ("member", "entry"):
            blocks = res.findall(f".//{tag_name}")
            if blocks:
                for idx, block in enumerate(blocks):
                    if block.find(".//num-max") is not None or block.find(".//num-active") is not None:
                        dp_label = block.findtext(".//dp") or block.attrib.get("name") or f"dp{idx}"
                        dp_key = dp_label.strip().lower()
                        if not dp_key.startswith("dp"):
                            dp_key = f"dp{idx}"
                        per_dp[dp_key] = self._parse_session_node(block)
                if per_dp:
                    return per_dp

        per_dp["dp0"] = self._parse_session_node(res)
        return per_dp

    def fetch_mp_resources(self) -> dict:
        """Fetches <show><system><resources></resources></system></show> and parses available MP CPU & Memory counters."""
        try:
            root = self.op("<show><system><resources></resources></system></show>")
        except Exception as e:
            return {"cpu": {}, "mem": {}, "error": str(e)}

        res_el = root.find("./result")
        if res_el is None:
            return {"cpu": {}, "mem": {}}

        raw_text = "".join(res_el.itertext())
        cpu: dict[str, float] = {}
        mem: dict[str, float] = {}

        cpu_line = MP_CPU_LINE_RE.search(raw_text)
        if cpu_line:
            for val_str, label in MP_PAIR_RE.findall(cpu_line.group(1)):
                cpu[label.lower()] = round(float(val_str), 1)
            if "id" in cpu:
                cpu["active"] = round(max(0.0, 100.0 - cpu["id"]), 1)

        mem_line = MP_MEM_LINE_RE.search(raw_text)
        if mem_line:
            for val_str, label in MP_PAIR_RE.findall(mem_line.group(1)):
                norm_label = "buff/cache" if label.lower().startswith("buff") else label.lower()
                mem[norm_label] = round(float(val_str), 1)

        swap_line = MP_SWAP_LINE_RE.search(raw_text)
        if swap_line:
            avail_match = re.search(r"([\d.]+)\s+avail\s+Mem", swap_line.group(1))
            if avail_match:
                mem["avail"] = round(float(avail_match.group(1)), 1)

        if mem.get("total", 0.0) > 0 and "used" in mem:
            mem["used_pct"] = round((mem["used"] / mem["total"]) * 100.0, 1)

        return {"cpu": cpu, "mem": mem}

    def fetch_metrics(self) -> dict:
        try:
            cmd = """
            <show><running><resource-monitor>
            <second><last>5</last></second>
            </resource-monitor></running></show>
            """
            now = datetime.now()
            root = self.op(cmd)

            dp_list = root.find("./result/resource-monitor/data-processors")
            if dp_list is None:
                raise RuntimeError("No data-processors node found in XML response")

            struct = {
                "cpu-load-average": ("coreid", "value"),
                "cpu-load-maximum": ("coreid", "value"),
                "resource-utilization": ("name", "value"),
            }

            dps_normalized = {}

            for dp in dp_list:
                second = dp.find("second")
                if second is None:
                    continue

                tasks = {}
                task_node = second.find("task")
                if task_node is not None:
                    for item in task_node:
                        if item.text:
                            tasks[item.tag] = int(item.text.rstrip("%"))

                raw_sections = {}
                for section, (key_tag, val_tag) in struct.items():
                    sec_node = second.find(section)
                    if sec_node is None:
                        continue
                    raw_sections[section] = {}
                    for entry in sec_node.findall("entry"):
                        k = entry.findtext(key_tag)
                        vals = [int(v) for v in entry.findtext(val_tag).split(",")]
                        raw_sections[section][k] = vals

                avg_cores = raw_sections.get("cpu-load-average", {})
                max_cores = raw_sections.get("cpu-load-maximum", {})
                sorted_core_ids = sorted(avg_cores.keys(), key=lambda x: int(x))

                per_core_avg = [avg_cores[cid][1] for cid in sorted_core_ids]
                per_core_max = [max_cores.get(cid, [0, 0])[1] for cid in sorted_core_ids]

                overall_avg = round(sum(per_core_avg) / len(per_core_avg), 1) if per_core_avg else 0.0
                overall_max = max(per_core_max) if per_core_max else 0

                res_raw = raw_sections.get("resource-utilization", {})
                resources = {
                    "session": res_raw.get("session", [0, 0])[1],
                    "packet_buffer": res_raw.get("packet buffer", [0, 0])[1],
                    "packet_descriptor": res_raw.get("packet descriptor", [0, 0])[1],
                    "sw_tags_descriptor": res_raw.get("sw tags descriptor", [0, 0])[1],
                }

                dps_normalized[dp.tag] = {
                    "cpu_avg": overall_avg,
                    "cpu_max": overall_max,
                    "core_labels": [f"Core {cid}" for cid in sorted_core_ids],
                    "per_core_avg": per_core_avg,
                    "per_core_max": per_core_max,
                    "resources": resources,
                    "tasks": tasks,
                }

            session_info = self.fetch_session_info()
            mp_info = self.fetch_mp_resources()

            return {
                "fw_id": self.fw_id,
                "name": self.name,
                "hostname": self.host,
                "status": "online",
                "timestamp": now.strftime("%H:%M:%S"),
                "available_dps": sorted(dps_normalized.keys()),
                "dps": dps_normalized,
                "session_info": session_info,
                "mp": mp_info,
            }
        except Exception as exc:
            return {
                "fw_id": self.fw_id,
                "name": self.name,
                "hostname": self.host,
                "status": "offline",
                "timestamp": datetime.now().strftime("%H:%M:%S"),
                "error": str(exc),
            }