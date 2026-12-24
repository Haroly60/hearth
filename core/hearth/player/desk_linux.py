"""Linux: MPRIS for playerctl, the panels and the keys; an icon in the tray (StatusNotifierItem, its menu by com.canonical.dbusmenu)."""
# ruff: noqa: F722, F821, N802, UP037 — D-Bus signatures as annotations, D-Bus names

from __future__ import annotations

import asyncio
import logging

from dbus_fast import BusType, PropertyAccess, RequestNameReply, Variant
from dbus_fast.aio import MessageBus
from dbus_fast.service import ServiceInterface, dbus_property, method, signal

from .desk import Desk, open_window

log = logging.getLogger("hearth.desk")
RO, RW = PropertyAccess.READ, PropertyAccess.READWRITE
LOOPS = {"off": "None", "all": "Playlist", "one": "Track"}
WATCHER = "org.kde.StatusNotifierWatcher"


class Root(ServiceInterface):
    def __init__(self, desk: LinuxDesk) -> None:
        super().__init__("org.mpris.MediaPlayer2")
        self.d = desk

    @method()
    def Raise(self):
        open_window()

    @method()
    def Quit(self):
        self.d.leave()

    @dbus_property(access=RO)
    def CanQuit(self) -> "b":
        return True

    @dbus_property(access=RO)
    def CanRaise(self) -> "b":
        return True

    @dbus_property(access=RO)
    def HasTrackList(self) -> "b":
        return False

    @dbus_property(access=RO)
    def Identity(self) -> "s":
        return "Hearth"

    @dbus_property(access=RO)
    def DesktopEntry(self) -> "s":
        return "hearth"

    @dbus_property(access=RO)
    def SupportedUriSchemes(self) -> "as":
        return []

    @dbus_property(access=RO)
    def SupportedMimeTypes(self) -> "as":
        return []


class Player(ServiceInterface):
    def __init__(self, desk: LinuxDesk) -> None:
        super().__init__("org.mpris.MediaPlayer2.Player")
        self.d = desk

    def go(self, kind: str, value=None) -> None:
        self.d.command({"type": kind, "value": value})

    @method()
    def Next(self):
        self.go("next")

    @method()
    def Previous(self):
        self.go("prev")

    @method()
    def Pause(self):
        self.go("pause")

    @method()
    def PlayPause(self):
        self.go("toggle")

    @method()
    def Stop(self):
        self.go("pause")

    @method()
    def Play(self):
        self.go("play")

    @method()
    def Seek(self, offset: "x"):
        self.go("seekBy", offset / 1000)

    @method()
    def SetPosition(self, track: "o", position: "x"):
        if track == self.d.track_path():
            self.go("seekTo", position / 1000)

    @method()
    def OpenUri(self, uri: "s"):
        pass

    @signal()
    def Seeked(self, position) -> "x":
        return position

    @dbus_property(access=RO)
    def PlaybackStatus(self) -> "s":
        return "Stopped" if not self.d.np.get("trackId") else "Playing" if self.d.np.get("playing") else "Paused"

    @dbus_property(access=RW)
    def LoopStatus(self) -> "s":
        return LOOPS.get(self.d.np.get("repeat", "off"), "None")

    @LoopStatus.setter
    def LoopStatus(self, v: "s"):
        self.go("repeat", {"Track": "one", "Playlist": "all"}.get(v, "off"))

    @dbus_property(access=RW)
    def Rate(self) -> "d":
        return 1.0

    @Rate.setter
    def Rate(self, v: "d"):
        pass

    @dbus_property(access=RW)
    def Shuffle(self) -> "b":
        return bool(self.d.np.get("shuffle"))

    @Shuffle.setter
    def Shuffle(self, v: "b"):
        self.go("shuffle", v)

    @dbus_property(access=RO)
    def Metadata(self) -> "a{sv}":
        n = self.d.np
        if not n.get("trackId"):
            return {}
        out = {"mpris:trackid": Variant("o", self.d.track_path()), "mpris:length": Variant("x", int(n.get("durationMs", 0) * 1000)),
               "xesam:title": Variant("s", n.get("title") or ""), "xesam:album": Variant("s", n.get("album") or ""),
               "xesam:artist": Variant("as", n.get("artists") or [])}
        if n.get("artUrl"):
            out["mpris:artUrl"] = Variant("s", n["artUrl"])
        return out

    @dbus_property(access=RW)
    def Volume(self) -> "d":
        return float(self.d.np.get("volume", 1))

    @Volume.setter
    def Volume(self, v: "d"):
        self.go("volume", v)

    @dbus_property(access=RO)
    def Position(self) -> "x":
        return int(self.d.position_ms() * 1000)

    @dbus_property(access=RO)
    def MinimumRate(self) -> "d":
        return 1.0

    @dbus_property(access=RO)
    def MaximumRate(self) -> "d":
        return 1.0

    @dbus_property(access=RO)
    def CanGoNext(self) -> "b":
        return True

    @dbus_property(access=RO)
    def CanGoPrevious(self) -> "b":
        return True

    @dbus_property(access=RO)
    def CanPlay(self) -> "b":
        return bool(self.d.np.get("trackId"))

    @dbus_property(access=RO)
    def CanPause(self) -> "b":
        return True

    @dbus_property(access=RO)
    def CanSeek(self) -> "b":
        return True

    @dbus_property(access=RO)
    def CanControl(self) -> "b":
        return True


class Item(ServiceInterface):
    def __init__(self, desk: LinuxDesk) -> None:
        super().__init__("org.kde.StatusNotifierItem")
        self.d = desk

    @method()
    def Activate(self, x: "i", y: "i"):
        open_window()

    @method()
    def SecondaryActivate(self, x: "i", y: "i"):
        self.d.command({"type": "toggle"})

    @method()
    def ContextMenu(self, x: "i", y: "i"):
        pass

    @method()
    def Scroll(self, delta: "i", orientation: "s"):
        pass

    @signal()
    def NewToolTip(self):
        pass

    @signal()
    def NewTitle(self):
        pass

    @dbus_property(access=RO)
    def Category(self) -> "s":
        return "ApplicationStatus"

    @dbus_property(access=RO)
    def Id(self) -> "s":
        return "hearth"

    @dbus_property(access=RO)
    def Title(self) -> "s":
        return self.d.line()

    @dbus_property(access=RO)
    def Status(self) -> "s":
        return "Active"

    @dbus_property(access=RO)
    def IconName(self) -> "s":
        return ""

    @dbus_property(access=RO)
    def IconPixmap(self) -> "a(iiay)":
        return self.d.icon()

    @dbus_property(access=RO)
    def ToolTip(self) -> "(sa(iiay)ss)":
        return ["", [], "Hearth", self.d.line()]

    @dbus_property(access=RO)
    def ItemIsMenu(self) -> "b":
        return False

    @dbus_property(access=RO)
    def Menu(self) -> "o":
        return "/MenuBar"


class Menu(ServiceInterface):
    def __init__(self, desk: LinuxDesk) -> None:
        super().__init__("com.canonical.dbusmenu")
        self.d = desk
        self.rev = 1

    def items(self) -> list:
        out = []
        for i, (n, text) in enumerate(self.d.menu()):
            p = {"type": Variant("s", "separator")} if not n else {"label": Variant("s", text.replace("_", "__"))}
            out.append(Variant("(ia{sv}av)", [n or 100 + i, p, []]))
        return out

    @method()
    def GetLayout(self, parent: "i", depth: "i", names: "as") -> "u(ia{sv}av)":
        root = {"children-display": Variant("s", "submenu")}
        return [self.rev, [0, root, self.items() if parent == 0 else []]]

    @method()
    def GetGroupProperties(self, ids: "ai", names: "as") -> "a(ia{sv})":
        return [v.value[:2] for v in self.items() if not ids or v.value[0] in ids]

    @method()
    def GetProperty(self, id: "i", name: "s") -> "v":
        return next((v.value[1][name] for v in self.items() if v.value[0] == id and name in v.value[1]), Variant("s", ""))

    @method()
    def Event(self, id: "i", kind: "s", data: "v", at: "u"):
        if kind == "clicked":
            self.d.pressed(id)

    @method()
    def EventGroup(self, events: "a(isvu)") -> "ai":
        for i, kind, *_ in events:
            if kind == "clicked":
                self.d.pressed(i)
        return []

    @method()
    def AboutToShow(self, id: "i") -> "b":
        return True

    @method()
    def AboutToShowGroup(self, ids: "ai") -> "aiai":
        return [ids, []]

    @signal()
    def LayoutUpdated(self) -> "ui":
        return [self.rev, 0]

    @dbus_property(access=RO)
    def Version(self) -> "u":
        return 3

    @dbus_property(access=RO)
    def TextDirection(self) -> "s":
        return "ltr"

    @dbus_property(access=RO)
    def Status(self) -> "s":
        return "normal"

    @dbus_property(access=RO)
    def IconThemePath(self) -> "as":
        return []


class LinuxDesk(Desk):
    def __init__(self, command, leave, loop: asyncio.AbstractEventLoop) -> None:
        super().__init__(command, leave)
        self.loop = loop
        self.bus: MessageBus | None = None
        self.tray_bus: MessageBus | None = None
        self.player, self.item, self.dmenu = Player(self), Item(self), Menu(self)
        self.watcher = False
        self.pixels: list | None = None
        self._tray_lock = asyncio.Lock()
        self._do(self._start())

    def _do(self, coro) -> None:
        async def safe():
            try:
                await coro
            except Exception as e:
                log.warning("D-Bus: %r", e)
        asyncio.run_coroutine_threadsafe(safe(), self.loop)

    async def _start(self) -> None:
        bus = await MessageBus(bus_type=BusType.SESSION).connect()
        bus.export("/org/mpris/MediaPlayer2", Root(self))
        bus.export("/org/mpris/MediaPlayer2", self.player)
        if await bus.request_name("org.mpris.MediaPlayer2.hearth") is not RequestNameReply.PRIMARY_OWNER:
            import os

            await bus.request_name(f"org.mpris.MediaPlayer2.hearth.instance{os.getpid()}")
        self.bus = bus
        self.watcher = await self._has_watcher(bus)

    @staticmethod
    async def _has_watcher(bus: MessageBus) -> bool:
        from dbus_fast import Message

        r = await bus.call(Message(destination="org.freedesktop.DBus", path="/org/freedesktop/DBus", interface="org.freedesktop.DBus",
                                   member="NameHasOwner", signature="s", body=[WATCHER]))
        return bool(r and r.body and r.body[0])

    def has_tray(self) -> bool:
        return self.watcher

    def track_path(self) -> str:
        return "/org/hearth/track/" + "".join(c if c.isalnum() else "_" for c in self.np.get("trackId") or "none")

    def icon(self) -> list:
        if self.pixels is None:
            self.pixels = []
            try:
                import os

                from PIL import Image

                for size in (22, 48):
                    im = Image.open(os.environ["HEARTH_ICON"]).convert("RGBA").resize((size, size), Image.LANCZOS)
                    r, g, b, a = im.split()
                    self.pixels.append([size, size, Image.merge("RGBA", (a, r, g, b)).tobytes()])
            except (KeyError, OSError) as e:
                log.warning("the icon: %r", e)
        return self.pixels

    def update(self, np: dict) -> None:
        was, expected = self.np, self.position_ms()
        super().update(np)

        async def tell() -> None:
            if self.bus:
                ch: dict = {}
                if any(was.get(k) != np.get(k) for k in ("trackId", "title", "artists", "album", "artUrl", "durationMs")):
                    ch["Metadata"] = self.player.Metadata
                    ch["CanPlay"] = self.player.CanPlay
                for k, name in (("playing", "PlaybackStatus"), ("repeat", "LoopStatus"), ("shuffle", "Shuffle"), ("volume", "Volume")):
                    if was.get(k) != np.get(k) or (k == "playing" and "Metadata" in ch):
                        ch[name] = getattr(self.player, name)
                if ch:
                    self.player.emit_properties_changed(ch)
                if was.get("trackId") == np.get("trackId") and abs(np.get("positionMs", 0) - expected) > 1500:
                    self.player.Seeked(int(np.get("positionMs", 0) * 1000))
            if self.tray_bus and any(was.get(k) != np.get(k) for k in ("trackId", "playing")):
                self.item.NewToolTip()
                self.item.NewTitle()
                self.dmenu.rev += 1
                self.dmenu.LayoutUpdated()
        self._do(tell())

    def tray(self, on: bool) -> None:
        self._do(self._tray(on))

    async def _tray(self, on: bool) -> None:
        async with self._tray_lock:
            if on == (self.tray_bus is not None):
                return
            if not on:
                self.tray_bus.disconnect()  # its name goes, and the icon with it
                self.tray_bus = None
                return
            # a connection of its own: closing it is the way to take the icon away
            bus = await MessageBus(bus_type=BusType.SESSION).connect()
            self.watcher = await self._has_watcher(bus)
            if not self.watcher:
                return bus.disconnect()
            self.item, self.dmenu = Item(self), Menu(self)
            bus.export("/StatusNotifierItem", self.item)
            bus.export("/MenuBar", self.dmenu)
            from dbus_fast import Message

            await bus.call(Message(destination=WATCHER, path="/StatusNotifierWatcher", interface=WATCHER,
                                   member="RegisterStatusNotifierItem", signature="s", body=[bus.unique_name]))
            self.tray_bus = bus

    def close(self) -> None:
        async def go() -> None:
            for b in (self.tray_bus, self.bus):
                if b:
                    b.disconnect()
        self._do(go())
