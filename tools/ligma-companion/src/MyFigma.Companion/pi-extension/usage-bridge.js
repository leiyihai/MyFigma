// Forwards only display-safe fields from pi-subscription-usage's structured event
// to Pi's RPC extension_ui_request stream. It never reads credentials or performs queries.
const STATUS_KEY = "ligma-companion-usage";
const CHANNEL = "subscription-usage/status/v1";

function sanitize(event) {
  if (!event || event.v !== 1 || event.status !== "ready") {
    return { v: 1, status: "unavailable" };
  }
  const windows = Array.isArray(event.windows)
    ? event.windows.slice(0, 32).flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const kind = typeof item.kind === "string" ? item.kind : "";
        const label = typeof item.label === "string" ? item.label : kind;
        const remaining = Number(item.remainingPercent);
        const used = Number(item.usedPercent);
        if (!kind || !Number.isFinite(remaining) || !Number.isFinite(used)) return [];
        const out = { kind, label, remainingPercent: remaining, usedPercent: used };
        for (const key of ["windowMinutes", "resetsAt"]) {
          const value = Number(item[key]);
          if (item[key] !== undefined && Number.isFinite(value)) out[key] = value;
        }
        if (typeof item.resetCountdown === "string") out.resetCountdown = item.resetCountdown;
        return [out];
      })
    : [];
  if (windows.length === 0) {
    return { v: 1, status: "unavailable" };
  }
  return {
    v: 1,
    status: "ready",
    providerId: typeof event.providerId === "string" ? event.providerId : undefined,
    capturedAt: Number.isFinite(Number(event.capturedAt)) ? Number(event.capturedAt) : Date.now(),
    windows,
  };
}

export default function ligmaCompanionUsageBridge(pi) {
  let ui;
  let pendingText;

  function forward(text) {
    pendingText = text;
    if (!ui) return;
    try {
      ui.setStatus(STATUS_KEY, text);
    } catch {
      // The RPC client may be shutting down; the next session_start republishes.
      ui = undefined;
    }
  }

  pi.events.on(CHANNEL, (event) => {
    forward(JSON.stringify(sanitize(event)));
  });

  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui;
    if (pendingText !== undefined) {
      try {
        ui.setStatus(STATUS_KEY, pendingText);
      } catch {
        // Ignore a status update during startup; the extension will emit again.
      }
    }
  });

  pi.on("session_shutdown", () => {
    ui = undefined;
  });
}
