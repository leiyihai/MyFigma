(function (FPD) {
  "use strict";

  const { hashName } = FPD.util;

  const MAX_PINNED = 100;
  const MAX_CATALOG = 500;

  function text(value, maxLength) {
    return typeof value === "string" ? value.replace(/\u0000/g, "").trim().slice(0, maxLength) : "";
  }

  function iconUrl(value) {
    const url = text(value, 4096);
    if (!url) return "";
    if (/^https?:\/\//i.test(url)) return url;
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) return url;
    return "";
  }

  function normalizePlugin(value) {
    if (!value || typeof value !== "object") return null;
    const name = text(value.name, 200);
    const id = text(value.id, 200) || (name ? `name:${name}` : "");
    if (!id || !name) return null;
    return {
      id,
      name,
      iconUrl: iconUrl(value.iconUrl),
      ...(typeof value.development === "boolean" ? { development: value.development } : {}),
      ...(text(value.command, 120) ? { command: text(value.command, 120) } : {}),
    };
  }

  function normalizePinned(value) {
    const plugin = normalizePlugin(value);
    if (!plugin) return null;
    return {
      ...plugin,
      addedAt: Number(value.addedAt) > 0 ? Math.round(Number(value.addedAt)) : Date.now(),
      lastSeenAt: Number(value.lastSeenAt) > 0 ? Math.round(Number(value.lastSeenAt)) : 0,
    };
  }

  function normalizeCatalog(value) {
    const catalog = value && typeof value === "object" ? value : {};
    const plugins = [];
    const seen = new Set();
    for (const raw of Array.isArray(catalog.plugins) ? catalog.plugins.slice(0, MAX_CATALOG) : []) {
      const plugin = normalizePlugin(raw);
      if (!plugin || seen.has(plugin.id)) continue;
      seen.add(plugin.id);
      plugins.push(plugin);
    }
    return {
      updatedAt: Number(catalog.updatedAt) > 0 ? Math.round(Number(catalog.updatedAt)) : 0,
      plugins,
    };
  }

  function normalize(store) {
    const source = store && typeof store === "object" ? store : {};
    const pinned = [];
    const seen = new Set();
    for (const raw of Array.isArray(source.pinned) ? source.pinned.slice(0, MAX_PINNED) : []) {
      const entry = normalizePinned(raw);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      pinned.push(entry);
    }
    return {
      version: 1,
      pinned,
      catalog: normalizeCatalog(source.catalog),
      hidden: source.hidden === true,
      exclusive: source.exclusive !== false,
      updatedAt: Number(source.updatedAt) > 0 ? Math.round(Number(source.updatedAt)) : 0,
    };
  }

  function sameName(left, right) {
    return left.toLowerCase() === right.toLowerCase();
  }

  function createState(initial, options) {
    const settings = options || {};
    const state = normalize(initial);
    const listeners = new Set();

    function serialize() {
      return {
        version: 1,
        pinned: state.pinned,
        catalog: state.catalog,
        hidden: state.hidden,
        exclusive: state.exclusive,
        updatedAt: state.updatedAt,
      };
    }

    function persist() {
      state.updatedAt = Date.now();
      if (typeof settings.onSave === "function") {
        try {
          settings.onSave(JSON.stringify(serialize()));
        } catch (error) {
          console.error("[figma-plugin-dock] 保存启动栏状态失败", error);
        }
      }
    }

    function emit() {
      for (const listener of [...listeners]) {
        try {
          listener(state);
        } catch (error) {
          console.error("[figma-plugin-dock] 状态监听器异常", error);
        }
      }
    }

    function commit() {
      persist();
      emit();
    }

    function pin(plugin) {
      const normalized = normalizePlugin(plugin);
      if (!normalized) return false;
      if (state.pinned.some((entry) => entry.id === normalized.id)) return false;
      if (state.pinned.length >= MAX_PINNED) return false;
      state.pinned.push({
        ...normalized,
        addedAt: Date.now(),
        lastSeenAt: state.catalog.updatedAt ? Date.now() : 0,
      });
      commit();
      return true;
    }

    function unpin(id) {
      const before = state.pinned.length;
      state.pinned = state.pinned.filter((entry) => entry.id !== id);
      if (state.pinned.length === before) return false;
      commit();
      return true;
    }

    function move(id, delta) {
      const index = state.pinned.findIndex((entry) => entry.id === id);
      if (index < 0) return false;
      const target = index + delta;
      if (target < 0 || target >= state.pinned.length) return false;
      const [entry] = state.pinned.splice(index, 1);
      state.pinned.splice(target, 0, entry);
      commit();
      return true;
    }

    function findCatalogMatch(entry) {
      if (!state.catalog.plugins.length) return null;
      const byId = state.catalog.plugins.find((plugin) => plugin.id === entry.id);
      if (byId) return byId;
      const sameNamed = state.catalog.plugins.filter((plugin) =>
        sameName(plugin.name, entry.name) &&
        (entry.development === undefined || plugin.development === undefined || entry.development === plugin.development)
      );
      if (sameNamed.length !== 1) return null;
      const [match] = sameNamed;
      return entry.id.startsWith("name:") || match.id.startsWith("name:") ? match : null;
    }

    function availability(entry) {
      if (!state.catalog.updatedAt || !state.catalog.plugins.length) return { available: true, reason: "" };
      const match = findCatalogMatch(entry);
      if (match) return { available: true, reason: "" };
      return {
        available: false,
        reason: "最近一次刷新未在 Dock 目录中找到",
      };
    }

    function setCatalog(plugins) {
      const normalized = [];
      const seen = new Set();
      for (const raw of Array.isArray(plugins) ? plugins : []) {
        const plugin = normalizePlugin(raw);
        if (!plugin || seen.has(plugin.id)) continue;
        seen.add(plugin.id);
        normalized.push(plugin);
      }
      let changed = false;
      state.catalog = { updatedAt: Date.now(), plugins: normalized };
      for (const entry of state.pinned) {
        const match = findCatalogMatch(entry);
        if (!match) continue;
        const incomingFallback = match.id.startsWith("name:");
        const keepRealId = !entry.id.startsWith("name:") && incomingFallback;
        const nextId = keepRealId ? entry.id : match.id;
        const next = {
          ...entry,
          id: nextId,
          name: match.name,
          iconUrl: match.iconUrl || entry.iconUrl,
          lastSeenAt: Date.now(),
        };
        if (nextId !== entry.id && typeof match.development === "boolean") {
          // A changed identity cannot inherit Development provenance from a different plugin.
          next.development = entry.development === true && match.development === true;
        } else if (entry.development === undefined && entry.id === match.id && match.development === true) {
          // Older name-only pins can use the current, unambiguous Development row.
          next.development = true;
        }
        if (next.id !== entry.id || next.name !== entry.name || next.iconUrl !== entry.iconUrl) changed = true;
        Object.assign(entry, next);
      }
      commit();
      return changed;
    }

    function setHidden(hidden) {
      if (state.hidden === Boolean(hidden)) return false;
      state.hidden = Boolean(hidden);
      commit();
      return true;
    }

    function setExclusive(exclusive) {
      if (state.exclusive === Boolean(exclusive)) return false;
      state.exclusive = Boolean(exclusive);
      commit();
      return true;
    }

    function touch(entry) {
      const stored = state.pinned.find((item) => item.id === entry.id);
      if (!stored) return;
      stored.lastSeenAt = Date.now();
      persist();
    }

    function setCommand(entryId, command) {
      const stored = state.pinned.find((item) => item.id === entryId);
      const next = text(command, 120);
      if (!stored || !next || stored.command === next) return false;
      stored.command = next;
      commit();
      return true;
    }

    function reconcile(plugin) {
      const normalized = normalizePlugin(plugin);
      if (!normalized) return false;
      const stored =
        state.pinned.find((item) => item.id === normalized.id) ||
        state.pinned.find((item) => sameName(item.name, normalized.name));
      if (!stored) return false;
      const changed =
        stored.id !== normalized.id ||
        stored.name !== normalized.name ||
        (normalized.iconUrl && stored.iconUrl !== normalized.iconUrl);
      const incomingFallback = normalized.id.startsWith("name:");
      const keepRealId = !stored.id.startsWith("name:") && incomingFallback;
      stored.id = keepRealId ? stored.id : normalized.id;
      stored.name = normalized.name;
      if (normalized.iconUrl) stored.iconUrl = normalized.iconUrl;
      stored.lastSeenAt = Date.now();
      if (changed) commit();
      else persist();
      return changed;
    }

    function applyStore(nextStore) {
      const next = normalize(nextStore);
      state.pinned = next.pinned;
      state.catalog = next.catalog;
      state.hidden = next.hidden;
      state.exclusive = next.exclusive;
      state.updatedAt = next.updatedAt;
      emit();
    }

    function fallbackId(name) {
      return `name:${name}:${hashName(name)}`;
    }

    return {
      get: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      pin,
      unpin,
      move,
      setCatalog,
      setHidden,
      setExclusive,
      availability,
      findCatalogMatch,
      touch,
      setCommand,
      reconcile,
      applyStore,
      fallbackId,
      serialize,
    };
  }

  FPD.createState = createState;
  FPD.stateInternals = { normalize, normalizePlugin, fallbackId: (name) => `name:${name}:${hashName(name)}` };
})(window.FPD = window.FPD || {});
