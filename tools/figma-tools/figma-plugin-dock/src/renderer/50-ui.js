(function (FPD) {
  "use strict";

  const { el, svg, clamp, detectTheme, isEditorRoute } = FPD.util;

  const ICON_PATHS = {
    plus: ["M8 3.2v9.6", "M3.2 8h9.6"],
    refresh: ["M13.2 8a5.2 5.2 0 1 1-1.6-3.8", "M13.2 2.8v3.6H9.6"],
    close: ["M4.2 4.2l7.6 7.6", "M11.8 4.2l-7.6 7.6"],
    collapse: ["M3.5 10L8 5.8l4.5 4.2"],
    warning: ["M8 4.4v4", "M8 11.1v.1"],
  };

  function icon(name) {
    const node = svg("svg", {
      viewBox: "0 0 16 16",
      fill: "none",
      "aria-hidden": "true",
      focusable: "false",
    });
    for (const d of ICON_PATHS[name] || []) {
      node.appendChild(
        svg("path", {
          d,
          stroke: "currentColor",
          "stroke-width": 1.6,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
      );
    }
    return node;
  }

  function letterIcon(name, className) {
    const text = String(name || "?").trim();
    const initial = Array.from(text)[0] || "?";
    return el("span", { class: `${className || "fpd-letter"}`, text: initial.toUpperCase() });
  }

  function localIconFor(entry, snapshot) {
    if (!snapshot || entry.development === false) return "";
    const index = entry.id.startsWith("name:")
      ? (entry.development === true ? snapshot.byName?.[entry.name.trim().toLowerCase()] : undefined)
      : snapshot.byId?.[entry.id];
    return Number.isInteger(index) ? snapshot.urls?.[index] || "" : "";
  }

  function pluginIcon(entry, localIcon, className, lazy) {
    const sources = [...new Set([entry.iconUrl, localIcon].filter(Boolean))];
    function at(index) {
      if (!sources[index]) return letterIcon(entry.name, className && `${className} fpd-letter`);
      const image = el("img", { class: className, alt: "", loading: lazy ? "lazy" : undefined });
      image.addEventListener("error", () => {
        if (image.parentNode) image.replaceWith(at(index + 1));
      }, { once: true });
      image.src = sources[index];
      return image;
    }
    return at(0);
  }

  function createApp(options) {
    const settings = options || {};
    const deps = settings.deps || {};
    const save =
      settings.save ||
      ((json) => {
        if (window.__FPD_BRIDGE) window.__FPD_BRIDGE.save(json);
      });

    const state = FPD.createState(settings.store, { onSave: save });
    const catalog = deps.catalog || FPD.createCatalog();
    const launcher = deps.launcher || FPD.createLauncher();
    const reinstallPlugin = deps.reinstall || launcher.reinstall;
    let localIcons = settings.localIcons;

    const refs = {};
    let mounted = false;
    let panelOpen = false;
    let catalogLoading = false;
    let catalogError = "";
    let query = "";
    let runningId = "";
    let tooltipTimer = 0;
    let toastTimer = 0;
    let unsubscribe = null;
    let routeTimer = 0;
    let theme = "light";
    let exclusiveStyle = null;

    function showToast(message, type, duration) {
      if (!refs.toast) return;
      window.clearTimeout(toastTimer);
      refs.toast.textContent = message;
      refs.toast.className = "fpd-toast" + (type ? ` is-${type}` : "");
      refs.toast.hidden = false;
      toastTimer = window.setTimeout(() => {
        if (refs.toast) refs.toast.hidden = true;
      }, duration || 2800);
    }

    function hintFor(entry) {
      const availability = state.availability(entry);
      if (!availability.available) {
        const canSearch = entry.development !== true && /^[0-9]{6,25}$/.test(entry.id);
        return canSearch
          ? `${availability.reason} · 点击后在 Figma 中搜索运行入口`
          : `${availability.reason} · 点击检查 Figma 菜单`;
      }
      return entry.command
        ? `点击运行「${entry.command}」 · 右键可换命令`
        : "点击运行 · 右键管理";
    }

    function showTooltip(target, name, hint) {
      if (!refs.tooltip || !target) return;
      window.clearTimeout(tooltipTimer);
      refs.tooltip.textContent = "";
      refs.tooltip.appendChild(el("div", { class: "fpd-tooltip-name", text: name }));
      if (hint) refs.tooltip.appendChild(el("div", { class: "fpd-tooltip-hint", text: hint }));
      refs.tooltip.hidden = false;
      const rect = target.getBoundingClientRect();
      const tooltipRect = refs.tooltip.getBoundingClientRect();
      const left = clamp(rect.left + (rect.width - tooltipRect.width) / 2, 8, window.innerWidth - tooltipRect.width - 8);
      const top = clamp(rect.bottom + 8, 8, window.innerHeight - tooltipRect.height - 8);
      refs.tooltip.style.left = `${left}px`;
      refs.tooltip.style.top = `${top}px`;
    }

    function hideTooltip() {
      window.clearTimeout(tooltipTimer);
      tooltipTimer = window.setTimeout(() => {
        if (refs.tooltip) refs.tooltip.hidden = true;
      }, 40);
    }

    function hideContextMenu() {
      if (refs.menu) refs.menu.hidden = true;
    }

    function renderDock() {
      if (!refs.list) return;
      const snapshot = state.get();
      const scrollLeft = refs.list.scrollLeft;
      refs.list.textContent = "";
      for (const entry of snapshot.pinned) {
        const availability = state.availability(entry);
        const button = el("button", {
          class: "fpd-item" + (availability.available ? "" : " is-invalid"),
          attrs: {
            type: "button",
            "aria-label": entry.name,
            "data-plugin-id": entry.id,
          },
        });
        button.appendChild(pluginIcon(entry, localIconFor(entry, localIcons), undefined, true));
        if (!availability.available) {
          button.appendChild(el("span", { class: "fpd-warn", text: "!", attrs: { "aria-hidden": "true" } }));
        }
        button.addEventListener("click", () => runEntry(entry, button));
        button.addEventListener("contextmenu", (event) => openContextMenu(event, entry));
        button.addEventListener("mouseenter", () => showTooltip(button, entry.name, hintFor(entry)));
        button.addEventListener("mouseleave", hideTooltip);
        button.addEventListener("focus", () => showTooltip(button, entry.name, hintFor(entry)));
        button.addEventListener("blur", hideTooltip);
        refs.list.appendChild(button);
      }
      refs.list.scrollLeft = scrollLeft;
    }

    function isPinned(plugin) {
      return state
        .get()
        .pinned.some(
          (entry) =>
            entry.id === plugin.id || entry.name.toLowerCase() === String(plugin.name || "").toLowerCase()
        );
    }

    function renderCatalog() {
      if (!panelOpen || !refs.catalogBody) return;
      const body = refs.catalogBody;
      body.textContent = "";
      if (catalogLoading) {
        body.appendChild(
          el("div", { class: "fpd-hint" }, [
            el("span", { class: "fpd-spinner", attrs: { "aria-hidden": "true" } }),
            el("span", { text: "正在读取 Figma 插件列表…" }),
          ])
        );
        return;
      }
      if (catalogError) {
        const retry = el("button", { class: "fpd-retry", text: "重试", attrs: { type: "button" } });
        retry.addEventListener("click", () => loadCatalog(true));
        body.appendChild(
          el("div", { class: "fpd-hint fpd-hint-error" }, [
            el("div", { text: catalogError }),
            retry,
          ])
        );
        return;
      }
      const snapshot = state.get();
      const plugins = snapshot.catalog.plugins;
      if (!plugins.length) {
        body.appendChild(
          el("div", {
            class: "fpd-hint",
            text: "还没有读取到插件。请先在 Figma 中保存插件，然后点击右上角刷新。",
          })
        );
        return;
      }
      const normalizedQuery = query.trim().toLowerCase();
      const filtered = plugins.filter(
        (plugin) => !normalizedQuery || plugin.name.toLowerCase().includes(normalizedQuery)
      );
      if (!filtered.length) {
        body.appendChild(el("div", { class: "fpd-hint", text: "没有匹配的插件" }));
        return;
      }
      for (const plugin of filtered) {
        const pinned = isPinned(plugin);
        const row = el("button", {
          class: "fpd-candidate",
          attrs: { type: "button", "data-plugin-id": plugin.id, "data-pinned": pinned ? "1" : "0" },
        });
        row.appendChild(pluginIcon(plugin, localIconFor(plugin, localIcons), "fpd-candidate-icon"));
        row.appendChild(el("span", { class: "fpd-candidate-name", text: plugin.name }));
        row.appendChild(
          el("span", {
            class: "fpd-candidate-state" + (pinned ? " is-pinned" : ""),
            text: pinned ? "已固定" : "+ 固定",
          })
        );
        if (!pinned) {
          row.addEventListener("click", () => {
            if (state.pin(plugin)) {
              showToast(`已固定「${plugin.name}」`, "success");
              renderCatalog();
            }
          });
        }
        body.appendChild(row);
      }
    }

    async function loadCatalog(force) {
      if (force) window.__FPD_BRIDGE?.refreshLocalIcons?.();
      if (catalogLoading) return;
      const snapshot = state.get();
      const fresh =
        snapshot.catalog.updatedAt > 0 && Date.now() - snapshot.catalog.updatedAt < 10 * 60 * 1000;
      if (!force && fresh) {
        renderCatalog();
        return;
      }
      catalogLoading = true;
      catalogError = "";
      renderCatalog();
      if (refs.refreshButton) refs.refreshButton.disabled = true;
      try {
        const plugins = await catalog.list();
        state.setCatalog(plugins);
      } catch (error) {
        catalogError = error && error.message ? error.message : FPD.errors.CATALOG_FAILED;
      } finally {
        catalogLoading = false;
        if (refs.refreshButton) refs.refreshButton.disabled = false;
        renderCatalog();
      }
    }

    function openPanel() {
      if (!refs.panel) return;
      panelOpen = true;
      query = "";
      refs.search.value = "";
      refs.panel.hidden = false;
      refs.exclusive.checked = state.get().exclusive;
      renderCatalog();
      const snapshot = state.get();
      const stale = !snapshot.catalog.updatedAt || Date.now() - snapshot.catalog.updatedAt > 10 * 60 * 1000;
      if (stale) loadCatalog(false);
      window.setTimeout(() => refs.search && refs.search.focus(), 0);
    }

    function closePanel() {
      panelOpen = false;
      if (refs.panel) refs.panel.hidden = true;
    }

    function togglePanel() {
      if (panelOpen) closePanel();
      else openPanel();
    }

    function openContextMenu(event, entry) {
      event.preventDefault();
      event.stopPropagation();
      const snapshot = state.get();
      const index = snapshot.pinned.findIndex((item) => item.id === entry.id);
      if (index < 0) return;
      const availability = state.availability(entry);
      const menu = refs.menu;
      menu.textContent = "";

      const addItem = (label, handler, disabled, danger) => {
        const button = el("button", {
          class: danger ? "fpd-menu-danger" : "",
          text: label,
          attrs: { type: "button" },
        });
        button.disabled = Boolean(disabled);
        if (!disabled) {
          button.addEventListener("click", () => {
            hideContextMenu();
            handler();
          });
        }
        menu.appendChild(button);
      };

      addItem("取消固定", () => {
        if (state.unpin(entry.id)) showToast(`已取消固定「${entry.name}」`);
      });
      if (entry.command) {
        addItem("选择命令…", () => runEntry(entry, null, { manual: true }));
      }
      menu.appendChild(el("div", { class: "fpd-menu-sep" }));
      addItem("左移", () => state.move(entry.id, -1), index === 0);
      addItem("右移", () => state.move(entry.id, 1), index === snapshot.pinned.length - 1);
      if (!availability.available) {
        menu.appendChild(el("div", { class: "fpd-menu-sep" }));
        addItem(
          "重新安装",
          async () => {
            try {
              await reinstallPlugin(entry);
              showToast(`已请求重新安装「${entry.name}」，刷新列表后生效`, "success", 3600);
            } catch (error) {
              showToast(error && error.message ? error.message : FPD.errors.INSTALL_FAILED, "error", 4200);
            }
          },
          !/^[0-9]{6,25}$/.test(String(entry.id))
        );
      }

      menu.hidden = false;
      const rect = menu.getBoundingClientRect();
      const left = clamp(event.clientX, 8, window.innerWidth - rect.width - 8);
      const top = clamp(event.clientY, 8, window.innerHeight - rect.height - 8);
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    }

    async function runEntry(entry, button, options) {
      if (runningId) return;
      runningId = entry.id;
      if (button) button.classList.add("is-running");
      hideTooltip();
      try {
        const result = await launcher.run(entry, options);
        if (result && result.plugin) state.reconcile(result.plugin);
        if (result && result.command) state.setCommand(entry.id, result.command);
        if (result && result.commands && !result.command) {
          showToast(`已打开「${entry.name}」的命令列表`, "success");
        }
      } catch (error) {
        showToast(error && error.message ? error.message : FPD.errors.PLUGIN_NOT_FOUND, "error", 4600);
      } finally {
        runningId = "";
        if (button) button.classList.remove("is-running");
      }
    }

    function applyExclusivity() {
      const snapshot = state.get();
      const shouldHideExbar = mounted && !snapshot.hidden && snapshot.exclusive;
      if (shouldHideExbar) {
        if (!exclusiveStyle || !exclusiveStyle.isConnected) {
          exclusiveStyle = document.createElement("style");
          exclusiveStyle.id = "figma-plugin-dock-exbar-style";
          exclusiveStyle.textContent = ".figma-ex-root{display:none !important}";
          document.head.appendChild(exclusiveStyle);
        }
      } else if (exclusiveStyle) {
        exclusiveStyle.remove();
        exclusiveStyle = null;
      }
    }

    function applyVisibility() {
      if (!refs.ui) return;
      const hidden = state.get().hidden;
      refs.ui.classList.toggle("is-hidden", hidden);
      if (hidden) {
        closePanel();
        hideContextMenu();
        hideTooltip();
      }
      applyExclusivity();
    }

    function updateTheme() {
      if (!refs.ui) return;
      const next = detectTheme();
      if (next !== theme) {
        theme = next;
        refs.ui.classList.toggle("fpd-dark", next === "dark");
        refs.ui.classList.toggle("fpd-light", next === "light");
      }
    }

    function updatePlacement() {
      if (!refs.ui) return;
      const width = window.innerWidth;
      // Use the large editor canvas, not canvases inside thumbnails or plugin previews.
      let canvas = null;
      for (const node of document.querySelectorAll("canvas")) {
        if (!FPD.util.isVisible(node)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width < width / 3 || rect.height < window.innerHeight / 2) continue;
        if (!canvas || rect.width * rect.height > canvas.width * canvas.height) canvas = rect;
      }
      let left = Math.max(0, canvas?.left ?? 0);
      let right = Math.min(width, canvas?.right ?? width);
      for (const [selector, side] of [
        ['[class*="left_panel--leftPanel"], [class*="layers_panel--layersPanel"]', "left"],
        ['[class*="properties_panel--propertiesPanel"]', "right"],
      ]) {
        for (const node of document.querySelectorAll(selector)) {
          const rect = node.getBoundingClientRect();
          if (rect.width < 120 || rect.height < 100 || !FPD.util.isVisible(node)) continue;
          if (side === "left" && rect.left < width / 2) left = Math.max(left, rect.right);
          if (side === "right" && rect.right > width / 2) right = Math.min(right, rect.left);
        }
      }
      if (right <= left) [left, right] = [0, width];
      const positions = {
        "--fpd-center": (left + right) / 2,
        "--fpd-available-width": Math.max(0, right - left - 16),
        "--fpd-top-offset": Math.max(0, canvas?.top ?? 0) + 8,
      };
      for (const [name, value] of Object.entries(positions)) {
        const pixels = `${value}px`;
        if (refs.ui.style.getPropertyValue(name) !== pixels) refs.ui.style.setProperty(name, pixels);
      }
    }

    function onResize() {
      updatePlacement();
      hideTooltip();
    }

    function onKeyDown(event) {
      // Menu automation dispatches synthetic Escape events; never let those
      // close our own panel while a catalog refresh is running.
      if (!event.isTrusted) return;
      if (event.key !== "Escape") return;
      if (!refs.menu || refs.menu.hidden) {
        if (panelOpen) closePanel();
      }
      hideContextMenu();
      hideTooltip();
    }

    function onDocumentPointerDown(event) {
      if (!event.isTrusted) return;
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      if (panelOpen && !path.includes(refs.panel) && !path.includes(refs.add)) closePanel();
      if (refs.menu && !refs.menu.hidden && !path.includes(refs.menu)) hideContextMenu();
      hideTooltip();
    }

    function buildDom() {
      const host = document.createElement("div");
      host.id = FPD.ROOT_ID;
      host.setAttribute("data-figma-plugin-dock", "1");
      host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483000;pointer-events:none;";
      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = FPD.CSS || "";
      shadow.appendChild(style);

      const ui = el("div", { class: "fpd-ui" });
      const list = el("div", { class: "fpd-list", attrs: { role: "list", "aria-label": "已固定的插件" } });
      list.addEventListener("scroll", hideTooltip, { passive: true });
      list.addEventListener("wheel", (event) => {
        if (event.ctrlKey || event.deltaX || !event.deltaY || list.scrollWidth <= list.clientWidth) return;
        event.preventDefault();
        const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? list.clientWidth : 1;
        list.scrollLeft += event.deltaY * unit;
      }, { passive: false });
      const add = el("button", {
        class: "fpd-add",
        attrs: { type: "button", title: "固定插件", "aria-label": "固定插件" },
      });
      add.appendChild(icon("plus"));
      const collapse = el("button", {
        class: "fpd-collapse",
        attrs: { type: "button", title: "隐藏启动栏（显示 EX 启动栏）", "aria-label": "隐藏启动栏" },
      });
      collapse.appendChild(icon("collapse"));
      const dock = el("div", {
        class: "fpd-dock",
        attrs: { role: "toolbar", "aria-label": "插件启动栏" },
      });
      dock.appendChild(list);
      dock.appendChild(el("div", { class: "fpd-footer" }, [add, collapse]));

      const handle = el("button", {
        class: "fpd-handle",
        attrs: { type: "button", title: "显示插件启动栏", "aria-label": "显示插件启动栏" },
      });

      const panelTitle = el("div", { class: "fpd-panel-title", text: "固定插件" });
      const refreshButton = el("button", {
        class: "fpd-icon-button",
        attrs: { type: "button", title: "刷新插件列表", "aria-label": "刷新插件列表" },
      });
      refreshButton.appendChild(icon("refresh"));
      const closeButton = el("button", {
        class: "fpd-icon-button",
        attrs: { type: "button", title: "关闭", "aria-label": "关闭" },
      });
      closeButton.appendChild(icon("close"));
      const header = el("div", { class: "fpd-panel-header" }, [
        panelTitle,
        el("div", { class: "fpd-panel-actions" }, [refreshButton, closeButton]),
      ]);
      const search = el("input", {
        class: "fpd-search",
        attrs: {
          type: "search",
          placeholder: "搜索已保存或最近使用的插件",
          "aria-label": "搜索插件",
        },
      });
      const catalogBody = el("div", { class: "fpd-panel-body" });
      const exclusive = el("input", { attrs: { type: "checkbox" } });
      const exclusiveLabel = el("label", { class: "fpd-check" }, [
        exclusive,
        el("span", { text: "与 EX 启动栏互斥显示" }),
      ]);
      const panel = el("section", {
        class: "fpd-panel",
        attrs: { role: "dialog", "aria-label": "固定插件", "aria-modal": "false" },
      });
      panel.hidden = true;
      panel.appendChild(header);
      panel.appendChild(search);
      panel.appendChild(catalogBody);
      panel.appendChild(el("div", { class: "fpd-panel-footer" }, [exclusiveLabel]));

      const menu = el("div", { class: "fpd-menu", attrs: { role: "menu" } });
      menu.hidden = true;
      const tooltip = el("div", { class: "fpd-tooltip", attrs: { role: "tooltip" } });
      tooltip.hidden = true;
      const toast = el("div", { class: "fpd-toast", attrs: { role: "status", "aria-live": "polite" } });
      toast.hidden = true;

      ui.appendChild(dock);
      ui.appendChild(handle);
      ui.appendChild(panel);
      ui.appendChild(menu);
      ui.appendChild(tooltip);
      ui.appendChild(toast);
      shadow.appendChild(ui);

      add.addEventListener("click", togglePanel);
      collapse.addEventListener("click", () => state.setHidden(true));
      handle.addEventListener("click", () => state.setHidden(false));
      refreshButton.addEventListener("click", () => loadCatalog(true));
      closeButton.addEventListener("click", closePanel);
      search.addEventListener("input", () => {
        query = search.value;
        renderCatalog();
      });
      search.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        const first = refs.catalogBody && refs.catalogBody.querySelector('.fpd-candidate[data-pinned="0"]');
        if (first) first.click();
      });
      exclusive.addEventListener("change", () => state.setExclusive(exclusive.checked));

      refs.host = host;
      refs.shadow = shadow;
      refs.ui = ui;
      refs.dock = dock;
      refs.list = list;
      refs.add = add;
      refs.handle = handle;
      refs.panel = panel;
      refs.search = search;
      refs.catalogBody = catalogBody;
      refs.refreshButton = refreshButton;
      refs.exclusive = exclusive;
      refs.menu = menu;
      refs.tooltip = tooltip;
      refs.toast = toast;
      return host;
    }

    function mount() {
      if (mounted || !document.body || !isEditorRoute()) return false;
      if (document.getElementById(FPD.ROOT_ID)) document.getElementById(FPD.ROOT_ID).remove();
      const host = buildDom();
      document.body.appendChild(host);
      mounted = true;
      theme = "light";
      refs.ui.classList.remove("fpd-dark");
      refs.ui.classList.add("fpd-light");
      updateTheme();
      updatePlacement();
      renderDock();
      applyVisibility();
      unsubscribe = state.subscribe(() => {
        renderDock();
        renderCatalog();
        applyVisibility();
      });
      window.addEventListener("resize", onResize);
      document.addEventListener("keydown", onKeyDown);
      document.addEventListener("pointerdown", onDocumentPointerDown, true);
      window.setTimeout(updatePlacement, 400);
      return true;
    }

    function unmount() {
      if (!mounted) return;
      mounted = false;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onDocumentPointerDown, true);
      if (exclusiveStyle) {
        exclusiveStyle.remove();
        exclusiveStyle = null;
      }
      if (refs.host) {
        refs.host.remove();
        refs.host = null;
      }
      panelOpen = false;
      runningId = "";
    }

    function tick() {
      if (isEditorRoute()) {
        if (!mounted) mount();
      } else if (mounted) {
        unmount();
      }
      if (mounted) {
        updateTheme();
        updatePlacement();
      }
    }

    function start() {
      if (routeTimer) return;
      tick();
      routeTimer = window.setInterval(tick, 900);
      window.addEventListener("popstate", tick);
      window.addEventListener("hashchange", tick);
    }

    function applyStore(nextStore) {
      state.applyStore(nextStore);
      if (refs.exclusive) refs.exclusive.checked = state.get().exclusive;
      if (mounted) {
        renderDock();
        renderCatalog();
        applyVisibility();
      }
    }

    function applyLocalIcons(snapshot) {
      localIcons = snapshot;
      if (mounted) {
        renderDock();
        renderCatalog();
      }
    }

    function stop() {
      unmount();
      if (routeTimer) {
        window.clearInterval(routeTimer);
        routeTimer = 0;
      }
      window.removeEventListener("popstate", tick);
      window.removeEventListener("hashchange", tick);
    }

    return {
      start,
      stop,
      mount,
      unmount,
      state,
      openPanel,
      closePanel,
      loadCatalog,
      applyStore,
      applyLocalIcons,
      get mounted() {
        return mounted;
      },
      get panelOpen() {
        return panelOpen;
      },
      refs,
    };
  }

  FPD.createApp = createApp;
})(window.FPD = window.FPD || {});
