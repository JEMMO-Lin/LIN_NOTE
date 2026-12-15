"use client";

import {
  ArrowRightOutlined,
  BookOutlined,
  BranchesOutlined,
  FileImageOutlined,
  FileTextOutlined,
  LinkOutlined,
  MessageOutlined,
  PlusOutlined,
  ReadOutlined,
  ReloadOutlined,
  SearchOutlined,
  StarOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Empty,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState } from "react";

import { ApiError, contentApi, topicApi, type TopicNode } from "@/services/api";
import type { ContentItem, KnowledgeBase, KnowledgeBaseStats } from "@/types";
import { formatRelativeDate, sourceMeta, truncate } from "@/utils/format";

export type MaterialsStatusPreset =
  | "all"
  | "pending"
  | "finalizing"
  | "failed"
  | "cancelled";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  stats: KnowledgeBaseStats | null;
  statsStatus: "idle" | "loading" | "success" | "error";
  statsError: string | null;
  refreshKey: number;
  onImport: () => void;
  onCreateKnowledgeBase: () => void;
  onOpenContent: (id: string) => void;
  onRefresh: () => void;
  onViewMaterials: (status?: MaterialsStatusPreset) => void;
  onNavigate: (view: "knowledge" | "ask" | "wiki" | "search") => void;
};

type ContentCounts = {
  pending: number;
  finalizing: number;
  failed: number;
  cancelled: number;
};

export function OverviewView({
  knowledgeBase,
  stats,
  statsStatus,
  statsError,
  refreshKey,
  onImport,
  onCreateKnowledgeBase,
  onOpenContent,
  onRefresh,
  onViewMaterials,
  onNavigate,
}: Props) {
  const [recent, setRecent] = useState<ContentItem[]>([]);
  const [recentTotal, setRecentTotal] = useState(0);
  const [counts, setCounts] = useState<ContentCounts | null>(null);
  const [countsLoading, setCountsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(true);
  const [topicsError, setTopicsError] = useState("");

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    Promise.all([
      contentApi.list(knowledgeBase.id, 1, 5, { sort_by: "newest" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "pending" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "finalizing" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "failed" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "cancelled" }),
    ])
      .then(([recentResult, pending, finalizing, failed, cancelled]) => {
        if (!active) return;
        setLoadError("");
        setRecent(recentResult.data);
        setRecentTotal(recentResult.total);
        setCounts({
          pending: pending.total,
          finalizing: finalizing.total,
          failed: failed.total,
          cancelled: cancelled.total,
        });
      })
      .catch((error) => {
        if (!active) return;
        setRecent([]);
        setRecentTotal(0);
        setCounts(null);
        setLoadError(
          error instanceof ApiError ? error.message : "概览数据加载失败",
        );
      })
      .finally(() => {
        if (active) setCountsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, refreshKey]);

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    topicApi
      .tree(knowledgeBase.id)
      .then((result) => {
        if (!active) return;
        setTopicsError("");
        setTopics(result.data.nodes);
      })
      .catch((error) => {
        if (!active) return;
        setTopics([]);
        setTopicsError(
          error instanceof ApiError ? error.message : "章节概况加载失败",
        );
      })
      .finally(() => {
        if (active) setTopicsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, refreshKey]);

  useEffect(() => {
    if (!counts) return;
    if (counts.pending + counts.finalizing === 0) return;
    const timer = window.setTimeout(onRefresh, 1500);
    return () => window.clearTimeout(timer);
  }, [counts, onRefresh]);

  const growth = buildGrowthData(stats?.daily_growth || []);
  const growthTotal = growth.reduce((sum, item) => sum + item.value, 0);
  const statsReady = statsStatus === "success" && stats !== null;
  const statsLoading = statsStatus === "loading" || statsStatus === "idle";
  const statsUnavailable =
    statsStatus === "error" || (statsStatus === "success" && stats === null);
  const statsState = statsReady
    ? "success"
    : statsLoading
      ? "loading"
      : "error";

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

  const processingCount = counts
    ? counts.pending + counts.finalizing
    : 0;
  const attentionCount = counts ? counts.failed + counts.cancelled : 0;
  const rootTopics = topics.filter((node) => !node.parent_id);
  const topTopics = [...rootTopics, ...topics.filter((node) => node.parent_id)];

  return (
    <div className="overview-view view-enter">
      <section className="overview-hero">
        <div>
          <span className="eyebrow">
            {knowledgeBase.category || "知识库概览"}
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
        <Space wrap className="overview-hero-actions">
          <Button onClick={() => onViewMaterials()}>全部资料</Button>
          <Button
            type="primary"
            size="large"
            icon={<PlusOutlined />}
            onClick={onImport}
            className="hero-add-button"
          >
            添加资料
          </Button>
        </Space>
      </section>

      <section className="insight-grid">
        <article
          className="stat-card stat-card-sage"
          data-state={statsState}
          aria-busy={statsLoading || undefined}
        >
          <div className="stat-icon">
            <BookOutlined />
          </div>
          <div>
            <span>资料</span>
            <strong
              className={
                statsLoading
                  ? "stat-pending"
                  : statsUnavailable
                    ? "stat-unavailable"
                    : undefined
              }
            >
              {statsLoading
                ? "读取中…"
                : statsUnavailable
                  ? "—"
                  : stats?.content_count ?? 0}
            </strong>
            <small>
              {statsLoading
                ? "正在读取统计"
                : statsUnavailable
                  ? "统计暂时不可用"
                  : "份资料已收进当前知识库"}
            </small>
          </div>
        </article>
        <article
          className="stat-card stat-card-sky"
          data-state={statsState}
          aria-busy={statsLoading || undefined}
        >
          <div className="stat-icon">
            <StarOutlined />
          </div>
          <div>
            <span>知识点</span>
            <strong
              className={
                statsLoading
                  ? "stat-pending"
                  : statsUnavailable
                    ? "stat-unavailable"
                    : undefined
              }
            >
              {statsLoading
                ? "读取中…"
                : statsUnavailable
                  ? "—"
                  : stats?.knowledge_point_count ?? 0}
            </strong>
            <small>
              {statsLoading
                ? "正在读取统计"
                : statsUnavailable
                  ? "统计暂时不可用"
                  : "由 AI 提炼和连接"}
            </small>
          </div>
        </article>
        <article
          className={`growth-card ${statsUnavailable ? "is-error" : ""}`}
          data-state={statsState}
          aria-busy={statsLoading || undefined}
        >
          <div className="growth-copy">
            <span>近 7 天新增资料</span>
            {statsLoading ? (
              <strong className="stat-pending">读取中…</strong>
            ) : statsUnavailable ? (
              <strong className="growth-error-title">统计加载失败</strong>
            ) : (
              <strong>
                +{growthTotal}
                <small> 份</small>
              </strong>
            )}
            {statsUnavailable && (
              <small className="growth-error-detail">
                {statsError || "请稍后重试"}
              </small>
            )}
          </div>
          {statsLoading ? (
            <div
              className="mini-bars is-loading"
              aria-label="正在读取近七天统计"
            >
              <span>正在读取…</span>
            </div>
          ) : statsUnavailable ? (
            <Button
              size="small"
              className="growth-retry"
              onClick={onRefresh}
            >
              重试统计
            </Button>
          ) : (
            <div className="mini-bars" aria-label="近七天新增资料">
              {growth.map((item) => (
                <div className="mini-bar-column" key={item.label}>
                  <span
                    className="mini-bar"
                    style={{ height: `${Math.max(12, item.height)}%` }}
                    title={`${item.label}：${item.value} 份`}
                  />
                  <small>{item.label}</small>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>

      {loadError ? (
        <Alert
          className="overview-alert"
          type="error"
          showIcon
          message={loadError}
          action={<Button onClick={onRefresh}>重试</Button>}
        />
      ) : (
        <>
          {counts?.failed ? (
            <Alert
              className="overview-alert"
              type="error"
              showIcon
              message={`${counts.failed} 份资料整理失败`}
              description="打开资料详情可以查看原因并重新整理。"
              action={
                <Button size="small" onClick={() => onViewMaterials("failed")}>
                  查看并重试
                </Button>
              }
            />
          ) : null}
          {counts?.cancelled ? (
            <Alert
              className="overview-alert"
              type="warning"
              showIcon
              message={`${counts.cancelled} 份资料已停止整理`}
              description="需要时可以打开资料重新整理。"
              action={
                <Button
                  size="small"
                  onClick={() => onViewMaterials("cancelled")}
                >
                  去处理
                </Button>
              }
            />
          ) : null}
          {processingCount > 0 ? (
            <Alert
              className="overview-alert"
              type="info"
              showIcon
              message={`${processingCount} 份资料正在整理`}
              description="整理完成后，摘要和知识点会自动更新。"
              action={
                <Button size="small" onClick={() => onViewMaterials()}>
                  查看
                </Button>
              }
            />
          ) : null}
        </>
      )}

      <section className="content-section overview-recent">
        <div className="section-heading-row">
          <div>
            <Typography.Title level={3}>最近添加</Typography.Title>
            <Typography.Text type="secondary">
              {recentTotal
                ? `当前知识库共 ${recentTotal} 份资料，先看看最近收进来的内容。`
                : "收进来的资料会按时间出现在这里。"}
            </Typography.Text>
          </div>
          <Space>
            <Button type="text" icon={<ReloadOutlined />} onClick={onRefresh}>
              刷新
            </Button>
            <Button type="link" onClick={() => onViewMaterials()}>
              查看全部 <ArrowRightOutlined />
            </Button>
          </Space>
        </div>

        {countsLoading ? (
          <div className="overview-recent-list">
            {[1, 2, 3].map((item) => (
              <div className="recent-content-item is-skeleton" key={item}>
                <Skeleton active paragraph={{ rows: 1 }} />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="最近资料暂时读取失败"
          >
            <Button onClick={onRefresh}>重试</Button>
          </Empty>
        ) : recent.length ? (
          <div className="overview-recent-list">
            {recent.map((item) => (
              <RecentContentItem
                key={item.id}
                item={item}
                onOpen={onOpenContent}
              />
            ))}
          </div>
        ) : (
          <div className="content-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="还没有资料，先添加第一份资料吧"
            >
              <Button type="primary" icon={<PlusOutlined />} onClick={onImport}>
                添加资料
              </Button>
            </Empty>
          </div>
        )}
      </section>

      <section className="overview-lower-grid">
        <article className="overview-panel">
          <Typography.Title level={3}>快捷入口</Typography.Title>
          <div className="quick-actions">
            <button
              className="quick-action-button"
              aria-label="添加新资料"
              onClick={onImport}
            >
              <PlusOutlined />
              <span>添加资料</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开我的资料"
              onClick={() => onViewMaterials()}
            >
              <FileTextOutlined />
              <span>我的资料</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开知识脉络"
              onClick={() => onNavigate("knowledge")}
            >
              <BranchesOutlined />
              <span>知识脉络</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开 AI 问答"
              onClick={() => onNavigate("ask")}
            >
              <MessageOutlined />
              <span>AI 问答</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开精选问答"
              onClick={() => onNavigate("wiki")}
            >
              <ReadOutlined />
              <span>精选问答</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开搜索"
              onClick={() => onNavigate("search")}
            >
              <SearchOutlined />
              <span>搜索</span>
            </button>
          </div>
        </article>

        <article className="overview-panel">
          <Typography.Title level={3}>整理状态</Typography.Title>
          {countsLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : counts ? (
            <>
              <p className="overview-panel-note">
                {recentTotal === 0
                  ? "还没有资料。添加资料后，这里会显示整理进度和需要处理的项目。"
                  : attentionCount === 0 && processingCount === 0
                    ? "当前资料均已整理完成，没有需要处理的失败或已停止项目。"
                    : `待整理 ${attentionCount} 份，正在整理 ${processingCount} 份。`}
              </p>
              <ul className="status-list">
                <li>
                  <span>整理中（含正在写入）</span>
                  <strong>{processingCount}</strong>
                </li>
                <li>
                  <span>整理失败</span>
                  <strong>{counts.failed}</strong>
                </li>
                <li>
                  <span>已停止</span>
                  <strong>{counts.cancelled}</strong>
                </li>
              </ul>
              {attentionCount > 0 && (
                <Button
                  type="link"
                  className="panel-link-button"
                  onClick={() =>
                    onViewMaterials(counts.failed > 0 ? "failed" : "cancelled")
                  }
                >
                  查看待处理资料 <ArrowRightOutlined />
                </Button>
              )}
            </>
          ) : (
            <p className="overview-panel-note">整理状态暂时无法读取。</p>
          )}
        </article>

        <article className="overview-panel">
          <Typography.Title level={3}>结构概况</Typography.Title>
          {topicsLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : topicsError ? (
            <>
              <p className="overview-panel-note">{topicsError}</p>
              <Button
                type="link"
                className="panel-link-button"
                onClick={onRefresh}
              >
                重试
              </Button>
            </>
          ) : topics.length ? (
            <>
              <p className="overview-panel-note">
                已保存 {topics.length} 个章节，其中 {rootTopics.length}{" "}
                个顶层章节。
                {statsReady
                  ? `共 ${stats?.knowledge_point_count ?? 0} 个知识点。`
                  : statsLoading
                    ? "知识点数量读取中。"
                    : "知识点数量暂时不可用。"}
              </p>
              <div className="overview-topic-tags">
                {topTopics.slice(0, 6).map((node) => (
                  <Tag bordered={false} key={node.id}>
                    {node.parent_id ? "↳ " : ""}
                    {node.name}
                  </Tag>
                ))}
                {topics.length > 6 && <Tag>+{topics.length - 6}</Tag>}
              </div>
              <Button
                type="link"
                className="panel-link-button"
                onClick={() => onNavigate("knowledge")}
              >
                查看知识脉络 <ArrowRightOutlined />
              </Button>
            </>
          ) : (
            <>
              <p className="overview-panel-note">
                还没有保存的章节。可以到知识脉络手动创建章节，或按需使用 AI 生成。
              </p>
              <Button
                type="link"
                className="panel-link-button"
                onClick={() => onNavigate("knowledge")}
              >
                打开知识脉络 <ArrowRightOutlined />
              </Button>
            </>
          )}
        </article>
      </section>

    </div>
  );
}

function RecentContentItem({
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
  const statusText =
    item.status === "failed"
      ? "整理失败，可打开重试"
      : item.status === "cancelled"
        ? "整理已停止，可重新整理"
        : item.status === "pending"
          ? "AI 正在整理…"
          : item.status === "finalizing"
            ? "正在写入结果…"
            : item.summary
              ? truncate(item.summary, 110)
              : "暂无摘要，打开查看内容";

  return (
    <button className="recent-content-item" onClick={() => onOpen(item.id)}>
      <span className={`content-source-icon ${meta.className}`}>{icon}</span>
      <span className="recent-content-copy">
        <strong>{item.title}</strong>
        <small
          className={
            item.status === "failed" || item.status === "cancelled"
              ? "is-attention"
              : ""
          }
        >
          {statusText}
        </small>
      </span>
      <span className="recent-content-meta">
        <Tag bordered={false} className={`source-tag ${meta.className}`}>
          {meta.label}
        </Tag>
        <small>{formatRelativeDate(item.created_at)}</small>
      </span>
      <ArrowRightOutlined className="recent-content-arrow" />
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
