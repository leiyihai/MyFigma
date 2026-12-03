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
    PLUGIN_NOT_FOUND: "插件不在 Figma 已保存列表中，可能已下架或未安装",
    INSTALL_FAILED: "重新安装请求失败",
    CATALOG_FAILED: "读取 Figma 插件列表失败",
  };

  FPD.error = function (code, detail) {
    const error = new Error(detail || FPD.errors[code] || code);
    error.code = code;
    return error;
  };

  /**
   * Main process polls take() and persists the JSON in
   * %LOCALAPPDATA%\figma-plugin-dock\store.json.
   */
  window.__FPD_BRIDGE = window.__FPD_BRIDGE || {
    _pending: null,
    save(json) {
      this._pending = typeof json === "string" ? json : JSON.stringify(json);
    },
    take() {
      const pending = this._pending;
      this._pending = null;
      return pending;
    },
    hasPending() {
      return this._pending !== null;
    },
  };
})(window.FPD = window.FPD || {});
