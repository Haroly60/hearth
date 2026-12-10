"""Owner 2026-12-10: 8 tracks added on the PC never reached the laptop. The hub answered /sync/push with 200 and
committed only afterwards (a yield dependency's exit ran after the response): a failed commit lost the ops, and the
PC had already moved its cursor past them. The session now commits before the answer."""
import re
from contextlib import contextmanager
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

import hearth
from hearth.api.deps import get_session


def test_a_failed_commit_is_not_answered_ok():
    class Db:
        @contextmanager
        def session(self):
            yield object()
            raise RuntimeError("database is locked")  # the commit

    class State:
        db = Db()

    api = FastAPI()
    api.state.hearth = State()

    @api.post("/push")
    def push(s=Depends(get_session, scope="function")):
        return {"ok": True}

    r = TestClient(api, raise_server_exceptions=False).post("/push")
    assert r.status_code == 500


def test_every_route_commits_before_answering():
    root = Path(hearth.__file__).parent
    late = [f"{p.relative_to(root)}:{t[:m.start()].count(chr(10)) + 1}" for p in root.rglob("*.py")
            for t in [p.read_text(encoding="utf-8")] for m in re.finditer(r"Depends\(get_session\)", t)]
    assert late == []
