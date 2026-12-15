(function (FPD) {
  "use strict";

  const { sleep, waitFor, isVisible, click, keyEscape, firstLine, normalizeLabel } = FPD.util;

  const MENU_SELECTOR = '[role="menu"], [class*="menu-primitive__container"], [class*="multilevel_dropdown--submenu"]';
  const ITEM_SELECTOR = [
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[class*="menu__item"]',
    '[class*="multilevel_dropdown--optionBase"]',
  ].join(",");
  const MAIN_MENU_SELECTORS = [
    "#toggle-menu-button",
    'body [data-tooltip*="main-menu"]',
    '[data-testid="main-menu"]',
    '[aria-label="主菜单"]',
    '[aria-label="Main menu"]',
  ];
  const PLUGIN_LABELS = ["插件", "plugins", "扩展"];
  const SAVED_LABELS = ["已保存的插件", "保存的插件", "saved plugins", "installed plugins", "已安装的插件", "已安装"];
  const DEVELOPMENT_LABELS = ["开发", "development", "开发中", "in development"];
  const NON_PLUGIN_LABELS = new Set(
    [
      ...PLUGIN_LABELS,
      ...SAVED_LABELS,
      ...DEVELOPMENT_LABELS,
      "管理插件",
      "manage plugins",
      "开发插件",
      "development",
      "本地开发",
      "local development",
      "管理开发中的插件",
      "manage plugins in development",
      "运行最后一个插件",
      "run last plugin",
      "查看 api 文档",
      "view api documentation",
      "显示/隐藏控制台",
      "show/hide console",
      "使用开发者 vm",
      "use developer vm",
      "热重载插件",
      "hot reload plugin",
      "插件管理",
      "plugin administration",
      "插件不可用",
      "plugins unavailable",
      "搜索所有插件",
      "search all plugins",
      "最近使用",
      "recent",
      "插件设置",
      "plugin settings",
      "浏览插件",
      "browse plugins",
    ].map(normalizeLabel)
  );

  const MENU_GHOST_CLASS = "figma-plugin-dock-menu-ghost";
  const menuGhost = (() => {
    let depth = 0;
    let style = null;
    let timer = 0;
    const css = [
      `body.${MENU_GHOST_CLASS} [role="menu"]{opacity:0.01 !important;clip-path:inset(50%) !important}`,
      `body.${MENU_GHOST_CLASS} div:has(> [role="menu"]){opacity:0.01 !important;clip-path:inset(50%) !important}`,
      `body.${MENU_GHOST_CLASS} div[class*="web_stacking"]:has([role="menu"]){clip-path:inset(50%) !important}`,
      // The portal layer can be painted for a frame before its menu child is
      // inserted; clip the floating layers as soon as they exist.
      `body.${MENU_GHOST_CLASS} div[class*="web_stacking"][class*="nonStaticLayer"]{clip-path:inset(50%) !important}`,
    ].join("\n");

    function ensureStyle() {
      if (style && style.isConnected) return;
      style = document.createElement("style");
      style.id = "figma-plugin-dock-menu-ghost-style";
      style.textContent = css;
      document.head.appendChild(style);
    }

    function remove() {
      if (document.body) document.body.classList.remove(MENU_GHOST_CLASS);
      if (timer) window.clearTimeout(timer);
      timer = 0;
    }

    function begin() {
      depth += 1;
      ensureStyle();
      document.body.classList.add(MENU_GHOST_CLASS);
      if (timer) window.clearTimeout(timer);
      // Safety net: never leave Figma's menus invisible if a caller throws
      // outside the guarded paths.
      timer = window.setTimeout(() => {
        depth = 0;
        remove();
      }, 15000);
    }

    function end() {
      depth = Math.max(0, depth - 1);
      if (!depth) remove();
    }

    return {
      begin,
      end,
      active() {
        return Boolean(document.body && document.body.classList.contains(MENU_GHOST_CLASS));
      },
    };
  })();

  function menuElements() {
    const all = Array.from(document.querySelectorAll(MENU_SELECTOR)).filter(isVisible);
    return all.filter((node) => !all.some((other) => other !== node && other.contains(node)));
  }

  function findMainMenuButton() {
    for (const selector of MAIN_MENU_SELECTORS) {
      const button = document.querySelector(selector);
      if (button && isVisible(button)) return button;
    }
    return null;
  }

  function itemCandidates(root) {
    const nodes = Array.from(root.querySelectorAll(ITEM_SELECTOR)).filter(isVisible);
    // Keep the outermost hit for each row; Figma nests spans with item classes.
    return nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
  }

  function labelMatches(text, labels) {
    const normalized = normalizeLabel(text);
    if (!normalized) return false;
    return labels.some((label) => {
      const target = normalizeLabel(label);
      if (!target) return false;
      if (normalized === target) return true;
      if (!normalized.startsWith(target)) return false;
      // Allow a trailing shortcut badge ("plugins p", "已保存的插件 12")
      // but not another word ("插件开发").
      const rest = normalized.slice(target.length).trim();
      return rest.length > 0 && rest.length <= 6 && /^[a-z0-9+]+$/i.test(rest);
    });
  }

  function findMenuItem(root, labels) {
    if (!root) return null;
    return itemCandidates(root).find((node) => labelMatches(firstLine(node), labels)) || null;
  }

  function reactFiber(node) {
    for (const key in node) {
      if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) return node[key];
    }
    return null;
  }

  function shallowRecords(node) {
    const records = [];
    let fiber = reactFiber(node);
    let depth = 0;
    while (fiber && depth < 12) {
      if (fiber.memoizedProps) records.push(fiber.memoizedProps);
      if (fiber.pendingProps) records.push(fiber.pendingProps);
      fiber = fiber.return;
      depth += 1;
    }
    return records;
  }

  function recordEntries(record) {
    if (!record || typeof record !== "object") return [];
    const keys = ["plugin", "pluginData", "action", "item", "data", "value", "record", "resource", "entries", "items"];
    const entries = [record];
    for (const key of keys) {
      const value = record[key];
      if (value && typeof value === "object") {
        if (Array.isArray(value)) {
          for (const entry of value.slice(0, 40)) {
            if (entry && typeof entry === "object") entries.push(entry);
          }
        } else {
          entries.push(value);
        }
      }
    }
    return entries;
  }

  function validId(value) {
    const id = String(value == null ? "" : value).trim();
    if (/^[0-9]{6,25}$/.test(id)) return id;
    if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)) return id;
    return "";
  }

  function idFromDom(node) {
    for (const attribute of ["data-plugin-id", "data-pluginid", "data-resource-id"]) {
      const value = validId(node.getAttribute(attribute));
      if (value) return value;
    }
    return "";
  }

  function iconFromRecord(record) {
    const icon = record.iconUrl || record.iconSrc || record.imageUrl || record.thumbnailUrl || record.icon;
    if (typeof icon === "string" && icon) return icon;
    if (icon && typeof icon === "object") {
      if (typeof icon.url === "string" && icon.url) return icon.url;
      if (typeof icon.src === "string" && icon.src) return icon.src;
    }
    return "";
  }

  function extractFromProps(node, name) {
    const result = { id: idFromDom(node), iconUrl: "" };
    for (const props of shallowRecords(node)) {
      for (const record of recordEntries(props)) {
        const recordName = String(record.name || record.pluginName || record.title || "").trim();
        const recordId = record.id != null ? record.id : record.pluginId;
        if (!result.id && recordId != null && recordName && recordName.toLowerCase() === name.toLowerCase()) {
          result.id = validId(recordId) || (/^[0-9a-zA-Z:_-]{4,200}$/.test(String(recordId).trim()) ? String(recordId).trim() : "");
        }
        if (!result.iconUrl) result.iconUrl = iconFromRecord(record);
      }
    }
    return result;
  }

  function absoluteIconUrl(value) {
    if (!value) return "";
    if (/^https?:\/\//i.test(value)) return value;
    if (/^data:image\//i.test(value)) return value;
    if (value.startsWith("/")) return `https://www.figma.com${value}`;
    return "";
  }

  function normalizeCandidate(node, name) {
    const extracted = extractFromProps(node, name);
    const image = node.querySelector("img");
    const rawIcon = extracted.iconUrl || (image && (image.currentSrc || image.src)) || "";
    const iconUrl = absoluteIconUrl(rawIcon);
    const id = extracted.id || `name:${name.toLowerCase()}`;
    return { id, name, iconUrl, el: node };
  }

  function collectPluginItems(root, options) {
    const scope = root || menuElements().slice(-1)[0];
    if (!scope) return [];
    const requireEvidence = Boolean(options && options.requireEvidence);
    const plugins = [];
    const seen = new Set();
    for (const node of itemCandidates(scope)) {
      const name = firstLine(node).slice(0, 200);
      if (!name) continue;
      if (NON_PLUGIN_LABELS.has(normalizeLabel(name))) continue;
      if (/[.…]$/.test(name)) continue;
      const plugin = normalizeCandidate(node, name);
      plugin.development = options?.development === true;
      if (requireEvidence) {
        const hasIcon = Boolean(node.querySelector("img"));
        const hasId = !plugin.id.startsWith("name:");
        const isCheckable = node.getAttribute("role") === "menuitemcheckbox";
        if (!hasIcon && !hasId && !isCheckable) continue;
      }
      if (seen.has(plugin.id)) continue;
      seen.add(plugin.id);
      plugins.push(plugin);
    }
    return plugins;
  }

  function mergeCandidates(groups) {
    const merged = [];
    const byName = new Map();
    for (const group of groups) {
      for (const item of group) {
        const key = item.name.toLowerCase();
        const existing = byName.get(key);
        if (!existing) {
          byName.set(key, item);
          merged.push(item);
          continue;
        }
        // Merging the launcher rows by name is not proof that the first row is local.
        if (item.development === true && existing.id === item.id && !item.id.startsWith("name:")) {
          existing.development = true;
        }
        if (existing.id.startsWith("name:") && !item.id.startsWith("name:")) existing.id = item.id;
        if (!existing.iconUrl && item.iconUrl) existing.iconUrl = item.iconUrl;
      }
    }
    return merged;
  }

  async function closeMenus() {
    if (!menuElements().length) return;
    keyEscape();
    await sleep(60);
    if (menuElements().length) {
      const button = findMainMenuButton();
      if (button) {
        click(button);
        await sleep(60);
      }
    }
    if (menuElements().length) {
      keyEscape();
      await sleep(40);
    }
    // Menus can linger through their close animation. Keep the ghost (and the
    // caller's reveal) active until they are really gone, otherwise the menu
    // stack flashes back for one frame.
    await waitFor(() => menuElements().length === 0, 500, 20);
  }

  function findItemEverywhere(labels) {
    for (const menu of menuElements()) {
      const item = findMenuItem(menu, labels);
      if (item) return item;
    }
    return null;
  }

  function waitForItemEverywhere(labels, timeoutMs) {
    return waitFor(() => findItemEverywhere(labels), timeoutMs || 3000, 30);
  }

  async function collectDevelopmentItems(pluginsMenu) {
    if (!pluginsMenu) return [];
    const developmentItem = findMenuItem(pluginsMenu, DEVELOPMENT_LABELS);
    if (!developmentItem) return [];
    const before = new Set(menuElements());
    FPD.util.hoverAndOpen(developmentItem);
    let developmentMenu = await waitFor(
      () => menuElements().find((menu) => !before.has(menu)),
      1000,
      30
    );
    if (!developmentMenu) {
      click(developmentItem);
      developmentMenu = await waitFor(
        () => menuElements().find((menu) => !before.has(menu)),
        1000,
        30
      );
    }
    return developmentMenu ? collectPluginItems(developmentMenu, { development: true }) : [];
  }

  async function collectSavedItems(savedItem) {
    if (!savedItem?.isConnected) return [];
    const before = new Set(menuElements());
    const findOpenedMenu = () => menuElements().find((menu) => !before.has(menu));
    FPD.util.hoverAndOpen(savedItem);
    let savedMenu = await waitFor(findOpenedMenu, 1000, 30);
    if (!savedMenu) {
      click(savedItem);
      savedMenu = await waitFor(findOpenedMenu, 1000, 30);
    }
    if (!savedMenu) return [];
    return (await waitFor(() => {
      if (!savedMenu.isConnected) return [];
      const items = collectPluginItems(savedMenu);
      return items.length ? items : null;
    }, 500, 30)) || [];
  }

  function matchLaunchEntry(items, entry) {
    const compatible = items.filter((item) => entry.development === undefined || item.development === entry.development);
    const exact = compatible.find((item) => item.id === entry.id && !item.id.startsWith("name:"));
    if (exact) return exact;
    const names = compatible.filter((item) => normalizeLabel(item.name) === normalizeLabel(entry.name));
    if (names.length !== 1) return null;
    const [item] = names;
    if (entry.id && !entry.id.startsWith("name:") && !item.id.startsWith("name:")) return null;
    return item;
  }

  async function openPluginsListInner(entry) {
    await closeMenus();
    const button = findMainMenuButton();
    if (!button) throw FPD.error("MAIN_MENU_NOT_FOUND");

    click(button);
    // The synthetic hover would otherwise leave Figma's "Main menu" tooltip
    // over the editor; the menu itself stays open.
    FPD.util.unhover(button);
    const pluginsItem = await waitForItemEverywhere(PLUGIN_LABELS, 3000);
    if (!pluginsItem) {
      await closeMenus();
      throw FPD.error("PLUGIN_MENU_NOT_FOUND");
    }

    FPD.util.hoverAndOpen(pluginsItem);
    const isPluginsMenu = (menu) =>
      !menu.contains(pluginsItem) && Boolean(
        findMenuItem(menu, [...SAVED_LABELS, ...DEVELOPMENT_LABELS]) ||
        collectPluginItems(menu, { requireEvidence: true }).length
      );
    let pluginsMenu = await waitFor(() => menuElements().find(isPluginsMenu), 1200, 30);
    if (!pluginsMenu) {
      click(pluginsItem);
      pluginsMenu = await waitFor(() => menuElements().find(isPluginsMenu), 1200, 30);
    }
    if (!pluginsMenu) throw FPD.error("PLUGIN_MENU_NOT_FOUND");

    const savedItem = findMenuItem(pluginsMenu, SAVED_LABELS);
    const recentItems = collectPluginItems(pluginsMenu, { requireEvidence: true });
    const savedItems = await collectSavedItems(savedItem);
    const developmentItems = await collectDevelopmentItems(pluginsMenu);

    if (entry) {
      const chosen = matchLaunchEntry([...savedItems, ...recentItems, ...developmentItems], entry);
      let item = chosen;
      if (chosen && !chosen.el.isConnected && savedItems.includes(chosen)) {
        // Opening Development can unmount Saved. Reopen the source and resolve
        // the live row instead of clicking the catalog snapshot's DOM node.
        const liveSavedItem = findMenuItem(pluginsMenu, SAVED_LABELS);
        item = matchLaunchEntry(await collectSavedItems(liveSavedItem), entry);
      }
      return { item, close: closeMenus };
    }

    const recentOnly = recentItems.filter(
      (item) => !savedItems.some((saved) => saved.name.toLowerCase() === item.name.toLowerCase())
    );
    return { items: mergeCandidates([recentOnly, savedItems, developmentItems]), close: closeMenus };
  }

  async function openPluginsList(entry) {
    menuGhost.begin();
    let revealed = false;
    const reveal = () => {
      if (revealed) return;
      revealed = true;
      menuGhost.end();
      // Synthetic hover can leave Figma's "Main menu" tooltip visible over the
      // editor even though the real cursor is on the dock.
      FPD.util.unhover(findMainMenuButton());
    };

    try {
      const handle = await openPluginsListInner(entry);
      let closed = false;
      return {
        ...handle,
        reveal,
        async close() {
          if (closed) {
            reveal();
            return;
          }
          closed = true;
          try {
            await handle.close();
          } finally {
            reveal();
          }
        },
      };
    } catch (error) {
      await closeMenus();
      reveal();
      throw error;
    }
  }

  async function runPluginAction({ id, name, command }) {
    const panelSelector = '[data-testid="quick-actions-v2"]';
    const openPanel = () => Array.from(document.querySelectorAll(panelSelector)).find(isVisible);
    if (!/^[0-9]{6,25}$/.test(id) || openPanel()) return false;
    const triggers = Array.from(document.querySelectorAll('[data-testid="Actions-tool"]')).filter(isVisible);
    const trigger = triggers.find((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    }) || (triggers.length === 1 ? triggers[0] : null);
    if (!trigger) return false;

    trigger.click();
    const panel = await waitFor(openPanel, 1000, 25);
    if (!panel) return false;
    const wantedCommand = normalizeLabel(command || "");
    const findRunAction = () => Array.from(panel.querySelectorAll('button[data-testid="plugins-menu-item"]'))
      .filter(isVisible)
      .find((button) => !button.disabled && button.getAttribute("aria-disabled") !== "true" &&
        shallowRecords(button).some(({ item }) => {
          if (item?.menuActionType !== "run-installed-plugin" || String(item.pluginId) !== id) return false;
          if (!wantedCommand) return !item.submenu;
          const path = item.itemPath;
          return !item.submenu && Array.isArray(path) && path.length > 1 &&
            normalizeLabel(path[path.length - 1]) === wantedCommand;
        }));

    const search = await waitFor(() => {
      const input = panel.querySelector('input[data-testid="quick-actions-search-input"]');
      return isVisible(input) ? input : null;
    }, 600, 25);
    let row = findRunAction();
    // The default view is a limited recent list. Submit the name to Figma's
    // own search, but only click a native Run action for the exact pinned ID.
    if (!row && search && name) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setValue) {
        setValue.call(search, name);
        search.dispatchEvent(new Event("input", { bubbles: true }));
        row = await waitFor(findRunAction, 2000, 30);
      }
    }
    if (!row?.isConnected) {
      if (isVisible(panel)) keyEscape();
      return false;
    }
    row.click();
    return Boolean(await waitFor(() => !isVisible(panel), 1600, 30));
  }

  function clickPluginItem(item) {
    if (!item || !item.el) return false;
    click(item.el);
    return true;
  }

  /** Rows of a plugin's own command submenu, in menu order. */
  function listCommands(root) {
    if (!root) return [];
    return itemCandidates(root)
      .map((node) => ({ label: firstLine(node).slice(0, 200), el: node }))
      .filter((item) => item.label && !/^[-—–]+$/.test(item.label));
  }

  FPD.menu = {
    menuElements,
    findMainMenuButton,
    findMenuItem,
    collectPluginItems,
    openPluginsList,
    closeMenus,
    runPluginAction,
    clickPluginItem,
    listCommands,
    ghost: menuGhost,
    labels: { PLUGIN_LABELS, SAVED_LABELS, DEVELOPMENT_LABELS, NON_PLUGIN_LABELS },
    internals: { reactFiber, extractFromProps, normalizeCandidate, labelMatches, absoluteIconUrl, normalizeLabel },
  };
})(window.FPD = window.FPD || {});
