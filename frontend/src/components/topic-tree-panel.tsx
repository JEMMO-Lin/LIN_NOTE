"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Collapse,
  Empty,
  Form,
  Input,
  Modal,
  Pagination,
  Progress,
  Select,
  Skeleton,
  Tag,
  Tree,
  TreeSelect,
  Typography,
} from "antd";
import type { DataNode } from "antd/es/tree";
import {
  ApiError,
  knowledgeApi,
  topicApi,
  type OrganizationJob,
  type TopicDetail,
  type TopicNode,
  type TopicSummary,
  type TopicTree,
} from "@/services/api";
import { TagManager } from "@/components/tag-manager";
import type { KnowledgePoint, KnowledgeBase } from "@/types";
import { CrossLibraryLinker } from "@/components/cross-library-linker";

type Props = {
  kbId: string;
  onOpenContent: (id: string) => void;
  knowledgeBases?: KnowledgeBase[];
};
type Editor = {
  name: string;
  description: string;
  parent_id: string | null;
  protected: boolean;
};

function treeData(
  nodes: TopicNode[],
  parentId: string | null = null,
): DataNode[] {
  return nodes
    .filter((node) => node.parent_id === parentId)
    .map((node) => ({
      key: node.id,
      value: node.id,
      title: node.name,
      children: treeData(nodes, node.id),
    }));
}

export function TopicTreePanel({
  kbId,
  onOpenContent,
  knowledgeBases = [],
}: Props) {
  const { message, modal } = App.useApp();
  const [tree, setTree] = useState<TopicTree | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TopicDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<TopicNode | null>(null);
  const [saving, setSaving] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<string>();
  const [points, setPoints] = useState<KnowledgePoint[]>([]);
  const [placementOpen, setPlacementOpen] = useState(false);
  const [pointId, setPointId] = useState<string>();
  const [placementTopic, setPlacementTopic] = useState<string>();
  const [form] = Form.useForm<Editor>();
  const [job, setJob] = useState<OrganizationJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [proposalOpen, setProposalOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewPoints, setReviewPoints] = useState<KnowledgePoint[]>([]);
  const [history, setHistory] = useState<TopicSummary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const readHistory = async (page: number) => {
    if (!selected) return;
    try {
      const result = await topicApi.history(selected, page);
      setHistory(result.data.versions);
      setHistoryTotal(result.data.total);
      setHistoryPage(page);
      setHistoryOpen(true);
    } catch (error) {
      report(error);
    }
  };
  const report = useCallback(
    (error: unknown) =>
      message.error(
        error instanceof ApiError ? error.message : "操作失败，请重试",
      ),
    [message],
  );

  useEffect(() => {
    let active = true;
    topicApi
      .tree(kbId)
      .then((result) => {
        if (active) setTree(result.data);
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [kbId, report, revision]);

  useEffect(() => {
    let active = true;
    topicApi
      .jobs(kbId)
      .then((result) => {
        if (active) setJob(result.data[0] || null);
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [kbId, report]);

  useEffect(() => {
    if (!job || !["pending", "running", "finalizing"].includes(job.status))
      return;
    let active = true;
    const timer = window.setTimeout(() => {
      topicApi
        .job(job.id)
        .then((result) => {
          if (!active) return;
          setJob(result.data);
          if (
            !["pending", "running", "finalizing"].includes(result.data.status)
          )
            setRevision((value) => value + 1);
        })
        .catch(report);
    }, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [job, report]);

  const startJob = async (kind: "generate" | "classify" | "summary") => {
    if (!tree) return;
    setStarting(true);
    try {
      setJob(
        (
          await topicApi.start(
            kbId,
            kind,
            tree.version,
            kind === "summary" ? selected || undefined : undefined,
          )
        ).data,
      );
    } catch (error) {
      report(error);
    } finally {
      setStarting(false);
    }
  };

  const applyProposal = async (accept: boolean) => {
    if (!job) return;
    setSaving(true);
    try {
      setJob(
        (await (accept ? topicApi.accept(job.id) : topicApi.reject(job.id)))
          .data,
      );
      setProposalOpen(false);
      refresh();
    } catch (error) {
      report(error);
      refresh();
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!selected) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoadingDetail(true);
      topicApi
        .detail(selected)
        .then((result) => {
          if (active) setDetail(result.data);
        })
        .catch(report)
        .finally(() => {
          if (active) setLoadingDetail(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [selected, report, revision]);

  const refresh = () => setRevision((value) => value + 1);
  const openEditor = (node?: TopicNode) => {
    setEditing(node || null);
    form.setFieldsValue(
      node || {
        name: "",
        description: "",
        parent_id: selected,
        protected: true,
      },
    );
    setEditorOpen(true);
  };
  const save = async () => {
    if (!tree) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      const payload = {
        ...values,
        parent_id: values.parent_id || null,
        expected_version: tree.version,
      };
      if (editing) await topicApi.update(editing.id, payload);
      else await topicApi.create(kbId, payload);
      setEditorOpen(false);
      refresh();
    } catch (error) {
      if (error instanceof ApiError) {
        report(error);
        refresh();
      }
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!selected || !tree) return;
    try {
      const impact = (await topicApi.impact(selected)).data;
      modal.confirm({
        title: "删除章节？",
        content: `会重新安置 ${impact.children.length} 个子章节、${impact.point_ids.length} 个知识点关联和 ${impact.content_ids.length} 份资料；不会删除知识。`,
        okText: "删除章节",
        cancelText: "保留",
        okButtonProps: { danger: true },
        async onOk() {
          await topicApi.remove(selected, tree.version);
          setSelected(null);
          setDetail(null);
          refresh();
        },
      });
    } catch (error) {
      report(error);
    }
  };
  const merge = async () => {
    if (!selected || !mergeTarget || !tree) return;
    setSaving(true);
    try {
      await topicApi.merge(selected, mergeTarget, tree.version);
      setSelected(mergeTarget);
      setMergeOpen(false);
      refresh();
    } catch (error) {
      report(error);
      refresh();
    } finally {
      setSaving(false);
    }
  };
  const openPlacement = async () => {
    try {
      const result = await knowledgeApi.points(kbId);
      setPoints(result.data);
      setPointId(undefined);
      setPlacementTopic(selected || undefined);
      setPlacementOpen(true);
    } catch (error) {
      report(error);
    }
  };
  const place = async () => {
    if (!tree || !pointId) return;
    setSaving(true);
    try {
      await topicApi.place(pointId, placementTopic || null, tree.version);
      setPlacementOpen(false);
      refresh();
    } catch (error) {
      report(error);
      refresh();
    } finally {
      setSaving(false);
    }
  };

  if (!tree) return <Skeleton active />;
  const current = tree.nodes.find((node) => node.id === selected);
  const data = treeData(tree.nodes);
  const selectData = tree.nodes.map((node) => ({
    value: node.id,
    title: node.name,
    key: node.id,
  }));
  return (
    <section>
      <div className="topic-toolbar">
        <CrossLibraryLinker
          kbId={kbId}
          knowledgeBases={knowledgeBases}
          onChanged={refresh}
        />
        <Button
          loading={starting}
          disabled={
            !!job && ["pending", "running", "finalizing"].includes(job.status)
          }
          onClick={() => startJob(tree.nodes.length ? "classify" : "generate")}
        >
          {tree.nodes.length ? "整理新增资料" : "AI 生成知识脉络"}
        </Button>
        <Button type="primary" onClick={() => openEditor()}>
          新建章节
        </Button>
        <Button onClick={openPlacement}>移动知识点</Button>
        <Button
          onClick={async () => {
            try {
              setReviewPoints((await topicApi.review(kbId)).data);
              setReviewOpen(true);
            } catch (error) {
              report(error);
            }
          }}
        >
          待确认的历史知识点
        </Button>
        <Button onClick={refresh}>刷新结构</Button>
        <TagManager />
        <Typography.Text type="secondary">
          结构版本 {tree.version} · 浏览不会生成或修改结构
        </Typography.Text>
      </div>
      {job && (
        <div>
          <Progress
            percent={job.progress}
            status={
              job.status === "failed"
                ? "exception"
                : job.status === "succeeded"
                  ? "success"
                  : "normal"
            }
          />
          <Typography.Text>整理状态：{job.status}</Typography.Text>
          {job.error && <Alert type="error" message={job.error} />}
          {["pending", "running"].includes(job.status) && (
            <Button
              onClick={async () => {
                try {
                  setJob((await topicApi.cancel(job.id)).data);
                } catch (error) {
                  report(error);
                }
              }}
            >
              停止整理
            </Button>
          )}
          {job.scope.proposal && !job.scope.applied && !job.scope.rejected && (
            <>
              {job.input_version !== tree.version && (
                <Tag color="warning">来源或结构已变化，请重新整理</Tag>
              )}
              <Button
                disabled={job.input_version !== tree.version}
                onClick={() => setProposalOpen(true)}
              >
                预览归类与结构建议
              </Button>
            </>
          )}
        </div>
      )}
      <div className="topic-layout">
        <div className="topic-outline">
          {data.length ? (
            <Tree
              treeData={data}
              selectedKeys={selected ? [selected] : []}
              defaultExpandAll
              onSelect={(keys) => {
                setSelected(keys[0] ? String(keys[0]) : null);
                setDetail(null);
              }}
            />
          ) : (
            <Empty description="还没有章节，可以手动新建" />
          )}
        </div>
        <div className="topic-detail">
          {current ? (
            <>
              <Typography.Title level={3}>{current.name}</Typography.Title>
              <Typography.Paragraph>
                {current.description || "尚未填写章节说明"}
              </Typography.Paragraph>
              <Tag>{current.protected ? "人工保护" : "允许 AI 调整"}</Tag>
              <div className="topic-toolbar">
                <Button onClick={() => openEditor(current)}>编辑 / 移动</Button>
                <Button
                  onClick={() => {
                    setMergeTarget(undefined);
                    setMergeOpen(true);
                  }}
                >
                  合并章节
                </Button>
                <Button danger onClick={remove}>
                  删除章节
                </Button>
              </div>
              {loadingDetail ? (
                <Skeleton active />
              ) : (
                detail && (
                  <>
                    <Typography.Title level={4}>章节综述</Typography.Title>
                    <Button
                      loading={starting}
                      disabled={
                        !!job &&
                        ["pending", "running", "finalizing"].includes(
                          job.status,
                        )
                      }
                      onClick={() => startJob("summary")}
                    >
                      生成 / 更新综述
                    </Button>
                    <Button onClick={() => readHistory(1)}>查看综述历史</Button>
                    <Typography.Paragraph>
                      {detail.summary?.body || "尚未生成章节综述"}
                    </Typography.Paragraph>
                    {detail.summary?.unavailable && (
                      <Alert
                        type="warning"
                        message="旧综述的来源已删除或不可访问，请重新生成。"
                      />
                    )}
                    {detail.summary?.sources.map((source) => (
                      <Button
                        key={source.point_id}
                        type="link"
                        onClick={() => onOpenContent(source.content_id)}
                      >
                        {source.title}
                      </Button>
                    ))}
                    {detail.summary?.dirty && (
                      <Tag color="warning">来源已变化，综述待更新</Tag>
                    )}
                    <Typography.Title level={4}>
                      知识点（含当前章节及子章节）
                    </Typography.Title>
                    {detail.points.length ? (
                      detail.points.map((point) => (
                        <article key={point.id}>
                          <Typography.Text strong>
                            {point.title}
                          </Typography.Text>
                          <Tag>
                            来源库：
                            {knowledgeBases.find((kb) => kb.id === point.kb_id)
                              ?.name || point.kb_id}
                          </Tag>
                          <Typography.Paragraph>
                            {point.content}
                          </Typography.Paragraph>
                          <div>
                            {point.tags?.map((tag) => (
                              <Tag key={tag}>{tag}</Tag>
                            ))}
                            {point.extraction_source === "local" && (
                              <Tag color="warning">本地提取，未做语义归类</Tag>
                            )}
                          </div>
                          <Button
                            type="link"
                            onClick={() => onOpenContent(point.content_id)}
                          >
                            查看来源资料
                          </Button>
                        </article>
                      ))
                    ) : (
                      <Empty description="暂无已确认归类的知识点" />
                    )}
                    <Typography.Title level={4}>来源资料</Typography.Title>
                    {detail.materials.map((item) => (
                      <div key={item.id}>
                        <Button
                          type="link"
                          onClick={() => onOpenContent(item.id)}
                        >
                          {item.title}
                        </Button>
                        <Tag>{item.direct ? "本章节" : "关联 / 子章节"}</Tag>
                      </div>
                    ))}
                  </>
                )
              )}
            </>
          ) : (
            <Empty description="选择章节查看知识点和来源资料" />
          )}
        </div>
      </div>
      <Modal
        title={editing ? "编辑章节" : "新建章节"}
        open={editorOpen}
        onCancel={() => setEditorOpen(false)}
        onOk={save}
        confirmLoading={saving}
        forceRender
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label="章节名称"
            rules={[{ required: true, whitespace: true }, { max: 100 }]}
          >
            <Input />
          </Form.Item>
          <Form.Item name="description" label="章节说明">
            <Input.TextArea maxLength={2000} />
          </Form.Item>
          <Form.Item name="parent_id" label="父章节">
            <TreeSelect
              allowClear
              treeData={data.map((node) => ({
                ...node,
                value: String(node.key),
              }))}
              placeholder="留空为顶层章节"
            />
          </Form.Item>
          {editing && (
            <Form.Item name="protected" valuePropName="checked">
              <Checkbox>保护此章节，AI 不自动改名或移动</Checkbox>
            </Form.Item>
          )}
        </Form>
      </Modal>
      <Modal
        title="合并到其他章节"
        open={mergeOpen}
        onCancel={() => setMergeOpen(false)}
        onOk={merge}
        confirmLoading={saving}
        okButtonProps={{ disabled: !mergeTarget }}
      >
        <Select
          aria-label="合并目标章节"
          style={{ width: "100%" }}
          value={mergeTarget}
          onChange={setMergeTarget}
          options={tree.nodes
            .filter((node) => node.id !== selected)
            .map((node) => ({ value: node.id, label: node.name }))}
        />
      </Modal>
      <Modal
        title="移动知识点"
        open={placementOpen}
        onCancel={() => setPlacementOpen(false)}
        onOk={place}
        confirmLoading={saving}
        okButtonProps={{ disabled: !pointId }}
      >
        <Typography.Paragraph>
          移动位置不复制知识点，也不会改变原始资料所属库。留空章节可移回未归类。
        </Typography.Paragraph>
        <Select
          aria-label="选择知识点"
          showSearch
          optionFilterProp="label"
          style={{ width: "100%", marginBottom: 12 }}
          value={pointId}
          onChange={setPointId}
          options={points.map((point) => ({
            value: point.id,
            label: point.title,
          }))}
        />
        <TreeSelect
          aria-label="主要章节"
          allowClear
          style={{ width: "100%" }}
          treeData={selectData}
          value={placementTopic}
          onChange={setPlacementTopic}
          placeholder="未归类"
        />
      </Modal>
      <Modal
        title="检查整理建议"
        open={proposalOpen}
        onCancel={() => setProposalOpen(false)}
        confirmLoading={saving}
        onOk={() => applyProposal(true)}
        okText="接受建议"
        cancelText="关闭"
      >
        <Typography.Paragraph>
          接受后新增建议章节并归类知识点；人工确认位置保持不变。模型置信分数不是正确概率。
        </Typography.Paragraph>
        {job?.scope.proposal?.nodes.map((node) => (
          <div key={node.key}>
            <Tag>新增章节</Tag>
            {node.name}
          </div>
        ))}
        {job?.scope.proposal?.placements.map((item, index) => (
          <Typography.Paragraph key={index}>
            <Tag>{item.ambiguous ? "需确认" : "归类建议"}</Tag>
            {item.reason || item.point_id} →{" "}
            {job.scope.proposal?.nodes.find(
              (node) => node.key === item.topic_key,
            )?.name ||
              tree.nodes.find((node) => node.id === item.topic_key)?.name ||
              job.scope.destinations?.[item.topic_key]?.name ||
              item.topic_key}
            {job.scope.destinations?.[item.topic_key]?.kb_id !== kbId &&
              job.scope.destinations?.[item.topic_key] && (
                <Tag>
                  关联库：
                  {knowledgeBases.find(
                    (kb) =>
                      kb.id === job.scope.destinations?.[item.topic_key]?.kb_id,
                  )?.name || job.scope.destinations?.[item.topic_key]?.kb_id}
                </Tag>
              )}
          </Typography.Paragraph>
        ))}
        <Button danger onClick={() => applyProposal(false)}>
          拒绝本次建议
        </Button>
      </Modal>
      <Modal
        title="待确认的历史知识点"
        open={reviewOpen}
        onCancel={() => setReviewOpen(false)}
        footer={<Button onClick={() => setReviewOpen(false)}>关闭</Button>}
      >
        <Typography.Paragraph>
          以下旧版本保留了人工修改或人工位置。它们已归档，不参与当前章节展示和问答，也不会把人工关系盲目继承给新知识。
        </Typography.Paragraph>
        {reviewPoints.length ? (
          reviewPoints.map((point) => (
            <article key={point.id}>
              <Typography.Text strong>{point.title}</Typography.Text>
              <Tag>已归档 · 待确认</Tag>
              <Typography.Paragraph>{point.content}</Typography.Paragraph>
              <Button
                type="link"
                onClick={() => onOpenContent(point.content_id)}
              >
                查看当前来源资料
              </Button>
            </article>
          ))
        ) : (
          <Empty description="暂无需要确认的历史知识点" />
        )}
      </Modal>
      <Modal
        title="章节综述历史"
        open={historyOpen}
        onCancel={() => setHistoryOpen(false)}
        footer={<Button onClick={() => setHistoryOpen(false)}>关闭</Button>}
      >
        {history.length ? (
          <Collapse
            items={history.map((summary) => ({
              key: String(summary.version),
              label: `版本 ${summary.version}${summary.dirty ? " · 来源已变化" : ""}`,
              children: (
                <>
                  <Typography.Paragraph style={{ whiteSpace: "pre-wrap" }}>
                    {summary.unavailable
                      ? "来源已删除或不可访问，此历史正文不再展示。"
                      : summary.body}
                  </Typography.Paragraph>
                  {summary.sources.map((source) => (
                    <Button
                      type="link"
                      key={source.point_id}
                      onClick={() => onOpenContent(source.content_id)}
                    >
                      {source.title}
                    </Button>
                  ))}
                </>
              ),
            }))}
          />
        ) : (
          <Empty description="暂无综述历史" />
        )}
        {historyTotal > 20 && (
          <Pagination
            current={historyPage}
            pageSize={20}
            total={historyTotal}
            onChange={readHistory}
            showSizeChanger={false}
          />
        )}
      </Modal>
    </section>
  );
}
