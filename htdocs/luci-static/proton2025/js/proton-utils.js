/**
 * Proton2025 - Shared UI utilities
 * Original project: Copyright 2025-2026 ChesterGoodiny
 * Fork modifications and additions: Copyright 2026 Elux414.
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE and NOTICE for details.
 *
 * Единые хелперы для всех dashboard-* и services-* модулей.
 * Экспорт: window.ProtonUtils = { ... }.
 *
 * ВАЖНО: поведение t()/formatUptime() сохранено 1:1 с прошлыми
 * локальными копиями. formatUptime по умолчанию НЕ печатает секунды
 * (как в dashboard-system.js); для dashboard-apps.js используйте
 * опцию { includeSeconds: true }.
 */

"use strict";

(function () {
  // Единственный источник дефолтного списка сервисов.
  // Используется в services-widget.js (loadServices, getSelectedServices)
  // и dashboard-apps.js (DEFAULT_SERVICES, readServicesList).
  const DEFAULT_SERVICES = ["dnsmasq", "dropbear"];

  /**
   * Экранирование HTML. Семантика 1:1 с прошлыми локальными копиями
   * (services-widget.js, services-graph.js, dashboard-apps.js).
   */
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
      return (
        { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
      );
    });
  }

  /**
   * Локализация. Fallback: protonT → L.tr → key.
   * ВАЖНО: services-graph.js использует свой локальный t() без L.tr —
   * это осознанно (см. шаг 2), модуль не переводим на ProtonUtils.t.
   */
  function t(value) {
    if (typeof window.protonT === "function") return window.protonT(value);
    if (window.L && typeof L.tr === "function") {
      const tr = L.tr(value);
      if (tr && tr !== value) return tr;
    }
    return value;
  }

  /**
   * Безопасный localStorage.getItem. Возвращает null при любой ошибке.
   */
  function safeGetItem(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }

  /**
   * Безопасный localStorage.setItem. Возвращает true/false.
   */
  function safeSetItem(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Форматирование размера в байтах. 1:1 с dashboard-system.js.
   * Примеры: 0 → "0 B", 1023 → "1023 B", 1024 → "1.00 KiB",
   *          1048576 → "1.00 MiB".
   */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit++;
    }
    if (unit === 0) return `${Math.round(value)} ${units[unit]}`;
    return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unit]}`;
  }

  /**
   * Форматирование скорости. 1:1 с dashboard-system.js.
   */
  function formatRate(bytesPerSec) {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec < 0) return "0 B/s";
    if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
    if (bytesPerSec < 1024 * 1024)
      return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
    return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
  }

  /**
   * Форматирование uptime.
   *
   * opts.includeSeconds:
   *   false (default, как в dashboard-system.js):
   *     d h → h m → m  (при < 1 мин вернёт "0m")
   *   true (как в dashboard-apps.js):
   *     d h → h m → m s → s
   */
  function formatUptime(seconds, opts) {
    if (!Number.isFinite(seconds) || seconds < 0) return "—";
    const includeSeconds = !!(opts && opts.includeSeconds);
    const total = Math.floor(seconds);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (includeSeconds) {
      const secs = total % 60;
      if (minutes > 0) return `${minutes}m ${secs}s`;
      return `${secs}s`;
    }
    return `${minutes}m`;
  }

  window.ProtonUtils = {
    DEFAULT_SERVICES,
    escapeHtml,
    t,
    safeGetItem,
    safeSetItem,
    formatBytes,
    formatRate,
    formatUptime,
  };
})();
