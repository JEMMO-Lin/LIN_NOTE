"use client";

import {
  ArrowRightOutlined,
  FileImageOutlined,
  FileTextOutlined,
  LinkOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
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
  Space,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState } from "react";

import type { MaterialsStatusPreset } from "@/components/overview-view";
import { ApiError, contentApi, topicApi, type TopicNode } from "@/services/api";
import type { ContentItem, KnowledgeBase } from "@/types";
import { formatRelativeDate, sourceMeta, truncate } from "@/utils/format";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  refreshKey: number;
  initialStatus?: MaterialsStatusPreset;
  onImport: () => void;
  onCreateKnowledgeBase: () => void;
  onOpenContent: (id: string) => void;
  onRefresh: () => void;
};

const PAGE_SIZE = 8;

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

  return (
    <div className="materials-view view-enter">
      <section className="materials-heading">
        <div>
          <Typography.Title>我的资料</Typography.Title>
          <Typography.Paragraph>
            管理「{knowledgeBase.name}」的全部资料，可按章节、关键词、来源和整理状态查找与回看。
          </Typography.Paragraph>
        </div>
        <Space wrap>
          <Button icon={<ReloadOutlined />} onClick={onRefresh}>
            刷新
          </Button>
          <Button type="primary" icon={<PlusOutlined />} onClick={onImport}>
            添加资料
          </Button>
        </Space>
      </section>

      <section className="content-section">
        <div className="section-heading-row">
          <div>
            <Typography.Title level={3}>资料列表</Typography.Title>
            <Typography.Text type="secondary">
              共 {total} 份资料
              {status !== "all" || source !== "all" || chapter !== "all"
                ? "（已筛选）"
                : ""}
              {topicNodes.length
                ? `，分布在 ${topicNodes.length} 个章节中`
                : ""}
              。
            </Typography.Text>
          </div>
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
              { value: "unclassified", label: "未分类" },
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
                keyword || source !== "all" || status !== "all" || chapter !== "all"
                  ? "没有符合筛选的资料"
                  : "这里还空着，收进第一份资料吧"
              }
            >
              {!keyword &&
                source === "all" &&
                status === "all" &&
                chapter === "all" && (
                  <Button
                    type="primary"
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
        <Tag bordered={false} className={`source-tag ${meta.className}`}>
          {meta.label}
        </Tag>
        <ArrowRightOutlined />
      </div>
    </button>
  );
}
