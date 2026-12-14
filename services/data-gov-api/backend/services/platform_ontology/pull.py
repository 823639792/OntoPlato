"""Merge a platform domain ontology into one governance project's working ontology."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from services.external_ontology_sync_service import normalize_external_snapshot
from services.external_ontology_sync_state_service import (
    apply_remote_snapshot,
    inspect_remote_snapshot,
)

from .client import PlatformOntologyError, fetch_platform_schema
from .token_cache import platform_token_cache

logger = logging.getLogger(__name__)

PROVIDER = "ontoplato"


async def pull_platform_ontology(
    db: AsyncSession,
    *,
    project_id: int,
    ontology_id: int,
    conversation_id: str,
    user_id: int | None = None,
    namespace: str | None = None,
) -> dict[str, Any]:
    """Read the platform schema and merge its objects/attributes/relationships.

    Merge keeps everything the project already has: only identities that exist on the
    platform but not locally are applied, so a local rename or extension is never removed by
    a pull.
    """

    token = platform_token_cache.get(conversation_id)
    if not token:
        raise PlatformOntologyError(
            "缺少平台会话令牌：请先刷新页面，再在对话框里重新发起本次拉取"
        )

    snapshot = await fetch_platform_schema(token)
    namespace_value = str(namespace or snapshot.get("namespace") or f"ontoplato:{project_id}").strip()
    remote_snapshot = {
        "namespace": namespace_value,
        "classDefs": snapshot["classDefs"],
        "relationshipDefs": snapshot["relationshipDefs"],
    }

    state, diff = await inspect_remote_snapshot(
        db,
        project_id=project_id,
        ontology_id=ontology_id,
        provider=PROVIDER,
        namespace=namespace_value,
        remote_snapshot=remote_snapshot,
        remote_api_version="admin/getSchema",
        updated_by=user_id,
    )
    if diff.get("conflicts"):
        return {
            "success": False,
            "error": "平台本体与本地存在冲突，未写入任何内容",
            "conflicts": diff["conflicts"][:20],
            "diff": {key: len(diff.get(key) or []) for key in ("remote_only", "local_only", "remote_deleted")},
        }

    identities = [item["identity"] for item in diff.get("remote_only") or []]
    if not identities:
        await db.commit()
        return {
            "success": True,
            "applied": False,
            "message": "平台本体与当前项目一致，无需写入",
            "namespace": namespace_value,
            "counts": {"remote_only": 0, "local_only": len(diff.get("local_only") or [])},
        }

    result = await apply_remote_snapshot(
        db,
        state=state,
        remote_snapshot=remote_snapshot,
        selected_identities=identities,
        user_id=user_id,
    )
    if not result.get("applied"):
        await db.rollback()
        return {
            "success": False,
            "error": str(result.get("code") or "平台本体写入未应用"),
            "blockers": (result.get("blockers") or [])[:10],
            "conflicts": (result.get("conflicts") or [])[:10],
        }
    await db.commit()
    logger.info(
        "platform ontology merged project=%s ontology=%s identities=%s",
        project_id,
        ontology_id,
        len(identities),
    )
    return {
        "success": True,
        "applied": True,
        "message": "平台本体已合并到当前项目",
        "namespace": namespace_value,
        "counts": {
            "merged": len(identities),
            "remote_only": len(diff.get("remote_only") or []),
            "local_only_kept": len(diff.get("local_only") or []),
        },
        "result": result.get("result") or result,
    }


def describe_snapshot(snapshot: dict[str, Any]) -> dict[str, int]:
    """Small summary used by tests and the tool receipt."""

    normalized = normalize_external_snapshot(snapshot)
    return {"classes": len(normalized["classes"]), "relationships": len(normalized["relationships"])}
