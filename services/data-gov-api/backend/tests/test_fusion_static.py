"""Unit tests for fused Data Governance & Sync Engine SPA hosting."""

from __future__ import annotations

import asyncio
import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

_MODULE_PATH = Path(__file__).resolve().parents[1] / "app" / "api" / "fusion_static.py"
_SPEC = importlib.util.spec_from_file_location("fusion_static", _MODULE_PATH)
assert _SPEC and _SPEC.loader
_MOD = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_MOD)

ASSET_CACHE_CONTROL = _MOD.ASSET_CACHE_CONTROL
SHELL_CACHE_CONTROL = _MOD.SHELL_CACHE_CONTROL
serve_governance_ui = _MOD.serve_governance_ui
serve_sync_ui = _MOD.serve_sync_ui


def _fake_request(query: dict[str, str] | None = None):
    return SimpleNamespace(query_params=query or {})


def _setup_bundles(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    (tmp_path / "assets").mkdir(parents=True)
    (tmp_path / "index.html").write_text("<html><head><title>DG</title></head><body></body></html>", encoding="utf-8")
    (tmp_path / "build-info.json").write_text('{"buildId":"abc"}', encoding="utf-8")
    (tmp_path / "assets" / "app.1234.js").write_text("console.log('dg');", encoding="utf-8")

    sync_dir = tmp_path / "sync"
    (sync_dir / "assets").mkdir(parents=True)
    (sync_dir / "index.html").write_text("<html><head><title>Sync</title></head><body></body></html>", encoding="utf-8")
    (sync_dir / "assets" / "sync.5678.js").write_text("console.log('sync');", encoding="utf-8")

    monkeypatch.setenv("DATAGOV_UI_DIST", str(tmp_path))
    return tmp_path


def test_serves_hashed_assets_immutable_and_shell_files_no_store(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _setup_bundles(tmp_path, monkeypatch)

    asset_resp = asyncio.run(serve_governance_ui(_fake_request(), "assets/app.1234.js"))
    assert asset_resp.headers["cache-control"] == ASSET_CACHE_CONTROL
    assert asset_resp.headers["x-content-type-options"] == "nosniff"

    meta_resp = asyncio.run(serve_governance_ui(_fake_request(), "build-info.json"))
    assert meta_resp.headers["cache-control"] == SHELL_CACHE_CONTROL


def test_spa_fallback_and_missing_dotted_file_returns_404(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _setup_bundles(tmp_path, monkeypatch)

    spa_resp = asyncio.run(serve_governance_ui(_fake_request(), "project/1/workbench"))
    assert spa_resp.status_code == 200
    assert b"<title>DG</title>" in spa_resp.body
    assert spa_resp.headers["cache-control"] == SHELL_CACHE_CONTROL

    with pytest.raises(HTTPException) as exc:
        asyncio.run(serve_governance_ui(_fake_request(), "assets/missing.js"))
    assert exc.value.status_code == 404


def test_session_and_ready_token_injection_and_validation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _setup_bundles(tmp_path, monkeypatch)
    valid_session = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature12345"
    valid_ready = "a1b2-c3d4-e5f6"

    resp = asyncio.run(
        serve_governance_ui(
            _fake_request({"datagovSession": valid_session, "datagovPreviewReady": valid_ready}),
            "project/1/workbench",
        )
    )
    body = resp.body.decode("utf-8")
    assert f"localStorage.setItem('accessToken',\"{valid_session}\")" in body
    assert f"var token=\"{valid_ready}\"" in body
    assert "datagov:workbench-ready" in body

    bad_resp = asyncio.run(
        serve_governance_ui(
            _fake_request({"datagovSession": "<script>evil()</script>", "datagovPreviewReady": "short"}),
            "project/1/workbench",
        )
    )
    bad_body = bad_resp.body.decode("utf-8")
    assert "localStorage.setItem" not in bad_body
    assert "datagov:workbench-ready" not in bad_body


def test_sync_bundle_and_path_traversal_guard(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _setup_bundles(tmp_path, monkeypatch)

    sync_resp = asyncio.run(serve_sync_ui(_fake_request(), "start"))
    assert b"<title>Sync</title>" in sync_resp.body

    sync_asset = asyncio.run(serve_sync_ui(_fake_request(), "assets/sync.5678.js"))
    assert sync_asset.headers["cache-control"] == ASSET_CACHE_CONTROL

    with pytest.raises(HTTPException) as exc:
        asyncio.run(serve_governance_ui(_fake_request(), "../etc/passwd"))
    assert exc.value.status_code == 404
