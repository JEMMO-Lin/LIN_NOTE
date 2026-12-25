"""Read-only audit CLI for knowledge-point quality and high-frequency suggestions.

Examples:
    python scripts/audit_knowledge_quality.py --user-id <uuid> --kb-id <uuid>
    python scripts/audit_knowledge_quality.py --email user@example.com --kb-id <uuid> --sample-size 20 --seed 7

The command only reads the configured database, prints an aggregate redacted JSON
report to stdout (or --output), never calls a model, and never writes database rows.
"""
import argparse
import asyncio
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.database import async_session_factory
from app.core.exceptions import AppException
from app.services.quality_audit_service import (
    DEFAULT_SAMPLE_SEED,
    DEFAULT_SAMPLE_SIZE,
    evaluate_quality_audit,
)


class CliOutputError(Exception):
    """Safe output failure message; never includes a filesystem path."""


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="只读评估指定账号与知识库的综述输入质量启发式指标、任务提案统计和高频问答建议。",
    )
    parser.add_argument("--user-id", dest="user_id", help="显式指定账号 UUID（与 --email 二选一）")
    parser.add_argument("--email", help="显式指定账号邮箱（与 --user-id 二选一）")
    parser.add_argument("--kb-id", required=True, help="显式指定该账号拥有的知识库 UUID")
    parser.add_argument(
        "--sample-size",
        type=int,
        default=DEFAULT_SAMPLE_SIZE,
        help=f"确定性抽样知识点数量（默认 {DEFAULT_SAMPLE_SIZE}）",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=DEFAULT_SAMPLE_SEED,
        help=f"确定性抽样种子（默认 {DEFAULT_SAMPLE_SEED}）",
    )
    parser.add_argument(
        "--output",
        help="可选：以独占新建方式将 JSON 报告写入新文件；已有文件/数据库文件绝不覆盖或截断，默认输出到 stdout",
    )
    return parser


def write_output_exclusive(path_text: str, text: str) -> None:
    """Create a brand-new report file exclusively; never truncate existing files."""
    created = False
    try:
        with open(path_text, "x", encoding="utf-8", newline="\n") as handle:
            created = True
            handle.write(text + "\n")
    except FileExistsError:
        raise CliOutputError("输出目标已存在，未覆盖任何内容") from None
    except FileNotFoundError:
        raise CliOutputError("输出目录不存在，未写入报告") from None
    except PermissionError:
        raise CliOutputError("输出路径不可写或无权访问，未写入报告") from None
    except IsADirectoryError:
        raise CliOutputError("输出路径不可用，未写入报告") from None
    except OSError:
        if created:
            try:
                Path(path_text).unlink()
            except OSError:
                pass
        raise CliOutputError("无法创建输出文件，未写入报告") from None


async def _run(args) -> dict:
    async with async_session_factory() as db:
        return await evaluate_quality_audit(
            db,
            user_id=args.user_id,
            email=args.email,
            kb_id=args.kb_id,
            sample_size=args.sample_size,
            seed=args.seed,
        )


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if bool(args.user_id and args.user_id.strip()) == bool(args.email and args.email.strip()):
        parser.error("必须且只能提供 --user-id 或 --email 之一")
    try:
        report = asyncio.run(_run(args))
    except AppException as exc:
        print(f"评估失败：{exc.message}", file=sys.stderr)
        return 2
    except Exception:
        # Do not echo database rows, contact details, credentials or raw exceptions.
        print("评估失败：读取或评估过程出错，请检查只读数据库连接与参数", file=sys.stderr)
        return 1
    text = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        try:
            write_output_exclusive(args.output, text)
        except CliOutputError as exc:
            print(f"保存失败：{exc}", file=sys.stderr)
            return 2
    else:
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
