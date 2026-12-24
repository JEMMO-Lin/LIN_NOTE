"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Radio,
  Select,
  Typography,
} from "antd";

import {
  ApiError,
  exportApi,
  topicApi,
  type ExportPayload,
  type TopicNode,
} from "@/services/api";
import type { KnowledgeBase } from "@/types";

type ExportMode = "structured" | "clean" | "full";
type TopicScopeKind = "all" | "selected";

type LibraryScope = {
  kind: TopicScopeKind;
  selected: string[];
};

type TreeState = {
  status: "loading" | "success" | "error";
  nodes: TopicNode[];
  error: string | null;
};

const MODE_OPTIONS = [
  { value: "structured", label: "结构化 JSON（兼容）" },
  { value: "clean", label: "纯净 Markdown 笔记" },
  { value: "full", label: "完整学习笔记" },
];

const MODE_COPY: Record<
  ExportMode,
  { message: string; description: string }
> = {
  structured: {
    message: "结构化 JSON：保留完整数据，兼容旧版导出",
    description:
      "ZIP 包含 manifest.json 与每库 knowledge.json，保留实体 ID、章节、资料、知识点、标签与别名、位置、综述及精选问答等结构化字段，适合备份与程序处理；旧版 format=markdown 调用与单库导出继续兼容。",
  },
  clean: {
    message: "纯净 Markdown 笔记：只留章节和知识点",
    description:
      "ZIP 中每库提供 knowledge.md（不附含 ID 的 JSON），仅包含按章节层级排列的章节/子章节标题、知识点标题和正文；不包含系统 ID、技术字段、标签、摘要、来源、原文、精选问答或跨库信息。",
  },
  full: {
    message: "完整学习笔记：按需附加摘要、问答、来源、标签和原文",
    description:
      "ZIP 中每库提供 knowledge.md（不附含 ID 的 JSON），包含章节层级、章节说明、当前有效的章节综述与引用、知识点标题正文。精选问答、来源资料、标签和原文均需手动勾选，默认不导出；不会包含其他知识库或未选章节内容。若来源资料同时关联未选章节或未归类知识点、无法按章节可靠拆分，会整篇省略其原文及共享的来源链接/资料摘要并说明原因，不会推断或拼出未选内容。",
  },
};

function flattenTopicOptions(nodes: TopicNode[]) {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map<string | null, TopicNode[]>();
  for (const node of nodes) {
    const parent =
      node.parent_id && nodeMap.has(node.parent_id) ? node.parent_id : null;
    const list = children.get(parent) || [];
    list.push(node);
    children.set(parent, list);
  }
  const options: Array<{ value: string; label: string }> = [];
  const visited = new Set<string>();
  const walk = (parent: string | null, path: string[]) => {
    for (const node of children.get(parent) || []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const nextPath = [...path, node.name];
      options.push({ value: node.id, label: nextPath.join(" / ") });
      walk(node.id, nextPath);
    }
  };
  walk(null, []);
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    options.push({ value: node.id, label: node.name });
    walk(node.id, [node.name]);
  }
  return options;
}

function buildTreeLabel(nodes: TopicNode[]) {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  return new Map(
    nodes.map((node) => {
      const names = [node.name];
      const seen = new Set([node.id]);
      let parentId = node.parent_id;
      while (parentId && nodeMap.has(parentId) && !seen.has(parentId)) {
        seen.add(parentId);
        const parent = nodeMap.get(parentId)!;
        names.unshift(parent.name);
        parentId = parent.parent_id;
      }
      return [node.id, names.join(" / ")] as const;
    }),
  );
}

export function ExportView({
  knowledgeBases,
}: {
  knowledgeBases: KnowledgeBase[];
}) {
  const { message } = App.useApp();
  const [ids, setIds] = useState<string[]>([]);
  const [mode, setMode] = useState<ExportMode>("structured");
  const [original, setOriginal] = useState(false);
  const [history, setHistory] = useState(false);
  const [summaries, setSummaries] = useState(true);
  const [wiki, setWiki] = useState(false);
  const [sources, setSources] = useState(false);
  const [tags, setTags] = useState(false);
  const [topicScopes, setTopicScopes] = useState<Record<string, LibraryScope>>(
    {},
  );
  const [trees, setTrees] = useState<Record<string, TreeState>>({});
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const treesRef = useRef<Record<string, TreeState>>({});
  const treeSeq = useRef<Record<string, number>>({});

  const selectedKbs = useMemo(
    () =>
      ids
        .map((id) => knowledgeBases.find((kb) => kb.id === id))
        .filter((kb): kb is KnowledgeBase => Boolean(kb)),
    [ids, knowledgeBases],
  );
  const selectedKey = selectedKbs.map((kb) => kb.id).join("|");
  const needsTopics = mode !== "structured";

  const setTreeState = useCallback((kbId: string, state: TreeState) => {
    treesRef.current = { ...treesRef.current, [kbId]: state };
    setTrees(treesRef.current);
  }, []);

  const loadTree = useCallback(
    async (kbId: string) => {
      setDownloadError(null);
      const seq = (treeSeq.current[kbId] || 0) + 1;
      treeSeq.current[kbId] = seq;
      setTreeState(kbId, {
        status: "loading",
        nodes: treesRef.current[kbId]?.nodes || [],
        error: null,
      });
      try {
        const result = await topicApi.tree(kbId);
        if (treeSeq.current[kbId] !== seq) return;
        setTreeState(kbId, {
          status: "success",
          nodes: result.data.nodes || [],
          error: null,
        });
      } catch (error) {
        if (treeSeq.current[kbId] !== seq) return;
        setTreeState(kbId, {
          status: "error",
          nodes: treesRef.current[kbId]?.nodes || [],
          error: error instanceof ApiError ? error.message : "章节读取失败",
        });
      }
    },
    [setTreeState],
  );

  useEffect(() => {
    if (!needsTopics) return;
    for (const kbId of selectedKey ? selectedKey.split("|") : []) {
      if (!treesRef.current[kbId]) void loadTree(kbId);
    }
  }, [loadTree, needsTopics, selectedKey]);

  useEffect(
    () => () => {
      for (const key of Object.keys(treeSeq.current)) {
        treeSeq.current[key] += 1;
      }
    },
    [],
  );

  const getScope = (kbId: string): LibraryScope =>
    topicScopes[kbId] || { kind: "all", selected: [] };

  const updateScope = (
    kbId: string,
    updater: (current: LibraryScope) => LibraryScope,
  ) => {
    setDownloadError(null);
    setTopicScopes((current) => ({
      ...current,
      [kbId]: updater(current[kbId] || { kind: "all", selected: [] }),
    }));
  };

  const scopeIssues: Record<string, string> = {};
  const scopeData = selectedKbs.map((kb) => {
    const tree = trees[kb.id];
    const scope = getScope(kb.id);
    const options =
      tree?.status === "success" ? flattenTopicOptions(tree.nodes) : [];
    const validSelected = scope.selected.filter((id) =>
      options.some((option) => option.value === id),
    );
    if (
      needsTopics &&
      tree?.status === "success" &&
      scope.kind === "selected"
    ) {
      if (!tree.nodes.length) {
        scopeIssues[kb.id] = "该知识库暂无章节，只能使用整库导出。";
      } else if (!validSelected.length) {
        scopeIssues[kb.id] =
          "请至少选择一个章节；空选择不会回退为整库导出。";
      }
    }
    return {
      kb,
      tree,
      scope,
      options,
      validSelected,
      labels: tree?.status === "success" ? buildTreeLabel(tree.nodes) : null,
    };
  });
  const treesReady =
    !needsTopics ||
    (selectedKbs.length > 0 &&
      selectedKbs.every((kb) => trees[kb.id]?.status === "success"));
  const scopeInvalid = needsTopics && Object.keys(scopeIssues).length > 0;
  const downloadDisabled =
    !selectedKbs.length || busy || (needsTopics && (!treesReady || scopeInvalid));

  const changeMode = (nextMode: ExportMode) => {
    setMode(nextMode);
    setOriginal(false);
    setHistory(false);
    setSummaries(true);
    setWiki(false);
    setSources(false);
    setTags(false);
    setDownloadError(null);
  };

  const buildPayload = (): ExportPayload => {
    const payload: ExportPayload = {
      kb_ids: selectedKbs.map((kb) => kb.id),
      format:
        mode === "structured"
          ? "json"
          : mode === "clean"
            ? "clean_markdown"
            : "full_notes",
      include_original: mode === "full" ? original : false,
      include_history: mode === "structured" ? history : false,
    };
    if (mode === "full") {
      payload.include_summaries = summaries;
      payload.include_wiki = wiki;
      payload.include_sources = sources;
      payload.include_tags = tags;
    }
    if (needsTopics) {
      const scoped: Record<string, string[]> = {};
      for (const item of scopeData) {
        if (item.scope.kind === "selected" && item.validSelected.length) {
          scoped[item.kb.id] = item.validSelected;
        }
      }
      if (Object.keys(scoped).length) payload.topic_ids = scoped;
    }
    return payload;
  };

  const download = async () => {
    if (busyRef.current || !selectedKbs.length) return;
    if (needsTopics && !treesReady) {
      setDownloadError("章节范围尚未读取完成，请稍候或重试失败的章节读取。");
      return;
    }
    if (needsTopics && scopeInvalid) {
      setDownloadError("请先完成章节选择，空选择不会回退为整库导出。");
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setDownloadError(null);
    try {
      await exportApi.download(buildPayload());
      message.success("导出文件已下载");
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "导出失败，请稍后重试";
      setDownloadError(detail);
      message.error(detail);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <section className="templates-view export-view view-enter">
      <div className="export-heading">
        <div>
          <Typography.Title>数据导出</Typography.Title>
          <p>
            选择自有知识库和导出模式。笔记模式解压后可按章节阅读和分享，也可继续导出兼容旧版的结构化
            JSON。
          </p>
        </div>
      </div>
      <Alert
        className="export-policy-alert"
        type="info"
        message="知识内容导出，不支持直接恢复"
        description="不包含账户设置、模型密钥或登录令牌。结构化 JSON 保持旧版字段与调用兼容；纯净 Markdown 只含章节和知识点；完整学习笔记的问答、来源、标签与原文均默认不勾选。"
      />
      <div className="export-panel">
        <div className="export-options">
          <div className="export-field">
            <span className="export-label">导出知识库</span>
            <Select
              className="export-library-select"
              aria-label="选择导出知识库"
              mode="multiple"
              value={ids}
              onChange={(value) => {
                setIds(value);
                setDownloadError(null);
              }}
              placeholder="选择一个或多个知识库"
              options={knowledgeBases.map((kb) => ({
                value: kb.id,
                label: kb.name,
              }))}
            />
          </div>
          <div className="export-field">
            <span className="export-label">导出模式</span>
            <Select
              className="export-mode-select"
              aria-label="导出模式"
              value={mode}
              onChange={(value) => changeMode(value as ExportMode)}
              options={MODE_OPTIONS}
            />
          </div>
          <Alert
            className="export-mode-info"
            type="info"
            showIcon
            message={MODE_COPY[mode].message}
            description={MODE_COPY[mode].description}
          />

          {mode === "structured" && (
            <div className="export-option-group">
              <Checkbox
                checked={original}
                onChange={(event) => {
                  setOriginal(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含原文
              </Checkbox>
              <Checkbox
                checked={history}
                onChange={(event) => {
                  setHistory(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含归档知识、合并记录及综述历史
              </Checkbox>
            </div>
          )}

          {mode === "full" && (
            <div className="export-option-group">
              <span className="export-label">笔记内容（可选附加项默认不勾）</span>
              <Checkbox
                checked={summaries}
                onChange={(event) => {
                  setSummaries(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含已有摘要与引用
              </Checkbox>
              <Checkbox
                checked={wiki}
                onChange={(event) => {
                  setWiki(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含精选问答（仅已发布）
              </Checkbox>
              <Checkbox
                checked={sources}
                onChange={(event) => {
                  setSources(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含来源资料（标题、链接与资料摘要）
              </Checkbox>
              <Checkbox
                checked={tags}
                onChange={(event) => {
                  setTags(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含标签
              </Checkbox>
              <Checkbox
                checked={original}
                onChange={(event) => {
                  setOriginal(event.target.checked);
                  setDownloadError(null);
                }}
              >
                包含原文
              </Checkbox>
              <p className="export-privacy-note">
                来源、标签、原文和精选问答不会默认导出；开启后也只限当前所选知识库和章节范围，不包含其他知识库或未选章节内容。已失效的旧答案和来源发生变化、移出范围或无法校验的问答不会导出；若来源资料同时关联未选章节或未归类知识点、无法按章节可靠拆分，会省略整篇原文及共享的来源链接/资料摘要并提示原因。
              </p>
            </div>
          )}

          {needsTopics && selectedKbs.length > 0 && (
            <section className="export-scope" aria-label="章节范围">
              <div className="export-scope-heading">
                <h3>章节范围</h3>
                <p>
                  默认导出整库（全部章节和末尾“未归类”知识点）。选择“指定章节”后，选中父章节会自动包含其全部子章节；未选章节和未归类知识点不会导出，空选择不会回退为整库。
                </p>
              </div>
              <div className="export-scope-list">
                {scopeData.map(({ kb, tree, scope, options, validSelected, labels }) => (
                  <section
                    key={kb.id}
                    className="export-scope-card"
                    aria-label={`章节范围 ${kb.name}`}
                  >
                    <div className="export-scope-card-head">
                      <strong>{kb.name}</strong>
                      {tree?.status === "success" && (
                        <span>
                          {tree.nodes.length
                            ? `${tree.nodes.length} 个章节`
                            : "暂无章节"}
                        </span>
                      )}
                    </div>
                    {!tree || tree.status === "loading" ? (
                      <div className="export-scope-loading" role="status">
                        正在读取章节…
                      </div>
                    ) : tree.status === "error" ? (
                      <Alert
                        type="error"
                        showIcon
                        message="章节读取失败"
                        description={tree.error || "暂时无法读取章节树。"}
                        action={
                          <Button
                            size="small"
                            onClick={() => void loadTree(kb.id)}
                          >
                            重试读取章节
                          </Button>
                        }
                      />
                    ) : (
                      <>
                        <Radio.Group
                          className="export-scope-kind"
                          value={scope.kind}
                          onChange={(event) =>
                            updateScope(kb.id, (current) => ({
                              ...current,
                              kind: event.target.value as TopicScopeKind,
                            }))
                          }
                          options={[
                            { value: "all", label: "整库（全部章节）" },
                            {
                              value: "selected",
                              label: "指定章节",
                              disabled: options.length === 0,
                            },
                          ]}
                        />
                        {scope.kind === "selected" && options.length > 0 && (
                          <>
                            <Select
                              className="export-scope-select"
                              aria-label={`选择章节 ${kb.name}`}
                              mode="multiple"
                              value={validSelected}
                              onChange={(value) =>
                                updateScope(kb.id, (current) => ({
                                  ...current,
                                  selected: value,
                                }))
                              }
                              placeholder="选择至少一个章节"
                              maxTagCount="responsive"
                              options={options}
                            />
                            {validSelected.length > 0 && labels && (
                              <p className="export-scope-selected-note">
                                已选章节：
                                {validSelected
                                  .map((id) => labels.get(id) || id)
                                  .join("；")}
                                。父章节包含全部子章节；未选章节与未归类知识点不会导出。
                              </p>
                            )}
                          </>
                        )}
                        {scopeIssues[kb.id] && (
                          <Alert
                            className="export-scope-error"
                            type="error"
                            showIcon
                            message={scopeIssues[kb.id]}
                          />
                        )}
                        {options.length === 0 && (
                          <p className="export-scope-selected-note">
                            该知识库暂无章节：整库导出会把全部知识点放在末尾“未归类”。
                          </p>
                        )}
                      </>
                    )}
                  </section>
                ))}
              </div>
            </section>
          )}

          {downloadError && (
            <Alert
              className="export-error"
              type="error"
              showIcon
              message="导出失败"
              description={downloadError}
              action={
                <Button
                  size="small"
                  loading={busy}
                  disabled={downloadDisabled}
                  onClick={() => void download()}
                >
                  重试下载
                </Button>
              }
            />
          )}

          <div className="export-actions">
            <Button
              type="primary"
              loading={busy}
              disabled={downloadDisabled}
              onClick={() => void download()}
            >
              下载所选知识库
            </Button>
            {!selectedKbs.length && (
              <span className="export-download-hint">
                请先选择至少一个知识库。
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
