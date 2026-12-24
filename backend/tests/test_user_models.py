import asyncio
import io
import json
from zipfile import ZipFile
from cryptography.fernet import Fernet
from sqlalchemy import select
from app.core.config import settings
from app.core.database import async_session_factory
from app.models.user import User
from app.models.user_model_config import UserModelConfig
from app.models.content_item import ContentItem
from app.services.user_model_service import get_user_llm_router
from app.services.interfaces.llm_router import LLMResponse, TaskType
from app.workers.tasks import _process_content
from test_api_workflows import create_kb, register_and_login


def configure(client, monkeypatch, headers, key="test-key-unique-A"):
    monkeypatch.setattr(
        settings,
        "user_model_master_key",
        settings.user_model_master_key or Fernet.generate_key().decode(),
    )
    monkeypatch.setattr(
        settings, "trusted_model_base_urls", ["https://model.example/v1"]
    )
    payload = {
        "name": "Personal",
        "provider": "custom",
        "model": "user-model",
        "base_url": "https://model.example/v1",
        "api_key": key,
    }
    response = client.post("/api/v1/user-models", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    return response.json()["data"], payload


def test_keys_are_encrypted_scoped_masked_and_never_exported(client, monkeypatch):
    first = register_and_login(client, "model-owner")
    row, payload = configure(client, monkeypatch, first)
    second = register_and_login(client, "model-other")
    public = client.get("/api/v1/user-models", headers=first).json()["data"]
    assert public["selected"] == row["id"] and payload["api_key"] not in str(public)
    assert "encrypted_key" not in str(public) and row["has_key"]

    async def stored():
        async with async_session_factory() as db:
            value = await db.get(UserModelConfig, row["id"])
            assert value.encrypted_key != payload["api_key"]
            assert (
                Fernet(settings.user_model_master_key.encode())
                .decrypt(value.encrypted_key.encode())
                .decode()
                == payload["api_key"]
            )

    asyncio.run(stored())
    for method, path, data in [
        ("POST", f"/{row['id']}/test", {}),
        ("DELETE", f"/{row['id']}/key", None),
        ("POST", "/selection", {"config_id": row["id"]}),
    ]:
        assert (
            client.request(
                method, "/api/v1/user-models" + path, headers=second, json=data
            ).status_code
            == 404
        )
    payload.update(api_key="", expected_version=row["version"], set_default=False)
    changed = client.patch(
        f"/api/v1/user-models/{row['id']}", headers=first, json=payload
    )
    assert changed.status_code == 200 and changed.json()["data"]["has_key"]
    assert (
        client.patch(
            f"/api/v1/user-models/{row['id']}", headers=first, json=payload
        ).status_code
        == 409
    )
    kb = create_kb(client, first)
    response = client.post(
        "/api/v1/exports",
        headers=first,
        json={"kb_ids": [kb["id"]], "include_original": True, "include_history": True},
    )
    with ZipFile(io.BytesIO(response.content)) as archive:
        text = "".join(archive.read(name).decode() for name in archive.namelist())
        assert "encrypted_key" not in text and "test-key-unique-A" not in text


def test_two_users_use_their_credentials_in_http_and_background_tasks(
    client, monkeypatch
):
    seen = []

    async def complete(self, model, messages, **kwargs):
        seen.append((self.api_key, model))
        result = {
            "main_topic": "Concept",
            "distilled_text": "Useful knowledge explanation.",
            "summary": "Structured summary",
            "key_information": [],
            "removed_noise_types": [],
            "points": [
                {
                    "title": "Independent concept",
                    "content": "A complete explanation.",
                    "tags": ["concept"],
                }
            ],
        }
        return LLMResponse(json.dumps(result), model, {})

    monkeypatch.setattr(
        "app.infrastructure.llm.providers.openai_provider.OpenAICompatibleProvider.chat_completion",
        complete,
    )
    first = register_and_login(client, "route-first")
    row1, _ = configure(client, monkeypatch, first, "credential-first-unique")
    second = register_and_login(client, "route-second")
    row2, _ = configure(client, monkeypatch, second, "credential-second-unique")
    for headers, row, expected in [
        (first, row1, "credential-first-unique"),
        (second, row2, "credential-second-unique"),
    ]:
        assert (
            client.post("/api/v1/llm/test", headers=headers, json={}).json()["code"]
            == "OK"
        )
        assert client.post(
            f"/api/v1/user-models/{row['id']}/test", headers=headers
        ).json()["data"]["connected"]
        kb = create_kb(client, headers)

        async def process():
            async with async_session_factory() as db:
                item = ContentItem(
                    kb_id=kb["id"],
                    title="Worker material",
                    original_text="Useful original evidence.",
                    source_type="text",
                    status="pending",
                )
                db.add(item)
                await db.commit()
                content_id = str(item.id)
            await _process_content(content_id)
            async with async_session_factory() as db:
                item = await db.get(ContentItem, content_id)
                assert item.summary == "Structured summary"

        start = len(seen)
        asyncio.run(process())
        assert len(seen) > start and {key for key, _ in seen[start:]} == {expected}
    assert {key for key, _ in seen} == {
        "credential-first-unique",
        "credential-second-unique",
    }


def test_key_revocation_and_failure_never_use_paid_deployment_fallback(
    client, monkeypatch
):
    headers = register_and_login(client, "revocation")
    row, _ = configure(client, monkeypatch, headers)
    uid = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]

    async def router():
        async with async_session_factory() as db:
            return await get_user_llm_router(db, uid)

    retained = asyncio.run(router())

    async def broken(*args, **kwargs):
        raise RuntimeError("test-key-unique-A secret provider error")

    monkeypatch.setattr(
        "app.infrastructure.llm.providers.openai_provider.OpenAICompatibleProvider.chat_completion",
        broken,
    )
    response = client.post(f"/api/v1/user-models/{row['id']}/test", headers=headers)
    assert response.status_code == 502 and "test-key-unique-A" not in response.text
    assert (
        client.delete(
            f"/api/v1/user-models/{row['id']}/key", headers=headers
        ).status_code
        == 200
    )

    async def revoked():
        import pytest
        from app.core.exceptions import AppException

        with pytest.raises(AppException):
            await retained.complete("test", TaskType.ANSWER)

    asyncio.run(revoked())
    assert (
        client.get("/api/v1/user-models", headers=headers).json()["data"]["selected"]
        == row["id"]
    )
    assert (
        client.delete(f"/api/v1/user-models/{row['id']}", headers=headers).status_code
        == 200
    )
    assert (
        client.get("/api/v1/user-models", headers=headers).json()["data"]["selected"]
        == "none"
    )


def test_master_key_missing_and_private_addresses_are_rejected(client, monkeypatch):
    headers = register_and_login(client, "secure-model")
    monkeypatch.setattr(settings, "user_model_master_key", "")
    monkeypatch.setattr(
        settings, "trusted_model_base_urls", ["https://model.example/v1"]
    )
    payload = {
        "name": "Secure",
        "provider": "custom",
        "model": "test",
        "base_url": "https://model.example/v1",
        "api_key": "hidden-test-secret",
    }
    response = client.post("/api/v1/user-models", headers=headers, json=payload)
    assert response.status_code == 422 and "hidden-test-secret" not in response.text
    monkeypatch.setattr(
        settings, "user_model_master_key", Fernet.generate_key().decode()
    )
    for url in [
        "http://127.0.0.1/v1",
        "http://169.254.169.254/v1",
        "https://user:pass@example.com/v1",
        "https://example.com/v1?key=secret",
    ]:
        payload["base_url"] = url
        assert (
            client.post(
                "/api/v1/user-models", headers=headers, json=payload
            ).status_code
            == 422
        )
    payload.update(provider="invalid", api_key="never-return-this")
    assert (
        "never-return-this"
        not in client.post("/api/v1/user-models", headers=headers, json=payload).text
    )


def test_draft_model_test_is_explicit_private_and_never_reuses_key_across_provider_or_address(
    client, monkeypatch, caplog
):
    from app.infrastructure.llm.providers.openai_provider import (
        OpenAICompatibleProvider,
    )

    headers = register_and_login(client, "draft-model")
    trusted = [
        "https://draft.example/v1",
        "https://model.example/v1",
        "https://other.example/v1",
    ]
    monkeypatch.setattr(settings, "user_model_master_key", "")
    monkeypatch.setattr(settings, "trusted_model_base_urls", trusted)
    seen = []

    async def complete(self, model, messages, **kwargs):
        seen.append((self.provider_name, self.base_url.rstrip("/"), self.api_key, model))
        return LLMResponse("OK", model, {})

    monkeypatch.setattr(
        OpenAICompatibleProvider, "chat_completion", complete
    )
    secret = "draft-secret-should-not-leak"
    draft = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "custom",
            "model": "draft-model",
            "base_url": "https://draft.example/v1",
            "api_key": secret,
        },
    )
    assert draft.status_code == 200, draft.text
    assert draft.json()["data"] == {
        "provider": "custom",
        "model": "draft-model",
        "connected": True,
        "used_saved_key": False,
    }
    assert secret not in draft.text
    assert seen[-1] == ("custom", "https://draft.example/v1", secret, "draft-model")
    public = client.get("/api/v1/user-models", headers=headers).json()["data"]
    assert public["configs"] == [] and public["selected"] == "none"

    async def broken(self, model, messages, **kwargs):
        raise RuntimeError(f"provider failed with {self.api_key}")

    monkeypatch.setattr(
        OpenAICompatibleProvider, "chat_completion", broken
    )
    failed = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "custom",
            "model": "draft-model",
            "base_url": "https://draft.example/v1",
            "api_key": secret,
        },
    )
    assert failed.status_code == 502
    assert secret not in failed.text and "provider failed" not in failed.text
    assert "输入内容已保留" in failed.text
    assert secret not in caplog.text
    invalid = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "invalid",
            "model": "draft-model",
            "api_key": "never-return-this-draft",
        },
    )
    assert invalid.status_code == 422
    assert "never-return-this-draft" not in invalid.text

    monkeypatch.setattr(
        OpenAICompatibleProvider, "chat_completion", complete
    )
    row, _ = configure(client, monkeypatch, headers, key=secret)
    seen.clear()
    reused = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "custom",
            "model": "other-model",
            "base_url": "https://model.example/v1",
            "api_key": "",
            "config_id": row["id"],
        },
    )
    assert reused.status_code == 200, reused.text
    assert reused.json()["data"]["used_saved_key"] is True
    assert seen[-1] == (
        "custom",
        "https://model.example/v1",
        secret,
        "other-model",
    )
    public = client.get("/api/v1/user-models", headers=headers).json()["data"]
    assert len(public["configs"]) == 1 and public["selected"] == row["id"]
    assert secret not in str(public)

    seen.clear()
    changed_provider = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "openai",
            "model": "gpt-4o-mini",
            "api_key": "",
            "config_id": row["id"],
        },
    )
    assert changed_provider.status_code == 422
    assert seen == []
    monkeypatch.setattr(settings, "trusted_model_base_urls", trusted)
    changed_address = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "custom",
            "model": "other-model",
            "base_url": "https://other.example/v1",
            "api_key": "",
            "config_id": row["id"],
        },
    )
    assert changed_address.status_code == 422
    assert seen == []

    fresh_key = "fresh-draft-key"
    changed_with_key = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "custom",
            "model": "fresh-model",
            "base_url": "https://other.example/v1",
            "api_key": fresh_key,
            "config_id": row["id"],
        },
    )
    assert changed_with_key.status_code == 200, changed_with_key.text
    assert seen[-1] == (
        "custom",
        "https://other.example/v1",
        fresh_key,
        "fresh-model",
    )
    assert fresh_key not in changed_with_key.text

    for changed_payload in [
        {
            "name": row["name"],
            "provider": "openai",
            "model": "gpt-4o-mini",
            "base_url": "https://model.example/v1",
            "api_key": "",
            "expected_version": row["version"],
            "set_default": False,
        },
        {
            "name": row["name"],
            "provider": "custom",
            "model": row["model"],
            "base_url": "https://other.example/v1",
            "api_key": "",
            "expected_version": row["version"],
            "set_default": False,
        },
    ]:
        changed_save = client.patch(
            f"/api/v1/user-models/{row['id']}",
            headers=headers,
            json=changed_payload,
        )
        assert changed_save.status_code == 422
        assert secret not in changed_save.text
    public = client.get("/api/v1/user-models", headers=headers).json()["data"]
    assert public["configs"][0]["provider"] == "custom"
    assert public["configs"][0]["base_url"] == "https://model.example/v1"
    assert public["configs"][0]["version"] == row["version"]

    other_headers = register_and_login(client, "draft-model-other")
    seen.clear()
    foreign = client.post(
        "/api/v1/user-models/test",
        headers=other_headers,
        json={
            "provider": "custom",
            "model": "foreign-model",
            "base_url": "https://model.example/v1",
            "api_key": "",
            "config_id": row["id"],
        },
    )
    assert foreign.status_code == 404
    assert seen == []

    assert (
        client.delete(
            f"/api/v1/user-models/{row['id']}/key", headers=headers
        ).status_code
        == 200
    )
    seen.clear()
    no_key = client.post(
        "/api/v1/user-models/test",
        headers=headers,
        json={
            "provider": "custom",
            "model": "other-model",
            "base_url": "https://model.example/v1",
            "api_key": "",
            "config_id": row["id"],
        },
    )
    assert no_key.status_code == 422
    assert seen == []
