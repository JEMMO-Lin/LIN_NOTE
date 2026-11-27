"use client";
import { useState } from "react";
import { Alert, App, Button, Checkbox, Select, Typography } from "antd";
import { ApiError, exportApi } from "@/services/api";
import type { KnowledgeBase } from "@/types";

export function ExportView({
  knowledgeBases,
}: {
  knowledgeBases: KnowledgeBase[];
}) {
  const { message } = App.useApp();
  const [ids, setIds] = useState<string[]>([]);
  const [format, setFormat] = useState<"json" | "markdown">("json");
  const [original, setOriginal] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await exportApi.download({
        kb_ids: ids,
        format,
        include_original: original,
        include_history: history,
      });
      message.success("导出文件已下载");
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "导出失败");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="templates-view view-enter">
      <Typography.Title>数据导出</Typography.Title>
      <p>
        选择自有知识库，导出章节、材料、知识点、标签及别名、位置、综述和库内
        Wiki。
      </p>
      <Alert
        type="info"
        message="知识内容导出，不支持直接恢复"
        description="不包含账户设置、模型密钥或登录令牌。Markdown 包也提供含实体 ID 的 JSON。"
      />
      <div className="export-options">
        <Select
          aria-label="选择导出知识库"
          mode="multiple"
          value={ids}
          onChange={setIds}
          placeholder="选择一个或多个知识库"
          options={knowledgeBases.map((kb) => ({
            value: kb.id,
            label: kb.name,
          }))}
        />
        <Select
          aria-label="导出格式"
          value={format}
          onChange={setFormat}
          options={[
            { value: "json", label: "JSON" },
            { value: "markdown", label: "Markdown + JSON" },
          ]}
        />
        <Checkbox
          checked={original}
          onChange={(event) => setOriginal(event.target.checked)}
        >
          包含原文
        </Checkbox>
        <Checkbox
          checked={history}
          onChange={(event) => setHistory(event.target.checked)}
        >
          包含归档知识、合并记录及综述历史
        </Checkbox>
        <Button
          type="primary"
          loading={busy}
          disabled={!ids.length}
          onClick={download}
        >
          下载所选知识库
        </Button>
      </div>
    </section>
  );
}
