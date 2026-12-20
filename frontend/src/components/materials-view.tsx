"use client";

import {
  AppstoreOutlined,
  ArrowRightOutlined,
  CloseOutlined,
  FileImageOutlined,
  FileTextOutlined,
  FilterOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UnorderedListOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Input,
  Pagination,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";
import { useEffect, useRef, useState } from "react";

import type { MaterialsStatusPreset } from "@/components/overview-view";
import { ApiError, contentApi, topicApi, type TopicNode } from "@/services/api";
import type { ContentItem, KnowledgeBase } from "@/types";
import {
  formatFullDate,
  formatRelativeDate,
  sourceMeta,
  truncate,
} from "@/utils/format";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  refreshKey: number;
  initialStatus?: MaterialsStatusPreset;
  onImport: () => void;
  onCreateKnowledgeBase: () => void;
  onOpenContent: (id: string) => void;
  onRefresh: () => void;
};

type ViewMode = "list" | "card";

const PAGE_SIZE = 8;

const STATUS_META: Record<string, { label: string; className: string }> = {
  processed: { label: "已整理", className: "status-processed" },
  pending: { label: "整理中", className: "status-pending" },
  finalizing: { label: "正在写入", className: "status-finalizing" },
  failed: { label: "整理失败", className: "status-failed" },
  cancelled: { label: "已停止", className: "status-cancelled" },
};

function statusMeta(status: string) {
  return STATUS_META[status] || { label: status || "未知", className: "status-unknown" };
}

function trustedImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed) || typeof window === "undefined") {
    return null;
  }
  if (!/^(\/|\.\/|\.\.\/|https?:\/\/)/i.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, window.location.href);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") {
      return null;
    }
    if (resolved.origin !== window.location.origin) return null;
    return resolved.href;
  } catch {
    return null;
  }
}

function contentImageUrl(item: ContentItem) {
  const metadata = item.metadata || {};
  for (const key of [
    "cover_url",
    "thumbnail_url",
    "image_url",
    "preview_image",
    "og_image",
  ]) {
    const trusted = trustedImageUrl(metadata[key]);
    if (trusted) return trusted;
  }
  if (Array.isArray(metadata.image_urls)) {
    for (const value of metadata.image_urls) {
      const trusted = trustedImageUrl(value);
      if (trusted) return trusted;
    }
  }
  if (item.source_type === "image") {
    return trustedImageUrl(item.source_url);
  }
  return null;
}

function sourceIcon(item: ContentItem) {
  return item.source_type === "url" ? (
    <LinkOutlined />
  ) : item.source_type === "image" ? (
    <FileImageOutlined />
  ) : (
    <FileTextOutlined />
  );
}

export function MaterialsView({
  knowledgeBase,
  refreshKey,
  initialStatus = "all",
  onImport,
  onCreateKnowledgeBase,
  onOpenContent,
  onRefresh,
}: Props) {
  const { message } = App.useApp();
  const [topicNodes, setTopicNodes] = useState<TopicNode[]>([]);
  const [chapter, setChapter] = useState("all");
  const [contents, setContents] = useState<ContentItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [source, setSource] = useState("all");
  const [status, setStatus] = useState<string>(initialStatus);
  const [sort, setSort] = useState<"newest" | "oldest" | "title">("newest");
  const [includeMerged, setIncludeMerged] = useState(false);
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useState<ViewMode>("list");
  const [filterOpen, setFilterOpen] = useState(false);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const chipRemoveRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    topicApi
      .tree(knowledgeBase.id)
      .then((result) => {
        if (active) setTopicNodes(result.data.nodes);
      })
      .catch(() => {
        if (active) message.error("章节列表读取失败，仍可浏览全部资料");
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, message, refreshKey]);

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    const timer = window.setTimeout(
      async () => {
        setLoading(true);
        setLoadError("");
        try {
          const result = await contentApi.list(
            knowledgeBase.id,
            page,
            PAGE_SIZE,
            {
              keyword: keyword.trim(),
              source_type: source === "all" ? undefined : source,
              status: status === "all" ? undefined : status,
              sort_by: sort,
              include_merged: includeMerged,
              topic_id:
                chapter !== "all" && chapter !== "unclassified"
                  ? chapter
                  : undefined,
              unclassified: chapter === "unclassified",
            },
          );
          if (!active) return;
          const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
          if (page > lastPage) {
            setPage(lastPage);
            return;
          }
          setContents(result.data);
          setTotal(result.total);
        } catch (error) {
          if (active)
            setLoadError(
              error instanceof ApiError ? error.message : "资料加载失败",
            );
        } finally {
          if (active) setLoading(false);
        }
      },
      keyword ? 250 : 0,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    includeMerged,
    chapter,
    keyword,
    knowledgeBase,
    page,
    refreshKey,
    sort,
    source,
    status,
  ]);

  useEffect(() => {
    if (
      !contents.some(
        (item) => item.status === "pending" || item.status === "finalizing",
      )
    )
      return;
    const timer = window.setTimeout(onRefresh, 1500);
    return () => window.clearTimeout(timer);
  }, [contents, onRefresh]);

  if (!knowledgeBase) {
    return (
      <div className="empty-workspace">
        <div className="empty-plant">
          <span className="plant-leaf leaf-left" />
          <span className="plant-leaf leaf-right" />
          <span className="plant-stem" />
        </div>
        <Typography.Title level={2}>创建你的第一个知识库</Typography.Title>
        <Typography.Paragraph type="secondary">
          为一个正在学习、研究或热爱的主题创建空间，从第一份资料开始积累。
        </Typography.Paragraph>
        <Button
          type="primary"
          size="large"
          icon={<PlusOutlined />}
          onClick={onCreateKnowledgeBase}
        >
          新建知识库
        </Button>
      </div>
    );
  }

  const chapterNames = new Map(topicNodes.map((node) => [node.id, node.name]));
  const chapterNameFor = (item: ContentItem) =>
    item.collection_topic_id
      ? chapterNames.get(item.collection_topic_id) || "未知章节"
      : "未分类";
  const hasActiveConditions = Boolean(
    keyword.trim() ||
      chapter !== "all" ||
      source !== "all" ||
      status !== "all" ||
      includeMerged,
  );
  const activeFilterCount = [source !== "all", status !== "all", includeMerged].filter(
    Boolean,
  ).length;
  const activeChips: Array<{ key: string; label: string; clear: () => void }> = [];
  if (keyword.trim()) {
    activeChips.push({
      key: "keyword",
      label: `关键词：${truncate(keyword.trim(), 24)}`,
      clear: () => {
        setKeyword("");
        setPage(1);
      },
    });
  }
  if (chapter !== "all") {
    activeChips.push({
      key: "chapter",
      label: `章节：${
        chapter === "unclassified"
          ? "未分类"
          : chapterNames.get(chapter) || "未知章节"
      }`,
      clear: () => {
        setChapter("all");
        setPage(1);
      },
    });
  }
  if (source !== "all") {
    activeChips.push({
      key: "source",
      label: `来源：${sourceMeta[source]?.label || source}`,
      clear: () => {
        setSource("all");
        setPage(1);
      },
    });
  }
  if (status !== "all") {
    activeChips.push({
      key: "status",
      label: `状态：${statusMeta(status).label}`,
      clear: () => {
        setStatus("all");
        setPage(1);
      },
    });
  }
  if (includeMerged) {
    activeChips.push({
      key: "merged",
      label: "显示已合并内容",
      clear: () => {
        setIncludeMerged(false);
        setPage(1);
      },
    });
  }
  const clearAdvancedFilters = () => {
    setSource("all");
    setStatus("all");
    setIncludeMerged(false);
    setPage(1);
  };
  const clearAllFilters = () => {
    setKeyword("");
    setChapter("all");
    setSource("all");
    setStatus("all");
    setIncludeMerged(false);
    setPage(1);
  };
  const closeFilterPanel = () => {
    setFilterOpen(false);
    filterButtonRef.current?.focus();
  };
  const focusAfterChipsChange = (target: number | "filter") => {
    window.setTimeout(() => {
      if (target === "filter") {
        filterButtonRef.current?.focus();
        return;
      }
      const buttons = chipRemoveRefs.current.filter(
        (node): node is HTMLButtonElement => Boolean(node),
      );
      if (!buttons.length) {
        filterButtonRef.current?.focus();
        return;
      }
      buttons[Math.min(target, buttons.length - 1)]?.focus();
    }, 0);
  };
  const clearAllAndRefocus = () => {
    clearAllFilters();
    focusAfterChipsChange("filter");
  };

  return (
    <div className="materials-view view-enter">
      <section className="materials-heading">
        <div>
          <Typography.Title>我的资料</Typography.Title>
          <Typography.Paragraph>
            管理「{knowledgeBase.name}」的资料；按关键词、章节、来源、状态或时间筛选与回看。
          </Typography.Paragraph>
        </div>
        <div className="materials-heading-actions">
          <Button
            aria-label="刷新"
            icon={<ReloadOutlined />}
            onClick={onRefresh}
          >
            刷新
          </Button>
          <Button
            className="materials-add-button"
            type="primary"
            icon={<PlusOutlined />}
            onClick={onImport}
          >
            添加资料
          </Button>
        </div>
      </section>

      <section className="content-section">
        <div className="content-toolbar materials-controls" role="toolbar" aria-label="资料筛选与视图">
          <Input
            allowClear
            className="materials-search"
            prefix={<SearchOutlined />}
            placeholder="搜索资料标题、正文或摘要"
            aria-label="在当前知识库中筛选"
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(1);
            }}
          />
          <Select
            aria-label="章节筛选"
            className="materials-chapter-select"
            value={chapter}
            onChange={(value) => {
              setChapter(value);
              setPage(1);
            }}
            options={[
              { value: "all", label: "全部章节" },
              { value: "unclassified", label: "未分类" },
              ...topicNodes.map((node) => ({
                value: node.id,
                label: `${node.name}（含子章节）`,
              })),
            ]}
          />
          <Button
            ref={filterButtonRef}
            className="materials-filter-button"
            icon={<FilterOutlined />}
            aria-label="筛选"
            aria-expanded={filterOpen}
            aria-controls="materials-filter-panel"
            onClick={() => setFilterOpen((open) => !open)}
          >
            筛选
            {activeFilterCount > 0 && (
              <span className="filter-count" aria-hidden="true">
                {activeFilterCount}
              </span>
            )}
          </Button>
          <Select
            aria-label="内容排序"
            className="materials-sort-select"
            value={sort}
            onChange={(value) => {
              setSort(value);
              setPage(1);
            }}
            options={[
              { value: "newest", label: "最新优先" },
              { value: "oldest", label: "最早优先" },
              { value: "title", label: "按标题排序" },
            ]}
          />
          <div className="materials-view-toggle" role="group" aria-label="资料视图">
            <Button
              aria-label="列表视图"
              aria-pressed={viewMode === "list"}
              icon={<UnorderedListOutlined />}
              onClick={() => setViewMode("list")}
            >
              列表
            </Button>
            <Button
              aria-label="卡片视图"
              aria-pressed={viewMode === "card"}
              icon={<AppstoreOutlined />}
              onClick={() => setViewMode("card")}
            >
              卡片
            </Button>
          </div>
        </div>

        {filterOpen && (
          <div
            id="materials-filter-panel"
            className="materials-filter-panel"
            role="region"
            aria-label="筛选面板"
            onKeyDownCapture={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                closeFilterPanel();
              }
            }}
          >
            <label className="materials-filter-field">
              <span>来源</span>
              <Select
                aria-label="内容来源"
                value={source}
                onChange={(value) => {
                  setSource(value);
                  setPage(1);
                }}
                options={[
                  { value: "all", label: "全部来源" },
                  { value: "text", label: "文本" },
                  { value: "url", label: "链接" },
                  { value: "image", label: "图片" },
                ]}
              />
            </label>
            <label className="materials-filter-field">
              <span>状态</span>
              <Select
                aria-label="整理状态"
                value={status}
                onChange={(value) => {
                  setStatus(value);
                  setPage(1);
                }}
                options={[
                  { value: "all", label: "全部状态" },
                  { value: "pending", label: "整理中" },
                  { value: "finalizing", label: "正在写入" },
                  { value: "processed", label: "已整理" },
                  { value: "failed", label: "整理失败" },
                  { value: "cancelled", label: "已停止" },
                ]}
              />
            </label>
            <Checkbox
              checked={includeMerged}
              onChange={(event) => {
                setIncludeMerged(event.target.checked);
                setPage(1);
              }}
            >
              显示已合并内容
            </Checkbox>
            <div className="materials-filter-actions">
              <Button size="small" onClick={clearAdvancedFilters}>
                清除筛选
              </Button>
              <Button
                size="small"
                type="primary"
                onClick={closeFilterPanel}
              >
                完成
              </Button>
            </div>
          </div>
        )}

        <div className="materials-summary-row">
          <span className="materials-summary">
            共 {total} 份资料
            {hasActiveConditions ? "（已筛选）" : ""}
            {topicNodes.length
              ? `，分布在 ${topicNodes.length} 个章节中`
              : ""}
            。
          </span>
          {activeChips.length > 0 && (
            <div className="active-filter-chips" aria-label="已用筛选条件">
              {activeChips.map((chip, index) => (
                <span className="active-filter-chip" key={chip.key}>
                  <span title={chip.label}>{chip.label}</span>
                  <button
                    type="button"
                    ref={(node) => {
                      chipRemoveRefs.current[index] = node;
                    }}
                    aria-label={`移除筛选：${chip.label}`}
                    onClick={() => {
                      const nextCount = activeChips.length - 1;
                      const target =
                        nextCount > 0
                          ? Math.min(index, nextCount - 1)
                          : "filter";
                      chip.clear();
                      focusAfterChipsChange(target);
                    }}
                  >
                    <CloseOutlined />
                  </button>
                </span>
              ))}
              <Button type="link" size="small" onClick={clearAllAndRefocus}>
                清除全部
              </Button>
            </div>
          )}
        </div>

        {loadError ? (
          <Alert
            type="error"
            showIcon
            message={loadError}
            action={<Button onClick={onRefresh}>重试</Button>}
          />
        ) : loading ? (
          viewMode === "list" ? (
            <div className="materials-list" aria-busy="true">
              {[1, 2, 3, 4, 5].map((item) => (
                <div className="material-row skeleton-row" key={item}>
                  <Skeleton active paragraph={{ rows: 1 }} />
                </div>
              ))}
            </div>
          ) : (
            <div className="content-grid">
              {[1, 2, 3, 4].map((item) => (
                <div className="content-card skeleton-card" key={item}>
                  <Skeleton active paragraph={{ rows: 2 }} />
                </div>
              ))}
            </div>
          )
        ) : contents.length ? (
          <>
            {viewMode === "list" ? (
              <div className="materials-list" aria-label="资料列表">
                <div className="materials-list-head" aria-hidden="true">
                  <span>名称</span>
                  <span>所属章节</span>
                  <span>来源</span>
                  <span>状态</span>
                  <span>时间</span>
                  <span />
                </div>
                {contents.map((item) => (
                  <MaterialListRow
                    key={item.id}
                    item={item}
                    chapterName={chapterNameFor(item)}
                    onOpen={onOpenContent}
                  />
                ))}
              </div>
            ) : (
              <div className="content-grid">
                {contents.map((item) => (
                  <ContentCard
                    key={item.id}
                    item={item}
                    chapterName={chapterNameFor(item)}
                    onOpen={onOpenContent}
                  />
                ))}
              </div>
            )}
            {total > PAGE_SIZE && (
              <Pagination
                current={page}
                pageSize={PAGE_SIZE}
                total={total}
                showSizeChanger={false}
                onChange={setPage}
                className="content-pagination"
              />
            )}
          </>
        ) : (
          <div className="content-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                hasActiveConditions
                  ? "没有符合筛选的资料"
                  : "这里还空着，收进第一份资料吧"
              }
            >
              {hasActiveConditions ? (
                <Button onClick={clearAllAndRefocus}>清除筛选</Button>
              ) : (
                <Button
                  type="primary"
                  aria-label="添加资料"
                  icon={<PlusOutlined />}
                  onClick={onImport}
                >
                  添加资料
                </Button>
              )}
            </Empty>
          </div>
        )}
      </section>
    </div>
  );
}

function MaterialListRow({
  item,
  chapterName,
  onOpen,
}: {
  item: ContentItem;
  chapterName: string;
  onOpen: (id: string) => void;
}) {
  const meta = sourceMeta[item.source_type] || sourceMeta.text;
  const state = statusMeta(item.status);
  return (
    <button
      type="button"
      className="material-row"
      data-status={item.status}
      onClick={() => onOpen(item.id)}
    >
      <span className="material-title-cell">
        <span className={`content-source-icon ${meta.className}`}>
          {sourceIcon(item)}
        </span>
        <span className="material-title" title={item.title}>
          {item.title}
        </span>
        {item.merge_status === "merged" && <Tag bordered={false}>已合并</Tag>}
      </span>
      <span className="material-chapter" title={chapterName}>
        {chapterName}
      </span>
      <span className="material-source">
        <Tag bordered={false} className={`source-tag ${meta.className}`}>
          {meta.label}
        </Tag>
      </span>
      <span className="material-status-cell">
        <span className={`material-status ${state.className}`}>
          {state.label}
        </span>
      </span>
      <span
        className="material-date"
        title={formatFullDate(item.created_at)}
      >
        {formatRelativeDate(item.created_at)}
      </span>
      <ArrowRightOutlined className="material-row-arrow" />
    </button>
  );
}

function ContentCard({
  item,
  chapterName,
  onOpen,
}: {
  item: ContentItem;
  chapterName: string;
  onOpen: (id: string) => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const meta = sourceMeta[item.source_type] || sourceMeta.text;
  const state = statusMeta(item.status);
  const imageUrl = contentImageUrl(item);

  return (
    <button
      type="button"
      className="content-card"
      data-status={item.status}
      onClick={() => onOpen(item.id)}
    >
      {imageUrl && !imageFailed && (
        <div className="content-card-image">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
          />
        </div>
      )}
      <div className="content-card-top">
        <span className={`content-source-icon ${meta.className}`}>
          {sourceIcon(item)}
        </span>
        <span className="content-date">
          {formatRelativeDate(item.created_at)}
        </span>
      </div>
      <h3 title={item.title}>{item.title}</h3>
      {item.summary ? (
        <p>{truncate(item.summary, 120)}</p>
      ) : (
        <div
          className={`processing-line ${item.status === "failed" || item.status === "cancelled" ? "is-failed" : ""}`}
        >
          <span />
          {item.status === "failed"
            ? "整理失败，打开后可重试"
            : item.status === "cancelled"
              ? "整理已停止，打开后可重新整理"
              : item.status === "finalizing"
                ? "正在写入结果…"
                : item.status === "processed"
                  ? "暂无摘要，打开查看内容"
                  : "AI 正在整理…"}
        </div>
      )}
      <div className="content-card-footer">
        <div className="content-card-meta">
          <span className="content-chapter" title={chapterName}>
            {chapterName}
          </span>
          <Tag bordered={false} className={`source-tag ${meta.className}`}>
            {meta.label}
          </Tag>
          <Tag bordered={false} className={`material-status-tag ${state.className}`}>
            {state.label}
          </Tag>
          {item.merge_status === "merged" && (
            <Tag bordered={false}>已合并</Tag>
          )}
        </div>
        <ArrowRightOutlined />
      </div>
    </button>
  );
}
