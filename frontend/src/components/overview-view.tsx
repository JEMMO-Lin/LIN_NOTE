"use client";

import {
  ArrowRightOutlined,
  BookOutlined,
  FileImageOutlined,
  FileTextOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  StarOutlined,
} from "@ant-design/icons";
import {
  Button,
  App,
  Alert,
  Checkbox,
  Empty,
  Input,
  Pagination,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState } from "react";
import { ApiError, contentApi, topicApi, type TopicNode } from "@/services/api";

import type { ContentItem, KnowledgeBase, KnowledgeBaseStats } from "@/types";
import { formatRelativeDate, sourceMeta, truncate } from "@/utils/format";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  stats: KnowledgeBaseStats | null;
  refreshKey: number;
  onImport: () => void;
  onCreateKnowledgeBase: () => void;
  onOpenContent: (id: string) => void;
  onRefresh: () => void;
};

const PAGE_SIZE = 8;

export function OverviewView({
  knowledgeBase,
  stats,
  refreshKey,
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
  const [status, setStatus] = useState("all");
  const [sort, setSort] = useState<"newest" | "oldest" | "title">("newest");
  const [includeMerged, setIncludeMerged] = useState(false);
  const [page, setPage] = useState(1);
  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    topicApi
      .tree(knowledgeBase.id)
      .then((result) => {
        if (active) setTopicNodes(result.data.nodes);
      })
      .catch(() => {
        if (active) message.error("章节列表读取失败，仍可浏览全部材料");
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
              error instanceof ApiError ? error.message : "内容加载失败",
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

  const growth = buildGrowthData(stats?.daily_growth || []);

  if (!knowledgeBase) {
    return (
      <div className="empty-workspace">
        <div className="empty-plant">
          <span className="plant-leaf leaf-left" />
          <span className="plant-leaf leaf-right" />
          <span className="plant-stem" />
        </div>
        <Typography.Title level={2}>种下第一个知识库</Typography.Title>
        <Typography.Paragraph type="secondary">
          为你正在学习、研究或热爱的主题创建一个空间，从第一条内容开始积累。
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

  return (
    <div className="overview-view view-enter">
      <section className="overview-hero">
        <div>
          <span className="eyebrow">
            {knowledgeBase.category || "MY KNOWLEDGE SPACE"}
          </span>
          <Typography.Title>
            {knowledgeBase.name}
            <span className="title-spark">✦</span>
          </Typography.Title>
          <Typography.Paragraph>
            {knowledgeBase.description ||
              "把新发现收进来，让它们在这里慢慢连接、生长。"}
          </Typography.Paragraph>
          {knowledgeBase.tags.length > 0 && (
            <div className="hero-tags">
              {knowledgeBase.tags.map((tag) => (
                <Tag bordered={false} key={tag}>
                  {tag}
                </Tag>
              ))}
            </div>
          )}
        </div>
        <Button
          type="primary"
          size="large"
          icon={<PlusOutlined />}
          onClick={onImport}
          className="hero-add-button"
        >
          添加内容
        </Button>
      </section>

      <section className="insight-grid">
        <article className="stat-card stat-card-sage">
          <div className="stat-icon">
            <BookOutlined />
          </div>
          <div>
            <span>收藏内容</span>
            <strong>{stats?.content_count ?? total}</strong>
            <small>条内容正在沉淀</small>
          </div>
        </article>
        <article className="stat-card stat-card-sky">
          <div className="stat-icon">
            <StarOutlined />
          </div>
          <div>
            <span>知识点</span>
            <strong>{stats?.knowledge_point_count ?? 0}</strong>
            <small>由 AI 提炼和连接</small>
          </div>
        </article>
        <article className="growth-card">
          <div className="growth-copy">
            <span>近 7 天生长</span>
            <strong>
              +{growth.reduce((sum, item) => sum + item.value, 0)}
              <small> 条</small>
            </strong>
          </div>
          <div className="mini-bars" aria-label="近七天内容增长">
            {growth.map((item) => (
              <div className="mini-bar-column" key={item.label}>
                <span
                  className="mini-bar"
                  style={{ height: `${Math.max(12, item.height)}%` }}
                  title={`${item.label}：${item.value} 条`}
                />
                <small>{item.label}</small>
              </div>
            ))}
          </div>
        </article>
      </section>

      <section className="content-section">
        <div className="section-heading-row">
          <div>
            <Typography.Title level={3}>最近内容</Typography.Title>
            <Typography.Text type="secondary">
              共 {total} 条，继续回看会产生新的连接。
            </Typography.Text>
          </div>
          <Button type="text" icon={<ReloadOutlined />} onClick={onRefresh}>
            刷新
          </Button>
        </div>

        <div className="content-toolbar">
          <Select
            aria-label="收藏章节筛选"
            value={chapter}
            onChange={(value) => {
              setChapter(value);
              setPage(1);
            }}
            options={[
              { value: "all", label: "全部章节" },
              { value: "unclassified", label: "未设置收藏章节" },
              ...topicNodes.map((node) => ({
                value: node.id,
                label: `${node.name}（含子章节）`,
              })),
            ]}
          />
          <Input
            allowClear
            prefix={<SearchOutlined />}
            placeholder="在当前知识库中筛选"
            aria-label="在当前知识库中筛选"
            value={keyword}
            onChange={(event) => {
              setKeyword(event.target.value);
              setPage(1);
            }}
          />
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
          <Select
            aria-label="内容排序"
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
          <Checkbox
            checked={includeMerged}
            onChange={(event) => {
              setIncludeMerged(event.target.checked);
              setPage(1);
            }}
          >
            显示已合并内容
          </Checkbox>
        </div>

        {loadError ? (
          <Alert
            type="error"
            showIcon
            message={loadError}
            action={<Button onClick={onRefresh}>重试</Button>}
          />
        ) : loading ? (
          <div className="content-grid">
            {[1, 2, 3, 4].map((item) => (
              <div className="content-card skeleton-card" key={item}>
                <Skeleton active paragraph={{ rows: 3 }} />
              </div>
            ))}
          </div>
        ) : contents.length ? (
          <>
            <div className="content-grid">
              {contents.map((item) => (
                <ContentCard key={item.id} item={item} onOpen={onOpenContent} />
              ))}
            </div>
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
                keyword || source !== "all" || status !== "all"
                  ? "没有符合筛选的内容"
                  : "这里还空着，收进第一条内容吧"
              }
            >
              {!keyword && source === "all" && status === "all" && (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={onImport}
                >
                  添加内容
                </Button>
              )}
            </Empty>
          </div>
        )}
      </section>
    </div>
  );
}

function ContentCard({
  item,
  onOpen,
}: {
  item: ContentItem;
  onOpen: (id: string) => void;
}) {
  const meta = sourceMeta[item.source_type] || sourceMeta.text;
  const icon =
    item.source_type === "url" ? (
      <LinkOutlined />
    ) : item.source_type === "image" ? (
      <FileImageOutlined />
    ) : (
      <FileTextOutlined />
    );

  return (
    <button className="content-card" onClick={() => onOpen(item.id)}>
      <div className="content-card-top">
        <span className={`content-source-icon ${meta.className}`}>{icon}</span>
        <span className="content-date">
          {formatRelativeDate(item.created_at)}
        </span>
      </div>
      <h3>{item.title}</h3>
      {item.summary ? (
        <p>{truncate(item.summary, 100)}</p>
      ) : (
        <div
          className={`processing-line ${item.status === "failed" || item.status === "cancelled" ? "is-failed" : ""}`}
        >
          <span />
          {item.status === "failed"
            ? "AI 整理未完成"
            : item.status === "cancelled"
              ? "AI 整理已停止"
              : item.status === "finalizing"
                ? "正在写入结果…"
                : item.status === "processed"
                  ? "暂无摘要，打开查看内容"
                  : "AI 正在提炼…"}
        </div>
      )}
      <div className="content-card-footer">
        <Tag bordered={false} className={`source-tag ${meta.className}`}>
          {meta.label}
        </Tag>
        <ArrowRightOutlined />
      </div>
    </button>
  );
}

function buildGrowthData(growth: KnowledgeBaseStats["daily_growth"]) {
  const days = growth.map((day) => {
    const date = new Date(`${day.date}T12:00:00Z`);
    return {
      key: day.date,
      label: new Intl.DateTimeFormat("zh-CN", {
        weekday: "short",
        timeZone: "UTC",
      })
        .format(date)
        .replace("周", ""),
      value: day.count,
      height: 0,
    };
  });

  const max = Math.max(...days.map((day) => day.value), 1);
  return days.map((day) => ({
    ...day,
    height: Math.round((day.value / max) * 100),
  }));
}
