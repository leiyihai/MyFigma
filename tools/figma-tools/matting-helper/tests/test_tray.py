"""托盘常驻：用注入的 Shell 假件验证菜单、退出回调与降级路径。

测试不真正显示托盘（无交互桌面的自动化环境也跑得通）：`Tray` 只依赖一个很小的
适配器接口，假件记录菜单并模拟用户点击菜单项。真实 `Shell_NotifyIconW` 适配器
不在这里执行，避免在 CI／无桌面会话里真的放图标。
"""

import queue
import sys
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from myfigma_matting import tray  # noqa: E402


class FakeAdapter:
    """最小的托盘适配器假件：记录菜单与生命周期，可注入命令队列。"""

    def __init__(self, fail_start=False):
        self.fail_start = fail_start
        self.menu = None
        self.started = False
        self.closed = False
        self.woken = False
        self.closed_event = threading.Event()
        self._queue = queue.Queue()

    def start(self, menu):
        if self.fail_start:
            raise tray.TrayUnavailable("无交互桌面")
        self.menu = menu
        self.started = True

    def wait(self):
        try:
            return self._queue.get(timeout=2)
        except queue.Empty:
            return None

    def wake(self):
        self.woken = True
        self._queue.put(None)

    def close(self):
        self.closed = True
        self.closed_event.set()

    def push(self, command):
        self._queue.put(command)


class TrayMenuTests(unittest.TestCase):
    def test_start_registers_copy_pairing_token_above_exit(self):
        adapter = FakeAdapter()
        icon = tray.Tray(on_exit=lambda: None, on_copy_token=lambda: None, adapter=adapter)
        self.addCleanup(icon.stop)

        self.assertTrue(icon.start())
        self.assertEqual(adapter.menu, (
            (tray.TRAY_COPY_TOKEN_COMMAND, "复制配对令牌"),
            (tray.TRAY_EXIT_COMMAND, "退出"),
        ))
        self.assertTrue(icon.running)

    def test_startup_failure_degrades_to_no_tray(self):
        adapter = FakeAdapter(fail_start=True)
        calls = []
        icon = tray.Tray(on_exit=lambda: calls.append("exit"), on_copy_token=lambda: None, adapter=adapter)

        self.assertFalse(icon.start())
        self.assertFalse(icon.running)
        self.assertFalse(adapter.closed, "失败时不需要再关闭未创建的图标")
        self.assertEqual(calls, [])
        icon.stop()  # 降级后调用 stop 也必须安全

    def test_stop_without_start_is_a_no_op(self):
        icon = tray.Tray(on_exit=lambda: None, on_copy_token=lambda: None, adapter=FakeAdapter())
        icon.stop()
        self.assertFalse(icon.running)

    def test_no_default_tray_outside_windows(self):
        with mock.patch.object(tray, "supported", return_value=False):
            with self.assertRaises(tray.TrayUnavailable):
                tray.create_tray_adapter()


class TrayExitTests(unittest.TestCase):
    def setUp(self):
        self.adapter = FakeAdapter()
        self.exit_calls = []
        self.token_copied = threading.Event()
        self.icon = tray.Tray(
            on_exit=lambda: self.exit_calls.append("exit"),
            on_copy_token=self.token_copied.set,
            adapter=self.adapter,
        )

    def tearDown(self):
        self.icon.stop()

    def test_choosing_exit_runs_the_callback_and_closes_the_icon(self):
        self.assertTrue(self.icon.start())
        self.adapter.push(tray.TRAY_EXIT_COMMAND)

        self.assertTrue(self.adapter.closed_event.wait(2), "退出后必须移除托盘图标并结束循环")
        self.assertEqual(self.exit_calls, ["exit"])
        self.assertFalse(self.icon.running)

    def test_copying_pairing_token_keeps_the_tray_running(self):
        self.assertTrue(self.icon.start())
        self.adapter.push(tray.TRAY_COPY_TOKEN_COMMAND)

        self.assertTrue(self.token_copied.wait(2))
        self.assertEqual(self.exit_calls, [])
        self.assertTrue(self.icon.running)

    def test_unknown_commands_are_ignored_and_exit_still_works(self):
        self.assertTrue(self.icon.start())
        self.adapter.push("noop")
        self.adapter.push(tray.TRAY_EXIT_COMMAND)

        self.assertTrue(self.adapter.closed_event.wait(2))
        self.assertEqual(self.exit_calls, ["exit"])

    def test_stop_unblocks_the_loop_without_firing_exit(self):
        self.assertTrue(self.icon.start())
        self.icon.stop()
        self.assertTrue(self.adapter.closed_event.wait(2))
        self.assertTrue(self.adapter.woken)
        self.assertEqual(self.exit_calls, [])
        self.assertFalse(self.icon.running)

    def test_start_is_idempotent(self):
        self.assertTrue(self.icon.start())
        self.assertTrue(self.icon.start(), "重复 start 不应再创建一个图标")
        self.icon.stop()
        self.assertEqual(self.exit_calls, [])


@unittest.skipUnless(sys.platform == "win32", "需要 Windows 托盘消息结构")
class WindowsTrayMessageTests(unittest.TestCase):
    def test_exit_selected_during_get_message_is_not_lost(self):
        adapter = tray.WindowsTrayAdapter()
        adapter._api = mock.Mock()
        adapter._commands = {2: tray.TRAY_EXIT_COMMAND}
        user32 = adapter._api.user32
        user32.TrackPopupMenu.return_value = 2

        def get_message(*_args):
            # Win32 在 GetMessageW 返回前就可能分发同步发送的托盘消息。
            adapter._wnd_proc(1, tray._WM_TRAYICON, 1, tray._WM_RBUTTONUP)
            return 1

        user32.GetMessageW.side_effect = get_message
        self.assertEqual(adapter.wait(), tray.TRAY_EXIT_COMMAND)


if __name__ == "__main__":
    unittest.main()
