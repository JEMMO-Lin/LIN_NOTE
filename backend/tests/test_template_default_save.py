"""默认模板保存与切换回归：覆盖 is_default=true 持久化、显式取消、账号隔离与实际导入解析。"""
import asyncio

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.core.database import async_session_factory
from app.main import app
from app.models.summary_template import SummaryTemplate
from test_api_workflows import create_kb, register_and_login


def create_template(
    client,
    headers,
    name,
    field_name,
    label,
    *,
    style="medium",
    is_default=False,
):
    response = client.post(
        "/api/v1/templates",
        headers=headers,
        json={
            "name": name,
            "description": "默认模板保存回归",
            "fields": [
                {
                    "name": field_name,
                    "label": label,
                    "required": True,
                    "max_length": 300,
                }
            ],
            "default_style": style,
            "is_default": is_default,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def capture_processing(monkeypatch):
    calls = []

    async def capture(content_id, style, template_fields, job_id):
        calls.append(
            {"content_id": content_id, "style": style, "fields": template_fields}
        )

    monkeypatch.setattr("app.api.v1.contents.process_content_with_ai", capture)
    return calls


def read_db_template(template_id):
    async def read():
        async with async_session_factory() as db:
            return await db.get(SummaryTemplate, template_id)

    return asyncio.run(read())


def read_db_defaults(user_id):
    async def read():
        async with async_session_factory() as db:
            rows = await db.scalars(
                select(SummaryTemplate).where(SummaryTemplate.user_id == user_id)
            )
            return {str(row.id): row.is_default for row in rows}

    return asyncio.run(read())


def test_default_template_label_edit_persists_and_import_resolves_without_library_preference(
    client, monkeypatch
):
    headers = register_and_login(client, "default-save-repro")
    created = create_template(
        client,
        headers,
        "学习笔记",
        "legacy",
        "legacy",
        style="detailed",
        is_default=True,
    )
    other = create_template(
        client, headers, "Saved scenario", "summary", "内容摘要", style="medium"
    )
    template_id = created["id"]
    assert client.get(
        f"/api/v1/templates/{template_id}", headers=headers
    ).json()["data"]["is_default"] is True

    # 模拟从相似模板进入后只改字段标签，但编辑器明确提交 is_default=true 的 PATCH。
    edited_fields = [
        {
            "name": "legacy",
            "label": "Edited legacy label",
            "required": True,
            "max_length": 300,
        }
    ]
    patched = client.patch(
        f"/api/v1/templates/{template_id}",
        headers=headers,
        json={
            "name": "学习笔记",
            "description": "",
            "default_style": "detailed",
            "is_default": True,
            "fields": edited_fields,
        },
    )
    assert patched.status_code == 200, patched.text
    patched_data = patched.json()["data"]
    assert patched_data["id"] == template_id
    assert patched_data["is_default"] is True
    assert patched_data["fields"] == edited_fields
    assert patched_data["default_style"] == "detailed"

    # 新会话重读：GET 详情、GET 列表和新数据库会话都必须看到持久化的 true。
    assert client.get(
        f"/api/v1/templates/{template_id}", headers=headers
    ).json()["data"]["is_default"] is True
    listed = client.get("/api/v1/templates", headers=headers).json()["data"]
    by_id = {item["id"]: item for item in listed}
    assert by_id[template_id]["is_default"] is True
    assert by_id[other["id"]]["is_default"] is False
    assert by_id[template_id]["fields"][0]["name"] == "legacy"
    assert by_id[template_id]["fields"][0]["label"] == "Edited legacy label"
    with TestClient(app) as fresh_client:
        fresh_detail = fresh_client.get(
            f"/api/v1/templates/{template_id}", headers=headers
        )
        assert fresh_detail.status_code == 200, fresh_detail.text
        assert fresh_detail.json()["data"]["is_default"] is True
        assert fresh_detail.json()["data"]["fields"] == edited_fields
    db_row = read_db_template(template_id)
    assert db_row is not None and db_row.is_default is True
    assert db_row.fields == edited_fields

    # 重复保存 is_default=true 仍保持 true，且只保留一个默认模板。
    repeated_fields = [
        {
            "name": "legacy",
            "label": "Edited legacy label 2",
            "required": True,
            "max_length": 300,
        }
    ]
    repeated = client.patch(
        f"/api/v1/templates/{template_id}",
        headers=headers,
        json={
            "name": "学习笔记",
            "description": "",
            "default_style": "detailed",
            "is_default": True,
            "fields": repeated_fields,
        },
    )
    assert repeated.status_code == 200, repeated.text
    assert repeated.json()["data"]["is_default"] is True
    assert repeated.json()["data"]["fields"] == repeated_fields
    listed = client.get("/api/v1/templates", headers=headers).json()["data"]
    assert [item["id"] for item in listed if item["is_default"]] == [template_id]
    assert read_db_template(template_id).is_default is True
    defaults = read_db_defaults(created["user_id"])
    assert defaults == {template_id: True, other["id"]: False}

    # 未传 is_default 的 PATCH 保留 true，不改变其他字段与标识。
    unset_fields = [
        {
            "name": "legacy",
            "label": "Edited legacy label without flag",
            "required": True,
            "max_length": 300,
        }
    ]
    unset = client.patch(
        f"/api/v1/templates/{template_id}",
        headers=headers,
        json={"fields": unset_fields},
    )
    assert unset.status_code == 200, unset.text
    assert unset.json()["data"]["is_default"] is True
    assert unset.json()["data"]["fields"] == unset_fields
    assert unset.json()["data"]["default_style"] == "detailed"
    assert client.get(
        f"/api/v1/templates/{template_id}", headers=headers
    ).json()["data"]["is_default"] is True
    assert read_db_template(template_id).is_default is True

    # 无库偏好时真实导入解析：应使用刚保存的默认模板与更新后的字段标签。
    calls = capture_processing(monkeypatch)
    kb = create_kb(client, headers, "无偏好导入库")
    imported = client.post(
        "/api/v1/contents/text",
        headers=headers,
        json={
            "kb_id": kb["id"],
            "title": "无库偏好默认解析",
            "text": "验证无知识库偏好时使用个人默认模板。",
        },
    )
    assert imported.status_code == 200, imported.text
    assert calls[-1]["style"] == "detailed"
    assert calls[-1]["fields"] == unset_fields

    # 显式取消默认按原契约：is_default=false 后没有默认模板，导入回落系统默认。
    cancelled = client.patch(
        f"/api/v1/templates/{template_id}",
        headers=headers,
        json={"is_default": False},
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["data"]["is_default"] is False
    assert read_db_template(template_id).is_default is False
    assert read_db_defaults(created["user_id"]) == {
        template_id: False,
        other["id"]: False,
    }
    fallback = client.post(
        "/api/v1/contents/text",
        headers=headers,
        json={
            "kb_id": kb["id"],
            "title": "取消默认后导入",
            "text": "显式取消默认后使用系统默认整理结构。",
        },
    )
    assert fallback.status_code == 200, fallback.text
    assert calls[-1]["style"] == "medium"
    assert calls[-1]["fields"] is None
    # 取消后再 PATCH 不带 is_default 不会被隐式恢复为默认。
    still_false = client.patch(
        f"/api/v1/templates/{template_id}",
        headers=headers,
        json={"fields": unset_fields},
    )
    assert still_false.status_code == 200, still_false.text
    assert still_false.json()["data"]["is_default"] is False
    assert read_db_template(template_id).is_default is False


def test_switching_default_is_scoped_to_user_and_preserves_preferences_history_and_other_accounts(
    client, monkeypatch
):
    owner = register_and_login(client, "default-switch-owner")
    other = register_and_login(client, "default-switch-other")
    owner_first = create_template(
        client,
        owner,
        "所有者模板一",
        "owner_legacy",
        "旧字段",
        style="brief",
        is_default=True,
    )
    owner_second_fields = [
        {
            "name": "owner_second",
            "label": "第二模板字段",
            "required": True,
            "max_length": 300,
        }
    ]
    owner_second = create_template(
        client,
        owner,
        "所有者模板二",
        "owner_second",
        "第二模板字段",
        style="detailed",
    )
    other_first = create_template(
        client,
        other,
        "其他账号默认",
        "other_legacy",
        "其他旧字段",
        style="brief",
        is_default=True,
    )
    other_second = create_template(
        client, other, "其他账号非默认", "other_second", "其他第二字段"
    )
    kb_preference = client.post(
        "/api/v1/kb",
        headers=owner,
        json={
            "name": "有偏好库",
            "settings": {
                "summary_template_id": owner_first["id"],
                "keep": "yes",
            },
        },
    ).json()["data"]
    kb_no_preference = create_kb(client, owner, "无偏好库")
    calls = capture_processing(monkeypatch)

    historical = client.post(
        "/api/v1/contents/text",
        headers=owner,
        json={
            "kb_id": kb_preference["id"],
            "title": "历史资料",
            "text": "历史资料原文保持不变。",
            "template_id": owner_first["id"],
        },
    )
    assert historical.status_code == 200, historical.text
    content_id = historical.json()["data"]["id"]
    saved_summary = client.patch(
        f"/api/v1/contents/{content_id}",
        headers=owner,
        json={"summary": "历史摘要保持不变"},
    )
    assert saved_summary.status_code == 200, saved_summary.text
    history_snapshot = client.get(
        f"/api/v1/contents/{content_id}", headers=owner
    ).json()
    owner_templates_before = {
        item["id"]: item
        for item in client.get("/api/v1/templates", headers=owner).json()["data"]
    }
    kb_before = client.get(f"/api/v1/kb/{kb_preference['id']}", headers=owner).json()[
        "data"
    ]
    other_templates_before = client.get("/api/v1/templates", headers=other).json()[
        "data"
    ]

    # 切换默认到第二模板，只改 is_default；其他字段标识与旧默认模板内容保持。
    switched = client.patch(
        f"/api/v1/templates/{owner_second['id']}",
        headers=owner,
        json={"is_default": True},
    )
    assert switched.status_code == 200, switched.text
    assert switched.json()["data"]["is_default"] is True

    # 新会话/新请求重读：当前账号仅第二模板为默认，其他账号默认保持不变。
    with TestClient(app) as fresh_client:
        owner_list = fresh_client.get("/api/v1/templates", headers=owner).json()[
            "data"
        ]
        other_list = fresh_client.get("/api/v1/templates", headers=other).json()[
            "data"
        ]
    owner_by_id = {item["id"]: item for item in owner_list}
    assert [item["id"] for item in owner_list if item["is_default"]] == [
        owner_second["id"]
    ]
    assert owner_by_id[owner_first["id"]]["is_default"] is False
    assert owner_by_id[owner_second["id"]]["is_default"] is True
    assert owner_by_id[owner_first["id"]]["fields"] == owner_first["fields"]
    assert owner_by_id[owner_second["id"]]["fields"] == owner_second_fields
    assert owner_by_id[owner_second["id"]]["fields"][0]["name"] == "owner_second"
    assert owner_by_id[owner_first["id"]]["fields"][0]["name"] == "owner_legacy"
    assert other_list == other_templates_before
    assert [item["id"] for item in other_list if item["is_default"]] == [
        other_first["id"]
    ]
    assert read_db_defaults(owner_first["user_id"]) == {
        owner_first["id"]: False,
        owner_second["id"]: True,
    }
    assert read_db_defaults(other_first["user_id"]) == {
        other_first["id"]: True,
        other_second["id"]: False,
    }

    # 知识库偏好、其他 settings 键和历史资料均保持不变。
    assert client.get(f"/api/v1/kb/{kb_preference['id']}", headers=owner).json()[
        "data"
    ] == kb_before
    assert kb_before["settings"] == {
        "summary_template_id": owner_first["id"],
        "keep": "yes",
    }
    assert client.get(f"/api/v1/contents/{content_id}", headers=owner).json() == history_snapshot
    assert owner_templates_before[owner_first["id"]]["fields"] == owner_first["fields"]

    # 有库偏好时仍使用库偏好（旧默认模板），不被个人默认切换覆盖。
    pref_import = client.post(
        "/api/v1/contents/text",
        headers=owner,
        json={
            "kb_id": kb_preference["id"],
            "title": "库偏好解析",
            "text": "验证库偏好优先于切换后的个人默认。",
        },
    )
    assert pref_import.status_code == 200, pref_import.text
    assert calls[-1]["style"] == "brief"
    assert calls[-1]["fields"] == owner_first["fields"]

    # 无库偏好时实际导入解析使用新的个人默认模板及旧字段键。
    default_import = client.post(
        "/api/v1/contents/text",
        headers=owner,
        json={
            "kb_id": kb_no_preference["id"],
            "title": "切换默认后解析",
            "text": "验证无库偏好时使用切换后的个人默认模板。",
        },
    )
    assert default_import.status_code == 200, default_import.text
    assert calls[-1]["style"] == "detailed"
    assert calls[-1]["fields"] == owner_second_fields
