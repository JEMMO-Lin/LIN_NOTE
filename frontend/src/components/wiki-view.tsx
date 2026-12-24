"use client";

import { useEffect, useRef, useState } from "react";
import {
  DeleteOutlined,
  EditOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";

import { ApiError, wikiApi } from "@/services/api";
import { wikiScopeFromEntry } from "@/components/query-scope-picker";
import type { KnowledgeBase, WikiEntry } from "@/types";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  knowledgeBases?: KnowledgeBase[];
  folders?: Array<{ id: string; name: string }>;
  onOpenContent: (id: string) => void;
  onReuse?: (entry: WikiEntry) => void;
};

export function WikiView({
  knowledgeBase,
  knowledgeBases = [],
  folders = [],
  onOpenContent,
  onReuse,
}: Props) {
  const { message } = App.useApp();
  const [items, setItems] = useState<WikiEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [allLibraries, setAllLibraries] = useState(!knowledgeBase);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<WikiEntry | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scopeKind, setScopeKind] = useState("all");
  const mountedRef = useRef(true);
  const requestSeq = useRef(0);
  const kind = (item: WikiEntry) => {
    const scope = wikiScopeFromEntry(item);
    if (!scope) return "invalid";
    if (scope.kind === "current") return "library";
    if (scope.kind === "all") return "global";
    return scope.kind;
  };
  const invalidated = (item: WikiEntry) => !item.answer?.trim();
  const visible = items.filter(
    (item) => scopeKind === "all" || kind(item) === scopeKind,
  );
  const invalidatedCount = visible.filter(invalidated).length;
  const publishedCount = visible.filter(
    (item) => !invalidated(item) && item.is_published,
  ).length;
  const candidateCount = visible.filter(
    (item) => !invalidated(item) && !item.is_published,
  ).length;
  const kbNames = new Map(
    knowledgeBases.map((kb) => [kb.id, kb.name] as const),
  );
  const folderNames = new Map(
    folders.map((folder) => [folder.id, folder.name] as const),
  );
  const [form] = Form.useForm<{ question: string; answer: string }>();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeq.current += 1;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const requestId = ++requestSeq.current;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setLoadError(null);
      setItems([]);
      wikiApi
        .list(allLibraries ? undefined : knowledgeBase?.id)
        .then((result) => {
          if (!active || requestId !== requestSeq.current) return;
          setItems(result.data);
        })
        .catch((error) => {
          if (!active || requestId !== requestSeq.current) return;
          setItems([]);
          setLoadError(
            error instanceof ApiError ? error.message : "精选问答加载失败",
          );
        })
        .finally(() => {
          if (active && requestId === requestSeq.current) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [allLibraries, knowledgeBase?.id, revision]);

  const scopeDescription = (item: WikiEntry) => {
    const entryScope = wikiScopeFromEntry(item);
    if (!entryScope) return "范围信息不完整";
    if (entryScope.kind === "all") return "全部知识库";
    if (entryScope.kind === "sources") {
      return `所选资料范围（${entryScope.contentIds?.length || 0} 份资料）`;
    }
    if (entryScope.kind === "folder") {
      const name = entryScope.folderId
        ? folderNames.get(entryScope.folderId)
        : null;
      return name ? `搜索整个文件夹：${name}` : "搜索整个文件夹";
    }
    if (entryScope.kind === "topic") return "当前章节及子章节";
    if (entryScope.kind === "multiple") {
      const names = (entryScope.kbIds || [])
        .map((id) => kbNames.get(id))
        .filter(Boolean);
      return names.length ? `多个知识库：${names.join("、")}` : "多个知识库";
    }
    if (item.kb_id) {
      return `来源库：${
        kbNames.get(item.kb_id) ||
        (knowledgeBase?.id === item.kb_id ? knowledgeBase.name : "未知来源库")
      }`;
    }
    return "范围信息不完整";
  };

  const canReuseEntry = (item: WikiEntry) => {
    const entryScope = wikiScopeFromEntry(item);
    if (!entryScope) return false;
    if (entryScope.kind === "current") {
      return Boolean(
        item.kb_id && knowledgeBases.some((kb) => kb.id === item.kb_id),
      );
    }
    return true;
  };

  const openEdit = (item: WikiEntry) => {
    setEditError(null);
    form.setFieldsValue({
      question: item.question,
      answer: item.answer || "",
    });
    setEditing(item);
  };

  const save = async () => {
    if (!editing || saving) return;
    let values: { question: string; answer: string };
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const targetId = editing.id;
    setSaving(true);
    setEditError(null);
    try {
      const result = await wikiApi.update(targetId, {
        question: values.question.trim(),
        answer: values.answer.trim(),
      });
      if (!mountedRef.current) return;
      if (result.data.id !== targetId) {
        setEditError("更新结果与当前条目不一致，请刷新后重试");
        return;
      }
      setItems((current) =>
        current.map((item) =>
          item.id === result.data.id ? result.data : item,
        ),
      );
      setEditing(null);
      message.success("精选问答已更新");
    } catch (error) {
      if (!mountedRef.current) return;
      const detail =
        error instanceof ApiError ? error.message : "精选问答保存失败";
      setEditError(detail);
      message.error(detail);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const togglePublished = async (item: WikiEntry) => {
    if (busyId) return;
    const target = !item.is_published;
    setBusyId(item.id);
    try {
      const result = await wikiApi.update(item.id, { is_published: target });
      if (!mountedRef.current) return;
      if (result.data.id !== item.id || result.data.is_published !== target) {
        message.error("发布状态未确认，已刷新精选问答，请重试");
        setRevision((value) => value + 1);
        return;
      }
      setItems((current) =>
        current.map((entry) =>
          entry.id === item.id ? result.data : entry,
        ),
      );
      message.success(target ? "已发布到精选问答" : "已取消发布");
    } catch (error) {
      if (!mountedRef.current) return;
      message.error(
        error instanceof ApiError ? error.message : "发布状态更新失败",
      );
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    try {
      await wikiApi.remove(id);
      if (!mountedRef.current) return;
      setItems((current) => current.filter((entry) => entry.id !== id));
      message.success("精选问答已删除");
    } catch (error) {
      if (!mountedRef.current) return;
      message.error(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  return (
    <div className="wiki-view view-enter">
      <div className="templates-heading">
        <div>
          <Typography.Title>精选问答</Typography.Title>
          <Typography.Paragraph>
            {knowledgeBase
              ? `管理「${knowledgeBase.name}」中由 AI 问答沉淀的候选与已发布条目。`
              : "管理由 AI 问答沉淀的候选与已发布条目。"}
            AI 问答会按问题和范围自动保存或更新候选并累计提问次数，保留最近一次回答；发布后的条目会在相同范围再次提出相同问题时优先复用。可在本页编辑、发布、取消发布、复用问题和删除；失效条目仅保留问题与计次，需重新提问生成新答案后才能发布，不能直接编辑或重新发布；这里不保存逐轮对话历史。
          </Typography.Paragraph>
        </div>
        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          onClick={() => setRevision((value) => value + 1)}
        >
          刷新
        </Button>
      </div>
      {knowledgeBase && (
        <Segmented
          value={allLibraries ? "all" : "current"}
          onChange={(value) => {
            const showAll = value === "all";
            setAllLibraries(showAll);
            if (
              !showAll &&
              scopeKind !== "all" &&
              scopeKind !== "library"
            ) {
              setScopeKind("all");
            }
          }}
          options={[
            { label: "当前知识库", value: "current" },
            { label: "全部知识库", value: "all" },
          ]}
        />
      )}
      <div className="wiki-list">
        <div className="wiki-filter-row">
          <Select
            aria-label="精选问答范围类型"
            value={scopeKind}
            onChange={(value) => {
              setScopeKind(value);
              if (value !== "all" && value !== "library") setAllLibraries(true);
            }}
            style={{ minWidth: 200 }}
            options={[
              { value: "all", label: "全部范围类型" },
              { value: "library", label: "单个知识库" },
              { value: "global", label: "全部知识库" },
              { value: "topic", label: "当前章节及子章节" },
              { value: "multiple", label: "多个知识库" },
              { value: "sources", label: "所选资料范围" },
              { value: "folder", label: "搜索整个文件夹" },
            ]}
          />
          {!loading && !loadError && (
            <Typography.Text type="secondary">
              共 {visible.length} 条：候选 {candidateCount} · 已发布{" "}
              {publishedCount}
              {invalidatedCount > 0 ? ` · 已失效 ${invalidatedCount}` : ""}
            </Typography.Text>
          )}
        </div>
        {loading ? (
          <Skeleton active paragraph={{ rows: 6 }} />
        ) : loadError ? (
          <Alert
            type="error"
            showIcon
            message="精选问答加载失败"
            description={loadError}
            action={
              <Button
                size="small"
                onClick={() => setRevision((value) => value + 1)}
              >
                重试读取
              </Button>
            }
          />
        ) : visible.length ? (
          visible.map((item) => {
            const isInvalidated = invalidated(item);
            const reusable = canReuseEntry(item);
            return (
            <article
              className={`settings-card wiki-entry ${
                isInvalidated ? "wiki-entry-invalidated" : ""
              }`}
              key={item.id}
            >
              <div className="wiki-entry-heading">
                <Typography.Title level={4}>{item.question}</Typography.Title>
                <Tag
                  color={
                    isInvalidated
                      ? "warning"
                      : item.is_published
                        ? "success"
                        : "default"
                  }
                >
                  {isInvalidated
                    ? "已失效"
                    : item.is_published
                      ? "已发布"
                      : "候选"}
                </Tag>
                <Tag>提问 {item.ask_count} 次</Tag>
                <Tag>{scopeDescription(item)}</Tag>
              </div>
              {isInvalidated && (
                <Alert
                  className="wiki-invalidated-alert"
                  type="warning"
                  showIcon
                  message="旧答案已失效"
                  description="相关资料、来源、范围或归属已变化，旧答案与引用已清除，不再被复用或导出；问题原文和提问次数已保留，可点击“再次提问”重新生成。"
                />
              )}
              <Typography.Paragraph className="wiki-answer">
                {isInvalidated
                  ? "旧答案已失效，需重新提问生成。"
                  : item.answer}
              </Typography.Paragraph>
              <div className="wiki-sources">
                <span>参考来源</span>
                {(item.sources || []).length ? (
                  (item.sources || []).map((source) => (
                    <button
                      type="button"
                      className="wiki-source-link"
                      key={source.point_id}
                      disabled={!source.content_id}
                      aria-label={`查看引用原文：${source.title}`}
                      onClick={() =>
                        source.content_id &&
                        onOpenContent(source.content_id)
                      }
                    >
                      <strong>{source.title}</strong>
                      {source.content_title && (
                        <small>资料：{source.content_title}</small>
                      )}
                      <small>
                        来源库：
                        {(source.kb_id && kbNames.get(source.kb_id)) ||
                          (source.kb_id ? "未知来源库" : "当前知识库")}
                      </small>
                      <Tag>
                        {Math.round(
                          Math.min(
                            1,
                            Math.max(
                              0,
                              typeof source.score === "number" ? source.score : 0,
                            ),
                          ) * 100,
                        )}
                        %
                      </Tag>
                    </button>
                  ))
                ) : (
                  <small className="wiki-no-sources">暂无可用来源引用</small>
                )}
              </div>
              <div className="wiki-actions">
                <Button
                  aria-label="编辑"
                  icon={<EditOutlined />}
                  disabled={busyId === item.id || isInvalidated}
                  title={
                    isInvalidated
                      ? "旧答案已失效，不能直接编辑或重新发布，请重新提问生成"
                      : undefined
                  }
                  onClick={() => openEdit(item)}
                >
                  编辑
                </Button>
                <Button
                  aria-label={
                    isInvalidated
                      ? "旧答案已失效，重新回答前不能发布"
                      : item.is_published
                        ? "取消发布"
                        : "发布"
                  }
                  loading={busyId === item.id}
                  disabled={
                    busyId === item.id ||
                    isInvalidated ||
                    (!item.is_published && !item.answer?.trim())
                  }
                  title={
                    isInvalidated
                      ? "旧答案已失效，重新回答前不能发布"
                      : undefined
                  }
                  onClick={() => void togglePublished(item)}
                >
                  {item.is_published ? "取消发布" : "发布"}
                </Button>
                {onReuse && (
                  <Button
                    aria-label={
                      !isInvalidated && item.is_published
                        ? "复用提问"
                        : "再次提问"
                    }
                    disabled={busyId === item.id || !reusable}
                    title={
                      !reusable
                        ? "范围信息不完整或已失效，无法安全复用"
                        : isInvalidated
                          ? "仅预填问题与范围，不会自动提交；请在 AI 问答中确认后手动提问"
                          : undefined
                    }
                    onClick={() => onReuse(item)}
                  >
                    {!isInvalidated && item.is_published
                      ? "复用提问"
                      : "再次提问"}
                  </Button>
                )}
                <Popconfirm
                  title="删除这个精选问答条目？"
                  description="删除后不会再被复用；原始资料和其他问答不受影响。"
                  okText="删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => remove(item.id)}
                >
                  <Button
                    aria-label="删除"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={busyId === item.id}
                  >
                    删除
                  </Button>
                </Popconfirm>
              </div>
            </article>
            );
          })
        ) : items.length ? (
          <Empty description="当前范围筛选下没有精选问答条目">
            <Button onClick={() => setScopeKind("all")}>查看全部范围类型</Button>
          </Empty>
        ) : (
          <Empty description="还没有精选问答条目，先在 AI 问答中提出一个问题" />
        )}
      </div>
      <Modal
        title="编辑精选问答"
        open={!!editing}
        onCancel={() => {
          if (!saving) {
            setEditing(null);
            setEditError(null);
          }
        }}
        onOk={() => void save()}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        forceRender
      >
        {editError && (
          <Alert
            type="error"
            showIcon
            message={editError}
            style={{ marginBottom: 14 }}
          />
        )}
        <Form form={form} layout="vertical">
          <Form.Item
            name="question"
            label="问题"
            rules={[{ required: true, whitespace: true }, { max: 1000 }]}
          >
            <Input.TextArea autoSize={{ minRows: 2, maxRows: 5 }} />
          </Form.Item>
          <Form.Item
            name="answer"
            label="答案"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input.TextArea autoSize={{ minRows: 5, maxRows: 15 }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
