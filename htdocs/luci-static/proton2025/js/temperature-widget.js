/**
 * Proton2025 - Temperature Widget
 * Original project: Copyright 2025-2026 ChesterGoodiny
 * Fork modifications and additions: Copyright 2026 Elux414.
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE and NOTICE for details.
 *
 * Мониторинг температуры (термодатчики /sys/class/thermal) через RPC
 * luci.proton-temp. Вынесен из services-widget.js (Шаг 3 рефакторинга).
 *
 * Зависимости:
 *   - window.ProtonUtils.t (fallback: protonT → L.tr → key);
 *   - window.updateWidgetsSectionVisibility (из services-widget.js);
 *   - window.L.rpc (luci.proton-temp: getSensors/getThresholds; file.list).
 *
 * Порядок загрузки: ПОСЛЕ services-widget.js (defer гарантирует).
 * Глобальные символы после загрузки:
 *   - window.protonTemperatureWidget (экземпляр класса);
 *   - класс ProtonTemperatureWidget НЕ экспортируется (как и раньше).
 */

(function () {
  "use strict";

  // =====================================================
  // Temperature Widget - Мониторинг температуры
  // =====================================================

  class ProtonTemperatureWidget {
    constructor() {
      this._mounted = false;
      this._pollInterval = null;
      this._pollIntervalMs = 5000; // Обновление каждые 5 секунд
      this._sensors = [];
      this._sensorElements = new Map();
      this._onVisibilityChange = null;
      this._rpcMethods = null;
      this._mutationObserver = null; // Для очистки при остановке
      this._waitTimeout = null; // Для очистки таймаута
      this._isFirstLoad = true; // Флаг первой загрузки
      this._emptyAttempts = 0; // Счетчик попыток без датчиков
      this._maxEmptyAttempts = 3; // Максимум попыток перед показом "Не найдены"

      // Debug mode: window.protonTempDebug = true
      this._debug = window.protonTempDebug === true;

      // Пороговые значения температуры (°C)
      this._thresholds = {
        warm: 50, // >= 50°C - тёплый
        hot: 70, // >= 70°C - горячий
        critical: 85, // >= 85°C - критический
      };
    }

    _log(...args) {
      if (this._debug) {
        console.log("[ProtonTemp]", ...args);
      }
    }

    _getRealtimeTemperatureUrl() {
      if (window.L && typeof L.url === "function") {
        return L.url("admin", "status", "realtime", "temperature");
      }

      return "/cgi-bin/luci/admin/status/realtime/temperature";
    }

    // Локализация
    _t(key) {
      if (window.ProtonUtils && typeof window.ProtonUtils.t === "function") {
        return window.ProtonUtils.t(key);
      }
      if (window.protonT) {
        return window.protonT(key);
      }
      if (window.L && L.tr) {
        const translated = L.tr(key);
        if (translated !== key) return translated;
      }
      return key;
    }

    // Форматирование имени датчика
    _formatSensorName(name) {
      // Убираем технические префиксы/суффиксы
      let formatted = name
        .replace(/^thermal_zone\d+_/, "")
        .replace(/_temp$/, "")
        .replace(/_input$/, "")
        .replace(/[-_]/g, " ")
        .trim();

      // Капитализация первой буквы каждого слова
      formatted = formatted.replace(/\b\w/g, (c) => c.toUpperCase());

      // Локализация известных имён
      const translations = {
        Cpu: this._t("CPU"),
        Soc: this._t("SoC"),
        Wifi: this._t("WiFi"),
        Ddr: this._t("DDR"),
        Board: this._t("Board"),
      };

      for (const [key, value] of Object.entries(translations)) {
        formatted = formatted.replace(new RegExp(`\\b${key}\\b`, "gi"), value);
      }

      return formatted || this._t("Sensor");
    }

    // Определение уровня температуры
    _getTempLevel(temp) {
      if (temp >= this._thresholds.critical) return "critical";
      if (temp >= this._thresholds.hot) return "hot";
      if (temp >= this._thresholds.warm) return "warm";
      return "normal";
    }

    // Получение текста статуса
    _getTempStatusText(level) {
      const statusTexts = {
        normal: this._t("Normal"),
        warm: this._t("Warm"),
        hot: this._t("Hot"),
        critical: this._t("Critical"),
      };
      return statusTexts[level] || statusTexts.normal;
    }

    // Расчёт процента для прогресс-бара (динамический диапазон до 100°C)
    _getTempPercent(temp) {
      // Используем диапазон 0-100°C, но ограничиваем максимум 100%
      // Для температур выше 100°C показываем 100%
      const maxTemp = 100;
      return Math.min(Math.max((temp / maxTemp) * 100, 0), 100);
    }

    // Проверка, что мы на странице Overview
    isOverviewPage() {
      if (
        typeof L !== "undefined" &&
        L.env &&
        Array.isArray(L.env.dispatchpath)
      ) {
        const dp = L.env.dispatchpath;
        if (dp[0] === "admin" && dp[1] === "status" && dp[2] === "overview") {
          return true;
        }
      }
      return (
        document.body.dataset.page === "admin-status-overview" ||
        window.location.pathname.includes("/admin/status/overview")
      );
    }

    // Инициализация виджета
    init() {
      // Проверяем настройку отключения виджета
      try {
        if (localStorage.getItem("proton-temp-widget-enabled") === "false") {
          return;
        }
      } catch (e) {
        // localStorage may be unavailable in some contexts
      }

      if (!this.isOverviewPage()) return;

      // Ждём появления виджета сервисов, чтобы вставить температуру после него
      this._waitForServicesWidget();
    }

    _waitForServicesWidget() {
      const tryInject = () => {
        // Ищем общий контейнер виджетов или виджет сервисов
        const widgetsContainer = document.getElementById(
          "proton-widgets-container",
        );
        const servicesWidget = document.getElementById(
          "proton-services-widget",
        );

        if (widgetsContainer) {
          // Если контейнер есть, вставляем в него
          this._injectWidget(widgetsContainer);
          return true;
        } else if (servicesWidget) {
          // Если виджет сервисов есть, но контейнера нет - используем его родителя
          this._injectWidget(servicesWidget);
          return true;
        }
        return false;
      };

      if (tryInject()) return;

      // Наблюдаем за появлением виджета сервисов
      this._mutationObserver = new MutationObserver(() => {
        if (tryInject()) {
          this._mutationObserver.disconnect();
          this._mutationObserver = null;
        }
      });

      const maincontent = document.getElementById("maincontent");
      if (maincontent) {
        this._mutationObserver.observe(maincontent, {
          childList: true,
          subtree: true,
        });
      }

      // Таймаут на случай, если виджет сервисов отключен
      this._waitTimeout = setTimeout(() => {
        if (this._mutationObserver) {
          this._mutationObserver.disconnect();
          this._mutationObserver = null;
        }
        // Если виджет сервисов не появился, создаем контейнер и вставляем температуру
        if (!document.getElementById("proton-temp-widget")) {
          const maincontent = document.getElementById("maincontent");
          if (maincontent) {
            let widgetsContainer = document.getElementById(
              "proton-widgets-container",
            );
            if (!widgetsContainer) {
              const insertPoint =
                maincontent.querySelector("h2") ||
                maincontent.querySelector("h3") ||
                maincontent.querySelector(".cbi-map") ||
                maincontent.firstElementChild;
              if (insertPoint) {
                // Создаём секцию с заголовком "Виджеты"
                const widgetsSection = document.createElement("div");
                widgetsSection.className = "proton-widgets-section";

                const sectionHeader = document.createElement("div");
                sectionHeader.className = "proton-widgets-section-header";

                const sectionTitle = document.createElement("h2");
                sectionTitle.className = "proton-widgets-section-title";
                sectionTitle.textContent = this._t("Widgets");
                sectionHeader.appendChild(sectionTitle);

                widgetsSection.appendChild(sectionHeader);

                widgetsContainer = document.createElement("div");
                widgetsContainer.className = "proton-widgets-container";
                widgetsContainer.id = "proton-widgets-container";
                widgetsSection.appendChild(widgetsContainer);

                insertPoint.parentNode.insertBefore(
                  widgetsSection,
                  insertPoint,
                );
              }
            }
            if (widgetsContainer) {
              this._injectWidget(widgetsContainer);
            }
          }
        }
        this._waitTimeout = null;
      }, 2000);
    }

    _injectWidget(referenceElement, insertBefore = false) {
      if (!referenceElement) {
        this._log("Cannot inject widget: invalid reference element");
        return;
      }

      if (document.getElementById("proton-temp-widget")) {
        this._mounted = true;
        return;
      }

      const widget = document.createElement("div");
      widget.className = "proton-temp-widget";
      widget.id = "proton-temp-widget";
      widget.setAttribute("role", "link");
      widget.setAttribute("tabindex", "0");

      const realtimeUrl = this._getRealtimeTemperatureUrl();

      widget.innerHTML = `
        <div class="proton-temp-header">
          <h3 class="proton-temp-title">
            <a class="proton-temp-title-link" href="${realtimeUrl}">
              ${this._t("Temperature")}
            </a>
          </h3>
          <div class="proton-temp-info">?
            <div class="proton-temp-tooltip">
              <div class="proton-temp-tooltip-title">${this._t(
                "Temperature Monitor",
              )}</div>
              <div class="proton-temp-tooltip-text">
                ${this._t(
                  "Thermal sensors monitoring. Colors indicate: green - normal, yellow - warm, orange - hot, red - critical.",
                )}
              </div>
              <div class="proton-temp-tooltip-legend">
                <div class="proton-temp-tooltip-legend-item">
                  <span class="proton-temp-tooltip-legend-dot normal"></span>
                  <span>${this._t("Normal")} (&lt; ${
                    this._thresholds.warm
                  }°C)</span>
                </div>
                <div class="proton-temp-tooltip-legend-item">
                  <span class="proton-temp-tooltip-legend-dot warm"></span>
                  <span>${this._t("Warm")} (${this._thresholds.warm}-${
                    this._thresholds.hot - 1
                  }°C)</span>
                </div>
                <div class="proton-temp-tooltip-legend-item">
                  <span class="proton-temp-tooltip-legend-dot hot"></span>
                  <span>${this._t("Hot")} (${this._thresholds.hot}-${
                    this._thresholds.critical - 1
                  }°C)</span>
                </div>
                <div class="proton-temp-tooltip-legend-item">
                  <span class="proton-temp-tooltip-legend-dot critical"></span>
                  <span>${this._t("Critical")} (≥ ${
                    this._thresholds.critical
                  }°C)</span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="proton-temp-grid" id="proton-temp-grid">
          <div class="proton-temp-empty">
            ${this._t("Checking...")}
          </div>
        </div>
      `;

      const shouldIgnoreNavigation = (target) => {
        return !!(
          target &&
          target.closest(
            ".proton-temp-info, .proton-temp-tooltip, .proton-temp-title-link, a, button",
          )
        );
      };

      widget.addEventListener("click", (event) => {
        if (shouldIgnoreNavigation(event.target)) return;
        window.location.href = realtimeUrl;
      });

      widget.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (shouldIgnoreNavigation(event.target)) return;
        event.preventDefault();
        window.location.href = realtimeUrl;
      });

      // Если referenceElement - это контейнер виджетов, добавляем в него
      if (referenceElement.id === "proton-widgets-container") {
        referenceElement.appendChild(widget);
      } else if (referenceElement.parentNode) {
        // Иначе вставляем после элемента
        if (insertBefore) {
          referenceElement.parentNode.insertBefore(widget, referenceElement);
        } else {
          referenceElement.parentNode.insertBefore(
            widget,
            referenceElement.nextSibling,
          );
        }
      }

      this._mounted = true;
      this._startMonitoring();
    }

    // Запуск мониторинга температуры
    _startMonitoring() {
      // При первой загрузке даем небольшую задержку для инициализации RPC
      if (this._isFirstLoad) {
        setTimeout(() => {
          if (this._mounted) {
            this._updateTemperatures();
          }
        }, 300); // 300ms задержка для первой загрузки
      } else {
        // Первоначальное обновление
        this._updateTemperatures();
      }

      // Периодическое обновление
      this._pollInterval = setInterval(() => {
        if (document.hidden) return;
        this._updateTemperatures();
      }, this._pollIntervalMs);

      // Обработка видимости вкладки
      this._onVisibilityChange = () => {
        if (!document.hidden && this._mounted) {
          this._updateTemperatures();
        }
      };
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }

    // Получение данных о температуре
    async _updateTemperatures() {
      if (!this._mounted) return;

      try {
        const sensors = await this._fetchSensorData();
        this._log("Fetched sensors:", sensors);

        // Пустой массив — это не временная ошибка, а результат:
        // на этой плате (например, QEMU VM) нет термодатчиков.
        // Показываем пустое состояние сразу, без 3 попыток × 5 сек ожидания.
        if (!sensors || sensors.length === 0) {
          this._log("No sensors found, attempt:", this._emptyAttempts + 1);
          this._emptyAttempts++;
          if (this._isFirstLoad || this._emptyAttempts < this._maxEmptyAttempts) {
            this._renderLoading();
            if (!this._isFirstLoad) {
              this._sensors = [];
            }
            return;
          }
          this._log("No sensors after", this._emptyAttempts, "attempts");
          this._renderEmpty();
          this._sensors = [];
          this._isFirstLoad = false;
          return;
        }

        // Датчики найдены - сбрасываем счетчики
        this._emptyAttempts = 0;
        this._isFirstLoad = false;

        // Обновляем список датчиков
        this._sensors = sensors;
        this._renderSensors();
      } catch (e) {
        console.debug("[ProtonTemperatureWidget] Error fetching temps:", e);
        this._emptyAttempts++;

        if (this._isFirstLoad || this._emptyAttempts < this._maxEmptyAttempts) {
          this._renderLoading();
          return;
        }

        if (this._sensors.length === 0) {
          this._renderEmpty();
        }
      }
    }

    // Кэшируем RPC-декларации для повторного использования
    _getRpcMethods() {
      if (!this._rpcMethods && window.L && L.rpc) {
        this._log("Initializing RPC methods");
        this._rpcMethods = {
          // Наш собственный RPC модуль (требует установки темы)
          getSensors: L.rpc.declare({
            object: "luci.proton-temp",
            method: "getSensors",
            expect: { sensors: [] },
          }),
          getThresholds: L.rpc.declare({
            object: "luci.proton-temp",
            method: "getThresholds",
            expect: { thresholds: {} },
          }),
          // Fallback: стандартный file.list для проверки директорий
          list: L.rpc.declare({
            object: "file",
            method: "list",
            params: ["path"],
          }),
        };
      }
      return this._rpcMethods;
    }

    // Нормализация ответа RPC list - может быть массив или объект с entries
    _normalizeEntries(result) {
      if (Array.isArray(result)) {
        return result;
      }
      if (result && Array.isArray(result.entries)) {
        return result.entries;
      }
      return [];
    }

    // Получение данных с датчиков через ucode RPC модуль
    async _fetchSensorData() {
      const sensors = [];
      this._log("Starting sensor scan...");
      const rpc = this._getRpcMethods();

      if (!rpc) {
        console.debug("[ProtonTemperatureWidget] RPC not available");
        return sensors;
      }

      try {
        if (!this._thresholdsFetched) {
          this._thresholdsFetched = true;
          try {
            const thresholdResult = await L.resolveDefault(
              rpc.getThresholds(),
              null,
            );
            const thresholds = thresholdResult && thresholdResult.thresholds;
            if (
              thresholds &&
              Number.isFinite(Number(thresholds.warm)) &&
              Number.isFinite(Number(thresholds.hot)) &&
              Number.isFinite(Number(thresholds.critical))
            ) {
              this._thresholds = {
                warm: Number(thresholds.warm),
                hot: Number(thresholds.hot),
                critical: Number(thresholds.critical),
              };
            }
          } catch (e) {
            this._log("Could not read temperature thresholds:", e);
          }
        }

        // Используем наш RPC модуль luci.proton-temp
        // expect: { sensors: [] } автоматически извлекает поле sensors
        const result = await L.resolveDefault(rpc.getSensors(), []);
        this._log("RPC getSensors result:", result);

        // result уже является массивом sensors благодаря expect
        if (result && Array.isArray(result)) {
          for (const sensor of result) {
            if (sensor.temp !== undefined && !isNaN(sensor.temp)) {
              const tempC = Math.round(sensor.temp / 1000); // милли°C -> °C
              const peakC =
                sensor.peak !== undefined
                  ? Math.round(sensor.peak / 1000)
                  : tempC;
              sensors.push({
                name: sensor.name || "Sensor",
                temp: tempC,
                peak: peakC,
                path: sensor.path || "",
              });
            }
          }
        }

        // Если RPC не вернул данные, пробуем альтернативный метод (один раз)
        if (sensors.length === 0 && !this._altProbeDone) {
          this._altProbeDone = true;
          this._log("No sensors from proton-temp RPC, trying alternative...");

          // Проверяем есть ли thermal zones через file.list
          const thermalResult = await L.resolveDefault(
            rpc.list("/sys/class/thermal"),
            [],
          );
          const thermalEntries = this._normalizeEntries(thermalResult);
          this._log("thermal entries (alt):", thermalEntries);

          // Если thermal zones есть но данных нет - значит RPC модуль не установлен
          if (
            thermalEntries.some(
              (e) => e.name && e.name.startsWith("thermal_zone"),
            )
          ) {
            this._log(
              "Thermal zones exist but RPC module not available. Please reinstall theme.",
            );
          }
        }
      } catch (e) {
        console.debug("[ProtonTemperatureWidget] RPC error:", e);
      }

      this._log("Final sensors:", sensors);
      return sensors;
    }

    // Рендеринг датчиков
    _renderSensors() {
      const grid = document.getElementById("proton-temp-grid");
      if (!grid) return;

      // Проверяем, нужно ли пересоздать карточки
      const needsRecreate =
        grid.querySelector(".proton-temp-empty") ||
        grid.children.length !== this._sensors.length ||
        // Проверяем, изменились ли пути датчиков (новые датчики или удаленные)
        Array.from(grid.children).some((child, index) => {
          const sensor = this._sensors[index];
          if (!sensor) return true;
          const cardSensor = child.dataset.sensor;
          return cardSensor !== (sensor.path || sensor.name);
        });

      if (needsRecreate) {
        grid.innerHTML = "";
        this._sensorElements.clear();

        for (const sensor of this._sensors) {
          const card = this._createSensorCard(sensor);
          grid.appendChild(card);
        }
      } else {
        // Обновляем существующие карточки
        for (const sensor of this._sensors) {
          this._updateSensorCard(sensor);
        }
      }
    }

    // Создание карточки датчика
    _createSensorCard(sensor) {
      const card = document.createElement("div");
      card.className = "proton-temp-card";
      card.dataset.sensor = sensor.path || sensor.name;

      const level = this._getTempLevel(sensor.temp);
      card.dataset.level = level;

      // Используем peak из ответа сервера (хранится на роутере)
      const peak = sensor.peak || sensor.temp;

      const formattedName = this._formatSensorName(sensor.name);
      const statusText = this._getTempStatusText(level);
      const percent = this._getTempPercent(sensor.temp);

      card.innerHTML = `
        <div class="proton-temp-value-container">
          <div class="proton-temp-value-wrapper">
            <span class="proton-temp-value">${sensor.temp}</span>
            <span class="proton-temp-unit">°C</span>
          </div>
          <h4 class="proton-temp-sensor-name" title="${
            sensor.name
          }">${formattedName}</h4>
        </div>
        <div class="proton-temp-bar-container">
          <div class="proton-temp-bar" style="width: ${percent}%"></div>
        </div>
        <div class="proton-temp-status">
          <span class="proton-temp-status-dot"></span>
          <span class="proton-temp-status-text">${statusText}</span>
          <span class="proton-temp-peak">${this._t("Peak")}: ${peak}°C</span>
        </div>
      `;

      // Кэшируем элементы для быстрого обновления
      this._sensorElements.set(sensor.path || sensor.name, {
        card: card,
        value: card.querySelector(".proton-temp-value"),
        bar: card.querySelector(".proton-temp-bar"),
        statusText: card.querySelector(".proton-temp-status-text"),
        peak: card.querySelector(".proton-temp-peak"),
      });

      return card;
    }

    // Обновление карточки датчика
    _updateSensorCard(sensor) {
      const elements = this._sensorElements.get(sensor.path || sensor.name);
      if (!elements) return;

      const level = this._getTempLevel(sensor.temp);
      const statusText = this._getTempStatusText(level);
      const percent = this._getTempPercent(sensor.temp);

      // Используем peak из ответа сервера
      const peak = sensor.peak || sensor.temp;

      elements.card.dataset.level = level;
      elements.value.textContent = sensor.temp;
      elements.bar.style.width = `${percent}%`;
      elements.statusText.textContent = statusText;
      elements.peak.textContent = `${this._t("Peak")}: ${peak}°C`;
    }

    // Рендеринг состояния загрузки
    _renderLoading() {
      const grid = document.getElementById("proton-temp-grid");
      if (!grid) return;

      // Не перерисовываем, если уже показываем загрузку
      if (grid.querySelector(".proton-temp-loading")) return;

      grid.innerHTML = `
        <div class="proton-temp-loading">
          ${this._t("Checking...")}
        </div>
      `;
    }

    // Рендеринг пустого состояния (датчики не найдены)
    _renderEmpty() {
      const grid = document.getElementById("proton-temp-grid");
      if (!grid) return;

      grid.innerHTML = `
        <div class="proton-temp-empty">
          ${this._t("No temperature sensors found")}
        </div>
      `;
    }

    // Остановка виджета
    stop() {
      this._mounted = false;

      if (this._pollInterval) {
        clearInterval(this._pollInterval);
        this._pollInterval = null;
      }

      if (this._onVisibilityChange) {
        document.removeEventListener(
          "visibilitychange",
          this._onVisibilityChange,
        );
        this._onVisibilityChange = null;
      }

      // Очищаем MutationObserver
      if (this._mutationObserver) {
        this._mutationObserver.disconnect();
        this._mutationObserver = null;
      }

      // Очищаем таймаут
      if (this._waitTimeout) {
        clearTimeout(this._waitTimeout);
        this._waitTimeout = null;
      }

      this._sensorElements.clear();
      // Очищаем пиковые температуры при остановке (опционально - можно оставить для истории)
      // this._peakTemps.clear();
    }
  }

  // Инициализация виджета температуры
  function initTemperatureWidget() {
    // Avoid duplicate instances
    if (
      window.protonTemperatureWidget &&
      window.protonTemperatureWidget._mounted
    ) {
      return;
    }
    if (
      window.protonTemperatureWidget &&
      typeof window.protonTemperatureWidget.stop === "function"
    ) {
      window.protonTemperatureWidget.stop();
    }
    window.protonTemperatureWidget = new ProtonTemperatureWidget();
    window.protonTemperatureWidget.init();
  }

  // После загрузки temperature-widget.js дожидаемся DOMContentLoaded
  // и запускаем initTemperatureWidget(), затем — updateWidgetsSectionVisibility
  // (её определяет services-widget.js; к этому моменту она уже должна быть,
  // т.к. services-widget.js грузится раньше и оба скрипта с defer).
  function boot() {
    initTemperatureWidget();
    // updateWidgetsSectionVisibility определена в services-widget.js.
    // Если её ещё нет (аномальный порядок загрузки) — fallback с повторной попыткой.
    if (typeof window.updateWidgetsSectionVisibility === "function") {
      setTimeout(window.updateWidgetsSectionVisibility, 500);
    } else {
      setTimeout(function () {
        if (typeof window.updateWidgetsSectionVisibility === "function") {
          window.updateWidgetsSectionVisibility();
        }
      }, 1000);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    if (document.getElementById("maincontent")) {
      boot();
    } else {
      setTimeout(boot, 100);
    }
  }

  // MFP: при SPA-переходе снимаем виджет температуры, на новой странице
  // пересоздаём, если новая страница — overview.
  window.addEventListener("proton-spa-teardown", function () {
    if (window.protonTemperatureWidget && typeof window.protonTemperatureWidget.stop === "function") {
      try { window.protonTemperatureWidget.stop(); } catch (e) {}
    }
  });
  window.addEventListener("proton-spa-navigated", function () {
    setTimeout(boot, 60);
  });
})();
