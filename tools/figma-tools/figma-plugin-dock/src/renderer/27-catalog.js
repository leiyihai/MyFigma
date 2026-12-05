(function (FPD) {
  "use strict";

  function createCatalog(options) {
    const settings = options || {};
    const menu = settings.menu || FPD.menu;

    async function list() {
      let opened;
      try {
        opened = await menu.openPluginsList();
      } catch (error) {
        console.error("[figma-plugin-dock] 读取插件目录失败", error);
        if (error && error.code) throw error;
        throw FPD.error("CATALOG_FAILED", `读取 Figma 插件列表失败：${error && error.message ? error.message : error}`);
      }
      let plugins = [];
      try {
        const seen = new Set();
        for (const item of opened.items) {
          if (!item || !item.name) continue;
          const id = typeof item.id === "string" && item.id ? item.id : `name:${item.name.toLowerCase()}`;
          if (seen.has(id)) continue;
          seen.add(id);
          plugins.push({ id, name: item.name, iconUrl: item.iconUrl || "", development: item.development === true });
        }
        if (!plugins.length) {
          throw FPD.error("SAVED_MENU_NOT_FOUND", "Figma 已保存插件列表为空");
        }
      } finally {
        try {
          await opened.close();
        } catch {
          /* menu may already be gone */
        }
      }
      try {
        plugins = await FPD.registry.enrich(plugins);
      } catch (error) {
        console.warn("[figma-plugin-dock] 插件 ID/图标补全失败", error);
      }
      console.log("[figma-plugin-dock] 已读取插件目录", plugins.length);
      return plugins;
    }

    return { list };
  }

  FPD.createCatalog = createCatalog;
})(window.FPD = window.FPD || {});
