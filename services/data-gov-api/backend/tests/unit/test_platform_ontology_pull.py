"""平台本体拉取的纯函数边界：schema 归一化与令牌缓存的过期语义。"""

from services.platform_ontology.client import PlatformOntologyError, normalize_schema_payload
from services.platform_ontology.token_cache import PlatformTokenCache


def _payload(classes, relationships=None):
    return {"success": True, "data": {"classDefs": classes, "relationshipDefs": relationships or {}}}


def test_normalize_keeps_class_and_relationship_definitions():
    snapshot = normalize_schema_payload(_payload(
        [{"name": "customer", "showName": "客户", "attrs": [{"name": "id", "type": "varchar"}]}],
        {"customer_orders": {"from": "customer", "to": "order"}},
    ))
    assert snapshot["classDefs"][0]["name"] == "customer"
    assert snapshot["relationshipDefs"]["customer_orders"]["to"] == "order"


def test_normalize_rejects_empty_platform_ontology():
    try:
        normalize_schema_payload(_payload([]))
    except PlatformOntologyError as exc:
        assert "没有可拉取" in str(exc)
    else:
        raise AssertionError("empty ontology must be reported, not merged")


def test_normalize_rejects_failed_platform_answer():
    try:
        normalize_schema_payload({"success": False, "message": "forbidden"})
    except PlatformOntologyError as exc:
        assert "forbidden" in str(exc)
    else:
        raise AssertionError("platform refusal must surface")


def test_token_cache_returns_value_until_expiry(monkeypatch):
    cache = PlatformTokenCache()
    cache.put("conv-1", "token-value")
    assert cache.get("conv-1") == "token-value"
    assert cache.get("conv-2") == ""


def test_token_cache_expires(monkeypatch):
    cache = PlatformTokenCache()
    cache.put("conv-1", "token-value")
    import services.platform_ontology.token_cache as module

    monkeypatch.setattr(module.time, "time", lambda: 10**12)
    assert cache.get("conv-1") == ""
