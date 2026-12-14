(function (FPD) {
  "use strict";

  FPD.ROOT_ID = "figma-plugin-dock-root";
  FPD.Z_INDEX = "2147483000";
  FPD.VERSION = "0.1.0";

  FPD.errors = {
    MAIN_MENU_NOT_FOUND: "未找到 Figma 主菜单，请确认当前在编辑器页面",
    PLUGIN_MENU_NOT_FOUND: "未找到 Figma 的插件菜单",
    SAVED_MENU_NOT_FOUND: "未找到 Figma 的已保存插件列表",
    MENU_TIMEOUT: "等待 Figma 菜单响应超时",
    PLUGIN_NOT_FOUND: "插件不在 Dock 可用的 Figma 菜单中，请尝试从 Figma 原生入口运行",
    INSTALL_FAILED: "重新安装请求失败",
    CATALOG_FAILED: "读取 Figma 插件列表失败",
  };

  FPD.error = function (code, detail) {
    const error = new Error(detail || FPD.errors[code] || code);
    error.code = code;
    return error;
  };

  /**
   * Main process polls take() to persist store JSON and handle explicit local-icon refreshes.
   */
  window.__FPD_BRIDGE = window.__FPD_BRIDGE || {
    _pending: null,
    _refreshLocalIcons: false,
    refreshLocalIcons() {
      this._refreshLocalIcons = true;
    },
    save(json) {
      this._pending = typeof json === "string" ? json : JSON.stringify(json);
    },
    take() {
      const pending = this._pending;
      this._pending = null;
      if (this._refreshLocalIcons) {
        this._refreshLocalIcons = false;
        return JSON.stringify({ refreshLocalIcons: true, storeJson: pending });
      }
      return pending;
    },
    hasPending() {
      return this._pending !== null;
    },
  };
})(window.FPD = window.FPD || {});
