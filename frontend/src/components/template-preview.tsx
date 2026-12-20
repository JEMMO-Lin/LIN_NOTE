"use client";
import { useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Empty,
  Form,
  Select,
  Typography,
  type FormInstance,
} from "antd";
import { SummaryRenderer } from "@/components/summary-renderer";
import { ModelSourceNotice } from "@/components/model-source-notice";
import { ApiError, contentApi, templateApi } from "@/services/api";
import type { ContentItem, KnowledgeBase, TemplateField } from "@/types";

export function TemplatePreview({
  form,
  knowledgeBases,
  onBeforeGenerate,
}: {
  form: FormInstance;
  knowledgeBases: KnowledgeBase[];
  onBeforeGenerate?: () => boolean;
}) {
  const { message } = App.useApp();
  const fields: TemplateField[] = Form.useWatch("fields", form) || [];
  const style = Form.useWatch("default_style", form) || "medium";
  const signature = JSON.stringify({ fields, style });
  const example = Object.fromEntries(
    fields.map((field) => [
      field.name,
      style === "brief"
        ? "按主题积累知识，保留来源。"
        : style === "detailed"
          ? "示例：先保存来源资料，再提取独立知识点，核对来源并建立章节关联。适用于持续学习，区分已验证结论与待核实推断。"
          : "示例：保存资料，提取独立知识，按主题组织并保留来源证据。",
    ]),
  );
  const [selectedKb, setSelectedKb] = useState<string>();
  const kbId = selectedKb || knowledgeBases[0]?.id;
  const [items, setItems] = useState<ContentItem[]>([]);
  const [keyword, setKeyword] = useState("");
  const [contentId, setContentId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [actual, setActual] = useState<{
    result: Record<string, unknown>;
    signature: string;
    title: string;
    configurationLabel?: string;
    fields: TemplateField[];
  }>();
  useEffect(() => {
    if (!kbId) return;
    let active = true;
    const timer = window.setTimeout(() => {
      contentApi
        .list(kbId, 1, 30, { keyword, status: "processed" })
        .then((response) => {
          if (active) setItems(response.data);
        })
        .catch(() => message.error("资料读取失败"));
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [kbId, keyword, message]);
  const generate = async () => {
    if (onBeforeGenerate && !onBeforeGenerate()) return;
    try {
      const draft = await form.validateFields();
      if (!contentId) return;
      setBusy(true);
      const inputSignature = JSON.stringify({
        fields: draft.fields,
        style: draft.default_style,
      });
      const response = await templateApi.preview({
        ...draft,
        content_id: contentId,
      });
      setActual({
        result: response.data.result,
        title: response.data.content_title,
        configurationLabel: response.data.configuration_label,
        signature: inputSignature,
        fields: draft.fields,
      });
    } catch (error) {
      if (error instanceof ApiError) message.error(error.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className="template-preview">
      <Typography.Title level={4}>即时示例预览</Typography.Title>
      <p>示例不调用模型，不产生模型费用。</p>
      {fields.length ? (
        <SummaryRenderer result={example} fields={fields} />
      ) : (
        <Empty description="添加字段后查看示例" />
      )}
      <Typography.Title level={4}>真实资料试生成</Typography.Title>
      <Alert
        type="info"
        message="调用当前所选模型，可能产生费用"
        description="仅显式点击后调用；试生成不覆盖资料摘要。"
      />
      <ModelSourceNotice />
      <Select
        aria-label="试用知识库"
        value={kbId}
        onChange={(value) => {
          setSelectedKb(value);
          setContentId(undefined);
          setItems([]);
        }}
        options={knowledgeBases.map((kb) => ({ value: kb.id, label: kb.name }))}
      />
      <Select
        aria-label="试用资料"
        showSearch
        filterOption={false}
        onSearch={setKeyword}
        value={contentId}
        onChange={setContentId}
        placeholder="搜索并选择已提纯资料"
        options={items.map((item) => ({ value: item.id, label: item.title }))}
      />
      <Button disabled={!contentId} loading={busy} onClick={generate}>
        使用真实资料试生成
      </Button>
      {actual && (
        <>
          <Typography.Title level={5}>
            实际结果 · {actual.title}
          </Typography.Title>
          {actual.configurationLabel && (
            <p>本次使用：{actual.configurationLabel}</p>
          )}
          {actual.signature !== signature && (
            <Alert
              type="warning"
              message="模板已修改，实际预览已过期，请重新生成"
            />
          )}
          <SummaryRenderer result={actual.result} fields={actual.fields} />
        </>
      )}
    </aside>
  );
}
