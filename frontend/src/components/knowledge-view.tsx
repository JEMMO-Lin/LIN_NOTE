"use client";

import { useEffect, useRef, useState } from "react";
import { PlusOutlined, SendOutlined } from "@ant-design/icons";
import {
  App,
  Button,
  Empty,
  Input,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";
import {
  TopicTreePanel,
  type ProposalJumpRequest,
} from "@/components/topic-tree-panel";
import { ModelSourceNotice } from "@/components/model-source-notice";
import {
  QueryScopePicker,
  scopePayload,
  type QueryScope,
} from "@/components/query-scope-picker";
import {
  ApiError,
  knowledgeApi,
  topicApi,
  type TopicNode,
} from "@/services/api";
import type { AskResponse, KnowledgeBase } from "@/types";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  onOpenContent: (id: string) => void;
  onImport?: () => void;
  mode: "tree" | "ask";
  knowledgeBases?: KnowledgeBase[];
  openProposalRequest?: ProposalJumpRequest | null;
};

export function KnowledgeView({
  knowledgeBase,
  onOpenContent,
  onImport,
  mode,
  knowledgeBases = [],
  openProposalRequest = null,
}: Props) {
  const { message } = App.useApp();
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [topicId, setTopicId] = useState<string>();
  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [scope, setScope] = useState<QueryScope>({ kind: "current" });
  const askSequence = useRef(0);
  const kbIdRef = useRef(knowledgeBase?.id);
  const mountedRef = useRef(true);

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
    if (!knowledgeBase || mode !== "ask") return;
    let active = true;
    topicApi
      .tree(knowledgeBase.id)
      .then((result) => {
        if (active) setTopics(result.data.nodes);
      })
      .catch(() => {
        if (active) message.error("章节范围读取失败，请重试");
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, message, mode]);

  const ask = async () => {
    if (asking || !knowledgeBase) return;
    if (!question.trim()) {
      message.info("先输入一个问题");
      return;
    }
    const requestId = ++askSequence.current;
    const kbId = knowledgeBase.id;
    setAsking(true);
    setAnswer(null);
    try {
      const result = await knowledgeApi.ask({
        question: question.trim(),
        ...scopePayload(scope, kbId),
        top_k: 8,
        topic_id: scope.kind === "current" ? topicId : undefined,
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
      message.error(error instanceof ApiError ? error.message : "回答生成失败");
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
  return (
    <div className="knowledge-view view-enter">
      <div className="knowledge-heading">
        <div>
          <Typography.Title>{isAsk ? "AI 问答" : "知识脉络"}</Typography.Title>
          <Typography.Paragraph>
            {isAsk
              ? `基于「${knowledgeBase.name}」的资料生成回答，并附上可追溯的来源。`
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
          openProposalRequest={openProposalRequest}
        />
      ) : (
        <section className="ask-panel">
          <QueryScopePicker
            value={scope}
            onChange={(value) => {
              setScope(value);
              setTopicId(undefined);
              setAnswer(null);
            }}
            knowledgeBases={knowledgeBases}
          />
          <Select
            aria-label="问答章节范围"
            disabled={scope.kind !== "current"}
            allowClear
            value={topicId}
            onChange={(value) => {
              setTopicId(value);
              setAnswer(null);
            }}
            placeholder="当前知识库全部知识"
            style={{ minWidth: 240, marginBottom: 16 }}
            options={topics.map((node) => ({
              value: node.id,
              label: `${topics.find((parent) => parent.id === node.parent_id)?.name ? `${topics.find((parent) => parent.id === node.parent_id)?.name} → ` : ""}${node.name}（含子章节）`,
            }))}
          />
          <div className="ask-composer">
            <Input.TextArea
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
          {asking ? (
            <Skeleton active paragraph={{ rows: 4 }} />
          ) : answer ? (
            <div className="answer-card">
              <div className="answer-label">
                {answer.wiki_hit ? "来自已保存的问答" : "根据资料生成"}
                {answer.wiki_created && <Tag color="green">已保存到精选问答</Tag>}
              </div>
              <Typography.Paragraph className="answer-text">
                {answer.answer}
              </Typography.Paragraph>
              {answer.sources.length > 0 && (
                <div className="answer-sources">
                  <span>参考来源</span>
                  {answer.sources.map((source) => (
                    <button
                      key={source.point_id}
                      onClick={() =>
                        source.content_id && onOpenContent(source.content_id)
                      }
                    >
                      <strong>{source.title}</strong>
                      <small>
                        来源库：
                        {knowledgeBases.find((kb) => kb.id === source.kb_id)
                          ?.name || source.kb_id}
                      </small>
                      <Tag>{Math.round(source.score * 100)}%</Tag>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <Empty description="输入问题，答案会附上参考来源" />
          )}
        </section>
      )}
    </div>
  );
}
