(function (FPD) {
  "use strict";

  const { sleep, waitFor } = FPD.util;
  const SETTINGS_COMMANDS = ["设置", "settings", "偏好设置", "首选项", "preferences"];

  function isSettingsCommand(label) {
    const normalized = FPD.util.normalizeLabel(label);
    return SETTINGS_COMMANDS.some((item) => FPD.util.normalizeLabel(item) === normalized);
  }

  /** Remembered command first, then the first non-settings row. */
  function pickCommand(commands, preferred) {
    if (!commands.length) return null;
    const wanted = FPD.util.normalizeLabel(preferred || "");
    if (wanted) {
      const hit = commands.find((item) => FPD.util.normalizeLabel(item.label) === wanted);
      if (hit) return hit;
    }
    return commands.find((item) => !isSettingsCommand(item.label)) || commands[0];
  }

  function createLauncher(options) {
    const settings = options || {};
    const menu = settings.menu || FPD.menu;

    function currentPluginId() {
      try {
        return String((window.figma && window.figma.pluginId) || "");
      } catch {
        return "";
      }
    }

    async function run(entry, runOptions) {
      if (!entry || !entry.name) throw FPD.error("PLUGIN_NOT_FOUND", "插件信息不完整");
      const manual = Boolean(runOptions && runOptions.manual);
      // Actions can resolve community plugins absent from the main menu,
      // even when the menu itself is unavailable or the plugin isn't recent.
      const runAction = () => !manual && entry.development !== true && menu.runPluginAction(entry);
      const actionResult = { ok: true, commands: false, command: "" };
      let opened;
      try {
        opened = await menu.openPluginsList(entry);
      } catch (error) {
        if (["MAIN_MENU_NOT_FOUND", "PLUGIN_MENU_NOT_FOUND", "SAVED_MENU_NOT_FOUND"].includes(error?.code) &&
            await runAction()) return actionResult;
        throw error;
      }
      const { item } = opened;
      if (!item || !item.el || !item.el.isConnected) {
        await opened.close();
        if (await runAction()) return actionResult;
        throw FPD.error("PLUGIN_NOT_FOUND", item ? "Figma 插件菜单已变化，请重试" : undefined);
      }
      const beforePluginId = currentPluginId();
      const clicked = menu.clickPluginItem(item);
      if (!clicked) {
        await opened.close();
        throw FPD.error("PLUGIN_NOT_FOUND", "无法点击 Figma 插件菜单项");
      }
      const menusBefore = new Set(menu.menuElements());
      const reveal = () => {
        if (opened.reveal) opened.reveal();
      };
      const settled = await waitFor(
        () => {
          const menus = menu.menuElements();
          if (menus.length === 0) {
            reveal();
            return "closed";
          }
          const added = menus.some((menu) => !menusBefore.has(menu));
          const increased = menus.length > menusBefore.size;
          if (added || increased) {
            // The plugin's own command submenu is now on screen; it must not
            // stay behind the automation ghost. Pure removals (menus closing
            // one by one) are not a command submenu and must stay hidden until
            // the last menu is gone.
            reveal();
            return "commands";
          }
          return null;
        },
        4000,
        30
      );
      if (!settled) {
        await opened.close();
        throw FPD.error("MENU_TIMEOUT", "启动超时：Figma 插件菜单没有响应，请重试");
      }
      // A plugin with several commands opens its own submenu. Auto-run the
      // remembered command (or the first real one) so a click stays one step;
      // manual mode hands the list to the user instead.
      await sleep(150);
      let commandLabel = "";
      if (settled === "commands" && !manual) {
        const menus = menu.menuElements();
        const commandMenu = menus.find((el) => !menusBefore.has(el)) || menus[menus.length - 1];
        const target = pickCommand(menu.listCommands(commandMenu), entry.command);
        if (target) {
          menu.clickPluginItem(target);
          commandLabel = target.label;
          const closed = await waitFor(() => menu.menuElements().length === 0, 3000, 40);
          if (closed) reveal();
        }
      }

      // Figma exposes the running plugin id on the editor API. Capturing it
      // upgrades the name-based fallback to a stable id (and lets us fetch the
      // official plugin icon) without relying on the menu DOM.
      let plugin = { id: item.id, name: item.name, iconUrl: item.iconUrl || entry.iconUrl || "" };
      const runningId = await waitFor(
        () => {
          const id = currentPluginId();
          return id && id !== beforePluginId ? id : null;
        },
        1200,
        50
      );
      if (runningId) {
        plugin = { ...plugin, id: runningId };
        try {
          const meta = await FPD.registry.resolve(runningId);
          if (meta && meta.iconUrl) plugin.iconUrl = meta.iconUrl;
        } catch {
          /* metadata is optional */
        }
      }
      return {
        ok: true,
        commands: settled === "commands" || menu.menuElements().length > 0,
        command: commandLabel,
        plugin,
      };
    }

    async function communityProfileId(userId) {
      if (!userId) return null;
      try {
        const response = await fetch("/api/session/state", { credentials: "include" });
        if (!response.ok) return null;
        const data = await response.json();
        const profiles = data && data.meta && data.meta.profiles;
        if (!Array.isArray(profiles)) return null;
        const profile = profiles.find((item) => String(item.primary_user_id) === String(userId));
        return profile && profile.id ? profile.id : null;
      } catch {
        return null;
      }
    }

    async function reinstall(entry) {
      const id = entry && String(entry.id || "");
      if (!/^[0-9]{6,25}$/.test(id)) {
        throw FPD.error("INSTALL_FAILED", "该条目没有可用的 Figma 插件 ID，无法自动重新安装");
      }
      let currentUser = null;
      try {
        currentUser = window.figma && window.figma.currentUser;
      } catch {
        // A running plugin without the currentuser permission can make this
        // getter throw; the install request still works without the header.
      }
      const userId = currentUser && currentUser.id ? String(currentUser.id) : "";
      const profileId = await communityProfileId(userId);
      const headers = {
        "Content-Type": "application/json",
        "x-csrf-bypass": "yes",
      };
      if (userId) headers["x-figma-user-id"] = userId;
      const body = {
        current_org_id: null,
        can_handle_first_time_install: true,
        use_upgraded_version: true,
      };
      if (profileId) body.profile_id = profileId;
      let response;
      try {
        response = await fetch(`https://www.figma.com/api/plugins/${id}/install`, {
          method: "POST",
          credentials: "include",
          headers,
          body: JSON.stringify(body),
        });
      } catch (error) {
        throw FPD.error("INSTALL_FAILED", `重新安装请求失败：${error && error.message ? error.message : error}`);
      }
      if (!response.ok) {
        throw FPD.error("INSTALL_FAILED", `Figma 返回 ${response.status}，请稍后重试`);
      }
      return true;
    }

    return { run, reinstall };
  }

  FPD.createLauncher = createLauncher;
})(window.FPD = window.FPD || {});
