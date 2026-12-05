(function (FPD) {
  "use strict";

  if (window.__FPD_BOOTED__) return;
  window.__FPD_BOOTED__ = true;

  function boot() {
    const config = window.__FPD_BOOT__ || {};
    if (!document.body) {
      window.setTimeout(boot, 60);
      return;
    }
    const save =
      typeof config.save === "function"
        ? config.save
        : (json) => {
            if (window.__FPD_BRIDGE) window.__FPD_BRIDGE.save(json);
          };
    const app = FPD.createApp({
      store: config.store,
      localIcons: config.localIcons,
      version: config.version,
      deps: config.deps,
      save,
    });
    window.__FPD_APP__ = app;
    window.__FPD_APPLY_STORE__ = (nextStore) => app.applyStore(nextStore);
    window.__FPD_APPLY_LOCAL_ICONS__ = (snapshot) => app.applyLocalIcons(snapshot);
    app.start();
    console.log("[figma-plugin-dock] 渲染层已启动", { version: config.version || FPD.VERSION });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})(window.FPD = window.FPD || {});
