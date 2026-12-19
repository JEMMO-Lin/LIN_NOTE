"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowRightOutlined,
  FileTextOutlined,
  MessageOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Input,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";

import {
  ApiError,
  searchApi,
  topicApi,
  type TopicNode,
} from "@/services/api";
import type { KnowledgeBase, SearchMode, SearchResult } from "@/types";
import { truncate } from "@/utils/format";
import {
  QueryScopePicker,
  scopePayload,
  type QueryScope,
  type QuerySourceLabel,
} from "@/components/query-scope-picker";

type Props = {
  knowledgeBases: KnowledgeBase[];
  activeKnowledgeBaseId: string | null;
  onOpenContent: (id: string) => void;
  onAskWithSources: (sources: QuerySourceLabel[]) => void;
};

const EXAMPLES = ["用户访谈方法", "配色原则", "复盘笔记"];

export function SearchView({
  knowledgeBases,
  activeKnowledgeBaseId,
  onOpenContent,
  onAskWithSources,
}: Props) {
  const { message } = App.useApp();
  const inputRef = useRef<import("antd").InputRef>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<QueryScope>({ kind: "current" });
  const [kbId, setKbId] = useState(activeKnowledgeBaseId);
  const [mode, setMode] = useState<SearchMode>("hybrid");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [selectedSources, setSelectedSources] = useState<QuerySourceLabel[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const [topicsRevision, setTopicsRevision] = useState(0);
  const searchSequence = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      searchSequence.current += 1;
    };
  }, []);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (scope.kind !== "topic" || !activeKnowledgeBaseId) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      setTopicsLoading(true);
      setTopicsError(null);
      topicApi
        .tree(activeKnowledgeBaseId)
        .then((result) => {
          if (active) setTopics(result.data.nodes);
        })
        .catch(() => {
          if (!active) return;
          setTopics([]);
          setTopicsError("章节范围读取失败，请重试");
        })
        .finally(() => {
          if (active) setTopicsLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [activeKnowledgeBaseId, scope.kind, topicsRevision]);

  const resetResults = () => {
    searchSequence.current += 1;
    setResults([]);
    setSelectedSources([]);
    setSearched(false);
    setSearchedQuery("");
    setError(null);
    setLoading(false);
  };

  const search = async () => {
    if (loading) return;
    const text = query.trim();
    if (!text) {
      message.info("输入想找的资料或知识点");
      inputRef.current?.focus();
      return;
    }
    let scopeFields;
    try {
      scopeFields = scopePayload(scope, kbId);
    } catch (scopeError) {
      message.warning(
        scopeError instanceof ApiError
          ? scopeError.message
          : "请先选择查询范围",
      );
      return;
    }
    const requestId = ++searchSequence.current;
    setLoading(true);
    setSearched(true);
    setSearchedQuery(text);
    setError(null);
    setResults([]);
    setSelectedSources([]);
    try {
      const result = await searchApi.search({
        query: text,
        ...scopeFields,
        mode,
        top_k: 20,
      });
      if (!mountedRef.current || requestId !== searchSequence.current) return;
      setResults(result.data);
    } catch (searchError) {
      if (!mountedRef.current || requestId !== searchSequence.current) return;
      const detail =
        searchError instanceof ApiError ? searchError.message : "搜索失败";
      setError(detail);
      message.error(detail);
    } finally {
      if (mountedRef.current && requestId === searchSequence.current)
        setLoading(false);
    }
  };

  const toggleSource = (
    result: SearchResult,
    checked: boolean,
    materialTitle: string,
  ) => {
    if (!result.content_id) return;
    setSelectedSources((current) => {
      const without = current.filter(
        (item) => item.contentId !== result.content_id,
      );
      if (!checked) return without;
      return [
        ...without,
        {
          contentId: result.content_id!,
          title: materialTitle,
          kbId: result.kb_id,
        },
      ];
    });
  };

  const selectExample = (example: string) => {
    setQuery(example);
    if (searched || loading || error) resetResults();
    inputRef.current?.focus();
  };

  const activeKb = knowledgeBases.find((kb) => kb.id === activeKnowledgeBaseId);
  const sourceNames = new Map(knowledgeBases.map((kb) => [kb.id, kb.name]));
  const materialCount = new Set(
    results.map((result) => result.content_id).filter((id): id is string =>
      Boolean(id),
    ),
  ).size;

  return (
    <div className="search-view view-enter">
      <div className="search-heading">
        <Typography.Title>搜索</Typography.Title>
        <Typography.Paragraph>
          {scope.kind === "all"
            ? "当前范围为全部知识库；可检索你拥有的全部知识库中的已有资料和知识点，不会生成回答，也不会自动请求问答模型。"
            : activeKb
              ? `当前知识库「${activeKb.name}」；可检索当前库、当前章节及子章节、多个知识库或文件夹中的已有资料和知识点。搜索不会生成回答，也不会自动请求问答模型。`
              : "选择知识库后即可检索已有资料和知识点；支持当前库、全部知识库、章节、多个知识库或文件夹范围。"}
        </Typography.Paragraph>
      </div>

      <div className="search-box">
        <Input
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (searched || loading || error) resetResults();
          }}
          onPressEnter={search}
          prefix={<SearchOutlined />}
          placeholder="例如：用户访谈方法、配色原则、复盘笔记"
          suffix={
            <Button
              type="primary"
              aria-label="搜索"
              loading={loading}
              icon={<ArrowRightOutlined />}
              onClick={search}
            >
              搜索
            </Button>
          }
        />
        <div className="search-options">
          <QueryScopePicker
            value={scope.kind === "sources" ? { kind: "current" } : scope}
            onChange={(value) => {
              setScope(value);
              resetResults();
            }}
            knowledgeBases={knowledgeBases}
            topics={topics}
            topicsLoading={topicsLoading}
            topicsError={topicsError}
            onRetryTopics={() => setTopicsRevision((value) => value + 1)}
            purpose="搜索"
          />
          {scope.kind === "current" && (
            <Select
              aria-label="搜索知识库"
              value={kbId}
              onChange={(value) => {
                setKbId(value);
                resetResults();
              }}
              placeholder="选择知识库"
              options={knowledgeBases.map((kb) => ({
                value: kb.id,
                label: kb.name,
              }))}
            />
          )}
          <Select<SearchMode>
            aria-label="搜索方式"
            value={mode}
            onChange={(value) => {
              setMode(value);
              resetResults();
            }}
            options={[
              { value: "hybrid", label: "智能混合" },
              { value: "keyword", label: "精确关键词" },
              { value: "vector", label: "语义相近" },
            ]}
          />
        </div>
      </div>

      {!searched ? (
        <section className="search-suggestions">
          <div className="suggestion-card suggestion-mint">
            <FileTextOutlined />
            <strong>检索已有资料和知识点</strong>
            <span>
              聚焦已保存的资料标题、正文与已提炼知识点；搜索不会在这里生成新回答。
            </span>
          </div>
          <div className="suggestion-card suggestion-sky">
            <MessageOutlined />
            <strong>带着来源去提问</strong>
            <span>
              勾选结果后点击“根据这些资料提问”，进入 AI 问答并只检索所选资料；由你主动提交问题。
            </span>
          </div>
          <div className="search-examples">
            <span>试试：</span>
            {EXAMPLES.map((example) => (
              <Button
                key={example}
                size="small"
                type="text"
                onClick={() => selectExample(example)}
              >
                {example}
              </Button>
            ))}
          </div>
        </section>
      ) : (
        <section className="search-results">
          <div className="section-heading-row search-results-heading">
            <div>
              <Typography.Title level={3}>搜索结果</Typography.Title>
              <Typography.Text type="secondary">
                {loading
                  ? `正在检索“${searchedQuery}”…`
                  : error
                    ? `“${searchedQuery}”搜索失败`
                    : `“${searchedQuery}”找到 ${results.length} 个相关知识点，来自 ${materialCount} 份资料`}
              </Typography.Text>
            </div>
          </div>
          {!loading && !error && results.length > 0 && (
            <div className="search-selection-bar">
              <span>已选 {selectedSources.length} 份资料</span>
              {selectedSources.length > 0 && (
                <Button
                  type="link"
                  size="small"
                  onClick={() => setSelectedSources([])}
                >
                  清除选择
                </Button>
              )}
              <Button
                type="primary"
                aria-label="根据这些资料提问"
                icon={<MessageOutlined />}
                disabled={selectedSources.length === 0}
                onClick={() => onAskWithSources(selectedSources)}
              >
                根据这些资料提问
              </Button>
            </div>
          )}
          {loading ? (
            <div className="result-list">
              {[1, 2, 3].map((item) => (
                <div className="result-card" key={item}>
                  <Skeleton active paragraph={{ rows: 2 }} />
                </div>
              ))}
            </div>
          ) : error ? (
            <Alert
              type="error"
              showIcon
              message="搜索失败"
              description={error}
              action={
                <Button size="small" onClick={search}>
                  重试搜索
                </Button>
              }
            />
          ) : results.length ? (
            <div className="result-list">
              {results.map((result, index) => {
                const materialTitle = result.content_title || result.title;
                const selected = selectedSources.some(
                  (item) => item.contentId === result.content_id,
                );
                return (
                  <article
                    className={`result-card ${selected ? "is-selected" : ""}`}
                    key={`${result.point_id}-${index}`}
                  >
                    <Checkbox
                      className="result-select"
                      aria-label={`选择资料：${materialTitle}`}
                      checked={selected}
                      disabled={!result.content_id}
                      onChange={(event) =>
                        toggleSource(result, event.target.checked, materialTitle)
                      }
                    />
                    <button
                      type="button"
                      className="result-open"
                      onClick={() =>
                        result.content_id && onOpenContent(result.content_id)
                      }
                      disabled={!result.content_id}
                      aria-label={`查看资料原文：${result.title}`}
                    >
                      <div className="result-rank">
                        {String(index + 1).padStart(2, "0")}
                      </div>
                      <div className="result-copy">
                        <div className="result-title-row">
                          <h3>{result.title}</h3>
                          <Tag bordered={false}>知识点</Tag>
                          {result.retrieval_backend === "local" && (
                            <Tag>本地关键词 / 文本匹配</Tag>
                          )}
                          <Tag bordered={false}>
                            相关度{" "}
                            {Math.round(Math.min(1, result.score) * 100)}%
                          </Tag>
                        </div>
                        <p>{truncate(result.content, 180)}</p>
                        <small>
                          来源库：
                          {(result.kb_id && sourceNames.get(result.kb_id)) ||
                            "未知来源库"}
                          {result.content_title
                            ? ` · 来源资料：${result.content_title}`
                            : ""}
                        </small>
                      </div>
                      <ArrowRightOutlined />
                    </button>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="content-empty">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="暂时没有找到匹配的资料或知识点，换个关键词或范围试试"
              />
            </div>
          )}
        </section>
      )}
    </div>
  );
}
