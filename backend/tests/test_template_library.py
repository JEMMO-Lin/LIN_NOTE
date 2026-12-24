"""第四批：按知识库模板偏好与手动/默认优先级回归。"""
import asyncio

from app.core.database import async_session_factory
from app.models.content_item import ContentItem
from app.services.interfaces.content_parser import ParseResult
from test_api_workflows import create_kb, register_and_login


def create_template(client, headers, name, field_name, label, style="medium", is_default=False):
    response = client.post(
        "/api/v1/templates",
        headers=headers,
        json={
            "name": name,
            "fields": [{"name": field_name, "label": label, "required": True, "max_length": 300}],
            "default_style": style,
            "is_default": is_default,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def capture_processing(monkeypatch):
    calls = []

    async def capture(content_id, style, template_fields, job_id):
        calls.append({"content_id": content_id, "style": style, "fields": template_fields})

    monkeypatch.setattr("app.api.v1.contents.process_content_with_ai", capture)
    return calls


def create_kb_with_settings(client, headers, name, settings):
    response = client.post(
        "/api/v1/kb",
        headers=headers,
        json={"name": name, "description": "模板偏好测试", "settings": settings},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def set_content_processed(content_id):
    async def mark():
        async with async_session_factory() as db:
            item = await db.get(ContentItem, content_id)
            item.status = "processed"
            await db.commit()

    asyncio.run(mark())


def test_library_preference_priority_clear_and_other_settings_preserved(client, monkeypatch):
    headers = register_and_login(client, "library-priority")
    kb_a = create_kb_with_settings(
        client, headers, "库 A", {"layout": "grid", "keep_me": True}
    )
    kb_b = create_kb(client, headers, "库 B")
    default = create_template(
        client, headers, "个人默认", "default_only", "默认字段", style="detailed", is_default=True
    )
    library = create_template(
        client, headers, "库偏好模板", "library_only", "库偏好字段", style="brief"
    )
    manual = create_template(
        client, headers, "手动模板", "manual_only", "手动字段", style="medium"
    )
    calls = capture_processing(monkeypatch)

    response = client.patch(
        f"/api/v1/kb/{kb_a['id']}",
        headers=headers,
        json={"summary_template_id": library["id"]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["settings"] == {
        "layout": "grid",
        "keep_me": True,
        "summary_template_id": library["id"],
    }

    def import_text(kb_id, **extra):
        response = client.post(
            "/api/v1/contents/text",
            headers=headers,
            json={
                "kb_id": kb_id,
                "title": "模板优先级资料",
                "text": "用于验证手动选择、知识库偏好和个人默认模板的优先级。",
                **extra,
            },
        )
        assert response.status_code == 200, response.text
        return calls[-1]

    # 2) 无手动模板时使用该库自己的偏好。
    call = import_text(kb_a["id"])
    assert call["style"] == "brief" and call["fields"] == library["fields"]
    # 1) 手动明确选择优先于库偏好，显式详略又优先于模板默认详略。
    call = import_text(kb_a["id"], template_id=manual["id"])
    assert call["style"] == "medium" and call["fields"] == manual["fields"]
    call = import_text(kb_a["id"], template_id=manual["id"], summary_style="detailed")
    assert call["style"] == "detailed" and call["fields"] == manual["fields"]
    # 3) 另一库未设置偏好时保持原有个人默认模板。
    call = import_text(kb_b["id"])
    assert call["style"] == "detailed" and call["fields"] == default["fields"]
    call = import_text(kb_b["id"], template_id=manual["id"])
    assert call["style"] == "medium" and call["fields"] == manual["fields"]

    # 清除库偏好后仅移除偏好键，回落到个人默认。
    response = client.patch(
        f"/api/v1/kb/{kb_a['id']}",
        headers=headers,
        json={"summary_template_id": None},
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["settings"] == {"layout": "grid", "keep_me": True}
    call = import_text(kb_a["id"])
    assert call["style"] == "detailed" and call["fields"] == default["fields"]


def test_library_preference_isolation_stale_notice_and_ownership(client, monkeypatch):
    owner = register_and_login(client, "library-owner")
    other = register_and_login(client, "library-other")
    kb_a = create_kb(client, owner, "所有者库 A")
    kb_b = create_kb(client, owner, "所有者库 B")
    other_kb = create_kb(client, other, "其他账号库")
    owner_default = create_template(
        client, owner, "所有者默认", "owner_default", "所有者默认字段", style="detailed", is_default=True
    )
    owner_a = create_template(client, owner, "库 A 偏好", "owner_a_only", "库 A 字段")
    owner_b = create_template(client, owner, "库 B 偏好", "owner_b_only", "库 B 字段", style="brief")
    other_default = create_template(
        client, other, "其他账号默认", "other_default", "其他账号字段", style="brief", is_default=True
    )
    calls = capture_processing(monkeypatch)

    # 不能把其他账号的模板设为偏好，也不能修改其他账号的知识库。
    assert client.patch(
        f"/api/v1/kb/{kb_a['id']}",
        headers=owner,
        json={"summary_template_id": other_default["id"]},
    ).status_code == 403
    assert client.patch(
        f"/api/v1/kb/{kb_a['id']}",
        headers=other,
        json={"summary_template_id": other_default["id"]},
    ).status_code == 403

    assert client.patch(
        f"/api/v1/kb/{kb_a['id']}", headers=owner, json={"summary_template_id": owner_a["id"]}
    ).status_code == 200
    assert client.patch(
        f"/api/v1/kb/{kb_b['id']}", headers=owner, json={"summary_template_id": owner_b["id"]}
    ).status_code == 200

    def import_text(headers, kb_id, **extra):
        response = client.post(
            "/api/v1/contents/text",
            headers=headers,
            json={
                "kb_id": kb_id,
                "title": "账号与知识库隔离资料",
                "text": "验证不同知识库和不同账号的偏好不会串用。",
                **extra,
            },
        )
        assert response.status_code == 200, response.text
        return calls[-1]

    assert import_text(owner, kb_a["id"])["fields"] == owner_a["fields"]
    assert import_text(owner, kb_b["id"])["fields"] == owner_b["fields"]
    assert import_text(other, other_kb["id"])["fields"] == other_default["fields"]

    # 删除被引用的模板后不静默回退，明确提示偏好失效；手动选择有效模板仍可优先。
    assert client.delete(f"/api/v1/templates/{owner_a['id']}", headers=owner).status_code == 200
    contents_before = client.get(f"/api/v1/contents?kb_id={kb_a['id']}", headers=owner).json()["total"]
    calls_before = len(calls)
    stale = client.post(
        "/api/v1/contents/text",
        headers=owner,
        json={"kb_id": kb_a["id"], "title": "失效偏好", "text": "偏好模板已经删除。"},
    )
    assert stale.status_code == 422
    assert "偏好总结模板已失效" in stale.json()["message"]
    # 失效在写入资料或调度模型前被拦截。
    assert client.get(f"/api/v1/contents?kb_id={kb_a['id']}", headers=owner).json()["total"] == contents_before
    assert len(calls) == calls_before
    call = import_text(owner, kb_a["id"], template_id=owner_b["id"])
    assert call["style"] == "brief" and call["fields"] == owner_b["fields"]

    # 旧数据/异常偏好键同样明确拒绝，清除后回落到当前账号自己的个人默认。
    assert client.patch(
        f"/api/v1/kb/{kb_a['id']}",
        headers=owner,
        json={"settings": {"legacy": "keep", "summary_template_id": "missing-template"}},
    ).status_code == 200
    stale = client.post(
        "/api/v1/contents/text",
        headers=owner,
        json={"kb_id": kb_a["id"], "title": "旧偏好", "text": "旧数据中的失效模板。"},
    )
    assert stale.status_code == 422 and "偏好总结模板已失效" in stale.json()["message"]
    cleared = client.patch(
        f"/api/v1/kb/{kb_a['id']}", headers=owner, json={"summary_template_id": None}
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["data"]["settings"] == {"legacy": "keep"}
    call = import_text(owner, kb_a["id"])
    assert call["style"] == "detailed" and call["fields"] == owner_default["fields"]


def test_all_import_entrypoints_and_reprocess_use_library_preference(client, monkeypatch):
    headers = register_and_login(client, "all-import-preferences")
    kb = create_kb(client, headers, "全入口库")
    default = create_template(
        client, headers, "个人默认", "default_field", "默认字段", style="detailed", is_default=True
    )
    library = create_template(
        client, headers, "库偏好", "library_field", "库偏好字段", style="brief"
    )
    manual = create_template(
        client, headers, "手动选择", "manual_field", "手动字段", style="medium"
    )
    assert client.patch(
        f"/api/v1/kb/{kb['id']}", headers=headers, json={"summary_template_id": library["id"]}
    ).status_code == 200
    calls = capture_processing(monkeypatch)

    class FakeParser:
        async def parse(self, input_data, **kwargs):
            if isinstance(input_data, bytes):
                return ParseResult(title="图片资料", content="OCR 识别正文", source_type="image")
            if isinstance(input_data, dict):
                return ParseResult(
                    title=input_data["title"],
                    content=input_data["text"],
                    source_type="url",
                    source_url=input_data["url"],
                    metadata={"parser": "browser_capture"},
                )
            return ParseResult(
                title="网页资料",
                content="网页解析正文",
                source_type="url",
                source_url=input_data,
            )

    class FakeFactory:
        def get_parser(self, input_data, source_type):
            return FakeParser()

    monkeypatch.setattr("app.api.v1.contents.get_parser_factory", lambda: FakeFactory())

    url_response = client.post(
        "/api/v1/contents/url",
        headers=headers,
        json={
            "kb_id": kb["id"],
            "title": "网页资料",
            "url": "https://example.com/article",
            "collection_topic_id": None,
        },
    )
    assert url_response.status_code == 200, url_response.text
    assert calls[-1]["style"] == "brief" and calls[-1]["fields"] == library["fields"]

    image_response = client.post(
        f"/api/v1/contents/image?kb_id={kb['id']}",
        headers=headers,
        data={"title": "图片资料"},
        files={"file": ("note.png", b"fake-image", "image/png")},
    )
    assert image_response.status_code == 200, image_response.text
    assert calls[-1]["style"] == "brief" and calls[-1]["fields"] == library["fields"]

    browser_response = client.post(
        "/api/v1/contents/browser-capture",
        headers=headers,
        json={
            "kb_id": kb["id"],
            "title": "采集资料",
            "url": "https://example.com/captured",
            "text": "浏览器确认过的正文",
            "page_type": "article",
            "image_urls": [],
        },
    )
    assert browser_response.status_code == 200, browser_response.text
    assert calls[-1]["style"] == "brief" and calls[-1]["fields"] == library["fields"]

    text_response = client.post(
        "/api/v1/contents/text",
        headers=headers,
        json={"kb_id": kb["id"], "title": "文本资料", "text": "文本正文"},
    )
    assert text_response.status_code == 200, text_response.text
    content_id = text_response.json()["data"]["id"]
    assert calls[-1]["style"] == "brief" and calls[-1]["fields"] == library["fields"]

    # 重新整理（不传模板）按知识库偏好而非个人默认。
    set_content_processed(content_id)
    reprocess = client.post(
        f"/api/v1/contents/{content_id}/process", headers=headers, json={}
    )
    assert reprocess.status_code == 200, reprocess.text
    assert calls[-1]["style"] == "brief" and calls[-1]["fields"] == library["fields"]

    # 重新整理显式手动模板优先于库偏好，显式详略优先于模板默认。
    set_content_processed(content_id)
    reprocess = client.post(
        f"/api/v1/contents/{content_id}/process",
        headers=headers,
        json={"template_id": manual["id"], "summary_style": "detailed"},
    )
    assert reprocess.status_code == 200, reprocess.text
    assert calls[-1]["style"] == "detailed" and calls[-1]["fields"] == manual["fields"]

    # 修改原文自动重新整理也沿用库偏好。
    set_content_processed(content_id)
    edited = client.patch(
        f"/api/v1/contents/{content_id}",
        headers=headers,
        json={"original_text": "修改后的原文"},
    )
    assert edited.status_code == 200, edited.text
    assert calls[-1]["style"] == "brief" and calls[-1]["fields"] == library["fields"]

    # 库偏好失效时所有入口都在创建资料和调度模型前返回明确 422，且不改写已有资料。
    assert client.patch(
        f"/api/v1/kb/{kb['id']}",
        headers=headers,
        json={"settings": {"summary_template_id": "missing-template"}},
    ).status_code == 200
    total_before = client.get(f"/api/v1/contents?kb_id={kb['id']}", headers=headers).json()["total"]
    calls_before = len(calls)
    stale_requests = [
        (
            "/api/v1/contents/text",
            {
                "json": {"kb_id": kb["id"], "title": "失效文本", "text": "不应创建资料。"},
            },
        ),
        (
            "/api/v1/contents/url",
            {
                "json": {
                    "kb_id": kb["id"],
                    "title": "失效网页",
                    "url": "https://example.com/stale",
                    "collection_topic_id": None,
                },
            },
        ),
        (
            f"/api/v1/contents/image?kb_id={kb['id']}",
            {
                "data": {"title": "失效图片"},
                "files": {"file": ("stale.png", b"fake-image", "image/png")},
            },
        ),
        (
            "/api/v1/contents/browser-capture",
            {
                "json": {
                    "kb_id": kb["id"],
                    "title": "失效采集",
                    "url": "https://example.com/stale-capture",
                    "text": "不应创建采集资料。",
                },
            },
        ),
    ]
    for path, kwargs in stale_requests:
        stale = client.post(path, headers=headers, **kwargs)
        assert stale.status_code == 422, stale.text
        assert "偏好总结模板已失效" in stale.json()["message"]
    assert client.get(f"/api/v1/contents?kb_id={kb['id']}", headers=headers).json()["total"] == total_before
    assert len(calls) == calls_before
    set_content_processed(content_id)
    stale_process = client.post(
        f"/api/v1/contents/{content_id}/process", headers=headers, json={}
    )
    assert stale_process.status_code == 422
    assert "偏好总结模板已失效" in stale_process.json()["message"]
    assert len(calls) == calls_before

    # 清除偏好后各入口回到个人默认。
    assert client.patch(
        f"/api/v1/kb/{kb['id']}", headers=headers, json={"summary_template_id": None}
    ).status_code == 200
    fallback = client.post(
        "/api/v1/contents/text",
        headers=headers,
        json={"kb_id": kb["id"], "title": "清除后文本", "text": "再次导入验证默认模板。"},
    )
    assert fallback.status_code == 200, fallback.text
    assert calls[-1]["style"] == "detailed" and calls[-1]["fields"] == default["fields"]
