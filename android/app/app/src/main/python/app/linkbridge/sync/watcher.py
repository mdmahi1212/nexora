"""watchdog observer → debounced (2 s) rescans on the event loop."""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Awaitable, Callable

from watchdog.events import FileSystemEventHandler
from watchdog.observers import Observer

from .index import ignored


class _Handler(FileSystemEventHandler):
    def __init__(self, root: Path, kick: Callable[[], None]):
        self.root, self.kick = root, kick

    def on_any_event(self, event) -> None:
        try:
            rel = Path(event.src_path).resolve().relative_to(self.root).as_posix()
        except ValueError:
            return
        if not ignored(rel):
            self.kick()


class FolderWatcher:
    def __init__(self, debounce: float = 2.0):
        self.debounce = debounce
        self.observer = Observer()
        self.timers: dict[str, asyncio.TimerHandle] = {}
        self.watches = {}
        self.loop: asyncio.AbstractEventLoop | None = None
        self.started = False

    def watch(self, folder_id: str, root: Path, on_change: Callable[[str], Awaitable[None]]) -> None:
        self.loop = asyncio.get_running_loop()
        root = root.resolve()

        def kick() -> None:  # watchdog thread
            self.loop.call_soon_threadsafe(self._debounced, folder_id, on_change)

        self.watches[folder_id] = self.observer.schedule(_Handler(root, kick), str(root), recursive=True)
        if not self.started:
            self.observer.start()
            self.started = True

    def unwatch(self, folder_id: str) -> None:
        w = self.watches.pop(folder_id, None)
        if w:
            self.observer.unschedule(w)

    def _debounced(self, folder_id: str, on_change) -> None:
        if (t := self.timers.get(folder_id)) is not None:
            t.cancel()
        self.timers[folder_id] = self.loop.call_later(self.debounce, lambda: asyncio.ensure_future(on_change(folder_id)))

    def stop(self) -> None:
        for t in self.timers.values():
            t.cancel()
        if self.started:
            self.observer.stop()
            self.observer.join(timeout=3)
