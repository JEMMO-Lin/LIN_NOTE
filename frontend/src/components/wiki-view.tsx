"use client";

import { useEffect, useState } from "react";
import {
  DeleteOutlined,
  EditOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import {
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
import type { KnowledgeBase, WikiEntry } from "@/types";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  onOpenContent: (id: string) => void;
};

export function WikiView({ knowledgeBase, onOpenContent }: Props) {
  const { message } = App.useApp();
  const [items, setItems] = useState<WikiEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [allLibraries, setAllLibraries] = useState(!knowledgeBase);
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<WikiEntry | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scopeKind, setScopeKind] = useState("all");
  const kind = (item: WikiEntry) =>
    item.query_scope?.folder_id
      ? "folder"
      : item.query_scope?.topic_id
        ? "topic"
        : item.query_scope?.kb_ids
          ? "multiple"
          : "library";
  const visible = items.filter(
    (item) => scopeKind === "all" || kind(item) === scopeKind,
  );
  const [form] = Form.useForm<{ question: string; answer: string }>();

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      wikiApi
        .list(allLibraries ? undefined : knowledgeBase?.id)
        .then((result) => {
          if (active) setItems(result.data);
        })
        .catch((error) => {
          if (active)
            message.error(
              error instanceof ApiError ? error.message : "精选问答加载失败",
            );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [allLibraries, knowledgeBase?.id, message, revision]);

  const save = async () => {
    if (!editing) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      const result = await wikiApi.update(editing.id, {
        question: values.question.trim(),
        answer: values.answer.trim(),
      });
      setItems((current) =>
        current.map((item) =>
          item.id === result.data.id ? result.data : item,
        ),
      );
      setEditing(null);
      message.success("精选问答已更新");
    } catch (error) {
      if (error instanceof ApiError) message.error(error.message);
    } finally {
      setSaving(false);
    }
  };

  const togglePublished = async (item: WikiEntry) => {
    setBusyId(item.id);
    try {
      const result = await wikiApi.update(item.id, {
        is_published: !item.is_published,
      });
      setItems((current) =>
        current.map((entry) => (entry.id === item.id ? result.data : entry)),
      );
      message.success(
        result.data.is_published ? "已发布到精选问答" : "已取消发布",
      );
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : "发布状态更新失败",
      );
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    setBusyId(id);
    try {
      await wikiApi.remove(id);
      setItems((current) => current.filter((entry) => entry.id !== id));
      message.success("精选问答已删除");
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "删除失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="wiki-view view-enter">
      <div className="templates-heading">
        <div>
          <Typography.Title>精选问答</Typography.Title>
          <Typography.Paragraph>
            {knowledgeBase
              ? `管理「${knowledgeBase.name}」中由 AI 问答沉淀的候选与已发布条目。已发布答案会在再次提问时优先使用。`
              : "管理由 AI 问答沉淀的候选与已发布条目。已发布答案会在再次提问时优先使用。"}
          </Typography.Paragraph>
        </div>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => setRevision((value) => value + 1)}
        >
          刷新
        </Button>
      </div>
      {knowledgeBase && (
        <Segmented
          value={allLibraries ? "all" : "current"}
          onChange={(value) => setAllLibraries(value === "all")}
          options={[
            { label: "当前知识库", value: "current" },
            { label: "全部知识库", value: "all" },
          ]}
        />
      )}
      <div className="wiki-list">
        <Select
          aria-label="精选问答范围类型"
          value={scopeKind}
          onChange={(value) => {
            setScopeKind(value);
            if (value !== "all" && value !== "library") setAllLibraries(true);
          }}
          style={{ minWidth: 180, marginBottom: 12 }}
          options={[
            { value: "all", label: "全部范围类型" },
            { value: "library", label: "单个知识库 / 历史记录" },
            { value: "topic", label: "当前章节及子章节" },
            { value: "multiple", label: "多个知识库" },
            { value: "folder", label: "搜索整个文件夹" },
          ]}
        />
        {loading ? (
          <Skeleton active paragraph={{ rows: 6 }} />
        ) : visible.length ? (
          visible.map((item) => (
            <article className="settings-card wiki-entry" key={item.id}>
              <div className="wiki-entry-heading">
                <Typography.Title level={4}>{item.question}</Typography.Title>
                <Tag color={item.is_published ? "success" : "default"}>
                  {item.is_published ? "已发布" : "候选"}
                </Tag>
                <Tag>提问 {item.ask_count} 次</Tag>
                <Tag>
                  {kind(item) === "folder"
                    ? "搜索整个文件夹"
                    : kind(item) === "multiple"
                      ? "多个知识库"
                      : kind(item) === "topic"
                        ? "当前章节及子章节"
                        : "单个知识库 / 历史记录"}
                </Tag>
                {item.query_scope?.kb_ids && (
                  <small>范围库 ID：{item.query_scope.kb_ids.join("、")}</small>
                )}
              </div>
              <Typography.Paragraph className="wiki-answer">
                {item.answer || "尚未生成答案"}
              </Typography.Paragraph>
              <div className="wiki-sources">
                {item.sources.map(
                  (source) =>
                    source.content_id && (
                      <Button
                        type="link"
                        key={source.point_id}
                        onClick={() => onOpenContent(source.content_id!)}
                      >
                        {source.title}
                      </Button>
                    ),
                )}
              </div>
              <div className="wiki-actions">
                <Button
                  aria-label="编辑"
                  icon={<EditOutlined />}
                  onClick={() => {
                    form.setFieldsValue({
                      question: item.question,
                      answer: item.answer || "",
                    });
                    setEditing(item);
                  }}
                >
                  编辑
                </Button>
                <Button
                  aria-label={item.is_published ? "取消发布" : "发布"}
                  loading={busyId === item.id}
                  disabled={!item.answer}
                  onClick={() => togglePublished(item)}
                >
                  {item.is_published ? "取消发布" : "发布"}
                </Button>
                <Popconfirm
                  title="删除这个精选问答条目？"
                  description="内容原文不受影响。"
                  okText="删除"
                  cancelText="取消"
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
          ))
        ) : (
          <Empty description="还没有精选问答条目，先在 AI 问答中提出一个问题" />
        )}
      </div>
      <Modal
        title="编辑精选问答"
        open={!!editing}
        onCancel={() => setEditing(null)}
        onOk={save}
        confirmLoading={saving}
        okText="保存"
        cancelText="取消"
        forceRender
      >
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
