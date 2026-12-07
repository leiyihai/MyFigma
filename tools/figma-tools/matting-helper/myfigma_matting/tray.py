"""Windows 当前用户的托盘常驻（评审修复：助手托盘常驻未实现）。

只用标准库 ``ctypes`` 调用 ``Shell_NotifyIconW`` 放一个托盘图标：系统默认图标，
右键／左键菜单可复制配对令牌或退出。不引第三方依赖、不建服务、不写注册表。

托盘不可用时（非 Windows、没有可交互桌面、系统 API 调用失败）由调用方降级为
无托盘继续运行：``Tray.start()`` 返回 ``False``，服务本身不受影响。

平台细节封装在适配器里；``Tray`` 只负责菜单内容、命令分发与生命周期，
测试可注入假件验证菜单、回调与降级路径，不必真的显示托盘。
"""

from __future__ import annotations

import ctypes
import os
import threading
from collections.abc import Callable, Sequence
from typing import Protocol

TRAY_COPY_TOKEN_COMMAND = "copy-token"
TRAY_EXIT_COMMAND = "exit"

TRAY_MENU: tuple[tuple[str, str], ...] = (
    (TRAY_COPY_TOKEN_COMMAND, "复制配对令牌"),
    (TRAY_EXIT_COMMAND, "退出"),
)

#: 鼠标悬停提示。
TRAY_TOOLTIP = "MyFigma 智能抠图助手"


class TrayUnavailable(RuntimeError):
    """当前会话无法显示托盘（非 Windows、无交互桌面或系统 API 失败）。"""


class TrayAdapter(Protocol):
    """托盘适配器：真实实现调用 Win32，测试可注入假件。"""

    def start(self, menu: Sequence[tuple[str, str]]) -> None:
        """创建托盘图标并注册菜单；失败时抛 :class:`TrayUnavailable`。"""

    def wait(self) -> str | None:
        """阻塞等待一次用户操作；返回菜单命令，没有命令时返回 ``None``。"""

    def wake(self) -> None:
        """让 :meth:`wait` 返回 ``None``，用于从其它线程结束等待。"""

    def close(self) -> None:
        """移除托盘图标并销毁窗口；只能在创建窗口的线程调用。"""


def supported() -> bool:
    """托盘只覆盖 Windows 当前用户。"""
    return os.name == "nt"


def create_tray_adapter() -> TrayAdapter:
    """按平台创建适配器；不支持的平台直接抛 :class:`TrayUnavailable`。"""
    if not supported():
        raise TrayUnavailable("托盘只支持 Windows 当前用户。")
    return WindowsTrayAdapter()


class Tray:
    """托盘图标与菜单的生命周期；用户点击菜单项时执行对应回调。"""

    def __init__(
        self, on_exit: Callable[[], None], *, on_copy_token: Callable[[], None],
        adapter: TrayAdapter | None = None,
    ) -> None:
        self._on_exit = on_exit
        self._on_copy_token = on_copy_token
        self._adapter = adapter
        self._stopping = threading.Event()
        self._ready = threading.Event()
        self._thread: threading.Thread | None = None
        self._started = False

    @property
    def running(self) -> bool:
        return self._started and self._thread is not None and self._thread.is_alive()

    def start(self) -> bool:
        """启动托盘；返回 ``False`` 表示已降级为无托盘，调用方继续提供服务。

        窗口与图标必须在托盘线程创建（Win32 窗口归创建它的线程），所以
        ``adapter.start`` 在子线程里执行；本方法等它就绪后再返回。
        """
        if self._thread is not None:
            return self.running
        if self._adapter is None:
            try:
                self._adapter = create_tray_adapter()
            except TrayUnavailable:
                return False
        self._ready.clear()
        self._thread = threading.Thread(
            target=self._run, name="myfigma-matting-tray", daemon=True
        )
        self._thread.start()
        if not self._ready.wait(timeout=5):
            # 极端情况下初始化卡住：让线程继续尝试，但本次按降级处理。
            self._stopping.set()
            try:
                self._adapter.wake()
            except Exception:  # noqa: BLE001
                pass
            return False
        return self._started

    def _run(self) -> None:
        adapter = self._adapter
        opened = False
        try:
            try:
                adapter.start(TRAY_MENU)
                opened = True
            except Exception:  # noqa: BLE001 - 托盘不可用只降级，不影响服务
                return
            self._started = True
            self._ready.set()
            while not self._stopping.is_set():
                try:
                    command = adapter.wait()
                except Exception:  # noqa: BLE001 - 托盘异常不应拖垮服务
                    break
                if command == TRAY_COPY_TOKEN_COMMAND:
                    self._on_copy_token()
                elif command == TRAY_EXIT_COMMAND:
                    self._on_exit()
                    break
        finally:
            self._started = False
            self._ready.set()
            if opened:
                try:
                    adapter.close()
                except Exception:  # noqa: BLE001 - 退出路径尽力清理
                    pass

    def stop(self) -> None:
        """结束托盘循环并等待清理；幂等，从未启动时是空操作。"""
        thread = self._thread
        if thread is None:
            return
        self._stopping.set()
        try:
            self._adapter.wake()
        except Exception:  # noqa: BLE001
            pass
        if thread is not threading.current_thread():
            thread.join(timeout=5)


# ---- Win32 适配器（只用标准库 ctypes） ----

# 这些常量与结构只在 Windows 上定义；非 Windows 导入本模块也安全。
if os.name == "nt":
    import ctypes.wintypes as wintypes

    _WM_NULL = 0x0000
    _WM_CONTEXTMENU = 0x007B
    _WM_LBUTTONUP = 0x0202
    _WM_RBUTTONUP = 0x0205
    _WM_APP = 0x8000
    _WM_TRAYICON = _WM_APP + 1

    _NIM_ADD = 0
    _NIM_DELETE = 2
    _NIF_MESSAGE = 0x1
    _NIF_ICON = 0x2
    _NIF_TIP = 0x4

    _MF_STRING = 0x0
    _TPM_RETURNCMD = 0x0100
    _TPM_RIGHTBUTTON = 0x0002
    _IDI_APPLICATION = 32512

    _ERROR_CLASS_ALREADY_EXISTS = 1410

    class _GUID(ctypes.Structure):
        _fields_ = [
            ("Data1", wintypes.DWORD),
            ("Data2", wintypes.WORD),
            ("Data3", wintypes.WORD),
            ("Data4", ctypes.c_ubyte * 8),
        ]

    class _NOTIFYICONDATAW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.DWORD),
            ("hWnd", wintypes.HWND),
            ("uID", wintypes.UINT),
            ("uFlags", wintypes.UINT),
            ("uCallbackMessage", wintypes.UINT),
            ("hIcon", wintypes.HICON),
            ("szTip", wintypes.WCHAR * 128),
            ("dwState", wintypes.DWORD),
            ("dwStateMask", wintypes.DWORD),
            ("szInfo", wintypes.WCHAR * 256),
            ("uTimeoutOrVersion", wintypes.UINT),
            ("szInfoTitle", wintypes.WCHAR * 64),
            ("dwInfoFlags", wintypes.DWORD),
            ("guidItem", _GUID),
            ("hBalloonIcon", wintypes.HICON),
        ]

    _WNDPROC = ctypes.WINFUNCTYPE(
        ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
    )

    class _WNDCLASSEXW(ctypes.Structure):
        _fields_ = [
            ("cbSize", wintypes.UINT),
            ("style", wintypes.UINT),
            ("lpfnWndProc", _WNDPROC),
            ("cbClsExtra", ctypes.c_int),
            ("cbWndExtra", ctypes.c_int),
            ("hInstance", wintypes.HINSTANCE),
            ("hIcon", wintypes.HICON),
            ("hCursor", wintypes.HCURSOR),
            ("hbrBackground", wintypes.HBRUSH),
            ("lpszMenuName", wintypes.LPCWSTR),
            ("lpszClassName", wintypes.LPCWSTR),
            ("hIconSm", wintypes.HICON),
        ]

    class _WindowsApi:
        """user32 / shell32 / kernel32 的函数原型，集中在一处设置。"""

        def __init__(self) -> None:
            # 每次实例化都重新载入：托盘只创建一次，代价可忽略。
            self.user32 = ctypes.WinDLL("user32", use_last_error=True)
            self.kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            self.shell32 = ctypes.WinDLL("shell32", use_last_error=True)

            user32 = self.user32
            user32.RegisterClassExW.argtypes = [ctypes.POINTER(_WNDCLASSEXW)]
            user32.RegisterClassExW.restype = wintypes.WORD
            user32.CreateWindowExW.argtypes = [
                wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
                ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p,
            ]
            user32.CreateWindowExW.restype = wintypes.HWND
            user32.DefWindowProcW.argtypes = [
                wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
            ]
            user32.DefWindowProcW.restype = ctypes.c_ssize_t
            user32.DestroyWindow.argtypes = [wintypes.HWND]
            user32.DestroyWindow.restype = wintypes.BOOL
            user32.UnregisterClassW.argtypes = [wintypes.LPCWSTR, wintypes.HINSTANCE]
            user32.UnregisterClassW.restype = wintypes.BOOL
            user32.CreatePopupMenu.argtypes = []
            user32.CreatePopupMenu.restype = wintypes.HMENU
            user32.AppendMenuW.argtypes = [
                wintypes.HMENU, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR
            ]
            user32.AppendMenuW.restype = wintypes.BOOL
            user32.DestroyMenu.argtypes = [wintypes.HMENU]
            user32.DestroyMenu.restype = wintypes.BOOL
            user32.SetForegroundWindow.argtypes = [wintypes.HWND]
            user32.SetForegroundWindow.restype = wintypes.BOOL
            user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
            user32.GetCursorPos.restype = wintypes.BOOL
            user32.TrackPopupMenu.argtypes = [
                wintypes.HMENU, wintypes.UINT, ctypes.c_int, ctypes.c_int,
                ctypes.c_int, wintypes.HWND, ctypes.c_void_p,
            ]
            user32.TrackPopupMenu.restype = wintypes.UINT
            user32.PostMessageW.argtypes = [
                wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
            ]
            user32.PostMessageW.restype = wintypes.BOOL
            user32.GetMessageW.argtypes = [
                ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT
            ]
            user32.GetMessageW.restype = wintypes.BOOL
            user32.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
            user32.TranslateMessage.restype = wintypes.BOOL
            user32.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
            user32.DispatchMessageW.restype = ctypes.c_ssize_t
            user32.LoadIconW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
            user32.LoadIconW.restype = wintypes.HICON

            self.shell32.Shell_NotifyIconW.argtypes = [
                wintypes.DWORD, ctypes.POINTER(_NOTIFYICONDATAW)
            ]
            self.shell32.Shell_NotifyIconW.restype = wintypes.BOOL

            self.kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
            self.kernel32.GetModuleHandleW.restype = wintypes.HMODULE


class WindowsTrayAdapter:
    """``Shell_NotifyIconW`` 最小托盘：隐藏窗口 + 系统默认图标 + 菜单。"""

    def __init__(self) -> None:
        self._api: "_WindowsApi | None" = None
        self._hwnd = None
        self._menu = None
        self._nid: "_NOTIFYICONDATAW | None" = None
        self._wndproc = None
        self._module = None
        self._class_name = ""
        self._commands: dict[int, str] = {}
        self._pending_command: str | None = None

    def start(self, menu: Sequence[tuple[str, str]]) -> None:
        if not supported():
            raise TrayUnavailable("托盘只支持 Windows 当前用户。")
        try:
            self._api = _WindowsApi()
            self._install(menu)
        except TrayUnavailable:
            self._release()
            raise
        except Exception as exc:  # noqa: BLE001 - 统一降级成可报告的不可用
            self._release()
            raise TrayUnavailable(f"托盘初始化失败：{exc}") from exc

    def _install(self, menu: Sequence[tuple[str, str]]) -> None:
        api = self._api
        user32 = api.user32
        self._module = api.kernel32.GetModuleHandleW(None)
        self._class_name = f"MyFigmaMattingTray-{os.getpid()}"
        self._wndproc = _WNDPROC(self._wnd_proc)
        window_class = _WNDCLASSEXW()
        window_class.cbSize = ctypes.sizeof(_WNDCLASSEXW)
        window_class.lpfnWndProc = self._wndproc
        window_class.hInstance = self._module
        window_class.lpszClassName = self._class_name
        if not user32.RegisterClassExW(ctypes.byref(window_class)):
            error = ctypes.get_last_error()
            if error != _ERROR_CLASS_ALREADY_EXISTS:
                raise TrayUnavailable(f"注册托盘窗口类失败：{ctypes.WinError(error)}")

        self._hwnd = user32.CreateWindowExW(
            0, self._class_name, TRAY_TOOLTIP, 0, 0, 0, 0, 0, None, None, self._module, None
        )
        if not self._hwnd:
            error = ctypes.get_last_error()
            raise TrayUnavailable(f"创建托盘窗口失败：{ctypes.WinError(error)}")

        self._menu = user32.CreatePopupMenu()
        if not self._menu:
            error = ctypes.get_last_error()
            raise TrayUnavailable(f"创建托盘菜单失败：{ctypes.WinError(error)}")
        for index, (command, label) in enumerate(menu, start=1):
            if not user32.AppendMenuW(self._menu, _MF_STRING, index, label):
                error = ctypes.get_last_error()
                raise TrayUnavailable(f"添加托盘菜单项失败：{ctypes.WinError(error)}")
            self._commands[index] = command

        icon = user32.LoadIconW(None, ctypes.c_wchar_p(_IDI_APPLICATION))
        if not icon:
            error = ctypes.get_last_error()
            raise TrayUnavailable(f"加载系统默认图标失败：{ctypes.WinError(error)}")

        data = _NOTIFYICONDATAW()
        data.cbSize = ctypes.sizeof(_NOTIFYICONDATAW)
        data.hWnd = self._hwnd
        data.uID = 1
        data.uFlags = _NIF_MESSAGE | _NIF_ICON | _NIF_TIP
        data.uCallbackMessage = _WM_TRAYICON
        data.hIcon = icon
        data.szTip = TRAY_TOOLTIP
        if not api.shell32.Shell_NotifyIconW(_NIM_ADD, ctypes.byref(data)):
            error = ctypes.get_last_error()
            raise TrayUnavailable(
                "Shell_NotifyIconW 无法创建托盘图标（可能没有可交互桌面）："
                f"{ctypes.WinError(error)}"
            )
        self._nid = data

    def _wnd_proc(self, hwnd, message, wparam, lparam):  # noqa: ANN001 - Win32 回调签名
        if message == _WM_TRAYICON:
            mouse = lparam & 0xFFFF
            if mouse in (_WM_CONTEXTMENU, _WM_LBUTTONUP, _WM_RBUTTONUP):
                self._show_menu(hwnd)
            return 0
        return self._api.user32.DefWindowProcW(hwnd, message, wparam, lparam)

    def _show_menu(self, hwnd) -> None:  # noqa: ANN001
        point = wintypes.POINT()
        self._api.user32.GetCursorPos(ctypes.byref(point))
        # 先置前，点击别处时菜单才会正常关闭（Win32 的既有要求）。
        self._api.user32.SetForegroundWindow(hwnd)
        command_id = self._api.user32.TrackPopupMenu(
            self._menu, _TPM_RETURNCMD | _TPM_RIGHTBUTTON,
            point.x, point.y, 0, hwnd, None,
        )
        self._pending_command = self._commands.get(int(command_id))
        self._api.user32.PostMessageW(hwnd, _WM_NULL, 0, 0)

    def wait(self) -> str | None:
        message = wintypes.MSG()
        result = self._api.user32.GetMessageW(ctypes.byref(message), None, 0, 0)
        if result <= 0:
            return None
        self._api.user32.TranslateMessage(ctypes.byref(message))
        self._api.user32.DispatchMessageW(ctypes.byref(message))
        # 同步发送的托盘消息可能已在 GetMessageW 内分发，取出命令后再清空。
        command, self._pending_command = self._pending_command, None
        return command

    def wake(self) -> None:
        if self._hwnd:
            self._api.user32.PostMessageW(self._hwnd, _WM_NULL, 0, 0)

    def close(self) -> None:
        self._release()

    def _release(self) -> None:
        api = self._api
        if api is not None:
            try:
                if self._nid is not None:
                    api.shell32.Shell_NotifyIconW(_NIM_DELETE, ctypes.byref(self._nid))
                if self._hwnd:
                    api.user32.DestroyWindow(self._hwnd)
                if self._menu:
                    api.user32.DestroyMenu(self._menu)
                if self._wndproc is not None and self._class_name:
                    api.user32.UnregisterClassW(self._class_name, self._module)
            except Exception:  # noqa: BLE001 - 退出清理不抛
                pass
        self._nid = None
        self._hwnd = None
        self._menu = None
        self._wndproc = None
        self._module = None
        self._class_name = ""
        self._commands.clear()
