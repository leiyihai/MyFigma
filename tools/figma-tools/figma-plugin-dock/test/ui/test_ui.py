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
    dock = page.locator(".fpd-dock").bounding_box()
    canvas = page.locator(".canvas").bounding_box()
    first = page.locator(".fpd-item").first.bounding_box()
    last = page.locator(".fpd-item").last.bounding_box()
    assert first["y"] == last["y"] and first["x"] < last["x"]
    assert abs(dock["x"] + dock["width"] / 2 - (canvas["x"] + canvas["width"] / 2)) < 1
    assert dock["y"] == canvas["y"] + 8
    assert "is-invalid" in page.locator('.fpd-item[aria-label="已下架插件"]').get_attribute("class")
    assert "is-invalid" not in page.locator('.fpd-item[aria-label="画板助手"]').get_attribute("class")

    # 悬停提示
    page.locator('.fpd-item[aria-label="画板助手"]').hover()
    page.locator(".fpd-tooltip").wait_for(state="visible")
    assert "画板助手" in page.locator(".fpd-tooltip").inner_text()
    assert "点击运行" in page.locator(".fpd-tooltip").inner_text()
    assert page.locator(".fpd-tooltip").bounding_box()["y"] > first["y"] + first["height"]

    # 打开固定面板并读取目录
    page.locator(".fpd-add").click()
    page.locator(".fpd-panel").wait_for(state="visible")
    page.wait_for_timeout(200)
    assert page.locator(".fpd-panel").bounding_box()["y"] > dock["y"] + dock["height"]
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
    assert page.evaluate("() => JSON.parse(window.__FPD_BRIDGE.take()).refreshLocalIcons") is True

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
    page.locator('.fpd-menu button', has_text="右移").click()
    page.wait_for_timeout(100)
    assert labels(page)[:2] == ["命名工具", "画板助手"]

    # 目录缺项：置灰提示与重新安装
    page.locator('.fpd-item[aria-label="已下架插件"]').hover()
    page.wait_for_timeout(100)
    tooltip = page.locator(".fpd-tooltip").inner_text()
    assert "点击后在 Figma 中搜索运行入口" in tooltip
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

    page.set_viewport_size({"width": 900, "height": 700})
    page.evaluate("""() => window.__FPD_APPLY_STORE__({
        pinned: Array.from({ length: 20 }, (_, i) => ({ id: 'test-' + i, name: '回归插件 ' + i }))
    })""")
    dock = page.locator(".fpd-dock").bounding_box()
    canvas = page.locator(".canvas").bounding_box()
    add = page.locator(".fpd-add").bounding_box()
    collapse = page.locator(".fpd-collapse").bounding_box()
    assert dock["width"] <= canvas["width"] - 15
    assert add["x"] < collapse["x"] and collapse["x"] + collapse["width"] <= dock["x"] + dock["width"]
    scroll_list = page.locator(".fpd-list")
    assert scroll_list.evaluate("el => el.scrollWidth > el.clientWidth && el.scrollHeight == el.clientHeight")
    scroll_list.hover()
    page.mouse.wheel(0, 240)
    page.wait_for_function("document.querySelector('#figma-plugin-dock-root').shadowRoot.querySelector('.fpd-list').scrollLeft > 0")
    assert page.locator(".fpd-add").bounding_box() == add
    assert page.locator(".fpd-collapse").bounding_box() == collapse
    page.close()


def test_local_icons(browser, errors):
    red_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="
    blue_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaPj/HwAEggJ/59habAAAAABJRU5ErkJggg=="
    broken_png = "data:image/png;base64,broken"
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.on("pageerror", lambda exc: errors.append(f"local icons: {exc}"))
    page.goto((UI_DIR / "harness.html").as_uri())
    page.wait_for_selector("#figma-plugin-dock-root", state="attached")
    plugins = [
        {"id": "stable", "name": "官方优先", "iconUrl": red_png, "development": True},
        {"id": "broken", "name": "损坏的官方图标", "iconUrl": broken_png, "development": True},
        {"id": "name:本地工具", "name": "本地工具", "development": True},
        {"id": "community", "name": "社区工具", "development": False},
        {"id": "name:非本地工具", "name": "非本地工具", "development": False},
        {"id": "corrupt", "name": "损坏的本地图标", "development": True},
    ]
    pins = [dict(plugin) for plugin in plugins]
    del pins[2]["development"]  # Legacy name-only pin, proven by a later Development catalog refresh.
    page.evaluate(
        """({plugins, pins, red, blue, broken}) => {
            window.__TEST__.catalogPlugins.splice(0, Infinity, ...plugins);
            window.__FPD_APPLY_STORE__({ pinned: pins, catalog: { updatedAt: Date.now(), plugins } });
            window.__FPD_APPLY_LOCAL_ICONS__({
                urls: [red, blue, broken],
                byId: { stable: 1, broken: 1, community: 1, corrupt: 2 },
                byName: { '本地工具': 1, '非本地工具': 1 }
            });
        }""", {"plugins": plugins, "pins": pins, "red": red_png, "blue": blue_png, "broken": broken_png}
    )
    page.locator(".fpd-add").click()

    def has_icon(surface, plugin_id, url):
        locator = page.locator(f'{surface}[data-plugin-id="{plugin_id}"] img[src="{url}"]')
        locator.wait_for(state="visible")
        assert locator.evaluate("image => image.decode().then(() => image.naturalWidth > 0)")

    def has_letter(surface, plugin_id, expected):
        locator = page.locator(f'{surface}[data-plugin-id="{plugin_id}"] .fpd-letter')
        locator.wait_for(state="visible")
        assert locator.inner_text() == expected

    for surface in (".fpd-item", ".fpd-candidate"):
        has_icon(surface, "stable", red_png)
        has_icon(surface, "broken", blue_png)
        has_letter(surface, "community", "社")
        has_letter(surface, "name:非本地工具", "非")
        has_letter(surface, "corrupt", "损")
    has_letter(".fpd-item", "name:本地工具", "本")
    has_icon(".fpd-candidate", "name:本地工具", blue_png)

    refresh = page.locator('.fpd-icon-button[title="刷新插件列表"]')
    refresh.click()
    refresh.wait_for(state="visible")
    has_icon(".fpd-item", "name:本地工具", blue_png)
    take = page.evaluate("() => JSON.parse(window.__FPD_BRIDGE.take())")
    assert take["refreshLocalIcons"] is True
    assert "localIcons" not in take["storeJson"] and blue_png not in take["storeJson"]
    page.evaluate(
        """red => window.__FPD_APPLY_LOCAL_ICONS__({
            urls: [red], byId: { broken: 0 }, byName: { '本地工具': 0 }
        })""", red_png
    )
    for surface in (".fpd-item", ".fpd-candidate"):
        has_icon(surface, "broken", red_png)
        has_icon(surface, "name:本地工具", red_png)

    # Icon refresh is independent of Figma menu errors, and deletion clears the old result.
    page.evaluate("""() => {
        const catalog = window.__FPD_BOOT__.deps.catalog;
        window.__TEST__.originalList = catalog.list;
        catalog.list = async () => { throw new Error('模拟目录不可用'); };
    }""")
    refresh.click()
    page.get_by_text("模拟目录不可用").wait_for(state="visible")
    assert page.evaluate("() => JSON.parse(window.__FPD_BRIDGE.take()).refreshLocalIcons") is True
    page.evaluate("""() => {
        window.__FPD_APPLY_LOCAL_ICONS__({ urls: [], byId: {}, byName: {} });
        window.__FPD_BOOT__.deps.catalog.list = window.__TEST__.originalList;
    }""")
    has_letter(".fpd-item", "broken", "损")
    refresh.click()
    has_letter(".fpd-candidate", "broken", "损")
    assert len(labels(page)) == len(pins)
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
                development: opened.items.filter(item => item.development).map(item => item.name),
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
    assert collected["development"] == ["Power-Slice", "Figwright"]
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
            window.__TEST__.command = "";
            const result = await launcher.run({ id: "900002", name: "菜单插件乙" });
            return {
                ok: result.ok,
                commands: result.commands,
                command: result.command,
                picked: window.__TEST__.command,
                openMenus: window.FPD.menu.menuElements().length,
                ghost: document.body.classList.contains("figma-plugin-dock-menu-ghost"),
            };
        }"""
    )
    assert commands["ok"] is True
    assert commands["command"] == "命令一", commands
    assert commands["picked"] == "命令一", "默认应自动执行第一个非设置命令"
    assert commands["openMenus"] == 0, "命令执行后菜单应收起"
    assert commands["ghost"] is False

    remembered = page.evaluate(
        """async () => {
            const launcher = window.FPD.createLauncher();
            window.__TEST__.command = "";
            const result = await launcher.run({ id: "900002", name: "菜单插件乙", command: "命令二" });
            return { command: result.command, picked: window.__TEST__.command, openMenus: window.FPD.menu.menuElements().length };
        }"""
    )
    assert remembered == {"command": "命令二", "picked": "命令二", "openMenus": 0}, remembered

    manual = page.evaluate(
        """async () => {
            const launcher = window.FPD.createLauncher();
            window.__TEST__.command = "";
            const result = await launcher.run({ id: "900002", name: "菜单插件乙" }, { manual: true });
            const openMenus = window.FPD.menu.menuElements().length;
            const ghost = document.body.classList.contains("figma-plugin-dock-menu-ghost");
            await window.FPD.menu.closeMenus();
            return { commands: result.commands, command: result.command, picked: window.__TEST__.command, openMenus, ghost };
        }"""
    )
    assert manual["commands"] is True and manual["command"] == "" and manual["picked"] == ""
    assert manual["openMenus"] >= 1 and manual["ghost"] is False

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
    assert "插件不在 Dock 可用的 Figma 菜单中" in not_found
    assert "下架" not in not_found

    catalog = page.evaluate(
        """async () => {
            const plugins = await window.FPD.createCatalog().list();
            return plugins.map(plugin => plugin.name);
        }"""
    )
    assert catalog == ["最近插件", "菜单插件甲", "菜单插件乙", "菜单插件丙", "菜单插件丁", "Power-Slice", "Figwright"]
    overlap = page.evaluate(
        """async () => {
            window.__TEST__.includeNameCollision = true;
            const plugins = await window.FPD.createCatalog().list();
            return plugins.find(plugin => plugin.name === 'Figwright');
        }"""
    )
    assert overlap["development"] is False, "A saved row is not made local by a same-name Development row"
    page.close()


def test_sibling_submenus(browser, errors):
    page = browser.new_page()
    page.on("pageerror", lambda exc: errors.append(f"submenu: {exc}"))
    page.goto((UI_DIR / "menu-harness.html").as_uri())
    page.wait_for_selector("#figma-plugin-dock-root", state="attached")
    result = page.evaluate(
        """async () => {
            window.__TEST__.exclusiveSubmenus = true;
            const entries = [
                { id: "900001", name: "菜单插件甲", development: false },
                { id: "900002", name: "菜单插件乙", development: false },
                { id: "900003", name: "Power-Slice" },
                { id: "900099", name: "菜单插件甲", development: false },
                { id: "900003", name: "Power-Slice", development: true, skipSaved: true },
            ];
            const results = [];
            for (const entry of entries) {
                window.__TEST__.launched = "";
                window.__TEST__.skipSaved = entry.skipSaved;
                let error = null;
                try {
                    await window.FPD.createLauncher().run(entry);
                } catch (failure) {
                    error = failure.code;
                }
                results.push({ launched: window.__TEST__.launched, error });
            }
            return results;
        }"""
    )
    assert result == [
        {"launched": "菜单插件甲", "error": None},
        {"launched": "菜单插件乙", "error": None},
        {"launched": "Power-Slice", "error": None},
        {"launched": "", "error": "PLUGIN_NOT_FOUND"},
        {"launched": "Power-Slice", "error": None},
    ], result
    page.close()


def test_quick_actions_recent(browser, errors):
    page = browser.new_page()
    page.on("pageerror", lambda exc: errors.append(f"quick actions: {exc}"))
    page.goto((UI_DIR / "menu-harness.html").as_uri())
    page.wait_for_selector("#figma-plugin-dock-root", state="attached")
    panel = page.locator('[data-testid="quick-actions-v2"]')
    page.get_by_test_id("Actions-tool").click()
    panel.get_by_test_id("plugins-menu-item").first.click()
    assert page.evaluate("window.__TEST__.launched") == "目标"
    result = page.evaluate("""async () => {
        const launch = async (id) => {
            window.__TEST__.launched = "";
            let error = null;
            try {
                await window.FPD.createLauncher().run({ id, name: "仅原生最近可用", development: false });
            } catch (failure) { error = failure.code; }
            return { launched: window.__TEST__.launched, error };
        };
        return [await launch("901111"), await launch("903333")];
    }""")
    assert result == [
        {"launched": "目标", "error": None},
        {"launched": "", "error": "PLUGIN_NOT_FOUND"},
    ], result
    assert panel.count() == 0

    # A successful refresh of the main-menu catalog must not prevent the
    # fixed shortcut from trying another native launch surface.
    page.evaluate("""() => {
        window.__TEST__.launched = "";
        window.__FPD_APPLY_STORE__({
            pinned: [{ id: "903333", name: "仅原生搜索可用", development: false, command: "执行" }],
            catalog: { updatedAt: Date.now(), plugins: [{ id: "900001", name: "菜单插件甲" }] }
        });
    }""")
    pin = page.get_by_role("button", name="仅原生搜索可用")
    pin.hover()
    assert "点击后在 Figma 中搜索运行入口" in page.locator(".fpd-tooltip").inner_text()
    pin.click()
    page.wait_for_function("window.__TEST__.launched === '搜索目标'", timeout=4500)

    missing_command = page.evaluate("""async () => {
        window.__TEST__.launched = "";
        try {
            await window.FPD.createLauncher().run({
                id: "903333", name: "仅原生搜索可用", development: false, command: "不存在的命令"
            });
            return false;
        } catch (error) {
            return error.code === "PLUGIN_NOT_FOUND" && !window.__TEST__.launched;
        }
    }""")
    assert missing_command, "不应在记住的命令缺失时从搜索结果随意启动另一条命令"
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
                    { id: "name:registry 插件", name: "Registry 插件", iconUrl: "" },
                    { id: "name:registry 插件", name: "Registry 插件", iconUrl: "", development: true },
                    { id: "123456789012345678", name: "Registry 插件", iconUrl: "", development: true }
                ]);
            } finally {
                window.fetch = originalFetch;
                localStorage.removeItem("recent-plugins-figma-design");
            }
        }"""
    )
    assert result[0]["id"] == "123456789012345678"
    assert result[0]["iconUrl"] == "https://example.com/registry-icon.png"
    assert result[1]["id"] == "name:registry 插件"
    assert result[1]["iconUrl"] == ""
    assert result[2]["iconUrl"] == "https://example.com/registry-icon.png"
    page.close()


def main():
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_dock(browser, errors)
        test_local_icons(browser, errors)
        test_menu(browser, errors)
        test_sibling_submenus(browser, errors)
        test_quick_actions_recent(browser, errors)
        test_registry(browser, errors)
        browser.close()
    assert not errors, "\n".join(errors)
    print("UI 与菜单自动化测试通过")
    print(json.dumps({"screenshots": [str(path) for path in sorted(SHOTS.glob("*.png"))]}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()





