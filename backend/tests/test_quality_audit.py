import asyncio
import builtins
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

from sqlalchemy import func, select
from sqlalchemy.engine import make_url

from app.core.config import settings
from app.core.database import async_session_factory
from app.core.exceptions import NotFoundError, PermissionError, ValidationError
from app.models.content_item import ContentItem
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import (
    KnowledgeTag,
    OrganizationJob,
    PointTag,
    TopicNode,
    TopicPointLink,
)
from app.models.user import User
from app.models.wiki_entry import WikiEntry
from app.services.quality_audit_service import evaluate_quality_audit


def qhash(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def make_user(username, email):
    return User(username=username, email=email, hashed_password="test-only")


def make_kb(user_id, name, tree_version=0):
    return KnowledgeBase(user_id=user_id, name=name, tree_version=tree_version)


def make_content(kb_id, title, distilled_text="提纯正文", *, merge_status="active", method="llm"):
    return ContentItem(
        kb_id=kb_id,
        title=title,
        original_text=f"{title} 原文",
        distilled_text=distilled_text,
        source_type="text",
        status="processed",
        merge_status=merge_status,
        extracted_knowledge={
            "distillation": {"method": method}
        } if method is not None else None,
    )


def make_point(kb_id, content_id, title, content, *, extraction_source="llm", archived=False):
    return KnowledgePoint(
        kb_id=kb_id,
        content_id=content_id,
        title=title,
        content=content,
        extraction_source=extraction_source,
        archived=archived,
    )


def make_wiki(
    user_id,
    kb_id,
    marker,
    answer,
    sources,
    *,
    ask_count=1,
    is_published=False,
    query_scope=None,
):
    question = f"问题-{marker}"
    scope = query_scope if query_scope is not None else {}
    scope_key = kb_id if not scope else hashlib.sha256(
        json.dumps(scope, sort_keys=True).encode()
    ).hexdigest()[:32]
    if scope_key is None:
        scope_key = "__all__"
    return WikiEntry(
        user_id=user_id,
        kb_id=kb_id,
        scope_key=scope_key,
        query_scope=scope,
        question=question,
        normalized_question=question.casefold(),
        question_hash=qhash(question),
        answer=answer,
        sources=sources,
        ask_count=ask_count,
        is_published=is_published,
    )


def make_job(user_id, kb_id, request_key, kind, status, scope, *, input_version=0):
    return OrganizationJob(
        user_id=user_id,
        kb_id=kb_id,
        request_key=request_key,
        kind=kind,
        status=status,
        scope=scope,
        input_version=input_version,
        progress=100,
    )


def test_quality_audit_comprehensive_metrics_and_redaction():
    async def seed_and_run():
        async with async_session_factory() as db:
            owner = make_user("quality-owner", "quality-owner@example.com")
            outsider = make_user("quality-outsider", "quality-outsider@example.com")
            db.add_all([owner, outsider])
            await db.flush()
            owner_id = str(owner.id)
            outsider_id = str(outsider.id)

            other_kb = make_kb(owner_id, "其他库", tree_version=0)
            target_kb = make_kb(owner_id, "目标质量库", tree_version=2)
            db.add_all([other_kb, target_kb])
            await db.flush()
            other_kb_id = str(other_kb.id)
            kb_id = str(target_kb.id)

            m_llm = make_content(kb_id, "合成资料一", "提纯正文一", method="llm")
            m_local = make_content(kb_id, "合成资料二", "", method="local_fallback")
            m_inactive = make_content(kb_id, "已合并资料", "x", merge_status="merged", method=None)
            m_other = make_content(other_kb_id, "其他库资料", "其他库提纯", method="llm")
            db.add_all([m_llm, m_local, m_inactive, m_other])
            await db.flush()

            points = [
                make_point(
                    kb_id, m_llm.id, "配色原则",
                    "配色原则：根据色相环选择相对色相并控制面积比例。",
                    extraction_source="llm",
                ),
                make_point(
                    kb_id, m_local.id, "知识点 1", "知识点 1",
                    extraction_source="local",
                ),
                make_point(
                    kb_id, m_llm.id, "配色", "配色：先确定主色，再选择辅助色。",
                    extraction_source="llm",
                ),
                make_point(
                    kb_id, m_local.id, "色卡重题", "另一段独立说明",
                    extraction_source="legacy",
                ),
                make_point(
                    kb_id, m_other.id, "色卡重题 ", "来自其他库来源的条目",
                    extraction_source="",
                ),
                make_point(
                    kb_id, m_llm.id, "知识点", "知识点：需要独立解释而非重复标题。",
                    extraction_source="legacy",
                ),
                make_point(
                    kb_id, m_llm.id, "归档标题", "归档正文标记",
                    extraction_source="llm", archived=True,
                ),
                make_point(
                    other_kb_id, m_other.id, "配色原则", "其他库同名正文标记",
                    extraction_source="llm",
                ),
            ]
            db.add_all(points)
            await db.flush()
            p1, p2, p3, p4, p5, p6, _p_archived, p_other = points

            tag_design = KnowledgeTag(user_id=owner_id, name="设计", normalized_name="设计")
            tag_color = KnowledgeTag(user_id=owner_id, name="配色", normalized_name="配色")
            db.add_all([tag_design, tag_color])
            await db.flush()
            db.add_all([
                PointTag(point_id=p1.id, tag_id=tag_design.id),
                PointTag(point_id=p1.id, tag_id=tag_color.id),
                PointTag(point_id=p3.id, tag_id=tag_design.id),
                PointTag(point_id=p6.id, tag_id=tag_design.id),
            ])

            # A cross-library confirmed link into target KB must not pull the other KB point in.
            topic = TopicNode(kb_id=kb_id, name="目标章节")
            db.add(topic)
            await db.flush()
            db.add(
                TopicPointLink(
                    point_id=p_other.id,
                    topic_id=topic.id,
                    is_primary=False,
                    origin="manual",
                    status="confirmed",
                )
            )

            proposal_same = {
                "nodes": [],
                "placements": [
                    {"point_id": str(p1.id), "topic_key": str(topic.id), "primary": True}
                ],
            }
            proposal_other = {
                "nodes": [],
                "placements": [
                    {"point_id": str(p3.id), "topic_key": str(topic.id), "primary": True}
                ],
            }
            proposal_rejected = {
                "nodes": [],
                "placements": [
                    {"point_id": str(p6.id), "topic_key": str(topic.id), "primary": False}
                ],
            }
            jobs = [
                make_job(owner_id, kb_id, "q-j1", "classify", "succeeded", {
                    "proposal": proposal_same, "applied": True, "dedup_key": "dup-key",
                    "model_calls": 1, "elapsed_ms": 1200,
                }, input_version=2),
                make_job(owner_id, kb_id, "q-j2", "classify", "succeeded", {
                    "proposal": proposal_same, "applied": True, "dedup_key": "dup-key",
                    "model_calls": 1, "elapsed_ms": 1400,
                }, input_version=2),
                make_job(owner_id, kb_id, "q-j3", "generate", "succeeded", {
                    "proposal": proposal_other, "applied": False, "rejected": False,
                    "dedup_key": "unique-key-1", "model_calls": 2, "elapsed_ms": 2000,
                }, input_version=1),
                make_job(owner_id, kb_id, "q-j4", "generate", "succeeded", {
                    "proposal": proposal_rejected, "applied": False, "rejected": True,
                    "dedup_key": "unique-key-2",
                }, input_version=2),
                make_job(owner_id, kb_id, "q-j5", "classify", "failed", {}, input_version=2),
                make_job(owner_id, kb_id, "q-j8", "summary", "succeeded", {
                    "topic_id": str(topic.id), "model_calls": 1, "elapsed_ms": 600,
                }, input_version=2),
                make_job(outsider_id, kb_id, "q-outsider", "classify", "succeeded", {
                    "proposal": proposal_same, "applied": True, "dedup_key": "dup-key",
                }, input_version=2),
                make_job(owner_id, other_kb_id, "q-other-kb", "classify", "succeeded", {
                    "proposal": proposal_same, "applied": True, "dedup_key": "dup-key",
                }, input_version=0),
            ]
            db.add_all(jobs)

            legacy_source = [{
                "point_id": str(p1.id),
                "content_id": str(m_llm.id),
                "title": "来源标题标记",
            }]
            invalid_source = [{
                "point_id": str(uuid.uuid4()),
                "content_id": str(uuid.uuid4()),
                "title": "失效来源标记",
            }]
            wiki_entries = [
                make_wiki(owner_id, kb_id, "candidate-low", "候选答案一", legacy_source, ask_count=3),
                make_wiki(
                    owner_id, kb_id, "published-high", "精选答案标记", legacy_source,
                    ask_count=7, is_published=True,
                ),
                make_wiki(owner_id, kb_id, "candidate-threshold", "候选答案二", legacy_source, ask_count=5),
                make_wiki(
                    owner_id, kb_id, "invalid-source", "失效旧答案标记", invalid_source,
                    ask_count=9, is_published=True,
                ),
                make_wiki(owner_id, None, "global-legacy", "全库旧答案", legacy_source, ask_count=4),
                make_wiki(
                    owner_id, kb_id, "multi-scope", "多库答案", legacy_source,
                    ask_count=2, query_scope={"kb_ids": [kb_id, other_kb_id]},
                ),
                make_wiki(
                    owner_id, kb_id, "malformed-scope", "畸形范围答案", legacy_source,
                    ask_count=1, query_scope=[],
                ),
                make_wiki(owner_id, other_kb_id, "other-kb", "其他库答案", [], ask_count=1),
                make_wiki(outsider_id, kb_id, "outsider", "其他账号答案", legacy_source, ask_count=1),
            ]
            db.add_all(wiki_entries)
            await db.commit()

            report = await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=kb_id, sample_size=50, seed=7
            )
            assert not db.new and not db.dirty and not db.deleted
            # Deterministic reproducible sampling on independent sessions.
            report_same = await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=kb_id, sample_size=50, seed=7
            )
            assert report == report_same
            sample_a = await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=kb_id, sample_size=3, seed=42
            )
            sample_b = await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=kb_id, sample_size=3, seed=42
            )
            assert sample_a == sample_b
            return report, sample_a, p_other.id

    report, sample_report, other_point_id = asyncio.run(seed_and_run())
    assert report["schema_version"] == "knowflow.quality_audit.v1"
    assert report["read_only"] is True
    assert report["scope"]["account_bound"] is True
    assert report["scope"]["knowledge_base_owned"] is True
    assert report["scope"]["account_ref"] != report["scope"]["knowledge_base_ref"]
    assert all(value is False for key, value in report["privacy"].items() if key != "report_contains_aggregate_counts_and_ranges_only")
    assert report["privacy"]["report_contains_aggregate_counts_and_ranges_only"] is True

    quality = report["knowledge_point_quality"]
    assert quality["sampling"] == {
        "method": "sha256(seed:point_id) 升序后取前 sample_size 个",
        "seed": 7,
        "requested_sample_size": 50,
        "population_points": 6,
        "sampled_points": 6,
    }
    population = quality["population"]
    assert population["denominator_points"] == 6
    assert population["title_length"]["denominator"] == 6
    assert population["title_length"]["stats"] == {
        "count": 6, "sum": 22.0, "min": 2.0, "max": 5.0,
        "mean": 3.67, "median": 4.0, "p90": 5.0,
    }
    assert population["title_length"]["buckets"] == {
        "0": 0, "1-4": 5, "5-8": 1, "9-16": 0, "17-32": 0, "33+": 0,
    }
    heuristics = population["heuristics"]
    assert heuristics["same_title_and_body"] == {"count": 1, "denominator": 6, "ratio": 0.1667}
    assert heuristics["title_prefix_of_body"]["count"] == 3
    assert heuristics["body_prefix_of_title"]["count"] == 0
    assert heuristics["same_or_prefix_relation"]["count"] == 4
    assert heuristics["generic_title"]["count"] == 2
    assert heuristics["local_fallback_extraction"]["count"] == 1
    assert heuristics["legacy_or_missing_extraction"]["count"] == 3
    assert heuristics["missing_tags"]["count"] == 3
    assert heuristics["missing_source"]["count"] == 1
    assert heuristics["missing_distilled_text_active_source"]["count"] == 2
    assert heuristics["duplicate_titles"] == {
        "denominator": 6,
        "groups": 1,
        "points_in_groups": 2,
        "extra_points": 1,
        "points_ratio": 0.3333,
        "max_group_size": 2,
        "normalization": "NFKC、casefold、空白折叠后的完整标题精确相等",
    }
    assert population["extraction_source_counts"] == {
        "llm": 2, "local": 1, "legacy": 2, "missing": 1, "other": 0,
    }
    assert population["missing_source_breakdown"] == {
        "source_missing": 0, "source_other_kb": 1, "source_inactive": 0,
    }
    assert quality["source_materials"]["denominator_active_materials"] == 2
    assert quality["source_materials"]["missing_distilled_text"]["count"] == 1
    assert quality["source_materials"]["local_distill_fallback"]["count"] == 1
    assert quality["source_materials"]["distillation_method_counts"] == {
        "llm": 1, "local_fallback": 1, "local": 0, "missing": 0, "other": 0,
    }
    assert quality["quality_conclusion"]["semantic_quality_evaluated"] is False
    assert quality["quality_conclusion"]["classification"] == "heuristic_screening_only"
    assert quality["excluded_records"]["archived_points"] == 1

    sample = sample_report["knowledge_point_quality"]
    assert sample["sampling"]["population_points"] == 6
    assert sample["sampling"]["sampled_points"] == 3
    assert sample["sample"]["denominator_points"] == 3
    assert sample["sample"]["title_length"]["stats"]["count"] == 3
    assert sample["population"]["denominator_points"] == 6
    assert str(other_point_id) not in json.dumps(report, ensure_ascii=False)

    tasks = report["organization_tasks"]
    assert tasks["total_jobs"] == 6
    assert tasks["by_kind"] == {"generate": 2, "classify": 3, "summary": 1, "other": 0}
    assert tasks["by_status"]["succeeded"] == 5 and tasks["by_status"]["failed"] == 1
    assert tasks["excluded_owner_mismatch_jobs"] == 1
    structure = tasks["structure_jobs"]
    assert structure["denominator"] == 5
    assert structure["jobs_with_proposal"] == 4
    assert structure["pending_confirmation"] == 1
    assert structure["pending_with_outdated_tree_version"] == 1
    assert structure["applied"] == 2
    assert structure["rejected"] == 1
    assert structure["exact_duplicate_proposals"] == {
        "denominator_jobs_with_proposal": 4,
        "definition": "同范围内成功结构任务的 scope.proposal 规范 JSON 完全相同（忽略字典键顺序，不忽略字段值）",
        "groups": 1,
        "jobs_in_duplicate_groups": 2,
        "extra_duplicate_jobs": 1,
    }
    assert structure["duplicate_dedup_keys"]["groups"] == 1
    assert structure["duplicate_dedup_keys"]["extra_duplicate_jobs"] == 1
    assert structure["duplicate_dedup_keys"]["legacy_jobs_without_dedup_key"] == 1
    timing = structure["timing"]
    assert timing["denominator_jobs"] == 5
    assert timing["jobs_with_elapsed_ms"] == 3
    assert timing["missing_elapsed_ms_jobs"] == 2
    assert timing["elapsed_ms"] == {
        "count": 3, "sum": 4600.0, "min": 1200.0, "max": 2000.0,
        "mean": 1533.33, "median": 1400.0, "p90": 2000.0,
    }
    assert timing["model_calls"]["count"] == 3
    assert timing["model_calls"]["sum"] == 4.0
    assert timing["missing_model_calls_jobs"] == 2
    assert tasks["timing"]["all_jobs"]["elapsed_ms"]["count"] == 4
    assert tasks["timing"]["all_jobs"]["elapsed_ms"]["sum"] == 5200.0

    wiki = report["wiki_frequency"]
    assert wiki["configured_publish_threshold"] == 5
    assert wiki["target_scoped_entries"] == 4
    assert wiki["valid_entries"] == 3 and wiki["invalid_entries"] == 1
    assert wiki["categories"]["candidate"]["entries"] == 2
    assert wiki["categories"]["candidate"]["ask_count_sum"] == 8
    assert wiki["categories"]["candidate"]["ask_count_at_or_above_threshold"] == 1
    assert wiki["categories"]["candidate"]["ask_count_below_threshold"] == 1
    assert wiki["categories"]["published"]["entries"] == 1
    assert wiki["categories"]["published"]["ask_count_sum"] == 7
    assert wiki["categories"]["invalid"]["entries"] == 1
    assert wiki["categories"]["invalid"]["ask_count_sum"] == 9
    assert wiki["ask_count"]["all_categories_sum"] == 24
    assert wiki["ask_count"]["valid_entries_sum"] == 15
    assert wiki["high_frequency"] == {
        "threshold": 5,
        "valid_entries_at_or_above_threshold": 2,
        "valid_entries_below_threshold": 1,
        "candidate_at_or_above_threshold": 1,
        "published_at_or_above_threshold": 1,
        "invalid_at_or_above_threshold": 1,
    }
    assert wiki["legacy_compatibility"]["valid_entries_with_source_missing_optional_kb_id"] == 3
    assert wiki["history_model"]["conversation_turns_available"] is False
    assert wiki["excluded_target_user_entries"] == {
        "missing_kb_id": 1,
        "other_kb": 1,
        "ambiguous_scope": 1,
        "non_target_scope": 1,
        "other_account_entries_with_target_kb": 1,
    }

    serialized = json.dumps(report, ensure_ascii=False)
    for secret in (
        "配色原则：根据色相环",
        "另一段独立说明",
        "色卡重题",
        "来源标题标记",
        "失效旧答案标记",
        "候选答案一",
        "问题-candidate-low",
        "quality-owner@example.com",
        "quality-owner",
        "quality-outsider",
        "invalid_source",
    ):
        assert secret not in serialized
    assert str(uuid.UUID(int=0)) not in serialized


def test_quality_audit_empty_scope_returns_zeroed_report_without_errors():
    async def run():
        async with async_session_factory() as db:
            owner = make_user("empty-owner", "empty@example.com")
            db.add(owner)
            await db.flush()
            kb = make_kb(str(owner.id), "空评估库")
            db.add(kb)
            await db.commit()
            report = await evaluate_quality_audit(
                db, user_id=str(owner.id), kb_id=str(kb.id), sample_size=5, seed=1
            )
            assert not db.new and not db.dirty and not db.deleted
            return report

    report = asyncio.run(run())
    quality = report["knowledge_point_quality"]
    assert quality["population"]["denominator_points"] == 0
    assert quality["sample"]["denominator_points"] == 0
    assert quality["sampling"]["sampled_points"] == 0
    assert quality["population"]["title_length"]["stats"] == {
        "count": 0, "sum": 0, "min": None, "max": None,
        "mean": None, "median": None, "p90": None,
    }
    assert quality["population"]["heuristics"]["same_title_and_body"]["ratio"] is None
    assert quality["population"]["heuristics"]["duplicate_titles"]["groups"] == 0
    assert quality["source_materials"]["denominator_active_materials"] == 0
    tasks = report["organization_tasks"]
    assert tasks["total_jobs"] == 0
    assert tasks["by_kind"] == {"generate": 0, "classify": 0, "summary": 0, "other": 0}
    assert tasks["structure_jobs"]["jobs_with_proposal"] == 0
    assert tasks["timing"]["all_jobs"]["elapsed_ms"]["count"] == 0
    assert tasks["timing"]["all_jobs"]["elapsed_ms"]["sum"] == 0
    wiki = report["wiki_frequency"]
    assert wiki["target_scoped_entries"] == 0
    assert wiki["categories"]["candidate"]["entries"] == 0
    assert wiki["categories"]["published"]["entries"] == 0
    assert wiki["categories"]["invalid"]["entries"] == 0
    assert wiki["high_frequency"]["valid_entries_at_or_above_threshold"] == 0
    json.dumps(report, ensure_ascii=False)


def test_quality_audit_old_format_records_are_safe_and_classified():
    async def run():
        async with async_session_factory() as db:
            owner = make_user("legacy-owner", "legacy@example.com")
            db.add(owner)
            await db.flush()
            kb = make_kb(str(owner.id), "旧格式库")
            db.add(kb)
            await db.flush()
            kb_id, owner_id = str(kb.id), str(owner.id)
            legacy_source = make_content(kb_id, "旧资料", "旧提纯", method="llm")
            # A deliberately old-shaped material: missing extraction method/metadata.
            old_material = ContentItem(
                kb_id=kb_id,
                title="旧格式资料",
                original_text="旧原文",
                distilled_text=None,
                source_type="text",
                status="processed",
                merge_status="active",
                extracted_knowledge=None,
            )
            wiki_material = make_content(kb_id, "旧问答来源", "旧提纯")
            db.add_all([legacy_source, old_material, wiki_material])
            await db.flush()
            p_legacy = make_point(
                kb_id, legacy_source.id, "旧资料点", "旧资料正文说明",
                extraction_source="legacy",
            )
            p_old = make_point(
                kb_id, old_material.id, "无正文来源点", "无提纯来源正文说明",
                extraction_source="",
            )
            p_wiki = make_point(
                kb_id, wiki_material.id, "旧问答点", "旧问答来源正文",
                extraction_source="legacy",
            )
            db.add_all([p_legacy, p_old, p_wiki])
            await db.flush()
            db.add_all([
                make_wiki(
                    owner_id, kb_id, "legacy-valid", "旧候选答案",
                    [{
                        "point_id": str(p_wiki.id),
                        "content_id": str(wiki_material.id),
                        "title": "旧来源标题",
                    }],
                    ask_count=2,
                ),
                make_wiki(
                    owner_id, kb_id, "legacy-empty-sources", "旧失效答案", [],
                    ask_count=4, is_published=True,
                ),
                make_wiki(
                    owner_id, None, "legacy-global", "旧全库答案",
                    [{
                        "point_id": str(p_wiki.id),
                        "content_id": str(wiki_material.id),
                        "title": "旧来源标题",
                    }],
                    ask_count=3,
                ),
                make_wiki(
                    owner_id, kb_id, "legacy-malformed-scope", "旧畸形范围答案",
                    [], ask_count=1, query_scope=[],
                ),
                make_job(owner_id, kb_id, "legacy-job", "classify", "succeeded", {}, input_version=0),
            ])
            await db.commit()
            return await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=kb_id, sample_size=10, seed=3
            )

    report = asyncio.run(run())
    population = report["knowledge_point_quality"]["population"]
    assert population["denominator_points"] == 3
    assert population["extraction_source_counts"] == {
        "llm": 0, "local": 0, "legacy": 2, "missing": 1, "other": 0,
    }
    assert population["heuristics"]["missing_tags"]["count"] == 3
    assert population["heuristics"]["missing_source"]["count"] == 0
    assert population["heuristics"]["missing_distilled_text_active_source"]["count"] == 1
    materials = report["knowledge_point_quality"]["source_materials"]
    assert materials["denominator_active_materials"] == 3
    assert materials["missing_distilled_text"]["count"] == 1
    assert materials["distillation_method_counts"] == {
        "llm": 2, "local_fallback": 0, "local": 0, "missing": 1, "other": 0,
    }
    wiki = report["wiki_frequency"]
    assert wiki["target_scoped_entries"] == 2
    assert wiki["valid_entries"] == 1
    assert wiki["categories"]["candidate"]["entries"] == 1
    assert wiki["categories"]["candidate"]["ask_count_sum"] == 2
    assert wiki["categories"]["invalid"]["entries"] == 1
    assert wiki["categories"]["invalid"]["ask_count_sum"] == 4
    assert wiki["legacy_compatibility"]["valid_entries_with_source_missing_optional_kb_id"] == 1
    assert wiki["excluded_target_user_entries"]["missing_kb_id"] == 1
    assert wiki["excluded_target_user_entries"]["ambiguous_scope"] == 1
    tasks = report["organization_tasks"]
    assert tasks["structure_jobs"]["denominator"] == 1
    assert tasks["structure_jobs"]["jobs_with_proposal"] == 0
    assert tasks["structure_jobs"]["duplicate_dedup_keys"]["legacy_jobs_without_dedup_key"] == 1
    assert tasks["structure_jobs"]["timing"]["jobs_with_elapsed_ms"] == 0
    assert tasks["structure_jobs"]["timing"]["missing_elapsed_ms_jobs"] == 1


def test_quality_audit_is_read_only_and_never_calls_model(monkeypatch):
    async def seed():
        async with async_session_factory() as db:
            owner = make_user("readonly-owner", "readonly@example.com")
            db.add(owner)
            await db.flush()
            kb = make_kb(str(owner.id), "只读库")
            db.add(kb)
            await db.flush()
            material = make_content(str(kb.id), "只读资料", "只读提纯")
            db.add(material)
            await db.flush()
            point = make_point(str(kb.id), material.id, "只读标题", "只读正文")
            db.add(point)
            await db.flush()
            db.add(make_wiki(
                str(owner.id), str(kb.id), "readonly", "只读答案",
                [{"point_id": str(point.id), "content_id": str(material.id), "title": "来源"}],
                ask_count=1,
            ))
            await db.commit()
            return str(owner.id), str(kb.id)

    owner_id, kb_id = asyncio.run(seed())
    database = make_url(settings.database_url).database
    before_hash = hashlib.sha256(Path(database).read_bytes()).hexdigest()

    def fail_model(*args, **kwargs):
        raise AssertionError("quality audit must not call a model")

    monkeypatch.setattr("app.services.user_model_service.get_user_llm_router", fail_model)
    monkeypatch.setattr("app.services.organization_job_service.get_user_llm_router", fail_model)

    async def run():
        async with async_session_factory() as db:
            report = await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=kb_id, sample_size=5, seed=1
            )
            assert not db.new and not db.dirty and not db.deleted
            return report

    report = asyncio.run(run())
    after_hash = hashlib.sha256(Path(database).read_bytes()).hexdigest()
    assert before_hash == after_hash
    assert report["read_only"] is True
    assert report["knowledge_point_quality"]["population"]["denominator_points"] == 1
    assert report["wiki_frequency"]["target_scoped_entries"] == 1


def test_quality_audit_scope_permission_and_cli_isolation(tmp_path):
    async def seed():
        async with async_session_factory() as db:
            owner = make_user("scope-owner", "scope-owner@example.com")
            outsider = make_user("scope-outsider", "scope-outsider@example.com")
            db.add_all([owner, outsider])
            await db.flush()
            owner_id, outsider_id = str(owner.id), str(outsider.id)
            target_kb = make_kb(owner_id, "隔离目标库", tree_version=1)
            other_kb = make_kb(owner_id, "隔离其他库")
            outsider_kb = make_kb(outsider_id, "外部库")
            db.add_all([target_kb, other_kb, outsider_kb])
            await db.flush()
            target_kb_id = str(target_kb.id)
            other_kb_id = str(other_kb.id)

            target_material = make_content(target_kb_id, "目标资料", "目标提纯")
            other_material = make_content(other_kb_id, "其他资料", "其他提纯")
            outsider_material = make_content(str(outsider_kb.id), "外部资料", "外部提纯")
            db.add_all([target_material, other_material, outsider_material])
            await db.flush()
            p_target = make_point(target_kb_id, target_material.id, "隔离目标标题", "隔离目标正文")
            p_other = make_point(other_kb_id, other_material.id, "其他标题", "其他正文")
            p_outsider = make_point(
                str(outsider_kb.id), outsider_material.id, "外部标题", "外部正文"
            )
            db.add_all([p_target, p_other, p_outsider])
            await db.flush()
            db.add_all([
                make_wiki(
                    owner_id, target_kb_id, "target", "目标答案",
                    [{"point_id": str(p_target.id), "content_id": str(target_material.id), "title": "目标来源"}],
                    ask_count=2,
                ),
                make_wiki(
                    owner_id, other_kb_id, "other", "其他库答案",
                    [{"point_id": str(p_other.id), "content_id": str(other_material.id), "title": "其他来源"}],
                    ask_count=9,
                ),
                make_wiki(
                    outsider_id, target_kb_id, "outsider-on-target", "外部账号目标库答案",
                    [{"point_id": str(p_target.id), "content_id": str(target_material.id), "title": "目标来源"}],
                    ask_count=6,
                ),
                make_job(owner_id, target_kb_id, "target-job", "classify", "succeeded", {
                    "proposal": {"nodes": [], "placements": []},
                    "applied": False, "dedup_key": "k1", "model_calls": 1, "elapsed_ms": 100,
                }),
                make_job(owner_id, other_kb_id, "other-job", "classify", "succeeded", {
                    "proposal": {"nodes": [], "placements": []},
                    "applied": False, "dedup_key": "k2", "model_calls": 1, "elapsed_ms": 900,
                }),
                make_job(outsider_id, target_kb_id, "outsider-job", "classify", "succeeded", {
                    "proposal": {"nodes": [], "placements": []},
                    "applied": False, "dedup_key": "k3", "model_calls": 1, "elapsed_ms": 500,
                }),
            ])
            await db.commit()
            return owner_id, outsider_id, target_kb_id, str(outsider_kb.id)

    owner_id, outsider_id, target_kb_id, outsider_kb_id = asyncio.run(seed())

    async def run_scoped():
        async with async_session_factory() as db:
            report = await evaluate_quality_audit(
                db, user_id=owner_id, kb_id=target_kb_id, sample_size=5, seed=1
            )
            email_report = await evaluate_quality_audit(
                db, email="SCOPE-OWNER@example.com", kb_id=target_kb_id, sample_size=5, seed=1
            )
            assert email_report == report
            # Permission and explicit-account failures.
            for kwargs, expected in (
                ({"user_id": outsider_id, "kb_id": target_kb_id}, PermissionError),
                ({"user_id": outsider_id, "kb_id": outsider_kb_id}, None),
                ({"user_id": owner_id, "email": "scope-owner@example.com", "kb_id": target_kb_id}, ValidationError),
                ({"user_id": None, "email": None, "kb_id": target_kb_id}, ValidationError),
                ({"user_id": "missing-user", "kb_id": target_kb_id}, NotFoundError),
                ({"email": "missing@example.com", "kb_id": target_kb_id}, NotFoundError),
                ({"user_id": owner_id, "kb_id": "missing-kb"}, NotFoundError),
                ({"user_id": owner_id, "kb_id": target_kb_id, "sample_size": 0}, ValidationError),
                ({"user_id": owner_id, "kb_id": target_kb_id, "sample_size": True}, ValidationError),
            ):
                if expected is None:
                    other_report = await evaluate_quality_audit(db, **kwargs)
                    assert other_report["knowledge_point_quality"]["population"]["denominator_points"] == 1
                    continue
                try:
                    await evaluate_quality_audit(db, **kwargs)
                except expected as exc:
                    message = str(exc)
                    assert "scope-owner@example.com" not in message
                    assert "隔离目标正文" not in message
                else:
                    raise AssertionError(f"expected {expected.__name__} for {kwargs}")
            return report

    report = asyncio.run(run_scoped())
    quality = report["knowledge_point_quality"]
    assert quality["population"]["denominator_points"] == 1
    assert quality["population"]["extraction_source_counts"]["llm"] == 1
    assert report["organization_tasks"]["total_jobs"] == 1
    assert report["organization_tasks"]["timing"]["all_jobs"]["elapsed_ms"]["sum"] == 100
    assert report["organization_tasks"]["excluded_owner_mismatch_jobs"] == 1
    wiki = report["wiki_frequency"]
    assert wiki["target_scoped_entries"] == 1
    assert wiki["valid_entries"] == 1
    assert wiki["categories"]["candidate"]["ask_count_sum"] == 2
    assert wiki["excluded_target_user_entries"]["other_account_entries_with_target_kb"] == 1
    serialized = json.dumps(report, ensure_ascii=False)
    for secret in ("隔离目标正文", "隔离目标标题", "目标答案", "scope-owner@example.com", "scope-owner", owner_id, target_kb_id):
        assert secret not in serialized

    # CLI subprocess exercises explicit account/kb binding, redaction and zero writes.
    script = Path(__file__).resolve().parents[1] / "scripts" / "audit_knowledge_quality.py"
    database = make_url(settings.database_url).database
    before_hash = hashlib.sha256(Path(database).read_bytes()).hexdigest()
    env = {**os.environ}
    valid = subprocess.run(
        [sys.executable, str(script), "--user-id", owner_id, "--kb-id", target_kb_id],
        capture_output=True, text=True, cwd=script.parents[1], env=env,
    )
    assert valid.returncode == 0, valid.stderr
    cli_report = json.loads(valid.stdout)
    assert cli_report["read_only"] is True
    assert cli_report["schema_version"] == "knowflow.quality_audit.v1"
    assert "隔离目标正文" not in valid.stdout and "隔离目标标题" not in valid.stdout
    assert "scope-owner@example.com" not in valid.stdout and owner_id not in valid.stdout
    after_hash = hashlib.sha256(Path(database).read_bytes()).hexdigest()
    assert before_hash == after_hash

    email_cli = subprocess.run(
        [sys.executable, str(script), "--email", "scope-owner@example.com", "--kb-id", target_kb_id],
        capture_output=True, text=True, cwd=script.parents[1], env=env,
    )
    assert email_cli.returncode == 0, email_cli.stderr
    assert json.loads(email_cli.stdout)["knowledge_point_quality"]["population"]["denominator_points"] == 1
    assert "scope-owner@example.com" not in email_cli.stdout

    denied = subprocess.run(
        [sys.executable, str(script), "--user-id", outsider_id, "--kb-id", target_kb_id],
        capture_output=True, text=True, cwd=script.parents[1], env=env,
    )
    assert denied.returncode != 0
    assert denied.stdout.strip() == ""
    assert "不属于" in denied.stderr
    assert "scope-owner@example.com" not in denied.stderr
    assert "隔离目标正文" not in denied.stderr

    ambiguous = subprocess.run(
        [sys.executable, str(script), "--user-id", owner_id, "--email", "scope-owner@example.com", "--kb-id", target_kb_id],
        capture_output=True, text=True, cwd=script.parents[1], env=env,
    )
    assert ambiguous.returncode != 0

    output_file = tmp_path / "audit-report.json"
    written = subprocess.run(
        [sys.executable, str(script), "--user-id", owner_id, "--kb-id", target_kb_id, "--output", str(output_file)],
        capture_output=True, text=True, cwd=script.parents[1], env=env,
    )
    assert written.returncode == 0, written.stderr
    assert written.stdout.strip() == ""
    assert json.loads(output_file.read_text(encoding="utf-8"))["read_only"] is True
    standard = subprocess.run(
        [sys.executable, str(script), "--user-id", owner_id, "--kb-id", target_kb_id],
        capture_output=True, text=True, cwd=script.parents[1], env=env,
    )
    assert standard.returncode == 0, standard.stderr
    assert output_file.read_text(encoding="utf-8") == standard.stdout


def test_quality_audit_cli_output_exclusive_safe_errors_and_file_preservation(
    monkeypatch, tmp_path
):
    async def seed():
        async with async_session_factory() as db:
            owner = make_user("output-owner", "output-owner@example.com")
            db.add(owner)
            await db.flush()
            kb = make_kb(str(owner.id), "输出测试库")
            db.add(kb)
            await db.flush()
            material = make_content(str(kb.id), "输出资料", "输出提纯")
            db.add(material)
            await db.flush()
            point = make_point(str(kb.id), material.id, "输出标题", "输出正文")
            db.add(point)
            await db.commit()
            return str(owner.id), str(kb.id)

    owner_id, kb_id = asyncio.run(seed())
    script = Path(__file__).resolve().parents[1] / "scripts" / "audit_knowledge_quality.py"
    env = {**os.environ}

    def run(*extra):
        return subprocess.run(
            [sys.executable, str(script), "--user-id", owner_id, "--kb-id", kb_id, *extra],
            capture_output=True, text=True, cwd=script.parents[1], env=env,
        )

    normal = run()
    assert normal.returncode == 0, normal.stderr
    new_report = tmp_path / "fresh-report.json"
    created = run("--output", str(new_report))
    assert created.returncode == 0, created.stderr
    assert created.stdout.strip() == ""
    assert json.loads(new_report.read_text(encoding="utf-8")) == json.loads(normal.stdout)
    assert new_report.read_text(encoding="utf-8") == normal.stdout

    existing = tmp_path / "existing-report.txt"
    existing.write_text("KEEP_EXISTING", encoding="utf-8")
    existing_hash = hashlib.sha256(existing.read_bytes()).hexdigest()
    refused_existing = run("--output", str(existing))
    assert refused_existing.returncode != 0
    assert refused_existing.stdout.strip() == ""
    assert "已存在" in refused_existing.stderr
    assert "Traceback" not in refused_existing.stderr
    assert existing.name not in refused_existing.stderr
    assert hashlib.sha256(existing.read_bytes()).hexdigest() == existing_hash
    assert existing.read_text(encoding="utf-8") == "KEEP_EXISTING"

    database = make_url(settings.database_url).database
    database_name = Path(database).name
    database_hash = hashlib.sha256(Path(database).read_bytes()).hexdigest()
    refused_database = run("--output", database)
    assert refused_database.returncode != 0
    assert refused_database.stdout.strip() == ""
    assert "已存在" in refused_database.stderr
    assert "Traceback" not in refused_database.stderr
    assert database_name not in refused_database.stderr
    assert hashlib.sha256(Path(database).read_bytes()).hexdigest() == database_hash

    missing = tmp_path / "missing-dir" / "report.json"
    refused_missing = run("--output", str(missing))
    assert refused_missing.returncode != 0
    assert refused_missing.stdout.strip() == ""
    assert "目录不存在" in refused_missing.stderr
    assert "Traceback" not in refused_missing.stderr
    assert missing.name not in refused_missing.stderr
    assert not missing.exists()

    outdir = tmp_path / "output-dir-target"
    outdir.mkdir()
    refused_directory = run("--output", str(outdir))
    assert refused_directory.returncode != 0
    assert refused_directory.stdout.strip() == ""
    assert "Traceback" not in refused_directory.stderr
    assert outdir.name not in refused_directory.stderr

    spec = importlib.util.spec_from_file_location("quality_audit_cli_under_test", script)
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    secret_path = str(tmp_path / "private-secret-dir" / "report.json")

    def deny_open(*args, **kwargs):
        raise builtins.PermissionError(f"permission denied: {secret_path}")

    monkeypatch.setattr("builtins.open", deny_open)
    try:
        cli.write_output_exclusive(secret_path, "{}")
    except cli.CliOutputError as exc:
        message = str(exc)
        assert "不可写" in message or "无权" in message
        assert secret_path not in message
        assert "private-secret-dir" not in message
        assert "permission denied" not in message
    else:
        raise AssertionError("expected a safe CliOutputError")

