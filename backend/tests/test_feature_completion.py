"""Regression coverage for account recovery and existing feature integration."""
import asyncio
import os
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest

from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.models.knowledge_point import KnowledgePoint
from app.models.merge_history import MergeHistory
from app.models.wiki_entry import WikiEntry
from app.services.wiki_service import normalize_question, question_hash
from test_api_workflows import create_kb, register_and_login


def test_password_change_revokes_old_sessions(client):
    headers = register_and_login(client, "password")
    response = client.post(
        "/api/v1/auth/password", headers=headers,
        json={"current_password": "incorrect", "new_password": "new-secret123"},
    )
    assert response.status_code == 422
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 200
    response = client.post(
        "/api/v1/auth/password", headers=headers,
        json={"current_password": "secret123", "new_password": "new-secret123"},
    )
    assert response.status_code == 200, response.text
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 401
    assert client.post("/api/v1/auth/login", json={
        "email": "user-password@example.com", "password": "secret123",
    }).status_code == 401
    assert client.post("/api/v1/auth/login", json={
        "email": "user-password@example.com", "password": "new-secret123",
    }).status_code == 200


def test_registration_rejects_passwords_that_would_be_truncated(client):
    response = client.post("/api/v1/auth/register", json={
        "username": "long-password", "email": "long-password@example.com", "password": "密" * 25,
    })
    assert response.status_code == 422


def test_admin_password_reset(client):
    headers = register_and_login(client, "recovery")

    async def reset():
        from app.services.auth_service import AuthService
        async with async_session_factory() as db:
            await AuthService(db).reset_password("user-recovery@example.com", "reset-secret123")
            await db.commit()

    asyncio.run(reset())
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 401
    assert client.post("/api/v1/auth/login", json={
        "email": "user-recovery@example.com", "password": "reset-secret123",
    }).status_code == 200


def test_default_template_used_without_explicit_selection(client, monkeypatch):
    headers = register_and_login(client, "default-template")
    kb = create_kb(client, headers)
    fields = [{"name": "methods", "label": "方法", "required": True, "max_length": 500}]
    client.post("/api/v1/templates", headers=headers, json={
        "name": "默认模板", "fields": fields, "is_default": True, "default_style": "detailed",
    })
    captured = {}

    async def capture(content_id, style, template_fields, job_id):
        captured.update(style=style, fields=template_fields)

    monkeypatch.setattr("app.api.v1.contents.process_content_with_ai", capture)
    response = client.post("/api/v1/contents/text", headers=headers, json={"title": "Regression material",
        "kb_id": kb["id"], "text": "默认模板应对所有入口生效。",
    })
    assert response.status_code == 200, response.text
    assert captured == {"style": "detailed", "fields": fields}


def test_stats_and_pagination_include_more_than_fifty_items(client):
    headers = register_and_login(client, "pagination")
    kb = create_kb(client, headers)

    async def seed():
        async with async_session_factory() as db:
            db.add_all([ContentItem(
                kb_id=kb["id"], title=f"内容 {i:02d}", original_text="知识内容",
                source_type="text", status="processed",
            ) for i in range(55)])
            await db.commit()

    asyncio.run(seed())
    page = client.get(f"/api/v1/contents?kb_id={kb['id']}&page=7&page_size=8&sort_by=title", headers=headers)
    assert page.json()["total"] == 55
    assert len(page.json()["data"]) == 7
    assert page.json()["data"][-1]["title"] == "内容 54"
    stats = client.get(f"/api/v1/kb/{kb['id']}/stats", headers=headers).json()["data"]
    assert stats["content_count"] == 55
    assert sum(day["count"] for day in stats["daily_growth"]) == 55


def test_template_update_rejects_duplicate_fields(client):
    headers = register_and_login(client, "template-validation")
    field = {"name": "summary", "label": "摘要"}
    template = client.post("/api/v1/templates", headers=headers, json={
        "name": "模板", "fields": [field],
    }).json()["data"]
    response = client.patch(f"/api/v1/templates/{template['id']}", headers=headers, json={"fields": [field, field]})
    assert response.status_code == 422


def test_edit_original_starts_processing_and_cannot_overlap_active_job(client, monkeypatch):
    headers = register_and_login(client, "edit-original")
    kb = create_kb(client, headers)

    async def seed():
        async with async_session_factory() as db:
            item = ContentItem(kb_id=kb["id"], title="旧标题", original_text="旧原文", source_type="text", status="processed")
            db.add(item)
            await db.commit()
            return str(item.id)

    content_id = asyncio.run(seed())
    seen = {}

    async def capture(content_id, style, fields, job_id):
        async with async_session_factory() as db:
            item = await db.get(ContentItem, content_id)
            seen.update(text=item.original_text, job_id=item.metadata_json["processing_job_id"])

    monkeypatch.setattr("app.api.v1.contents.process_content_with_ai", capture)
    response = client.patch(f"/api/v1/contents/{content_id}", headers=headers, json={"original_text": "新的原文"})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["status"] == "pending"
    assert seen["text"] == "新的原文"
    assert seen["job_id"]
    response = client.patch(f"/api/v1/contents/{content_id}", headers=headers, json={"original_text": "再次修改"})
    assert response.status_code == 422


def test_wiki_management_and_knowledge_point_edit(client):
    headers = register_and_login(client, "manage-wiki")
    kb = create_kb(client, headers)
    user_id = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]

    async def seed():
        async with async_session_factory() as db:
            item = ContentItem(kb_id=kb["id"], title="原文", original_text="知识正文", distilled_text="蒸馏知识", source_type="text", status="processed")
            db.add(item)
            await db.flush()
            point = KnowledgePoint(kb_id=kb["id"], content_id=item.id, title="知识点", content="旧正文")
            db.add(point)
            await db.flush()
            source = {
                "point_id": str(point.id),
                "title": point.title,
                "content": point.content,
                "score": 0.9,
                "content_id": str(item.id),
                "kb_id": kb["id"],
            }
            entries = [WikiEntry(
                user_id=user_id, kb_id=kb["id"], scope_key=kb["id"], question=question,
                normalized_question=normalize_question(question), question_hash=question_hash(normalize_question(question)),
                answer="旧答案", sources=[source], ask_count=5,
            ) for question in ["问题一", "问题二"]]
            db.add_all(entries)
            await db.commit()
            return str(point.id), str(entries[0].id), str(entries[1].id)

    point_id, entry_id, second_entry_id = asyncio.run(seed())
    response = client.patch(f"/api/v1/wiki/{entry_id}", headers=headers, json={"answer": "新答案", "is_published": True})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["answer"] == "新答案"
    response = client.patch(f"/api/v1/wiki/{entry_id}", headers=headers, json={"question": "问题二"})
    assert response.status_code == 422
    assert client.patch(f"/api/v1/wiki/{entry_id}", headers=headers, json={"is_published": False}).status_code == 200
    response = client.patch(f"/api/v1/points/{point_id}", headers=headers, json={"content": "更新知识点", "expected_version": 0})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["content"] == "更新知识点"
    # Invalidated entries cannot be republished directly without a fresh answer.
    blocked = client.patch(
        f"/api/v1/wiki/{second_entry_id}", headers=headers,
        json={"answer": "手动答案", "is_published": True},
    )
    assert blocked.status_code == 422, blocked.text
    outsider = register_and_login(client, "manage-wiki-outsider")
    assert client.delete(f"/api/v1/wiki/{entry_id}", headers=outsider).status_code == 403
    assert client.delete(f"/api/v1/wiki/{entry_id}", headers=headers).status_code == 200


def test_token_version_migration_preserves_existing_accounts(tmp_path):
    database = tmp_path / "migration.db"
    environment = {**os.environ, "DATABASE_URL": f"sqlite+aiosqlite:///{database.as_posix()}"}

    def migrate(*arguments):
        result = subprocess.run(
            [sys.executable, "-m", "alembic", "-c", "alembic.ini", *arguments],
            cwd=Path(__file__).resolve().parents[1], env=environment, capture_output=True,
        )
        assert result.returncode == 0, result.stderr.decode("utf-8", errors="replace")

    migrate("upgrade", "f72c8e4a1d39")
    with sqlite3.connect(database) as connection:
        connection.execute("INSERT INTO users (id, username, email, hashed_password, is_active) VALUES (?, ?, ?, ?, ?)",
                           ("12345678-1234-1234-1234-123456789abc", "existing", "existing@example.com", "existing-hash", True))
    migrate("upgrade", "head")
    with sqlite3.connect(database) as connection:
        assert connection.execute("SELECT username, hashed_password, token_version FROM users").fetchone() == ("existing", "existing-hash", 0)
    migrate("downgrade", "f72c8e4a1d39")
    migrate("upgrade", "head")


@pytest.mark.parametrize("delete_library", [False, True])
def test_delete_merged_content_and_knowledge_base(client, delete_library):
    headers = register_and_login(client, "delete-merge")
    kb = create_kb(client, headers)
    user_id = client.get("/api/v1/auth/me", headers=headers).json()["data"]["id"]

    async def seed():
        async with async_session_factory() as db:
            target = ContentItem(kb_id=kb["id"], title="合并结果", original_text="目标原文", source_type="text", status="processed")
            db.add(target)
            await db.flush()
            source = ContentItem(kb_id=kb["id"], title="来源", original_text="来源原文", source_type="text", status="processed", merge_status="merged", merged_into_id=target.id)
            db.add(source)
            await db.flush()
            db.add(MergeHistory(user_id=user_id, kb_id=kb["id"], target_id=target.id, merged_result_id=target.id, source_ids=[str(source.id)], source_titles=[source.title]))
            await db.commit()
            return str(target.id), str(source.id)

    target_id, source_id = asyncio.run(seed())
    endpoint = f"/api/v1/kb/{kb['id']}" if delete_library else f"/api/v1/contents/{target_id}"
    response = client.delete(endpoint, headers=headers)
    assert response.status_code == 200, response.text
    if delete_library:
        assert client.get(f"/api/v1/contents/{source_id}", headers=headers).status_code == 404
    else:
        source = client.get(f"/api/v1/contents/{source_id}", headers=headers).json()["data"]
        assert source["merge_status"] == "active"
        assert source["original_text"] == "来源原文"
        assert client.get(f"/api/v1/merge/history/list?kb_id={kb['id']}", headers=headers).json()["total"] == 0
