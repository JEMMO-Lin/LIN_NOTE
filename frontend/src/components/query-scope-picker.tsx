"use client";

import { useEffect, useState } from "react";
import { App, Button, Select, Space } from "antd";
import { ApiError, folderApi, type Folder, type TopicNode } from "@/services/api";
import type { KnowledgeBase, WikiEntry } from "@/types";

export type QuerySourceLabel = {
  contentId: string;
  title: string;
  kbId?: string | null;
};

export type QueryScope =
  | { kind: "current" }
  | { kind: "all" }
  | { kind: "topic"; topicId?: string }
  | { kind: "multiple"; kbIds?: string[] }
  | { kind: "folder"; folderId?: string }
  | {
      kind: "sources";
      contentIds?: string[];
      sources?: QuerySourceLabel[];
    };

export type PickerScope = Exclude<QueryScope, { kind: "sources" }>;

export function scopePayload(scope: QueryScope, currentId?: string | null) {
  if (scope.kind === "all") return {};
  if (scope.kind === "sources") {
    if (scope.contentIds?.length) return { content_ids: scope.contentIds };
    throw new ApiError(
      "请至少保留一份所选资料，或改用知识库范围",
      422,
    );
  }
  if (scope.kind === "multiple") {
    if (scope.kbIds?.length) return { kb_ids: scope.kbIds };
    throw new ApiError("请至少选择一个知识库，或改用其他查询范围", 422);
  }
  if (scope.kind === "folder") {
    if (scope.folderId) return { folder_id: scope.folderId };
    throw new ApiError("请选择要搜索的文件夹", 422);
  }
  if (scope.kind === "topic") {
    if (currentId && scope.topicId)
      return { kb_id: currentId, topic_id: scope.topicId };
    throw new ApiError("请先选择查询章节", 422);
  }
  if (scope.kind === "current" && currentId) return { kb_id: currentId };
  throw new ApiError("请先选择查询知识库或文件夹", 422);
}

export function wikiScopeFromEntry(entry: WikiEntry): QueryScope | null {
  const raw = entry.query_scope;
  if (raw !== undefined && (raw === null || typeof raw !== "object" || Array.isArray(raw))) {
    return null;
  }
  const scope = (raw || {}) as Record<string, unknown>;
  const keys = Object.keys(scope);
  const allowed = new Set([
    "kb_ids",
    "topic_id",
    "folder_id",
    "content_ids",
    "include_descendants",
  ]);
  if (keys.some((key) => !allowed.has(key))) return null;

  const hasContent =
    scope.content_ids !== undefined && scope.content_ids !== null;
  const hasFolder =
    scope.folder_id !== undefined && scope.folder_id !== null;
  const hasTopic = scope.topic_id !== undefined && scope.topic_id !== null;
  const hasKb = scope.kb_ids !== undefined && scope.kb_ids !== null;
  // content_ids/folder_id/topic_id are mutually exclusive primary selectors.
  // kb_ids is also a primary selector only when none of those is present;
  // otherwise it is the backend's membership/ownership snapshot and must not
  // override or silently replace the primary selector.
  const primaryCount = [hasContent, hasFolder, hasTopic].filter(Boolean).length;
  if (primaryCount > 1) return null;

  const parseIds = (value: unknown): string[] | null => {
    if (!Array.isArray(value)) return null;
    const ids: string[] = [];
    for (const item of value) {
      if (typeof item !== "string" || !item.trim()) return null;
      ids.push(item);
    }
    return Array.from(new Set(ids));
  };

  const kbSnapshot = hasKb ? parseIds(scope.kb_ids) : [];
  if (kbSnapshot === null) return null;
  if (
    scope.include_descendants !== undefined &&
    scope.include_descendants !== null &&
    typeof scope.include_descendants !== "boolean"
  ) {
    return null;
  }
  if (scope.include_descendants === true && !hasTopic) return null;

  if (hasContent) {
    const contentIds = parseIds(scope.content_ids);
    if (!contentIds || !contentIds.length) return null;
    return {
      kind: "sources",
      contentIds,
      sources: contentIds.map((contentId) => {
        const source = entry.sources?.find(
          (item) => item.content_id === contentId,
        );
        return {
          contentId,
          title: source?.content_title || source?.title || "所选资料",
          kbId: source?.kb_id,
        };
      }),
    };
  }
  if (hasFolder) {
    if (typeof scope.folder_id !== "string" || !scope.folder_id.trim())
      return null;
    return { kind: "folder", folderId: scope.folder_id };
  }
  if (hasTopic) {
    if (typeof scope.topic_id !== "string" || !scope.topic_id.trim())
      return null;
    return { kind: "topic", topicId: scope.topic_id };
  }
  if (hasKb) {
    if (!kbSnapshot?.length) return null;
    return { kind: "multiple", kbIds: kbSnapshot };
  }
  if (keys.some((key) => key !== "include_descendants")) return null;
  if (scope.include_descendants === true) return null;
  if (entry.kb_id !== null && entry.kb_id !== undefined) {
    if (typeof entry.kb_id !== "string" || !entry.kb_id.trim()) return null;
    return { kind: "current" };
  }
  return { kind: "all" };
}

export function topicLabel(node: TopicNode, topics: TopicNode[]) {
  const names = [node.name];
  const seen = new Set([node.id]);
  let parentId = node.parent_id;
  while (parentId && !seen.has(parentId) && names.length < 8) {
    const parent = topics.find((item) => item.id === parentId);
    if (!parent) break;
    seen.add(parent.id);
    names.unshift(parent.name);
    parentId = parent.parent_id;
  }
  return `${names.join(" → ")}（含子章节）`;
}

export function QueryScopePicker({
  value,
  onChange,
  knowledgeBases,
  topics = [],
  topicsLoading = false,
  topicsError = null,
  onRetryTopics,
  purpose = "查询",
  onFoldersStateChange,
}: {
  value: PickerScope;
  onChange: (scope: QueryScope) => void;
  knowledgeBases: KnowledgeBase[];
  topics?: TopicNode[];
  topicsLoading?: boolean;
  topicsError?: string | null;
  onRetryTopics?: () => void;
  purpose?: "搜索" | "问答" | "查询";
  onFoldersStateChange?: (state: {
    folders: Folder[];
    loading: boolean;
    error: string | null;
  }) => void;
}) {
  const { message } = App.useApp();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(true);
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const [foldersRevision, setFoldersRevision] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      setFoldersLoading(true);
      setFoldersError(null);
      folderApi
        .list()
        .then((result) => {
          if (!active) return;
          setFolders(result.data);
        })
        .catch((error) => {
          if (!active) return;
          const detail =
            error instanceof ApiError ? error.message : "查询范围读取失败";
          setFoldersError(detail);
          message.error("查询范围读取失败");
        })
        .finally(() => {
          if (active) setFoldersLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [foldersRevision, message]);

  useEffect(() => {
    onFoldersStateChange?.({
      folders,
      loading: foldersLoading,
      error: foldersError,
    });
  }, [folders, foldersLoading, foldersError, onFoldersStateChange]);

  return (
    <Space wrap className="query-scope-picker">
      <Select
        aria-label="查询范围类型"
        value={value.kind}
        style={{ minWidth: 150 }}
        onChange={(kind) => onChange({ kind })}
        options={[
          { value: "current", label: "当前知识库" },
          { value: "all", label: "全部知识库" },
          { value: "topic", label: "当前章节及子章节" },
          { value: "multiple", label: "多个知识库" },
          { value: "folder", label: "搜索整个文件夹" },
        ]}
      />
      {value.kind === "topic" && (
        <>
          <Select
            aria-label="选择章节"
            style={{ minWidth: 240, maxWidth: 360 }}
            placeholder="选择章节（含子章节）"
            loading={topicsLoading}
            value={value.topicId}
            onChange={(topicId) => onChange({ ...value, topicId })}
            options={topics.map((node) => ({
              value: node.id,
              label: topicLabel(node, topics),
            }))}
            notFoundContent={
              topicsLoading
                ? "正在读取章节…"
                : topicsError
                  ? null
                  : "当前知识库还没有章节"
            }
          />
          {topicsError && (
            <small className="scope-error" role="alert">
              {topicsError}
              {onRetryTopics && (
                <Button type="link" size="small" onClick={onRetryTopics}>
                  重试读取章节
                </Button>
              )}
            </small>
          )}
        </>
      )}
      {value.kind === "multiple" && (
        <Select
          aria-label="选择多个知识库"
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
        <>
          <Select
            aria-label="选择文件夹"
            style={{ minWidth: 240 }}
            placeholder="选择文件夹"
            loading={foldersLoading}
            value={value.folderId}
            onChange={(folderId) => onChange({ ...value, folderId })}
            options={folders.map((folder) => ({
              value: folder.id,
              label: folder.name,
            }))}
            notFoundContent={
              foldersLoading
                ? "正在读取文件夹…"
                : foldersError
                  ? null
                  : "还没有文件夹"
            }
          />
          {foldersError && (
            <small className="scope-error" role="alert">
              文件夹范围读取失败
              <Button
                type="link"
                size="small"
                onClick={() => setFoldersRevision((value) => value + 1)}
              >
                重试读取文件夹
              </Button>
            </small>
          )}
        </>
      )}
      {value.kind !== "current" && (
        <small>仅用于本次{purpose}，不开启自动跨库归类。</small>
      )}
    </Space>
  );
}
