"use client";

import { useEffect, useState } from "react";
import {
  BranchesOutlined,
  MessageOutlined,
  SendOutlined,
} from "@ant-design/icons";
import {
  App,
  Button,
  Empty,
  Input,
  Segmented,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";
import { TopicTreePanel } from "@/components/topic-tree-panel";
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
  initialMode?: "tree" | "ask";
  knowledgeBases?: KnowledgeBase[];
};

export function KnowledgeView({
  knowledgeBase,
  onOpenContent,
  initialMode = "tree",
  knowledgeBases = [],
}: Props) {
  const { message } = App.useApp();
  const [mode, setMode] = useState<"tree" | "ask">(initialMode);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<AskResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [topicId, setTopicId] = useState<string>();
  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [scope, setScope] = useState<QueryScope>({ kind: "current" });
  useEffect(() => {
    if (!knowledgeBase || mode !== "ask") return;
    let active = true;
    topicApi
      .tree(knowledgeBase.id)
      .then((result) => {
        if (active) setTopics(result.data.nodes);
      })
      .catch(() => message.error("章节范围读取失败，请重试"));
    return () => {
      active = false;
    };
  }, [knowledgeBase, message, mode]);

  const ask = async () => {
    if (asking) return;
    if (!question.trim()) {
      message.info("先输入一个问题");
      return;
    }
    setAsking(true);
    try {
      const result = await knowledgeApi.ask({
        question: question.trim(),
        ...scopePayload(scope, knowledgeBase?.id),
        top_k: 8,
        topic_id: scope.kind === "current" ? topicId : undefined,
      });
      setAnswer(result.data);
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "回答生成失败");
    } finally {
      setAsking(false);
    }
  };

  if (!knowledgeBase)
    return <Empty description="创建知识库后即可维护主题树和进行问答" />;
  return (
    <div className="knowledge-view view-enter">
      <div className="knowledge-heading">
        <div>
          <span className="eyebrow">CONNECTED KNOWLEDGE</span>
          <Typography.Title>看见知识之间的联系。</Typography.Title>
          <Typography.Paragraph>
            浏览「{knowledgeBase.name}」的持久化章节，或向自己的资料提问。
          </Typography.Paragraph>
        </div>
        <Segmented
          value={mode}
          onChange={(value) => setMode(value as "tree" | "ask")}
          options={[
            { label: "知识树", value: "tree", icon: <BranchesOutlined /> },
            { label: "知识问答", value: "ask", icon: <MessageOutlined /> },
          ]}
        />
      </div>
      <ModelSourceNotice />
      {mode === "tree" ? (
        <TopicTreePanel
          kbId={knowledgeBase.id}
          knowledgeBases={knowledgeBases}
          onOpenContent={onOpenContent}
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
                {answer.wiki_hit ? "LLM Wiki 直接命中" : "基于提纯知识生成"}
                {answer.wiki_created && <Tag color="green">已沉淀到 Wiki</Tag>}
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
