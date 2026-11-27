import asyncio
import importlib.util
from pathlib import Path

import httpx
import pytest
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy import select
from app.core.database import async_session_factory
from app.models.user_model_config import UserModelConfig
from app.infrastructure.llm.router import (
    get_deployment_embedding_router,
    embedding_profile,
)
from app.core.config import settings
from test_api_workflows import register_and_login
from test_user_models import configure


def test_redirect_does_not_forward_user_credentials_to_another_host(
    client, monkeypatch, caplog
):
    headers = register_and_login(client, "redirect-key")
    row, _ = configure(client, monkeypatch, headers)
    requests = []

    def redirect(request):
        requests.append(str(request.url))
        return httpx.Response(
            302, headers={"Location": "http://127.0.0.1/admin"}, request=request
        )

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: real_client(transport=httpx.MockTransport(redirect), **kwargs),
    )
    response = client.post(f"/api/v1/user-models/{row['id']}/test", headers=headers)
    assert response.status_code == 502
    assert requests and set(requests) == {"https://model.example/v1/chat/completions"}
    assert "test-key-unique-A" not in response.text + caplog.text


def test_offline_master_rotation_and_failure_are_atomic(client, monkeypatch):
    headers = register_and_login(client, "rotate-key")
    row, _ = configure(client, monkeypatch, headers)
    old = settings.user_model_master_key
    new = Fernet.generate_key().decode()
    monkeypatch.setenv("OLD_USER_MODEL_MASTER_KEY", old)
    monkeypatch.setenv("NEW_USER_MODEL_MASTER_KEY", new)
    spec = importlib.util.spec_from_file_location(
        "rotate_models",
        Path(__file__).parents[1] / "scripts/rotate_model_master_key.py",
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    asyncio.run(module.main())

    async def encrypted():
        async with async_session_factory() as db:
            return (await db.get(UserModelConfig, row["id"])).encrypted_key

    value = asyncio.run(encrypted())
    assert Fernet(new.encode()).decrypt(value.encode()).decode() == "test-key-unique-A"
    with pytest.raises(InvalidToken):
        Fernet(old.encode()).decrypt(value.encode())
    with pytest.raises(InvalidToken):
        asyncio.run(module.main())
    assert asyncio.run(encrypted()) == value


def test_embedding_strategy_is_fixed_and_never_uses_chat_provider_fallback(monkeypatch):
    from app.infrastructure.llm.providers import get_provider_registry

    registry = get_provider_registry()
    monkeypatch.setattr(settings, "embedding_provider", "fixed-test")
    calls = []

    class Fixed:
        base_url = "https://embedding.example/v1"

        def is_available(self):
            return True

        async def embedding(self, model, text):
            calls.append((model, text))
            return [0.1, 0.2]

    monkeypatch.setitem(registry._providers, "fixed-test", Fixed())
    monkeypatch.setattr(settings, "llm_embedding_model", "fixed-embedding")
    vector = asyncio.run(get_deployment_embedding_router().embed("evidence"))
    assert vector == [0.1, 0.2] and calls == [("fixed-embedding", "evidence")]
    profile = embedding_profile(2)
    monkeypatch.setattr(settings, "embedding_index_version", "changed")
    assert embedding_profile(2) != profile
    monkeypatch.setattr(settings, "embedding_dimensions", 3)
    with pytest.raises(ValueError):
        asyncio.run(get_deployment_embedding_router().embed("evidence"))
    monkeypatch.setattr(settings, "embedding_provider", "unavailable")
    with pytest.raises(NotImplementedError):
        asyncio.run(get_deployment_embedding_router().embed("evidence"))
