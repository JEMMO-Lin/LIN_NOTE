"""Read-only knowledge-point quality and high-frequency suggestion audit.

This module intentionally performs only SELECT queries.  It never commits,
flushes, updates, calls an LLM, or echoes point/answer/question text, account
contact details, or credentials.  The caller must explicitly bind one account
(user id or email) and one owned knowledge base.
"""
from collections import Counter, defaultdict
import hashlib
import json
import math
import statistics
import unicodedata

from sqlalchemy import func, select

from app.core.config import settings
from app.core.exceptions import NotFoundError, PermissionError, ValidationError
from app.models.content_item import ContentItem
from app.models.knowledge_base import KnowledgeBase
from app.models.knowledge_point import KnowledgePoint
from app.models.organization import KnowledgeTag, OrganizationJob, PointTag
from app.models.user import User
from app.models.wiki_entry import WikiEntry
from app.services.wiki_service import WikiService

SCHEMA_VERSION = "knowflow.quality_audit.v1"
DEFAULT_SAMPLE_SIZE = 50
DEFAULT_SAMPLE_SEED = 20261225

TITLE_LENGTH_BUCKETS = ("0", "1-4", "5-8", "9-16", "17-32", "33+")
GENERIC_TITLE_CORES = {
    "知识",
    "知识点",
    "知识点内容",
    "概念",
    "内容",
    "主题",
    "摘要",
    "总结",
    "概述",
    "要点",
    "介绍",
    "说明",
    "未命名",
    "未命名知识点",
    "无标题",
    "无标题内容",
    "untitled",
    "concept",
    "topic",
    "summary",
    "note",
    "point",
    "idea",
    "item",
}
_EXTRACTION_KEYS = ("llm", "local", "legacy", "missing", "other")
_STRUCTURE_KINDS = {"generate", "classify"}
_JOB_KINDS = ("generate", "classify", "summary", "other")
_JOB_STATUSES = ("pending", "running", "finalizing", "succeeded", "failed", "cancelled", "other")


def _normalize_text(value) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return " ".join(text.split())


def _safe_text(value) -> str:
    return str(value or "")


def _ratio(count: int, denominator: int):
    if denominator <= 0:
        return None
    return round(count / denominator, 4)


def _numeric_stats(values) -> dict:
    values = [float(value) for value in values]
    if not values:
        return {
            "count": 0,
            "sum": 0,
            "min": None,
            "max": None,
            "mean": None,
            "median": None,
            "p90": None,
        }
    ordered = sorted(values)
    p90_index = min(len(ordered) - 1, max(0, math.ceil(0.9 * (len(ordered) - 1))))
    return {
        "count": len(ordered),
        "sum": round(sum(ordered), 2),
        "min": round(ordered[0], 2),
        "max": round(ordered[-1], 2),
        "mean": round(sum(ordered) / len(ordered), 2),
        "median": round(float(statistics.median(ordered)), 2),
        "p90": round(ordered[p90_index], 2),
    }


def _metric(count: int, denominator: int) -> dict:
    return {
        "count": count,
        "denominator": denominator,
        "ratio": _ratio(count, denominator),
    }


def _scope_dict(value) -> dict:
    return value if isinstance(value, dict) else {}


def _numeric_value(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and value >= 0:
        return float(value)
    return None


def _length_bucket(length: int) -> str:
    if length <= 0:
        return "0"
    if length <= 4:
        return "1-4"
    if length <= 8:
        return "5-8"
    if length <= 16:
        return "9-16"
    if length <= 32:
        return "17-32"
    return "33+"


def _extraction_bucket(value) -> str:
    normalized = _safe_text(value).strip().lower()
    if normalized in {"llm", "local", "legacy"}:
        return normalized
    if not normalized:
        return "missing"
    return "other"


def _is_generic_title(normalized_title: str) -> bool:
    if not normalized_title:
        return False
    compact = "".join(
        char
        for char in normalized_title
        if not char.isspace() and char not in "-_:：、.。()（）[]【】"
        and not char.isdigit()
    )
    return compact in GENERIC_TITLE_CORES


def _point_is_missing_source(row) -> tuple[bool, str]:
    if row.source_id is None:
        return True, "source_missing"
    if str(row.source_kb_id) != str(row.point_kb_id):
        return True, "source_other_kb"
    if str(row.source_merge_status or "") != "active":
        return True, "source_inactive"
    return False, ""


def _summarize_points(rows, tags_by_point: dict) -> dict:
    denominator = len(rows)
    title_lengths = []
    length_buckets = {key: 0 for key in TITLE_LENGTH_BUCKETS}
    extraction_counts = {key: 0 for key in _EXTRACTION_KEYS}
    duplicate_counter = Counter()
    same_title_body = 0
    title_prefix_body = 0
    body_prefix_title = 0
    relation_count = 0
    generic_count = 0
    missing_tags_count = 0
    missing_source_count = 0
    missing_source_breakdown = defaultdict(int)
    missing_distilled_count = 0
    empty_title_count = 0
    empty_body_count = 0

    for row in rows:
        title = _safe_text(row.title)
        body = _safe_text(row.content)
        normalized_title = _normalize_text(title)
        normalized_body = _normalize_text(body)
        length = len(title.strip())
        title_lengths.append(length)
        length_buckets[_length_bucket(length)] += 1
        if not normalized_title:
            empty_title_count += 1
        if not normalized_body:
            empty_body_count += 1

        same = bool(normalized_title and normalized_body and normalized_title == normalized_body)
        title_prefix = bool(
            normalized_title
            and normalized_body
            and normalized_body.startswith(normalized_title)
            and normalized_body != normalized_title
        )
        body_prefix = bool(
            normalized_title
            and normalized_body
            and normalized_title.startswith(normalized_body)
            and normalized_title != normalized_body
        )
        same_title_body += int(same)
        title_prefix_body += int(title_prefix)
        body_prefix_title += int(body_prefix)
        relation_count += int(same or title_prefix or body_prefix)
        generic_count += int(_is_generic_title(normalized_title))
        if normalized_title:
            duplicate_counter[normalized_title] += 1

        extraction_bucket = _extraction_bucket(row.extraction_source)
        extraction_counts[extraction_bucket] += 1

        tags = tags_by_point.get(str(row.point_id), ())
        if not tags:
            missing_tags_count += 1

        missing_source, source_reason = _point_is_missing_source(row)
        if missing_source:
            missing_source_count += 1
            missing_source_breakdown[source_reason] += 1
        elif not _safe_text(row.source_distilled_text).strip():
            missing_distilled_count += 1

    duplicate_groups = [size for size in duplicate_counter.values() if size >= 2]
    duplicate_points = sum(duplicate_groups)
    extra_duplicate_points = sum(size - 1 for size in duplicate_groups)
    local_fallback = extraction_counts["local"]
    legacy_or_missing = extraction_counts["legacy"] + extraction_counts["missing"]

    return {
        "denominator_points": denominator,
        "title_length": {
            "denominator": denominator,
            "unit": "unicode_codepoints_stripped",
            "stats": _numeric_stats(title_lengths),
            "buckets": length_buckets,
        },
        "heuristics": {
            "same_title_and_body": _metric(same_title_body, denominator),
            "title_prefix_of_body": _metric(title_prefix_body, denominator),
            "body_prefix_of_title": _metric(body_prefix_title, denominator),
            "same_or_prefix_relation": _metric(relation_count, denominator),
            "generic_title": _metric(generic_count, denominator),
            "local_fallback_extraction": _metric(local_fallback, denominator),
            "legacy_or_missing_extraction": _metric(legacy_or_missing, denominator),
            "missing_tags": _metric(missing_tags_count, denominator),
            "missing_source": _metric(missing_source_count, denominator),
            "missing_distilled_text_active_source": _metric(missing_distilled_count, denominator),
            "empty_title": _metric(empty_title_count, denominator),
            "empty_body": _metric(empty_body_count, denominator),
            "duplicate_titles": {
                "denominator": denominator,
                "groups": len(duplicate_groups),
                "points_in_groups": duplicate_points,
                "extra_points": extra_duplicate_points,
                "points_ratio": _ratio(duplicate_points, denominator),
                "max_group_size": max(duplicate_groups, default=0),
                "normalization": "NFKC、casefold、空白折叠后的完整标题精确相等",
            },
        },
        "extraction_source_counts": extraction_counts,
        "missing_source_breakdown": {
            "source_missing": missing_source_breakdown["source_missing"],
            "source_other_kb": missing_source_breakdown["source_other_kb"],
            "source_inactive": missing_source_breakdown["source_inactive"],
        },
    }


def _deterministic_sample(rows, sample_size: int, seed: int):
    return sorted(
        rows,
        key=lambda row: (
            hashlib.sha256(f"{seed}:{row.point_id}".encode("utf-8")).hexdigest(),
            str(row.point_id),
        ),
    )[:sample_size]


def _distill_method(extracted_knowledge):
    if not isinstance(extracted_knowledge, dict):
        return "missing"
    distillation = extracted_knowledge.get("distillation")
    if not isinstance(distillation, dict):
        return "missing"
    method = _safe_text(distillation.get("method")).strip().lower()
    return method or "missing"


async def _audit_knowledge_points(db, user_id: str, kb_id: str, sample_size: int, seed: int) -> dict:
    statement = (
        select(
            KnowledgePoint.id.label("point_id"),
            KnowledgePoint.kb_id.label("point_kb_id"),
            KnowledgePoint.title,
            KnowledgePoint.content,
            KnowledgePoint.extraction_source,
            ContentItem.id.label("source_id"),
            ContentItem.kb_id.label("source_kb_id"),
            ContentItem.merge_status.label("source_merge_status"),
            ContentItem.distilled_text.label("source_distilled_text"),
        )
        .outerjoin(ContentItem, KnowledgePoint.content_id == ContentItem.id)
        .where(
            KnowledgePoint.kb_id == kb_id,
            KnowledgePoint.archived.is_(False),
        )
        .order_by(KnowledgePoint.id)
    )
    rows = list(await db.execute(statement))
    point_ids = [str(row.point_id) for row in rows]
    tags_by_point = defaultdict(set)
    if point_ids:
        tag_rows = list(
            await db.execute(
                select(PointTag.point_id, KnowledgeTag.id)
                .join(KnowledgeTag, PointTag.tag_id == KnowledgeTag.id)
                .where(
                    PointTag.point_id.in_(point_ids),
                    KnowledgeTag.user_id == user_id,
                )
            )
        )
        for point_id, tag_id in tag_rows:
            tags_by_point[str(point_id)].add(str(tag_id))
    sampled_rows = _deterministic_sample(rows, sample_size, seed)

    archived_points = int(
        await db.scalar(
            select(func.count())
            .select_from(KnowledgePoint)
            .where(KnowledgePoint.kb_id == kb_id, KnowledgePoint.archived.is_(True))
        )
        or 0
    )

    material_rows = list(
        await db.execute(
            select(
                ContentItem.distilled_text,
                ContentItem.extracted_knowledge,
            ).where(
                ContentItem.kb_id == kb_id,
                ContentItem.merge_status == "active",
            )
        )
    )
    material_methods = Counter()
    material_missing_distilled = 0
    for material in material_rows:
        if not _safe_text(material.distilled_text).strip():
            material_missing_distilled += 1
        method = _distill_method(material.extracted_knowledge)
        if method in {"llm", "local_fallback", "local"}:
            material_methods[method] += 1
        elif method == "missing":
            material_methods["missing"] += 1
        else:
            material_methods["other"] += 1
    material_denominator = len(material_rows)
    local_materials = material_methods["local_fallback"] + material_methods["local"]

    return {
        "scope": "目标知识库内未归档知识点（按 point.kb_id 精确归属；不纳入其他知识库或跨库关联点）",
        "sampling": {
            "method": "sha256(seed:point_id) 升序后取前 sample_size 个",
            "seed": seed,
            "requested_sample_size": sample_size,
            "population_points": len(rows),
            "sampled_points": len(sampled_rows),
        },
        "population": _summarize_points(rows, tags_by_point),
        "sample": _summarize_points(sampled_rows, tags_by_point),
        "source_materials": {
            "denominator_active_materials": material_denominator,
            "missing_distilled_text": _metric(material_missing_distilled, material_denominator),
            "local_distill_fallback": _metric(local_materials, material_denominator),
            "distillation_method_counts": {
                "llm": material_methods["llm"],
                "local_fallback": material_methods["local_fallback"],
                "local": material_methods["local"],
                "missing": material_methods["missing"],
                "other": material_methods["other"],
            },
        },
        "heuristic_definitions": {
            "normalization": "NFKC、casefold、空白折叠",
            "same_title_and_body": "规范化后标题与正文完全相等且非空",
            "title_prefix_of_body": "正文以标题开头且正文更长",
            "body_prefix_of_title": "标题以正文开头且标题更长",
            "same_or_prefix_relation": "上述三种关系任一成立",
            "generic_title": "规范化并去除数字/分隔符后属于预设泛化标题词集合（仅启发式，不是语义质量结论）",
            "duplicate_titles": "规范化后完整标题精确相等的分组",
            "local_fallback_extraction": "知识点 extraction_source 为 local（模型不可用时的本地提取降级）",
            "legacy_or_missing_extraction": "知识点 extraction_source 为 legacy 或缺失",
            "missing_source": "来源资料缺失、属于其他知识库或非 active",
            "missing_distilled_text_active_source": "来源资料有效但提纯正文为空",
        },
        "quality_conclusion": {
            "classification": "heuristic_screening_only",
            "semantic_quality_evaluated": False,
            "human_review_required": True,
            "note": "以上是结构和规则启发式指标，不能替代人工或语义质量结论；长度短、泛化、前缀重复或本地降级只表示需抽查复核。",
        },
        "excluded_records": {"archived_points": archived_points},
    }


async def _audit_organization_jobs(db, user_id: str, kb_id: str, tree_version: int) -> dict:
    jobs = list(
        await db.scalars(
            select(OrganizationJob)
            .where(
                OrganizationJob.user_id == user_id,
                OrganizationJob.kb_id == kb_id,
            )
            .order_by(OrganizationJob.id)
        )
    )
    excluded_owner_mismatch = int(
        await db.scalar(
            select(func.count())
            .select_from(OrganizationJob)
            .where(
                OrganizationJob.kb_id == kb_id,
                OrganizationJob.user_id != user_id,
            )
        )
        or 0
    )
    by_kind = {key: 0 for key in _JOB_KINDS}
    by_status = {key: 0 for key in _JOB_STATUSES}
    for job in jobs:
        by_kind[job.kind if job.kind in _JOB_KINDS else "other"] += 1
        by_status[job.status if job.status in _JOB_STATUSES else "other"] += 1

    structure_jobs = [job for job in jobs if job.kind in _STRUCTURE_KINDS]
    proposal_jobs = []
    malformed_proposals = 0
    for job in structure_jobs:
        scope = _scope_dict(job.scope)
        proposal = scope.get("proposal")
        if proposal is None:
            continue
        if job.status == "succeeded" and isinstance(proposal, dict):
            proposal_jobs.append((job, scope))
        elif job.status == "succeeded":
            malformed_proposals += 1

    applied_count = 0
    rejected_count = 0
    pending_count = 0
    conflicting_flags = 0
    pending_outdated = 0
    proposal_groups = defaultdict(list)
    for job, scope in proposal_jobs:
        applied = bool(scope.get("applied"))
        rejected_flag = bool(scope.get("rejected"))
        if applied:
            applied_count += 1
        if rejected_flag and not applied:
            rejected_count += 1
        if not applied and not rejected_flag:
            pending_count += 1
            if job.input_version != tree_version:
                pending_outdated += 1
        if applied and rejected_flag:
            conflicting_flags += 1
        canonical_proposal = json.dumps(
            scope.get("proposal"),
            sort_keys=True,
            ensure_ascii=False,
            separators=(",", ":"),
            default=str,
        )
        proposal_groups[canonical_proposal].append(str(job.id))
    duplicate_proposal_groups = [group for group in proposal_groups.values() if len(group) >= 2]

    dedup_groups = defaultdict(list)
    legacy_without_dedup = 0
    for job in structure_jobs:
        scope = _scope_dict(job.scope)
        dedup_key = scope.get("dedup_key")
        if isinstance(dedup_key, str) and dedup_key.strip():
            dedup_groups[dedup_key].append(str(job.id))
        else:
            legacy_without_dedup += 1
    duplicate_dedup_groups = [group for group in dedup_groups.values() if len(group) >= 2]

    def timing(task_rows):
        elapsed_values = []
        model_call_values = []
        for job in task_rows:
            scope = _scope_dict(job.scope)
            elapsed = _numeric_value(scope.get("elapsed_ms"))
            if elapsed is not None:
                elapsed_values.append(elapsed)
            calls = _numeric_value(scope.get("model_calls"))
            if calls is not None:
                model_call_values.append(calls)
        return {
            "denominator_jobs": len(task_rows),
            "jobs_with_elapsed_ms": len(elapsed_values),
            "missing_elapsed_ms_jobs": len(task_rows) - len(elapsed_values),
            "elapsed_ms": _numeric_stats(elapsed_values),
            "jobs_with_model_calls": len(model_call_values),
            "missing_model_calls_jobs": len(task_rows) - len(model_call_values),
            "model_calls": _numeric_stats(model_call_values),
        }

    return {
        "scope": "目标账号且目标知识库精确匹配的任务记录",
        "total_jobs": len(jobs),
        "by_kind": by_kind,
        "by_status": by_status,
        "excluded_owner_mismatch_jobs": excluded_owner_mismatch,
        "structure_jobs": {
            "denominator": len(structure_jobs),
            "jobs_with_proposal": len(proposal_jobs),
            "malformed_proposals": malformed_proposals,
            "pending_confirmation": pending_count,
            "pending_with_outdated_tree_version": pending_outdated,
            "applied": applied_count,
            "rejected": rejected_count,
            "conflicting_applied_and_rejected_flags": conflicting_flags,
            "exact_duplicate_proposals": {
                "denominator_jobs_with_proposal": len(proposal_jobs),
                "definition": "同范围内成功结构任务的 scope.proposal 规范 JSON 完全相同（忽略字典键顺序，不忽略字段值）",
                "groups": len(duplicate_proposal_groups),
                "jobs_in_duplicate_groups": sum(len(group) for group in duplicate_proposal_groups),
                "extra_duplicate_jobs": sum(len(group) - 1 for group in duplicate_proposal_groups),
            },
            "duplicate_dedup_keys": {
                "denominator_structure_jobs": len(structure_jobs),
                "definition": "同范围内结构任务的非空 scope.dedup_key 完全相同",
                "groups": len(duplicate_dedup_groups),
                "jobs_in_duplicate_groups": sum(len(group) for group in duplicate_dedup_groups),
                "extra_duplicate_jobs": sum(len(group) - 1 for group in duplicate_dedup_groups),
                "legacy_jobs_without_dedup_key": legacy_without_dedup,
            },
            "timing": timing(structure_jobs),
            "timing_definition": "scope.elapsed_ms 为任务执行器记录的整体墙钟耗时（含数据库与模型批次，不是供应商单次延迟）；scope.model_calls 为已记录模型批次数；失败/停止/旧格式任务可能缺少这些字段，按缺失计数，不计入均值分母。",
        },
        "timing": {
            "all_jobs": timing(jobs),
            "structure_jobs": timing(structure_jobs),
        },
    }


async def _audit_wiki_entries(db, user_id: str, kb_id: str) -> dict:
    threshold = max(1, int(settings.llm_wiki_publish_threshold))
    wiki = WikiService(db, threshold)
    entries = list(
        await db.scalars(
            select(WikiEntry)
            .where(WikiEntry.user_id == user_id)
            .order_by(WikiEntry.id)
        )
    )
    excluded = Counter()
    target_entries = []
    for entry in entries:
        if entry.kb_id is None:
            excluded["missing_kb_id"] += 1
            continue
        if str(entry.kb_id) != kb_id:
            excluded["other_kb"] += 1
            continue
        scope = wiki.parse_scope(entry)
        if scope is None:
            excluded["ambiguous_scope"] += 1
            continue
        scope_kbs = {str(value) for value in (scope.get("kb_ids") or [])}
        if scope_kbs != {kb_id}:
            excluded["non_target_scope"] += 1
            continue
        target_entries.append(entry)

    categories = {
        "candidate": [],
        "published": [],
        "invalid": [],
    }
    valid_legacy_source_missing_kb_id = 0
    for entry in target_entries:
        valid = await wiki.is_entry_valid(entry, require_sources=True)
        if not valid:
            categories["invalid"].append(entry)
            continue
        if entry.is_published:
            categories["published"].append(entry)
        else:
            categories["candidate"].append(entry)
        if isinstance(entry.sources, list) and any(
            isinstance(source, dict) and source.get("kb_id") is None
            for source in entry.sources
        ):
            valid_legacy_source_missing_kb_id += 1

    def ask_count(entry) -> int:
        value = entry.ask_count
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            return value
        return 0

    def summarize_category(category_entries, *, thresholded: bool):
        ask_values = [ask_count(entry) for entry in category_entries]
        result = {
            "entries": len(category_entries),
            "ask_count_sum": sum(ask_values),
            "ask_count_min": min(ask_values) if ask_values else None,
            "ask_count_max": max(ask_values) if ask_values else None,
        }
        if thresholded:
            result["ask_count_at_or_above_threshold"] = sum(
                1 for value in ask_values if value >= threshold
            )
            result["ask_count_below_threshold"] = sum(
                1 for value in ask_values if value < threshold
            )
        else:
            result["ask_count_at_or_above_threshold"] = sum(
                1 for value in ask_values if value >= threshold
            )
        return result

    candidate_summary = summarize_category(categories["candidate"], thresholded=True)
    published_summary = summarize_category(categories["published"], thresholded=True)
    invalid_summary = summarize_category(categories["invalid"], thresholded=False)
    valid_entries = categories["candidate"] + categories["published"]
    valid_ask_values = [ask_count(entry) for entry in valid_entries]
    all_ask_values = [ask_count(entry) for entry in target_entries]

    other_account_target_kb = int(
        await db.scalar(
            select(func.count())
            .select_from(WikiEntry)
            .where(WikiEntry.kb_id == kb_id, WikiEntry.user_id != user_id)
        )
        or 0
    )
    total_target_entries = len(target_entries)
    return {
        "scope": "目标账号的 Wiki 条目中，kb_id 目标库且可解析为仅本库范围（单库/本库章节/本库资料等）的条目；全局、多库、其他库和范围不明条目不混入统计",
        "configured_publish_threshold": threshold,
        "threshold_source": "读取 settings.llm_wiki_publish_threshold；评估过程不修改配置或发布策略",
        "target_scoped_entries": total_target_entries,
        "valid_entries": len(valid_entries),
        "invalid_entries": len(categories["invalid"]),
        "categories": {
            "candidate": candidate_summary,
            "published": published_summary,
            "invalid": invalid_summary,
        },
        "ask_count": {
            "target_scoped_entries": total_target_entries,
            "all_categories_sum": sum(all_ask_values),
            "valid_entries_sum": sum(valid_ask_values),
            "valid_entries_min": min(valid_ask_values) if valid_ask_values else None,
            "valid_entries_max": max(valid_ask_values) if valid_ask_values else None,
            "invalid_entries_sum": invalid_summary["ask_count_sum"],
            "note": "ask_count 是按规范化问题+范围聚合的提问次数，不是逐轮对话历史；同一用户重复提问/命中也会增加；每个问题+范围只保存最近一次答案。",
        },
        "high_frequency": {
            "threshold": threshold,
            "valid_entries_at_or_above_threshold": sum(
                1 for value in valid_ask_values if value >= threshold
            ),
            "valid_entries_below_threshold": sum(
                1 for value in valid_ask_values if value < threshold
            ),
            "candidate_at_or_above_threshold": candidate_summary["ask_count_at_or_above_threshold"],
            "published_at_or_above_threshold": published_summary["ask_count_at_or_above_threshold"],
            "invalid_at_or_above_threshold": invalid_summary.get("ask_count_at_or_above_threshold", 0),
        },
        "legacy_compatibility": {
            "valid_entries_with_source_missing_optional_kb_id": valid_legacy_source_missing_kb_id,
            "note": "旧来源缺可选 kb_id 仍按现有 WikiService 来源校验规则判断有效性；缺 point_id/content_id、空来源或范围不可验证按失效统计。",
        },
        "history_model": {
            "conversation_turns_available": False,
            "stored_granularity": "one latest answer/sources per normalized question and scope plus aggregate ask_count",
            "non_conversation_history": True,
        },
        "excluded_target_user_entries": {
            "missing_kb_id": excluded["missing_kb_id"],
            "other_kb": excluded["other_kb"],
            "ambiguous_scope": excluded["ambiguous_scope"],
            "non_target_scope": excluded["non_target_scope"],
            "other_account_entries_with_target_kb": other_account_target_kb,
        },
    }


async def _resolve_account(db, *, user_id: str | None, email: str | None) -> User:
    has_id = bool(user_id and str(user_id).strip())
    has_email = bool(email and str(email).strip())
    if has_id == has_email:
        raise ValidationError("必须且只能显式指定账号（user_id 或 email 二选一）")
    if has_id:
        try:
            user = await db.get(User, str(user_id).strip())
        except ValueError:
            user = None
    else:
        normalized_email = str(email).strip().casefold()
        user = await db.scalar(select(User).where(func.lower(User.email) == normalized_email))
    if user is None:
        raise NotFoundError("目标账号不存在")
    return user


async def evaluate_quality_audit(
    db,
    *,
    user_id: str | None = None,
    email: str | None = None,
    kb_id: str,
    sample_size: int = DEFAULT_SAMPLE_SIZE,
    seed: int = DEFAULT_SAMPLE_SEED,
) -> dict:
    """Evaluate one explicit account and one owned knowledge base read-only."""
    if not isinstance(sample_size, int) or isinstance(sample_size, bool) or sample_size < 1:
        raise ValidationError("sample_size 必须为正整数")
    if not isinstance(seed, int) or isinstance(seed, bool):
        raise ValidationError("seed 必须为整数")
    kb_id = str(kb_id).strip() if kb_id is not None else ""
    if not kb_id:
        raise ValidationError("必须显式指定知识库 kb_id")
    user = await _resolve_account(db, user_id=user_id, email=email)
    kb = await db.get(KnowledgeBase, kb_id)
    if kb is None:
        raise NotFoundError("知识库不存在")
    if str(kb.user_id) != str(user.id):
        raise PermissionError("知识库不属于目标账号")
    uid = str(user.id)
    account_ref = hashlib.sha256(uid.encode("utf-8")).hexdigest()[:12]
    kb_ref = hashlib.sha256(kb_id.encode("utf-8")).hexdigest()[:12]

    knowledge_points = await _audit_knowledge_points(db, uid, kb_id, sample_size, seed)
    tasks = await _audit_organization_jobs(db, uid, kb_id, int(kb.tree_version or 0))
    wiki = await _audit_wiki_entries(db, uid, kb_id)

    return {
        "schema_version": SCHEMA_VERSION,
        "read_only": True,
        "scope": {
            "account_ref": account_ref,
            "knowledge_base_ref": kb_ref,
            "account_bound": True,
            "knowledge_base_owned": True,
            "rule": "账号与知识库均显式绑定且归属匹配；其他账号、其他知识库、跨库关联及范围不明记录不混入",
        },
        "knowledge_point_quality": knowledge_points,
        "organization_tasks": tasks,
        "wiki_frequency": wiki,
        "excluded_records": {
            "archived_points_in_target_kb": knowledge_points["excluded_records"]["archived_points"],
            "organization_jobs_owner_mismatch": tasks["excluded_owner_mismatch_jobs"],
            "wiki_entries": wiki["excluded_target_user_entries"],
        },
        "privacy": {
            "contains_point_content": False,
            "contains_point_titles": False,
            "contains_questions_or_answers": False,
            "contains_usernames_or_emails": False,
            "contains_api_keys": False,
            "report_contains_aggregate_counts_and_ranges_only": True,
        },
        "limitations": [
            "只读评估工具：仅执行查询，不写数据库、不调用模型、不修改发布阈值/自动策略/旧数据、不迁移、不输出正文/标题原文/问答文本/账号联系方式/密钥。",
            "知识点标题长度、同文/前缀、泛化标题、重复标题、本地降级、缺标签和来源均为结构/规则启发式筛查，不等同于语义质量结论或人工验收；quality_conclusion 明确未评估语义质量。",
            "知识点总体指标分母为目标知识库内全部未归档知识点（按 point.kb_id 归属）；抽样指标使用固定 seed 的确定性哈希抽样，样本随 seed/sample_size 改变；比例分母为各自点分母，分母为 0 时比例为 null。",
            "来源缺失按来源资料缺失、归属其他知识库或非 active 统计；缺提纯正文仅统计来源有效但 distilled_text 为空；旧格式缺失字段按缺失/legacy 归类，不修改旧数据。",
            "任务评估仅使用现有 OrganizationJob.status/scope 数据：精确重复提案按成功结构任务 scope.proposal 规范 JSON 相等统计，另列 dedup_key 重复；失败/停止/旧格式缺 elapsed_ms/model_calls 时按缺失计数并排除出均值分母；elapsed_ms 为任务整体墙钟时间，不是供应商单次延迟。",
            "问答统计按现有 WikiService 有效来源和范围校验区分候选/精选/失效；只纳入目标账号目标知识库且范围可解析为仅本库的条目，全局/多库/其他库/范围不明条目单列排除计数；ask_count 是规范化问题+范围的聚合次数，非逐轮对话历史；阈值读取当前配置但不修改，高频不等同于答案正确。",
            "高频建议替代自动发布需要结合人工复核/抽样质量、误答风险和用户成本另行评估；本工具仅提供统计证据，不执行策略修改。",
        ],
    }
