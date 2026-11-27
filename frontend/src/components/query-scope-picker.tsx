"use client";
import { useEffect, useState } from "react";
import { App, Select, Space } from "antd";
import { ApiError, folderApi, type Folder } from "@/services/api";
import type { KnowledgeBase } from "@/types";

export type QueryScope = {
  kind: "current" | "multiple" | "folder";
  kbIds?: string[];
  folderId?: string;
};
export function scopePayload(scope: QueryScope, currentId?: string | null) {
  if (scope.kind === "multiple" && scope.kbIds?.length)
    return { kb_ids: scope.kbIds };
  if (scope.kind === "folder" && scope.folderId)
    return { folder_id: scope.folderId };
  if (scope.kind === "current" && currentId) return { kb_id: currentId };
  throw new ApiError("请先选择查询知识库或文件夹", 422);
}

export function QueryScopePicker({
  value,
  onChange,
  knowledgeBases,
}: {
  value: QueryScope;
  onChange: (scope: QueryScope) => void;
  knowledgeBases: KnowledgeBase[];
}) {
  const { message } = App.useApp();
  const [folders, setFolders] = useState<Folder[]>([]);
  useEffect(() => {
    let active = true;
    folderApi
      .list()
      .then((result) => {
        if (active) setFolders(result.data);
      })
      .catch(() => message.error("查询范围读取失败"));
    return () => {
      active = false;
    };
  }, [message]);
  return (
    <Space wrap style={{ marginBottom: 12 }}>
      <Select
        aria-label="查询范围类型"
        value={value.kind}
        style={{ minWidth: 150 }}
        onChange={(kind) => onChange({ kind })}
        options={[
          { value: "current", label: "当前知识库" },
          { value: "multiple", label: "选择多个知识库" },
          { value: "folder", label: "文件夹联合查询" },
        ]}
      />
      {value.kind === "multiple" && (
        <Select
          aria-label="联合查询知识库"
          mode="multiple"
          style={{ minWidth: 240 }}
          placeholder="选择知识库"
          value={value.kbIds || []}
          onChange={(kbIds) => onChange({ ...value, kbIds })}
          options={knowledgeBases.map((kb) => ({
            value: kb.id,
            label: kb.name,
          }))}
        />
      )}
      {value.kind === "folder" && (
        <Select
          aria-label="联合查询文件夹"
          style={{ minWidth: 240 }}
          placeholder="选择文件夹"
          value={value.folderId}
          onChange={(folderId) => onChange({ ...value, folderId })}
          options={folders.map((folder) => ({
            value: folder.id,
            label: folder.name,
          }))}
        />
      )}
      {value.kind !== "current" && (
        <small>仅授权本次联合查询，不开启自动跨库归类。</small>
      )}
    </Space>
  );
}
