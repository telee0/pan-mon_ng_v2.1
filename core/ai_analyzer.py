"""
PAN Monitor NG — Multi-Firewall Telemetry Dashboard
File:    core/ai_analyzer.py
Purpose: Rolling baseline statistical health scoring and anomaly detection engine.
Version: 2.1.0 [Dec 9, 2026]
Author:  Terence Lee <telee.hk@gmail.com>

Quick Start:
    Imported by main.py (start server via: uvicorn main:app --host 0.0.0.0 --port 8000)
"""

from collections import deque
import numpy as np


class AIHealthAnalyzer:
    def __init__(self, window: int = 60):
        self.cpu_history = deque(maxlen=window)

    def evaluate(self, sample: dict) -> dict:
        if sample.get("status") != "online":
            return {
                "health_score": 0,
                "status_label": "OFFLINE",
                "insights": [sample.get("error", "Device unreachable")],
            }

        insights = []
        penalty = 0

        for dp_name, dp_data in sample.get("dps", {}).items():
            cpu_avg = dp_data["cpu_avg"]
            cpu_max = dp_data["cpu_max"]
            per_core = dp_data["per_core_avg"]
            res = dp_data["resources"]
            tasks = dp_data.get("tasks", {})

            if dp_name == "dp0":
                self.cpu_history.append(cpu_avg)

            # 1. Single-Core Flow Pinning / Elephant Flow Detection
            if per_core and (max(per_core) - cpu_avg) > 35 and max(per_core) > 75:
                hot_core = per_core.index(max(per_core))
                insights.append(
                    f"[{dp_name}] Core imbalance: Core {hot_core} at {max(per_core)}% vs {cpu_avg}% avg (elephant flow / IPsec pinning)."
                )
                penalty += 20

            # 2. Task-specific bottleneck detection
            if tasks:
                top_task = max(tasks, key=tasks.get)
                if tasks[top_task] > 60:
                    insights.append(f"[{dp_name}] High dataplane task '{top_task}' at {tasks[top_task]}%.")
                    penalty += 15

            # 3. Resource Thresholds
            if res["packet_buffer"] > 80:
                insights.append(f"[{dp_name}] High Packet Buffer ({res['packet_buffer']}%): Risk of tail drops.")
                penalty += 30
            if res["session"] > 85:
                insights.append(f"[{dp_name}] Session table nearing capacity ({res['session']}%).")
                penalty += 25
            if cpu_max > 90:
                insights.append(f"[{dp_name}] Peak DP Core saturation reached {cpu_max}%.")
                penalty += 20

        # 4. Statistical Z-Score Spike Detection
        if len(self.cpu_history) >= 15:
            mean = float(np.mean(self.cpu_history))
            std = float(np.std(self.cpu_history))
            latest = self.cpu_history[-1]
            if std > 1.0 and (latest - mean) / std > 2.8:
                insights.append(f"[dp0] Anomalous spike: {latest}% is >2.8σ above rolling baseline ({mean:.1f}%).")
                penalty += 15

        if not insights:
            insights.append("Nominal dataplane behavior across all DPs. No anomalies detected.")

        score = max(0, 100 - penalty)
        label = "HEALTHY" if score >= 80 else ("WARNING" if score >= 50 else "CRITICAL")

        return {
            "health_score": score,
            "status_label": label,
            "insights": insights,
        }
