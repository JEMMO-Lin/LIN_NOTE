"use client";

import { useEffect, useRef, useState } from "react";
import type { TextAreaRef } from "antd/es/input/TextArea";
import { PlusOutlined, SendOutlined } from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Skeleton,
  Tag,
  Typography,
} from "antd";
import {
  TopicTreePanel,
  type ProposalJumpRequest,
  type SummaryLocateRequest,
} from "@/components/topic-tree-panel";
import { ModelSourceNotice } from "@/components/model-source-notice";
import {
  QueryScopePicker,
  scopePayload,
  topicLabel,
  type QueryScope,
} from "@/components/query-scope-picker";
import {
  ApiError,
  knowledgeApi,
  topicApi,
  type Folder,
  type TopicNode,
} from "@/services/api";
import type { AskResponse, KnowledgeBase } from "@/types";

export type AskDraft = {
  nonce: number;
  question?: string;
  topicName?: string;
  scope: QueryScope;
};

type Props = {
  knowledgeBase: KnowledgeBase | null;
  onOpenContent: (id: string) => void;
  onImport?: () => void;
  onAddToChapter?: (chapter: TopicNode) => void;
  onAskChapter?: (chapter: TopicNode) => void;
  onOpenWiki?: () => void;
  mode: "tree" | "ask";
  knowledgeBases?: KnowledgeBase[];
  openProposalRequest?: ProposalJumpRequest | null;
  summaryLocateRequest?: SummaryLocateRequest | null;
  askDraft?: AskDraft | null;
  refreshKey?: number;
};

export function KnowledgeView({
  knowledgeBase,
  onOpenContent,
  onImport,
  onAddToChapter,
  onAskChapter,
  onOpenWiki,
  mode,
  knowledgeBases = [],
  openProposalRequest = null,
  summaryLocateRequest = null,
  askDraft = null,
  refreshKey = 0,
}: Props) {
  const { message } = App.useApp();
  const textareaRef = useRef<TextAreaRef>(null);
  const [question, setQuestion] = useState(askDraft?.question ?? "");
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [scope, setScope] = useState<QueryScope>(
    askDraft?.scope ?? { kind: "current" },
  );
  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [topicsLoading, setTopicsLoading] = useState(false);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const [topicsRevision, setTopicsRevision] = useState(0);
  const [folderScope, setFolderScope] = useState<{
    folders: Folder[];
    loading: boolean;
    error: string | null;
  }>({ folders: [], loading: true, error: null });
  const askSequence = useRef(0);
  const kbIdRef = useRef(knowledgeBase?.id);
  const mountedRef = useRef(true);
  const draftNonceRef = useRef(askDraft?.nonce ?? 0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      askSequence.current += 1;
    };
  }, []);

  useEffect(() => {
    kbIdRef.current = knowledgeBase?.id;
    askSequence.current += 1;
  }, [knowledgeBase?.id]);

  useEffect(() => {
    if (!askDraft || askDraft.nonce === draftNonceRef.current) return;
    draftNonceRef.current = askDraft.nonce;
    askSequence.current += 1;
    setQuestion(askDraft.question ?? "");
    setScope(askDraft.scope);
    setAnswer(null);
    setAsking(false);
    setAskError(null);
  }, [askDraft]);

  useEffect(() => {
    if (!knowledgeBase || mode !== "ask") return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      setTopicsLoading(true);
      setTopicsError(null);
      setTopics([]);
      topicApi
        .tree(knowledgeBase.id)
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
  }, [knowledgeBase, mode, topicsRevision]);

  const updateScope = (value: QueryScope) => {
    askSequence.current += 1;
    setAsking(false);
    setScope(value);
    setAnswer(null);
    setAskError(null);
  };

  const removeSource = (contentId: string) => {
    if (scope.kind !== "sources") return;
    updateScope({
      ...scope,
      contentIds: (scope.contentIds || []).filter((id) => id !== contentId),
      sources: (scope.sources || []).filter(
        (source) => source.contentId !== contentId,
      ),
    });
  };

  const ask = async () => {
    if (asking || !knowledgeBase) return;
    const text = question.trim();
    if (!text) {
      message.info("先输入一个问题");
      textareaRef.current?.focus();
      return;
    }
    if (scope.kind === "topic") {
      const topicBlocked = topicsLoading
        ? "正在读取章节范围，请稍候再提交；不会自动扩大范围。"
        : topicsError
          ? "章节范围读取失败，请重试读取章节后再提交；不会自动改用当前知识库范围。"
          : scope.topicId && !topics.some((node) => node.id === scope.topicId)
            ? "目标章节已失效或不属于当前知识库，请重新选择章节或手动改用当前知识库范围；不会自动扩大范围。"
            : null;
      if (topicBlocked) {
        message.warning(topicBlocked);
        return;
      }
    }
    if (scope.kind === "folder") {
      const folderBlocked = folderScope.loading
        ? "正在读取文件夹范围，请稍候再提交；不会自动扩大范围。"
        : folderScope.error
          ? "文件夹范围读取失败，请重试读取文件夹后再提交；不会自动改用当前知识库范围。"
          : !scope.folderId
            ? "请选择要搜索的文件夹；不会自动扩大范围。"
            : !folderScope.folders.some((folder) => folder.id === scope.folderId)
              ? "目标文件夹已失效或不可访问，请重新选择文件夹或手动改用当前知识库范围；不会自动扩大范围。"
              : null;
      if (folderBlocked) {
        message.warning(folderBlocked);
        return;
      }
    }
    if (
      scope.kind === "multiple" &&
      knowledgeBases.length > 0 &&
      (scope.kbIds || []).some(
        (kbId) => !knowledgeBases.some((kb) => kb.id === kbId),
      )
    ) {
      message.warning(
        "所选多个知识库中包含已失效或不可访问的知识库，请重新选择或手动改用当前知识库范围；不会自动缩小或回退范围。",
      );
      return;
    }
    let scopeFields;
    try {
      scopeFields = scopePayload(scope, knowledgeBase.id);
    } catch (scopeError) {
      const detail =
        scopeError instanceof ApiError
          ? scopeError.message
          : "请先选择问答范围";
      setAskError(detail);
      message.warning(detail);
      return;
    }
    const requestId = ++askSequence.current;
    const kbId = knowledgeBase.id;
    setAsking(true);
    setAnswer(null);
    setAskError(null);
    try {
      const result = await knowledgeApi.ask({
        question: text,
        ...scopeFields,
        top_k: 8,
      });
      if (
        !mountedRef.current ||
        requestId !== askSequence.current ||
        kbIdRef.current !== kbId
      )
        return;
      setAnswer(result.data);
    } catch (error) {
      if (
        !mountedRef.current ||
        requestId !== askSequence.current ||
        kbIdRef.current !== kbId
      )
        return;
      const detail =
        error instanceof ApiError ? error.message : "回答生成失败";
      setAskError(detail);
      message.error(detail);
    } finally {
      if (
        mountedRef.current &&
        requestId === askSequence.current &&
        kbIdRef.current === kbId
      )
        setAsking(false);
    }
  };

  if (!knowledgeBase)
    return <Empty description="创建知识库后即可维护知识脉络和进行 AI 问答" />;
  const isAsk = mode === "ask";
  const sourceNames = new Map(knowledgeBases.map((kb) => [kb.id, kb.name]));
  const sources = answer?.sources ?? [];
  const sourceScopeEmpty =
    scope.kind === "sources" && !(scope.contentIds || []).length;
  const draftTopicName =
    scope.kind === "topic" &&
    askDraft?.scope.kind === "topic" &&
    askDraft.scope.topicId === scope.topicId
      ? askDraft.topicName
      : undefined;
  const activeTopic =
    scope.kind === "topic" && scope.topicId
      ? topics.find((node) => node.id === scope.topicId)
      : undefined;
  const topicScopeLabel = activeTopic
    ? topicLabel(activeTopic, topics)
    : draftTopicName || "所选章节";
  const topicTargetMissing =
    scope.kind === "topic" &&
    !topicsLoading &&
    !topicsError &&
    Boolean(scope.topicId) &&
    !activeTopic;
  const folderTargetMissing =
    scope.kind === "folder" &&
    !folderScope.loading &&
    !folderScope.error &&
    Boolean(scope.folderId) &&
    !folderScope.folders.some((folder) => folder.id === scope.folderId);
  const multipleTargetMissing =
    scope.kind === "multiple" &&
    knowledgeBases.length > 0 &&
    (scope.kbIds || []).some(
      (kbId) => !knowledgeBases.some((kb) => kb.id === kbId),
    );
  const askDescription =
    scope.kind === "all"
      ? "当前范围为全部知识库：基于你拥有的全部知识库资料生成回答，附上可回到原文并标注来源库名的引用。只有你提交问题后才会请求回答，浏览页面不会调用模型。"
      : scope.kind === "sources"
        ? "当前仅基于所选资料范围生成回答，附上可回到原文并标注来源库名的引用。只有你主动提交问题后才会请求回答，浏览页面不会调用模型。"
        : scope.kind === "topic"
          ? "当前范围为本章及子章节：只根据所选章节及其全部子章节关联的知识点生成回答，不包含其他章节，也不会自动扩大范围。只有你主动提交问题后才会请求回答，浏览页面不会调用模型。"
          : `基于「${knowledgeBase.name}」的资料或你明确选择的资料范围生成回答，附上可回到原文并标注来源库名的引用。只有你提交问题后才会请求回答，浏览页面不会调用模型。`;

  return (
    <div className="knowledge-view view-enter">
      <div className="knowledge-heading">
        <div>
          <Typography.Title>{isAsk ? "AI 问答" : "知识脉络"}</Typography.Title>
          <Typography.Paragraph>
            {isAsk
              ? askDescription
              : `浏览「${knowledgeBase.name}」已保存的章节与知识点。查看页面不会启动 AI 生成任务。`}
          </Typography.Paragraph>
        </div>
        {onImport && (
          <Button icon={<PlusOutlined />} onClick={onImport}>
            添加资料
          </Button>
        )}
      </div>
      <ModelSourceNotice />
      {mode === "tree" ? (
        <TopicTreePanel
          kbId={knowledgeBase.id}
          knowledgeBases={knowledgeBases}
          onOpenContent={onOpenContent}
          onImport={onImport}
          onAddToChapter={onAddToChapter}
          onAskChapter={onAskChapter}
          openProposalRequest={openProposalRequest}
          summaryLocateRequest={summaryLocateRequest}
          refreshKey={refreshKey}
        />
      ) : (
        <section className="ask-panel">
          {scope.kind === "topic" && topicsLoading && (
            <Alert
              className="ask-topic-notice"
              type="info"
              showIcon
              message="正在核对章节范围"
              description={
                scope.topicId
                  ? `正在读取「${draftTopicName || "所选章节"}」及子章节；读取完成前不会提交问题，也不会自动改用当前知识库范围。`
                  : "正在读取章节列表；读取完成前不会提交问题，也不会自动改用当前知识库范围。"
              }
            />
          )}
          {scope.kind === "topic" && !topicsLoading && topicsError && (
            <Alert
              className="ask-topic-notice"
              type="error"
              showIcon
              message="章节范围读取失败"
              description="无法核对所选章节及子章节，不会自动改用当前知识库或其他范围；请重试读取章节，或手动改用其他范围。"
              action={
                <Button
                  size="small"
                  onClick={() => setTopicsRevision((value) => value + 1)}
                >
                  重试章节范围
                </Button>
              }
            />
          )}
          {scope.kind === "topic" &&
            !topicsLoading &&
            !topicsError &&
            topicTargetMissing && (
              <Alert
                className="ask-topic-notice"
                type="error"
                showIcon
                message="目标章节已失效"
                description="所选章节不存在或已不属于当前知识库，不会自动扩大范围；请重新选择章节，或手动改用当前知识库范围。"
                action={
                  <Button
                    size="small"
                    onClick={() => updateScope({ kind: "current" })}
                  >
                    改用当前知识库范围
                  </Button>
                }
              />
            )}
          {scope.kind === "topic" &&
            !topicsLoading &&
            !topicsError &&
            !scope.topicId && (
              <Alert
                className="ask-topic-notice"
                type="info"
                showIcon
                message="请选择章节及子章节"
                description="章节范围只检索所选章节和全部子章节，不会自动扩大为当前知识库范围。"
              />
            )}
          {scope.kind === "topic" &&
            !topicsLoading &&
            !topicsError &&
            activeTopic && (
              <Alert
                className="ask-topic-notice"
                type="info"
                showIcon
                message={`当前范围为本章及子章节：「${topicScopeLabel}」`}
                description="只检索所选章节及全部子章节关联的知识点，不包含其他章节，也不会自动改用当前知识库范围。只有你主动提交问题后才会请求回答。"
              />
            )}
          {folderTargetMissing && (
            <Alert
              className="ask-scope-notice"
              type="error"
              showIcon
              message="目标文件夹已失效"
              description="所选文件夹不存在或已不属于当前账号，不会自动改用当前知识库或其他范围；请重新选择文件夹，或手动改用当前知识库范围。"
              action={
                <Button
                  size="small"
                  onClick={() => updateScope({ kind: "current" })}
                >
                  改用当前知识库范围
                </Button>
              }
            />
          )}
          {multipleTargetMissing && (
            <Alert
              className="ask-scope-notice"
              type="error"
              showIcon
              message="目标知识库已失效"
              description="所选多个知识库中包含不存在或不可访问的知识库，不会自动缩小或回退为当前知识库范围；请重新选择知识库，或手动改用当前知识库范围。"
              action={
                <Button
                  size="small"
                  onClick={() => updateScope({ kind: "current" })}
                >
                  改用当前知识库范围
                </Button>
              }
            />
          )}
          {scope.kind === "sources" ? (
            <div className="ask-source-scope">
              <div className="ask-source-scope-head">
                <div>
                  <strong>所选资料范围</strong>
                  <span>
                    本次回答只检索你从搜索结果中选择的资料，并返回对应引用；不会静默扩大范围。
                  </span>
                </div>
                <Button onClick={() => updateScope({ kind: "current" })}>
                  改用知识库范围
                </Button>
              </div>
              <div className="ask-source-chips">
                {(scope.sources || []).map((source) => (
                  <Tag
                    key={source.contentId}
                    closable
                    onClose={(event) => {
                      event.preventDefault();
                      removeSource(source.contentId);
                    }}
                  >
                    {source.title}
                    {source.kbId
                      ? ` · ${sourceNames.get(source.kbId) || "未知来源库"}`
                      : ""}
                  </Tag>
                ))}
                {(!scope.sources || scope.sources.length === 0) &&
                  (scope.contentIds || []).map((contentId) => (
                    <Tag
                      key={contentId}
                      closable
                      onClose={(event) => {
                        event.preventDefault();
                        removeSource(contentId);
                      }}
                    >
                      所选资料
                    </Tag>
                  ))}
              </div>
              {sourceScopeEmpty && (
                <div className="scope-error" role="alert">
                  所选资料范围为空，请保留至少一份资料，或点击“改用知识库范围”。
                </div>
              )}
            </div>
          ) : (
            <QueryScopePicker
              value={scope}
              onChange={updateScope}
              knowledgeBases={knowledgeBases}
              topics={topics}
              topicsLoading={topicsLoading}
              topicsError={topicsError}
              onRetryTopics={() => setTopicsRevision((value) => value + 1)}
              purpose="问答"
              onFoldersStateChange={setFolderScope}
            />
          )}
          <div className="ask-composer">
            <Input.TextArea
              ref={textareaRef}
              aria-label="向知识库提问的问题"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              autoSize={{ minRows: 3, maxRows: 6 }}
              onPressEnter={(event) => {
                if (!event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void ask();
                }
              }}
              placeholder="例如：这些资料对做好用户访谈有哪些共同建议？"
            />
            <Button
              aria-label="向知识库提问"
              type="primary"
              icon={<SendOutlined />}
              loading={asking}
              onClick={ask}
            >
              向知识库提问
            </Button>
          </div>
          <Typography.Text type="secondary" className="ask-save-hint">
            保存与历史：每次提问会按问题和范围保存或更新一条精选问答候选并累计提问次数，保留最近一次回答；发布后的条目会在相同范围再次提出相同问题时优先复用。相关资料或范围变化后旧答案会失效并清除，不再复用或导出；问题与提问次数保留，下一次成功回答会更新原条目并在达到阈值后重新发布。模型失败时仅保留本地检索摘录，不保存、覆盖或发布精选问答，也不累计发布计数。当前不保存逐轮对话历史。
          </Typography.Text>
          {asking ? (
            <Skeleton active paragraph={{ rows: 4 }} />
          ) : answer ? (
            <>
              <div className="answer-card">
                <div className="answer-label">
                  <span className="answer-label-text">
                    {answer.answer_degraded
                      ? "非模型回答（本地检索摘录）"
                      : answer.wiki_hit
                        ? "来自已保存的问答"
                        : sources.length
                          ? "根据资料生成"
                          : "当前范围没有可引用资料"}
                  </span>
                  {!answer.answer_degraded &&
                    answer.wiki_hit &&
                    answer.ask_count > 0 && (
                      <Tag>累计提问 {answer.ask_count} 次</Tag>
                    )}
                  {!answer.answer_degraded && !answer.wiki_hit && (
                    <Tag color="blue">本次回答</Tag>
                  )}
                  {!answer.answer_degraded && answer.wiki_created && (
                    <Tag color="green">已发布到精选问答</Tag>
                  )}
                  {!answer.answer_degraded &&
                    !answer.wiki_hit &&
                    !answer.wiki_created &&
                    answer.wiki_entry_id && <Tag>已保存为候选</Tag>}
                  {!answer.answer_degraded && answer.wiki_hit && (
                    <Tag>已复用已发布答案</Tag>
                  )}
                  {!answer.answer_degraded &&
                    answer.wiki_hit &&
                    answer.wiki_entry_id && (
                      <Tag>本次回答来自已发布问答</Tag>
                    )}
                </div>
                <Typography.Paragraph className="answer-text">
                  {answer.answer}
                </Typography.Paragraph>
                {sources.length > 0 && (
                  <div className="answer-sources">
                    <span>参考来源</span>
                    {sources.map((source) => (
                      <button
                        type="button"
                        key={source.point_id}
                        disabled={!source.content_id}
                        aria-label={`查看引用原文：${source.title}`}
                        onClick={() =>
                          source.content_id && onOpenContent(source.content_id)
                        }
                      >
                        <strong>{source.title}</strong>
                        <small>
                          来源库：
                          {(source.kb_id && sourceNames.get(source.kb_id)) ||
                            (source.kb_id ? "未知来源库" : knowledgeBase.name)}
                        </small>
                        <Tag>
                          {Math.round(
                            Math.min(1, Math.max(0, source.score)) * 100,
                          )}
                          %
                        </Tag>
                      </button>
                    ))}
                  </div>
                )}
                {!answer.answer_degraded &&
                  (answer.wiki_entry_id || answer.wiki_created) &&
                  onOpenWiki && (
                    <div className="answer-actions">
                      <Button type="link" onClick={onOpenWiki}>
                        查看精选问答
                      </Button>
                    </div>
                  )}
              </div>
              {answer.answer_degraded && (
                <Alert
                  className="answer-degraded-alert"
                  type="warning"
                  showIcon
                  message="模型调用失败，当前为本地检索摘录（非模型回答）"
                  description="未创建、覆盖或发布精选问答，也未累计发布计数。请稍后手动重试。"
                  action={
                    <Button size="small" onClick={() => void ask()}>
                      重试提问
                    </Button>
                  }
                />
              )}
            </>
          ) : askError ? (
            <Alert
              type="error"
              showIcon
              message="回答生成失败"
              description={askError}
              action={
                <Button size="small" onClick={() => void ask()}>
                  重试提问
                </Button>
              }
            />
          ) : (
            <Empty description="输入问题，答案会附上参考来源和来源库名" />
          )}
        </section>
      )}
    </div>
  );
}
