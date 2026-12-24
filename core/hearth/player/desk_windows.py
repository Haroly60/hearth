"""Windows: an icon in the tray and the media keys while there is no window. Plain Win32 by ctypes, one thread with a message loop."""

from __future__ import annotations

import ctypes
import json
import logging
import os
import threading
from ctypes import wintypes as w

from .desk import Desk, open_window

log = logging.getLogger("hearth.desk")
WM_DESTROY, WM_COMMAND, WM_HOTKEY, WM_TRAY, WM_DO, WM_QUIT = 0x2, 0x111, 0x312, 0x8001, 0x8002, 0x12
WM_LBUTTONUP, WM_RBUTTONUP = 0x202, 0x205
NIM_ADD, NIM_MODIFY, NIM_DELETE = 0, 1, 2
NIF_MESSAGE, NIF_ICON, NIF_TIP = 1, 2, 4
WM_KEYS = 0x8003
CTRL_ALT, ONCE = 0x3, 0x4000
# id of the hot key -> key, what it does, its name. With Alt: Ctrl+← alone moves by words in every text
OVER = {0x125: (0x25, "prev", "Ctrl+Alt+←"), 0x127: (0x27, "next", "Ctrl+Alt+→"), 0x120: (0x20, "toggle", "Ctrl+Alt+Пробел")}
KEYS = {0xB3: "toggle", 0xB0: "next", 0xB1: "prev", 0xB2: "pause"}
LRESULT = ctypes.c_ssize_t
PROC = ctypes.WINFUNCTYPE(LRESULT, w.HWND, w.UINT, w.WPARAM, w.LPARAM)


class CLASS(ctypes.Structure):
    _fields_ = [("style", w.UINT), ("proc", PROC), ("a", ctypes.c_int), ("b", ctypes.c_int), ("inst", w.HINSTANCE), ("icon", w.HICON),
                ("cursor", w.HANDLE), ("brush", w.HBRUSH), ("menu", w.LPCWSTR), ("name", w.LPCWSTR)]


class ICON(ctypes.Structure):
    _fields_ = [("size", w.DWORD), ("hwnd", w.HWND), ("id", w.UINT), ("flags", w.UINT), ("msg", w.UINT), ("icon", w.HICON),
                ("tip", w.WCHAR * 128), ("state", w.DWORD), ("mask", w.DWORD), ("info", w.WCHAR * 256), ("ver", w.UINT),
                ("title", w.WCHAR * 64), ("iflags", w.DWORD), ("guid", ctypes.c_byte * 16), ("balloon", w.HICON)]


class WindowsDesk(Desk):
    def __init__(self, command, leave) -> None:
        super().__init__(command, leave)
        self.hwnd = None
        self.shown = False
        self.want = False
        self.tries = 0
        self.refused: list[str] = []
        self.failed: str | None = None
        up = threading.Event()
        threading.Thread(target=self._run, args=(up,), name="tray", daemon=True).start()
        up.wait(5)
        if not self.hwnd:
            raise OSError(self.failed or "no window for the tray")

    def has_tray(self) -> bool:
        return True

    def tray(self, on: bool) -> None:
        self.want = on
        self.u.PostMessageW(self.hwnd, WM_DO, 0, 0)

    def update(self, np: dict) -> None:
        old = self.line()
        super().update(np)
        if self.shown and self.line() != old:
            self.u.PostMessageW(self.hwnd, WM_DO, 0, 0)

    def keys(self, on: bool) -> None:
        self.u.SendMessageW(self.hwnd, WM_KEYS, int(on), 0)  # waits: then `taken` is known

    def taken(self) -> list[str]:
        return self.refused

    def close(self) -> None:
        self.tray(False)
        self.keys(False)

    # ---- on the thread

    def _run(self, up: threading.Event) -> None:
        try:
            self._make()
        except Exception as e:
            self.failed = repr(e)
            return up.set()
        up.set()
        m = w.MSG()
        while self.u.GetMessageW(ctypes.byref(m), None, 0, 0) > 0:
            self.u.TranslateMessage(ctypes.byref(m))
            self.u.DispatchMessageW(ctypes.byref(m))

    def _make(self) -> None:
        self.u = u = ctypes.WinDLL("user32", use_last_error=True)
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        self.s = ctypes.WinDLL("shell32", use_last_error=True)
        k.GetModuleHandleW.restype = w.HMODULE
        k.GetModuleHandleW.argtypes = [w.LPCWSTR]
        u.DefWindowProcW.restype = LRESULT
        u.DefWindowProcW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        u.CreateWindowExW.restype = w.HWND
        u.CreateWindowExW.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, *[ctypes.c_int] * 4, w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID]
        u.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        u.CreatePopupMenu.restype = w.HMENU
        u.AppendMenuW.argtypes = [w.HMENU, w.UINT, ctypes.c_size_t, w.LPCWSTR]
        u.TrackPopupMenu.argtypes = [w.HMENU, w.UINT, ctypes.c_int, ctypes.c_int, ctypes.c_int, w.HWND, w.LPVOID]
        u.DestroyMenu.argtypes = [w.HMENU]
        u.SetForegroundWindow.argtypes = [w.HWND]
        u.SendMessageW.restype = LRESULT
        u.SendMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        u.RegisterHotKey.argtypes = [w.HWND, ctypes.c_int, w.UINT, w.UINT]
        u.UnregisterHotKey.argtypes = [w.HWND, ctypes.c_int]
        u.LoadIconW.restype = w.HICON
        u.LoadIconW.argtypes = [w.HINSTANCE, ctypes.c_void_p]
        self.s.Shell_NotifyIconW.argtypes = [w.DWORD, ctypes.POINTER(ICON)]
        self.s.ExtractIconW.restype = w.HICON
        self.s.ExtractIconW.argtypes = [w.HINSTANCE, w.LPCWSTR, w.UINT]
        inst = k.GetModuleHandleW(None)
        self.proc = PROC(self._message)  # kept: Windows calls it
        c = CLASS(proc=self.proc, inst=inst, name="HearthTray")
        if not u.RegisterClassW(ctypes.byref(c)):
            raise ctypes.WinError(ctypes.get_last_error())
        self.again = u.RegisterWindowMessageW("TaskbarCreated")  # Explorer has started anew: the icon is gone
        self.hwnd = u.CreateWindowExW(0, "HearthTray", "Hearth", 0, 0, 0, 0, 0, None, None, inst, None)
        if not self.hwnd:
            raise ctypes.WinError(ctypes.get_last_error())
        exe = (json.loads(os.environ.get("HEARTH_OPEN") or "{}").get("cmd") or [""])[0]
        ico = os.environ.get("HEARTH_ICON", "")  # a checkout: the exe there is Electron's
        u.LoadImageW.restype = w.HANDLE
        u.LoadImageW.argtypes = [w.HINSTANCE, w.LPCWSTR, w.UINT, ctypes.c_int, ctypes.c_int, w.UINT]
        icon = u.LoadImageW(None, ico, 1, 0, 0, 0x10 | 0x40) if ico.endswith(".ico") else None
        icon = icon or (self.s.ExtractIconW(inst, exe, 0) if exe else None)
        self.icon = icon if icon and icon > 1 else u.LoadIconW(None, ctypes.c_void_p(32512))

    def _icon(self, what: int) -> bool:
        n = ICON(hwnd=self.hwnd, id=1, flags=NIF_MESSAGE | NIF_ICON | NIF_TIP, msg=WM_TRAY, icon=self.icon, tip=self.line()[:127])
        n.size = ctypes.sizeof(ICON)
        return bool(self.s.Shell_NotifyIconW(what, ctypes.byref(n)))

    def _message(self, hwnd, msg, wp, lp):
        try:
            if msg == WM_DO:
                if self.want and self.shown:
                    self._icon(NIM_MODIFY)
                elif self.want:
                    self.shown = self._icon(NIM_ADD)
                    log.info("tray: %s", "shown" if self.shown else f"refused, {ctypes.get_last_error()}")
                    if not self.shown and self.tries < 10:  # Explorer is busy or starting
                        self.tries += 1
                        threading.Timer(2, self.u.PostMessageW, (hwnd, WM_DO, 0, 0)).start()
                        return 0
                    self.tries = 0
                    for vk in KEYS:
                        self.u.RegisterHotKey(hwnd, vk, 0x4000, vk)
                elif self.shown:
                    self.shown = False
                    self._icon(NIM_DELETE)
                    for vk in KEYS:
                        self.u.UnregisterHotKey(hwnd, vk)
                return 0
            if msg == WM_KEYS:
                for n in OVER:
                    self.u.UnregisterHotKey(hwnd, n)
                self.refused = [name for n, (vk, _, name) in OVER.items() if wp and not self.u.RegisterHotKey(hwnd, n, CTRL_ALT | ONCE, vk)]
                log.info("keys over all windows: %s, taken by others: %s", "on" if wp else "off", len(self.refused))
                return 0
            if msg == self.again and self.shown:
                self._icon(NIM_ADD)
            elif msg == WM_HOTKEY and wp in KEYS:
                self.command({"type": KEYS[wp]})
                return 0
            elif msg == WM_HOTKEY and wp in OVER:
                self.command({"type": OVER[wp][1]})
                return 0
            elif msg == WM_TRAY and lp == WM_LBUTTONUP:
                open_window()
                return 0
            elif msg == WM_TRAY and lp == WM_RBUTTONUP:
                self._menu(hwnd)
                return 0
        except Exception:
            log.exception("tray")
        return self.u.DefWindowProcW(hwnd, msg, wp, lp)

    def _menu(self, hwnd) -> None:
        m = self.u.CreatePopupMenu()
        for n, text in self.menu():
            self.u.AppendMenuW(m, 0 if n else 0x800, n, text.replace("&", "&&"))
        p = w.POINT()
        self.u.GetCursorPos(ctypes.byref(p))
        self.u.SetForegroundWindow(hwnd)  # or the menu stays when clicked away
        got = self.u.TrackPopupMenu(m, 0x100 | 0x2, p.x, p.y, 0, hwnd, None)
        self.u.DestroyMenu(m)
        if got:
            self.pressed(got)
