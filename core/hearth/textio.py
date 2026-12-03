"""Text files of Core: always UTF-8, written atomically.

Windows (2026-12-03): Path.write_text() without an encoding uses the ANSI code page (cp1251). A title outside
it (Japanese, an emoji…) raised UnicodeEncodeError AFTER the file was truncated → an empty file → every later
read failed with «JSONDecodeError: Expecting value: line 1 column 1 (char 0)». Hence: UTF-8 always, write to a
temp file and swap it in (a failed write never leaves a broken file), and read old ANSI files too.
"""

from __future__ import annotations

import json
import locale
import os
from pathlib import Path
from typing import Any


def read_text(path: Path) -> str:
    data = path.read_bytes()
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:  # written by an older version on Windows: the ANSI code page
        return data.decode(locale.getpreferredencoding(False) or "cp1251", errors="replace")


def write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(text.encode("utf-8"))
    os.replace(tmp, path)


def read_json(path: Path) -> Any:
    return json.loads(read_text(path))


def write_json(path: Path, data: Any, indent: int | None = None) -> None:
    write_text(path, json.dumps(data, ensure_ascii=False, indent=indent))
