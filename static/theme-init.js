/**
 * PAN Monitor NG — Multi-Firewall Telemetry Dashboard
 * File:    static/theme-init.js
 * Purpose: Synchronous pre-render theme class initializer (MV3 CSP-compliant).
 * Version: 2.1.0 [Dec 9, 2026]
 * Author:  Terence Lee <telee.hk@gmail.com>
 */

(function () {
  const saved = localStorage.getItem("panmon_theme") || "dark";
  document.documentElement.className = "theme-" + saved;
})();