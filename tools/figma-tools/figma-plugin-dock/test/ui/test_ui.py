"""UI 与菜单自动化回归测试（Playwright + Chromium）。

运行：npm run test:ui
"""

from pathlib import Path
import json
import sys

from playwright.sync_api import sync_playwright

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[2]
UI_DIR = Path(__file__).resolve().parent
SHOTS = UI_DIR / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)


def labels(page):
    return page.locator(".fpd-item").evaluate_all(
        "els => els.map(el => el.getAttribute('aria-label'))"
    )


def test_dock(browser, errors):
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.on("pageerror", lambda exc: errors.append(f"dock: {exc}"))
    page.goto((UI_DIR / "harness.html").as_uri())
    page.wait_for_selector("#figma-plugin-dock-root", state="attached")
    page.wait_for_timeout(250)

    assert page.locator(".fpd-item").count() == 3
    assert labels(page) == ["画板助手", "命名工具", "已下架插件"]
    assert "is-invalid" in page.locator('.fpd-item[aria-label="已下架插件"]').get_attribute("class")
    assert "is-invalid" not in page.locator('.fpd-item[aria-label="画板助手"]').get_attribute("class")

    # 悬停提示
    page.locator('.fpd-item[aria-label="画板助手"]').hover()
    page.locator(".fpd-tooltip").wait_for(state="visible")
    assert "画板助手" in page.locator(".fpd-tooltip").inner_text()
    assert "点击运行" in page.locator(".fpd-tooltip").inner_text()

    # 打开固定面板并读取目录
    page.locator(".fpd-add").click()
    page.locator(".fpd-panel").wait_for(state="visible")
    page.wait_for_timeout(200)
    candidates = page.locator(".fpd-candidate")
    assert candidates.count() == 4
    candidate_names = candidates.evaluate_all("els => els.map(el => el.querySelector('.fpd-candidate-name').textContent)")
    assert candidate_names == ["画板助手", "命名工具", "切图导出", "命令插件"]
    assert page.locator('.fpd-candidate[data-plugin-id="p3"] .fpd-candidate-state').inner_text() == "+ 固定"
    page.screenshot(path=str(SHOTS / "dock-panel.png"))

    # 刷新目录时的合成 Escape / pointerdown 不得关闭面板
    page.locator('.fpd-icon-button[title="刷新插件列表"]').click()
    page.wait_for_timeout(250)
    assert page.locator(".fpd-panel").is_visible()
    assert page.locator(".fpd-candidate").count() == 4
    assert page.evaluate("() => window.__TEST__.catalogCalls") >= 1

    # 固定一个新插件
    page.locator('.fpd-candidate[data-plugin-id="p3"]').click()
    page.wait_for_timeout(150)
    assert page.locator(".fpd-item").count() == 4
    saved = page.evaluate("() => JSON.parse(window.__FPD_BRIDGE.take() || 'null')")
    assert saved is not None
    assert [entry["name"] for entry in saved["pinned"]] == ["画板助手", "命名工具", "已下架插件", "切图导出"]

    # 搜索并按 Enter 固定
    page.locator(".fpd-search").fill("命令")
    page.wait_for_timeout(100)
    assert page.locator(".fpd-candidate").count() == 1
    page.locator(".fpd-search").press("Enter")
    page.wait_for_timeout(150)
    assert page.locator(".fpd-item").count() == 5
    assert labels(page)[-1] == "命令插件"

    # 右键排序
    page.locator(".fpd-item").first.click(button="right")
    page.locator(".fpd-menu").wait_for(state="visible")
    page.locator('.fpd-menu button', has_text="下移").click()
    page.wait_for_timeout(100)
    assert labels(page)[:2] == ["命名工具", "画板助手"]

    # 失效条目：置灰提示与重新安装
    page.locator('.fpd-item[aria-label="已下架插件"]').hover()
    page.wait_for_timeout(100)
    tooltip = page.locator(".fpd-tooltip").inner_text()
    assert "不可用" in tooltip
    page.locator('.fpd-item[aria-label="已下架插件"]').click(button="right")
    page.locator('.fpd-menu button', has_text="重新安装").click()
    page.wait_for_timeout(100)
    assert page.evaluate("() => window.__TEST__.installs") == ["已下架插件"]

    # 互斥与折叠
    assert page.locator(".fpd-dock").is_visible()
    page.locator(".fpd-collapse").click()
    page.wait_for_timeout(100)
    assert not page.locator(".fpd-dock").is_visible()
    assert page.locator(".fpd-handle").is_visible()
    assert page.evaluate("() => getComputedStyle(document.querySelector('.figma-ex-root')).display") != "none"
    page.locator(".fpd-handle").click()
    page.wait_for_timeout(100)
    assert page.locator(".fpd-dock").is_visible()
    assert page.evaluate("() => getComputedStyle(document.querySelector('.figma-ex-root')).display") == "none"

    # 关闭面板并截图浅色
    page.keyboard.press("Escape")
    page.wait_for_timeout(100)
    page.screenshot(path=str(SHOTS / "dock-light.png"))

    # 深色主题（等待提示消失，避免截图里残留 toast）
    page.wait_for_timeout(3000)
    page.locator("#theme-toggle").click()
    page.wait_for_timeout(1200)
    assert "fpd-dark" in page.locator(".fpd-ui").get_attribute("class")
    page.locator(".fpd-add").click()
    page.wait_for_timeout(200)
    page.screenshot(path=str(SHOTS / "dock-dark.png"))

    # 主进程广播的新清单应即时应用到当前窗口
    page.evaluate(
        """() => window.__FPD_APPLY_STORE__({
            version: 1,
            pinned: [{ id: "sync-1", name: "外部同步", addedAt: 1 }],
            catalog: { updatedAt: Date.now(), plugins: [] },
            hidden: false,
            exclusive: true
        })"""
    )
    page.wait_for_timeout(150)
    assert labels(page) == ["外部同步"]
    page.close()


def test_menu(browser, errors):
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.on("pageerror", lambda exc: errors.append(f"menu: {exc}"))
    page.goto((UI_DIR / "menu-harness.html").as_uri())
    page.wait_for_selector("#figma-plugin-dock-root", state="attached")
    page.wait_for_timeout(200)

    collected = page.evaluate(
        """async () => {
            const opened = await window.FPD.menu.openPluginsList();
            const menus = window.FPD.menu.menuElements();
            const result = {
                names: opened.items.map(item => item.name),
                ids: opened.items.map(item => item.id),
                icon: opened.items[0].iconUrl.slice(0, 22),
                ghostDuring: document.body.classList.contains("figma-plugin-dock-menu-ghost"),
                menuOpacity: menus.length ? getComputedStyle(menus[menus.length - 1]).opacity : null,
                menuClip: menus.length ? getComputedStyle(menus[menus.length - 1]).clipPath : null
            };
            await opened.close();
            result.ghostAfter = document.body.classList.contains("figma-plugin-dock-menu-ghost");
            return result;
        }"""
    )
    assert collected["names"] == ["最近插件", "菜单插件甲", "菜单插件乙", "菜单插件丙", "菜单插件丁", "Power-Slice", "Figwright"]
    assert collected["ids"] == ["name:最近插件", "900001", "900002", "name:菜单插件丙", "name:菜单插件丁", "name:power-slice", "name:figwright"]
    assert collected["icon"].startswith("data:image/gif;base64")
    assert collected["ghostDuring"] is True
    assert collected["menuOpacity"] == "0.01"
    assert collected["menuClip"] == "inset(50%)"
    assert collected["ghostAfter"] is False

    launched = page.evaluate(
        """async () => {
            const launcher = window.FPD.createLauncher();
            const result = await launcher.run({ id: "900001", name: "菜单插件甲" });
            return {
                ok: result.ok,
                commands: result.commands,
                launched: window.__TEST__.launched,
                ghost: document.body.classList.contains("figma-plugin-dock-menu-ghost")
            };
        }"""
    )
    assert launched == {"ok": True, "commands": False, "launched": "菜单插件甲", "ghost": False}

    commands = page.evaluate(
        """async () => {
            const launcher = window.FPD.createLauncher();
            const result = await launcher.run({ id: "900002", name: "菜单插件乙" });
            const openMenus = window.FPD.menu.menuElements().length;
            const ghost = document.body.classList.contains("figma-plugin-dock-menu-ghost");
            await window.FPD.menu.closeMenus();
            return { ok: result.ok, commands: result.commands, openMenus, ghost };
        }"""
    )
    assert commands["ok"] is True and commands["commands"] is True and commands["openMenus"] >= 1
    assert commands["ghost"] is False

    removal = page.evaluate(
        """async () => {
            window.__removalSamples = [];
            const started = performance.now();
            const timer = setInterval(() => {
                window.__removalSamples.push({
                    ghost: document.body.classList.contains("figma-plugin-dock-menu-ghost"),
                    menus: window.FPD.menu.menuElements().length
                });
            }, 5);
            const result = await window.FPD.createLauncher().run({ id: "name:菜单插件丁", name: "菜单插件丁" });
            await new Promise(resolve => setTimeout(resolve, 300));
            clearInterval(timer);
            return {
                commands: result.commands,
                ghost: document.body.classList.contains("figma-plugin-dock-menu-ghost"),
                leaked: window.__removalSamples.filter(sample => sample.menus > 0 && !sample.ghost).length
            };
        }"""
    )
    assert removal == {"commands": False, "ghost": False, "leaked": 0}

    launched_dev = page.evaluate(
        """async () => {
            const launcher = window.FPD.createLauncher();
            const result = await launcher.run({ id: "name:power-slice", name: "Power-Slice" });
            return { ok: result.ok, launched: window.__TEST__.launched };
        }"""
    )
    assert launched_dev == {"ok": True, "launched": "Power-Slice"}

    not_found = page.evaluate(
        """async () => {
            try {
                await window.FPD.createLauncher().run({ id: "missing", name: "不存在" });
                return "no-error";
            } catch (error) {
                return error.message;
            }
        }"""
    )
    assert "插件不在" in not_found

    catalog = page.evaluate(
        """async () => {
            const plugins = await window.FPD.createCatalog().list();
            return plugins.map(plugin => plugin.name);
        }"""
    )
    assert catalog == ["最近插件", "菜单插件甲", "菜单插件乙", "菜单插件丙", "菜单插件丁", "Power-Slice", "Figwright"]
    page.close()


def test_registry(browser, errors):
    page = browser.new_page()
    page.on("pageerror", lambda exc: errors.append(f"registry: {exc}"))
    page.goto((UI_DIR / "harness.html").as_uri())
    page.wait_for_selector("#figma-plugin-dock-root", state="attached")
    result = page.evaluate(
        """async () => {
            const recent = [{ id: "123456789012345678" }];
            localStorage.setItem("recent-plugins-figma-design", JSON.stringify(recent));
            const originalFetch = window.fetch;
            window.fetch = async (url, init) => {
                if (String(url).includes("/api/plugins/batch")) {
                    return new Response(JSON.stringify({
                        meta: [{
                            id: "123456789012345678",
                            current_plugin_version_id: "1",
                            versions: {
                                "1": {
                                    name: "Registry 插件",
                                    direct_icon_url: "https://example.com/registry-icon.png"
                                }
                            }
                        }]
                    }), { status: 200, headers: { "Content-Type": "application/json" } });
                }
                return originalFetch(url, init);
            };
            try {
                return await window.FPD.registry.enrich([
                    { id: "name:registry 插件", name: "Registry 插件", iconUrl: "" }
                ]);
            } finally {
                window.fetch = originalFetch;
                localStorage.removeItem("recent-plugins-figma-design");
            }
        }"""
    )
    assert result[0]["id"] == "123456789012345678"
    assert result[0]["iconUrl"] == "https://example.com/registry-icon.png"
    page.close()


def main():
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_dock(browser, errors)
        test_menu(browser, errors)
        test_registry(browser, errors)
        browser.close()
    assert not errors, "\n".join(errors)
    print("UI 与菜单自动化测试通过")
    print(json.dumps({"screenshots": [str(path) for path in sorted(SHOTS.glob("*.png"))]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()





