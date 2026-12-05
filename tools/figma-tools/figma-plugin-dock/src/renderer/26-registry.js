(function (FPD) {
  "use strict";

  const MAX_IDS = 100;
  const RECENT_KEYS = ["recent-plugins-figma-design", "recent-plugins-figjam", "recent-plugins-handoff"];

  function normalizeName(value) {
    return String(value || "").trim().toLowerCase();
  }

  function absoluteUrl(value) {
    if (!value || typeof value !== "string") return "";
    if (/^https?:\/\//i.test(value)) return value;
    if (value.startsWith("/")) return `https://www.figma.com${value}`;
    return "";
  }

  function recentPluginIds() {
    const ids = new Set();
    for (const key of RECENT_KEYS) {
      try {
        const list = JSON.parse(localStorage.getItem(key) || "[]");
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item && item.id) ids.add(String(item.id));
        }
      } catch {
        /* ignore malformed local data */
      }
    }
    try {
      const positions = JSON.parse(localStorage.getItem("plugin-positions") || "{}");
      for (const id of Object.keys(positions)) {
        if (id) ids.add(id);
      }
    } catch {
      /* ignore */
    }
    return [...ids].filter((id) => /^(\d{6,25}|[a-z0-9][\w.-]{2,80})$/i.test(id)).slice(0, MAX_IDS);
  }

  function pickVersion(plugin) {
    const versions = plugin && plugin.versions;
    if (!versions || typeof versions !== "object") return {};
    const byCurrent = plugin.current_plugin_version_id
      ? versions[plugin.current_plugin_version_id]
      : null;
    if (byCurrent && typeof byCurrent === "object") return byCurrent;
    const values = Object.values(versions).filter((value) => value && typeof value === "object");
    return values[0] || {};
  }

  function parseBatch(data) {
    const records = [];
    for (const plugin of (data && data.meta) || []) {
      if (!plugin || !plugin.id) continue;
      const version = pickVersion(plugin);
      const name = String(version.name || (version.manifest && version.manifest.name) || plugin.name || "").trim();
      if (!name) continue;
      const iconUrl = absoluteUrl(
        version.direct_icon_url ||
          version.redirect_icon_url ||
          plugin.direct_icon_url ||
          plugin.redirect_icon_url
      );
      records.push({ id: String(plugin.id), name, iconUrl });
    }
    return records;
  }

  function createRegistry() {
    const cacheById = new Map();
    const cacheByName = new Map();
    let pending = null;

    async function fetchBatch(ids) {
      if (!ids.length) return [];
      const headers = {
        "Content-Type": "application/json",
        "x-csrf-bypass": "yes",
      };
      try {
        const user = window.figma && window.figma.currentUser;
        if (user && user.id) headers["x-figma-user-id"] = String(user.id);
      } catch {
        // The plugin API may reject currentUser while a plugin is running.
      }
      const response = await fetch("https://www.figma.com/api/plugins/batch", {
        method: "POST",
        credentials: "include",
        headers,
        body: JSON.stringify({ ids, org_id: null, include_pending: true }),
      });
      if (!response.ok) throw new Error(`插件信息接口返回 ${response.status}`);
      return parseBatch(await response.json());
    }

    function store(records) {
      for (const record of records) {
        cacheById.set(record.id, record);
        const key = normalizeName(record.name);
        if (key) cacheByName.set(key, record);
      }
    }

    async function ensure(ids) {
      const missing = ids.filter((id) => !cacheById.has(id));
      if (!missing.length) return;
      if (pending) {
        await pending;
        return ensure(ids);
      }
      pending = (async () => {
        try {
          store(await fetchBatch(missing.slice(0, MAX_IDS)));
        } catch (error) {
          console.warn("[figma-plugin-dock] 读取插件元数据失败", error);
        } finally {
          pending = null;
        }
      })();
      await pending;
    }

    async function enrich(items) {
      if (!Array.isArray(items) || !items.length) return items;
      await ensure(recentPluginIds());
      const output = [];
      for (const item of items) {
        // Development rows can share a name with unrelated community plugins.
        const match = item.development === true ? cacheById.get(item.id) : cacheByName.get(normalizeName(item.name));
        if (!match) {
          output.push(item);
          continue;
        }
        output.push({
          ...item,
          id: match.id,
          iconUrl: item.iconUrl || match.iconUrl,
        });
      }
      return output;
    }

    async function resolve(id) {
      const key = String(id || "");
      if (!key) return null;
      await ensure([key]);
      return cacheById.get(key) || null;
    }

    return { enrich, resolve, parseBatch, recentPluginIds };
  }

  FPD.registry = createRegistry();
  FPD.createRegistry = createRegistry;
  FPD.registryInternals = { parseBatch, normalizeName, absoluteUrl };
})(window.FPD = window.FPD || {});
