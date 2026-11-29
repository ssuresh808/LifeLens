"""Shared fixtures. Every test starts with clean limits and no model client."""

import pytest

from app import llm
from app.limits import limits


@pytest.fixture(autouse=True)
def _clean_state(monkeypatch):
    limits.reset()
    monkeypatch.setattr(llm, "_client", None)
    monkeypatch.setattr(llm, "_fallbacks_ok", True)
    yield
    limits.reset()
