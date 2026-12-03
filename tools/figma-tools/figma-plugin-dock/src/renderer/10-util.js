(function (FPD) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === "class") node.className = value;
        else if (key === "text") node.textContent = value;
        else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
        else if (key === "dataset") Object.assign(node.dataset, value);
        else if (key === "on" && typeof value === "object") {
          for (const [event, handler] of Object.entries(value)) node.addEventListener(event, handler);
        } else if (key === "attrs" && typeof value === "object") {
          for (const [name, v] of Object.entries(value)) node.setAttribute(name, v);
        } else {
          node.setAttribute(key, value === true ? "" : String(value));
        }
      }
    }
    if (children) {
      for (const child of [].concat(children)) {
        if (child === null || child === undefined) continue;
        node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
      }
    }
    return node;
  }

  function svg(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
    return node;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function waitFor(predicate, timeoutMs, intervalMs) {
    const deadline = Date.now() + (timeoutMs || 3000);
    const interval = intervalMs || 40;
    while (Date.now() < deadline) {
      try {
        const value = await predicate();
        if (value) return value;
      } catch {
        /* keep polling */
      }
      await sleep(interval);
    }
    return null;
  }

  function isVisible(node) {
    if (!node || !node.isConnected) return false;
    if (node.getClientRects().length === 0) return false;
    const style = window.getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && style.opacity !== "0";
  }

  function fireMouse(node, type) {
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      button: 0,
      buttons: type === "mousedown" ? 1 : 0,
      clientX: node.getBoundingClientRect ? node.getBoundingClientRect().left + 2 : 0,
      clientY: node.getBoundingClientRect ? node.getBoundingClientRect().top + 2 : 0,
    };
    node.dispatchEvent(new MouseEvent(type, init));
  }

  function firePointer(node, type) {
    const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : { left: 0, top: 0 };
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: type === "pointerdown" ? 1 : 0,
      clientX: rect.left + 2,
      clientY: rect.top + 2,
    };
    node.dispatchEvent(new PointerEvent(type, init));
  }

  function hover(node) {
    if (!node) return;
    fireMouse(node, "mouseover");
    fireMouse(node, "mouseenter");
    fireMouse(node, "mousemove");
    firePointer(node, "pointerover");
    firePointer(node, "pointerenter");
    firePointer(node, "pointermove");
  }

  function press(node) {
    if (!node) return;
    firePointer(node, "pointerdown");
    fireMouse(node, "mousedown");
    firePointer(node, "pointerup");
    fireMouse(node, "mouseup");
  }

  function click(node) {
    if (!node) return;
    hover(node);
    press(node);
    if (typeof node.click === "function") node.click();
  }

  function hoverAndOpen(node) {
    if (!node) return;
    hover(node);
    firePointer(node, "pointerdown");
    fireMouse(node, "mousedown");
  }

  function unhover(node) {
    if (!node) return;
    fireMouse(node, "mouseout");
    fireMouse(node, "mouseleave");
    firePointer(node, "pointerout");
    firePointer(node, "pointerleave");
  }

  function keyEscape() {
    const init = {
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  }

  function firstLine(node) {
    const raw = (node && (node.innerText || node.textContent)) || "";
    return raw
      .split(/[\r\n\t]/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean)[0] || "";
  }

  function normalizeLabel(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .replace(/[.…]+$/, "")
      .trim()
      .toLowerCase();
  }

  function hashName(value) {
    let hash = 2166136261;
    const text = String(value || "");
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function isEditorRoute() {
    if (window.__FPD_FORCE_EDITOR__) return true;
    return /^\/(design|file)\//.test(window.location.pathname);
  }

  function detectTheme() {
    const roots = [document.documentElement, document.body];
    for (const root of roots) {
      if (!root) continue;
      const marker = `${root.getAttribute("data-theme") || ""} ${root.className || ""}`.toLowerCase();
      if (/\b(dark|figma-dark)\b/.test(marker)) return "dark";
      if (/\b(light|figma-light)\b/.test(marker)) return "light";
    }
    const sample = document.body || document.documentElement;
    if (sample) {
      const background = window.getComputedStyle(sample).backgroundColor || "";
      const match = background.match(/rgba?\(([^)]+)\)/i);
      if (match) {
        const [r, g, b, a = "1"] = match[1].split(",").map((part) => parseFloat(part));
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number(a) > 0.1) {
          const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
          return luminance < 0.5 ? "dark" : "light";
        }
      }
    }
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function truncate(value, maxLength) {
    const text = String(value || "");
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
  }

  FPD.util = {
    el,
    svg,
    sleep,
    waitFor,
    isVisible,
    hover,
    click,
    press,
    hoverAndOpen,
    unhover,
    keyEscape,
    firstLine,
    normalizeLabel,
    hashName,
    isEditorRoute,
    detectTheme,
    clamp,
    truncate,
  };
})(window.FPD = window.FPD || {});
