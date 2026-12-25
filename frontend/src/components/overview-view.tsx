"use client";

import {
  ArrowRightOutlined,
  BookOutlined,
  BranchesOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  FileImageOutlined,
  FileTextOutlined,
  LinkOutlined,
  MessageOutlined,
  PauseCircleOutlined,
  PlusOutlined,
  ReadOutlined,
  ReloadOutlined,
  SearchOutlined,
  StarOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import {
  Alert,
  Button,
  Empty,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import { useEffect, useState, type ReactNode } from "react";

import {
  ApiError,
  contentApi,
  topicApi,
  type OrganizationJob,
  type TopicNode,
  type TopicSummaryState,
} from "@/services/api";
import type { ContentItem, KnowledgeBase, KnowledgeBaseStats } from "@/types";
import { formatRelativeDate, sourceMeta, truncate } from "@/utils/format";

export type MaterialsStatusPreset =
  | "all"
  | "pending"
  | "finalizing"
  | "failed"
  | "cancelled";

type Props = {
  knowledgeBase: KnowledgeBase | null;
  stats: KnowledgeBaseStats | null;
  statsStatus: "idle" | "loading" | "success" | "error";
  statsError: string | null;
  refreshKey: number;
  onImport: () => void;
  onCreateKnowledgeBase: () => void;
  onOpenContent: (id: string) => void;
  onRefresh: () => void;
  onViewMaterials: (status?: MaterialsStatusPreset) => void;
  onNavigate: (view: "knowledge" | "ask" | "wiki" | "search") => void;
  onOpenProposal: (kbId: string, jobId: string) => void;
  onLocateSummary?: (topicId: string) => void;
};

type ContentCounts = {
  processed: number;
  pending: number;
  finalizing: number;
  failed: number;
  cancelled: number;
};

export function OverviewView({
  knowledgeBase,
  stats,
  statsStatus,
  statsError,
  refreshKey,
  onImport,
  onCreateKnowledgeBase,
  onOpenContent,
  onRefresh,
  onViewMaterials,
  onNavigate,
  onOpenProposal,
  onLocateSummary,
}: Props) {
  const [recent, setRecent] = useState<ContentItem[]>([]);
  const [recentTotal, setRecentTotal] = useState(0);
  const [counts, setCounts] = useState<ContentCounts | null>(null);
  const [countsLoading, setCountsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [topics, setTopics] = useState<TopicNode[]>([]);
  const [summaryStates, setSummaryStates] = useState<
    Record<string, TopicSummaryState>
  >({});
  const [treeVersion, setTreeVersion] = useState<number | null>(null);
  const [topicsLoading, setTopicsLoading] = useState(true);
  const [topicsError, setTopicsError] = useState("");
  const [organizationJob, setOrganizationJob] =
    useState<OrganizationJob | null>(null);
  const [jobsLoading, setJobsLoading] = useState(true);
  const [jobsError, setJobsError] = useState("");
  const [treeRetryKey, setTreeRetryKey] = useState(0);
  const [jobsRetryKey, setJobsRetryKey] = useState(0);

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    Promise.all([
      contentApi.list(knowledgeBase.id, 1, 5, { sort_by: "newest" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "processed" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "pending" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "finalizing" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "failed" }),
      contentApi.list(knowledgeBase.id, 1, 1, { status: "cancelled" }),
    ])
      .then(
        ([
          recentResult,
          processed,
          pending,
          finalizing,
          failed,
          cancelled,
        ]) => {
          if (!active) return;
          setLoadError("");
          setRecent(recentResult.data);
          setRecentTotal(recentResult.total);
          setCounts({
            processed: processed.total,
            pending: pending.total,
            finalizing: finalizing.total,
            failed: failed.total,
            cancelled: cancelled.total,
          });
        },
      )
      .catch((error) => {
        if (!active) return;
        setRecent([]);
        setRecentTotal(0);
        setCounts(null);
        setLoadError(
          error instanceof ApiError ? error.message : "概览数据加载失败",
        );
      })
      .finally(() => {
        if (active) setCountsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, refreshKey]);

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    topicApi
      .tree(knowledgeBase.id)
      .then((result) => {
        if (!active) return;
        setTopicsError("");
        setTopics(result.data.nodes);
        setSummaryStates(result.data.summary_states ?? {});
        setTreeVersion(result.data.version);
      })
      .catch((error) => {
        if (!active) return;
        setTopics([]);
        setSummaryStates({});
        setTreeVersion(null);
        setTopicsError(
          error instanceof ApiError ? error.message : "章节概况加载失败",
        );
      })
      .finally(() => {
        if (active) setTopicsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, refreshKey, treeRetryKey]);

  useEffect(() => {
    if (!knowledgeBase) return;
    let active = true;
    topicApi
      .jobs(knowledgeBase.id)
      .then((result) => {
        if (!active) return;
        const relevant = result.data.filter(
          (job) => job.kind === "generate" || job.kind === "classify",
        );
        setOrganizationJob(relevant[0] || null);
        setJobsError("");
      })
      .catch((error) => {
        if (!active) return;
        setOrganizationJob(null);
        setJobsError(
          error instanceof ApiError ? error.message : "整理任务读取失败",
        );
      })
      .finally(() => {
        if (active) setJobsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [knowledgeBase, refreshKey, jobsRetryKey]);

  useEffect(() => {
    if (!counts) return;
    if (counts.pending + counts.finalizing === 0) return;
    const timer = window.setTimeout(onRefresh, 1500);
    return () => window.clearTimeout(timer);
  }, [counts, onRefresh]);

  useEffect(() => {
    if (!knowledgeBase || !organizationJob) return;
    if (!["pending", "running", "finalizing"].includes(organizationJob.status))
      return;
    let active = true;
    const timer = window.setTimeout(() => {
      topicApi
        .job(organizationJob.id)
        .then((result) => {
          if (!active) return;
          setOrganizationJob(result.data);
          if (
            !["pending", "running", "finalizing"].includes(result.data.status)
          )
            onRefresh();
        })
        .catch(() => {
          if (active) onRefresh();
        });
    }, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [knowledgeBase, organizationJob, onRefresh]);

  const growth = buildGrowthData(stats?.daily_growth || []);
  const growthTotal = growth.reduce((sum, item) => sum + item.value, 0);
  const statsReady = statsStatus === "success" && stats !== null;
  const statsLoading = statsStatus === "loading" || statsStatus === "idle";
  const statsUnavailable =
    statsStatus === "error" || (statsStatus === "success" && stats === null);
  const statsState = statsReady
    ? "success"
    : statsLoading
      ? "loading"
      : "error";
  const processedCount = counts?.processed ?? 0;
  const processingContentCount = counts
    ? counts.pending + counts.finalizing
    : 0;
  const failedCount = counts?.failed ?? 0;
  const cancelledCount = counts?.cancelled ?? 0;
  const structureJob = organizationJob;
  const activeStructureJob = Boolean(
    structureJob &&
      ["pending", "running", "finalizing"].includes(structureJob.status),
  );
  const proposal = structureJob?.scope.proposal ?? null;
  const proposalPending = Boolean(
    structureJob &&
      structureJob.status === "succeeded" &&
      proposal &&
      !structureJob.scope.applied &&
      !structureJob.scope.rejected,
  );
  const proposalApplied = Boolean(
    structureJob &&
      structureJob.status === "succeeded" &&
      structureJob.scope.applied,
  );
  const proposalRejected = Boolean(
    structureJob &&
      structureJob.status === "succeeded" &&
      structureJob.scope.rejected,
  );
  const proposalPointCount = new Set(
    (proposal?.placements ?? []).map((item) => item.point_id),
  ).size;
  const automaticStructure =
    structureJob?.kind === "classify" &&
    structureJob.scope.automatic === true;
  const structureKindLabel =
    structureJob?.kind === "classify" ? "整理新增资料" : "生成知识脉络";
  const treeState: "loading" | "error" | "ready" = topicsError
    ? "error"
    : treeVersion === null
      ? "loading"
      : "ready";
  const treeReady = treeState === "ready" && !topicsLoading;
  const proposalStale = Boolean(
    proposalPending &&
      structureJob &&
      treeReady &&
      treeVersion !== null &&
      structureJob.input_version !== treeVersion,
  );
  const retryTree = () => {
    setTreeVersion(null);
    setTopics([]);
    setSummaryStates({});
    setTopicsError("");
    setTopicsLoading(true);
    setTreeRetryKey((value) => value + 1);
  };
  const staleSummaryTopics = topics.filter((node) => {
    const state = summaryStates[node.id];
    return Boolean(
      state &&
        (state.needs_update || state.dirty || state.unavailable),
    );
  });
  const retryJobs = () => {
    setOrganizationJob(null);
    setJobsError("");
    setJobsLoading(true);
    setJobsRetryKey((value) => value + 1);
  };
  type MaterialStage =
    | "empty"
    | "extracting"
    | "content-ready"
    | "content-attention";
  type StructureStage =
    | "structuring"
    | "structure-failed"
    | "structure-stopped"
    | "structure-rejected"
    | "structure-stale"
    | "proposal"
    | "applied"
    | "job-status-error";
  const materialStage: MaterialStage =
    recentTotal === 0
      ? "empty"
      : processingContentCount > 0
        ? "extracting"
        : processedCount > 0
          ? "content-ready"
          : "content-attention";
  let structureStage: StructureStage | null = null;
  if (jobsError) structureStage = "job-status-error";
  else if (structureJob) {
    if (activeStructureJob) structureStage = "structuring";
    else if (structureJob.status === "failed") structureStage = "structure-failed";
    else if (structureJob.status === "cancelled") structureStage = "structure-stopped";
    else if (proposalRejected) structureStage = "structure-rejected";
    else if (proposalPending)
      structureStage = proposalStale ? "structure-stale" : "proposal";
    else if (proposalApplied) structureStage = "applied";
  }

  let materialKicker = "";
  let materialTitle = "";
  let materialDescription: ReactNode = "";
  let materialMetrics: ReactNode = null;
  let materialActions: ReactNode = null;
  let materialIcon: ReactNode = <BookOutlined />;

  if (materialStage === "empty") {
    materialIcon = <PlusOutlined />;
    materialKicker = "第 1 步 · 添加资料";
    materialTitle = "先添加第一份资料";
    materialDescription =
      "知识库还是空的。保存资料后，AI 会先提炼摘要与知识点；知识脉络需要在之后到知识脉络页主动生成，不会随导入自动创建。";
    materialActions = (
      <Button
        type="primary"
        aria-label="添加第一份资料"
        icon={<PlusOutlined />}
        onClick={onImport}
      >
        添加第一份资料
      </Button>
    );
  } else if (materialStage === "extracting") {
    materialIcon = <SyncOutlined />;
    materialKicker = "资料提炼中";
    materialTitle = "正在提炼资料";
    materialDescription = `${processingContentCount} 份资料的摘要与知识点正在整理中；完成后再决定是否生成知识脉络。`;
    materialMetrics = (
      <div className="workflow-metrics">
        <span>
          <strong>{processingContentCount}</strong> 份等待完成
        </span>
        <span>
          <strong>{processedCount}</strong> 份已完成提炼
        </span>
      </div>
    );
    materialActions = (
      <Button onClick={() => onViewMaterials()}>查看资料</Button>
    );
  } else if (materialStage === "content-ready") {
    materialIcon = <CheckCircleOutlined />;
    materialKicker = "资料提炼完成";
    materialTitle = "资料提炼已完成";
    materialDescription = (
      <>
        已完成 {processedCount} 份资料的提炼
        {statsReady
          ? `，当前共 ${stats?.knowledge_point_count ?? 0} 个知识点`
          : statsLoading
            ? "，知识点数量读取中"
            : "，知识点数量暂时不可用"}
        。资料提炼和知识脉络生成是两个独立步骤；需要时可到知识脉络页主动生成。
        {failedCount + cancelledCount > 0
          ? `另有 ${failedCount + cancelledCount} 份资料整理失败或已停止，可在上方提示中处理。`
          : ""}
      </>
    );
    materialMetrics = (
      <div className="workflow-metrics">
        <span>
          <strong>{processedCount}</strong> 份资料已完成提炼
        </span>
        {statsReady ? (
          <span>
            <strong>{stats?.knowledge_point_count ?? 0}</strong> 个知识点
          </span>
        ) : (
          <span>{statsLoading ? "知识点数量读取中" : "知识点数量暂时不可用"}</span>
        )}
        {treeReady ? (
          <span>
            <strong>{topics.length}</strong> 个已保存章节
          </span>
        ) : (
          <span>
            {treeState === "loading"
              ? "已保存章节数量读取中"
              : "已保存章节数量暂时不可用"}
          </span>
        )}
      </div>
    );
    materialActions = (
      <>
        <Button onClick={() => onViewMaterials()}>查看资料</Button>
        {failedCount + cancelledCount > 0 ? (
          <Button
            onClick={() =>
              onViewMaterials(failedCount > 0 ? "failed" : "cancelled")
            }
          >
            查看并处理
          </Button>
        ) : null}
        {!structureStage ? (
          treeReady ? (
            <Button type="primary" onClick={() => onNavigate("knowledge")}>
              {topics.length > 0 ? "浏览知识脉络" : "建立知识脉络"}
            </Button>
          ) : treeState === "error" ? (
            <Button onClick={retryTree}>重试读取章节</Button>
          ) : null
        ) : null}
      </>
    );
  } else {
    materialIcon = <ExclamationCircleOutlined />;
    materialKicker = "资料提炼需处理";
    materialTitle =
      failedCount > 0 && cancelledCount > 0
        ? "部分资料未能完成提炼"
        : failedCount > 0
          ? "有资料提炼失败"
          : "资料提炼已停止";
    materialDescription =
      "失败或停止的资料不会生成摘要与知识点；已保存的原文仍在，可打开资料查看原因并重新整理。";
    materialMetrics = (
      <div className="workflow-metrics">
        {failedCount > 0 && (
          <span>
            <strong>{failedCount}</strong> 份整理失败
          </span>
        )}
        {cancelledCount > 0 && (
          <span>
            <strong>{cancelledCount}</strong> 份已停止
          </span>
        )}
      </div>
    );
    materialActions = (
      <Button
        type="primary"
        onClick={() =>
          onViewMaterials(failedCount > 0 ? "failed" : "cancelled")
        }
      >
        查看并处理
      </Button>
    );
  }

  let structureKicker = "";
  let structureTitle = "";
  let structureDescription: ReactNode = "";
  let structureMetrics: ReactNode = null;
  let structureActions: ReactNode = null;
  let structureIcon: ReactNode = <BranchesOutlined />;

  if (structureStage === "job-status-error") {
    structureIcon = <ExclamationCircleOutlined />;
    structureKicker = "结构任务状态不可用";
    structureTitle = "暂时无法确认结构建议状态";
    structureDescription = `${jobsError}。已完成的资料提炼不受影响；可重试读取任务状态。`;
    structureActions = (
      <Button onClick={retryJobs}>重试读取状态</Button>
    );
  } else if (structureJob && structureStage === "structuring") {
    structureIcon = <BranchesOutlined />;
    structureKicker = "结构生成中";
    structureTitle = automaticStructure
      ? "AI 正在自动归类新增资料"
      : `AI 正在${structureKindLabel}`;
    structureDescription = automaticStructure
      ? `当前进度 ${structureJob.progress}%。符合自动应用条件时会直接写入知识脉络；不满足条件时会保留建议等待你确认。`
      : `当前进度 ${structureJob.progress}%。这是知识结构任务，与资料提炼分开进行；完成后会保留建议，需要预览确认后才会写入。`;
    structureActions = (
      <Button onClick={() => onNavigate("knowledge")}>查看知识脉络</Button>
    );
  } else if (structureJob && structureStage === "structure-failed") {
    structureIcon = <ExclamationCircleOutlined />;
    structureKicker = "结构生成失败";
    structureTitle = `${structureKindLabel}没有完成`;
    structureDescription = (
      <>
        {structureJob.error ||
          "模型、输出结构或输入版本发生变化，旧结构已保留。可到知识脉络查看后重新发起。"}
        结构任务与当前资料提炼相互独立，资料提炼结果见上方。
      </>
    );
    structureActions = (
      <Button onClick={() => onNavigate("knowledge")}>去知识脉络处理</Button>
    );
  } else if (structureJob && structureStage === "structure-stopped") {
    structureIcon = <PauseCircleOutlined />;
    structureKicker = "结构生成已停止";
    structureTitle = `${structureKindLabel}已停止`;
    structureDescription =
      "已停止的任务不会修改已保存的章节和知识点，可到知识脉络重新发起。";
    structureActions = (
      <Button onClick={() => onNavigate("knowledge")}>
        去知识脉络重新开始
      </Button>
    );
  } else if (structureJob && structureStage === "structure-rejected") {
    structureIcon = <ExclamationCircleOutlined />;
    structureKicker = "结构建议已拒绝";
    structureTitle = "上次结构建议已被拒绝";
    structureDescription =
      "当前知识脉络保持不变；需要时可到知识脉络重新整理资料。";
    structureActions = (
      <Button onClick={() => onNavigate("knowledge")}>去知识脉络</Button>
    );
  } else if (structureJob && structureStage === "structure-stale") {
    structureIcon = <ExclamationCircleOutlined />;
    structureKicker = "结构建议已过期";
    structureTitle = "结构建议基于旧版本";
    structureDescription =
      "资料或章节在建议生成后发生了变化，这份建议不能直接接受，请到知识脉络重新整理。";
    structureActions = (
      <Button onClick={() => onNavigate("knowledge")}>
        去知识脉络重新整理
      </Button>
    );
  } else if (structureJob && structureStage === "proposal") {
    structureIcon = <StarOutlined />;
    structureKicker = automaticStructure ? "自动归类待确认" : "结构建议待确认";
    structureTitle = automaticStructure
      ? "自动归类建议需要你确认"
      : "AI 已生成结构建议，等待你预览确认";
    structureDescription = automaticStructure ? (
      "自动归类遇到需要人工判断的新增章节、位置或范围，没有直接写入知识脉络；请先预览，再决定接受或拒绝。"
    ) : (
      "接受建议前不会改动当前知识脉络；你可以先预览归类与新增章节，再决定接受或拒绝。"
    );
    if (treeState === "error") {
      structureDescription = (
        <>
          {structureDescription}
          <br />
          章节结构读取失败，暂时无法核对建议版本；请重试读取章节后再预览。
        </>
      );
    } else if (treeState === "loading") {
      structureDescription = (
        <>
          {structureDescription}
          <br />
          正在核对当前章节版本，读取完成后才可预览。
        </>
      );
    }
    structureMetrics = (
      <div className="workflow-metrics">
        <span>
          <strong>{structureJob.scope.proposal?.nodes.length ?? 0}</strong>{" "}
          个新增章节
        </span>
        <span>
          <strong>{proposalPointCount}</strong> 个涉及知识点
        </span>
      </div>
    );
    structureActions =
      treeState === "error" ? (
        <Button onClick={retryTree}>重试读取章节</Button>
      ) : treeState === "loading" ? null : (
        <>
          <Button
            type="primary"
            onClick={() => {
              if (knowledgeBase) onOpenProposal(knowledgeBase.id, structureJob.id);
            }}
          >
            预览并确认建议
          </Button>
          <Button onClick={() => onNavigate("knowledge")}>
            查看知识脉络
          </Button>
        </>
      );
  } else if (structureJob && structureStage === "applied") {
    structureIcon = <CheckCircleOutlined />;
    structureKicker = automaticStructure ? "自动归类已应用" : "结构已应用";
    structureTitle = automaticStructure
      ? "自动归类已应用"
      : "知识结构建议已确认";
    structureDescription = automaticStructure
      ? "自动归类任务的结果已写入知识脉络。你可以浏览当前已保存的章节，或直接向资料提问。"
      : "你已确认的结构建议已写入知识脉络。你可以浏览当前已保存的章节，或直接向资料提问。";
    structureMetrics = (
      <div className="workflow-metrics">
        {treeReady ? (
          <span>
            <strong>{topics.length}</strong> 个已保存章节
          </span>
        ) : (
          <span>
            {treeState === "loading"
              ? "已保存章节数量读取中"
              : "已保存章节数量暂时不可用"}
          </span>
        )}
        {statsReady ? (
          <span>
            <strong>{stats?.knowledge_point_count ?? 0}</strong> 个知识点
          </span>
        ) : (
          <span>{statsLoading ? "知识点数量读取中" : "知识点数量暂时不可用"}</span>
        )}
      </div>
    );
    structureActions = (
      <>
        {treeReady ? (
          <Button type="primary" onClick={() => onNavigate("knowledge")}>
            浏览知识脉络
          </Button>
        ) : null}
        {treeState === "error" ? (
          <Button onClick={retryTree}>重试读取章节</Button>
        ) : null}
        <Button onClick={() => onNavigate("ask")}>去 AI 问答</Button>
      </>
    );
  }

  const stage =
    materialStage === "empty" || materialStage === "extracting"
      ? materialStage
      : structureStage ?? materialStage;

  const workflowGuide = (() => {
    if (countsLoading) {
      return (
        <section
          className="workflow-guide is-loading"
          aria-label="下一步引导"
        >
          <Skeleton active paragraph={{ rows: 2 }} />
        </section>
      );
    }
    if (loadError || !counts) return null;

    return (
      <section
        className={`workflow-guide stage-${stage}`}
        aria-label="下一步引导"
        data-stage={stage}
        data-tree-state={treeState}
        data-jobs-state={
          jobsError ? "error" : jobsLoading ? "loading" : "ready"
        }
        aria-busy={jobsLoading || topicsLoading || undefined}
      >
        <article
          className={`workflow-card workflow-card-materials stage-${materialStage}`}
          data-stage={materialStage}
          aria-label="资料提炼状态"
        >
          <span className="workflow-guide-icon">{materialIcon}</span>
          <div className="workflow-guide-copy">
            <span className="workflow-guide-kicker">{materialKicker}</span>
            <Typography.Title level={3}>{materialTitle}</Typography.Title>
            <Typography.Paragraph>{materialDescription}</Typography.Paragraph>
            {materialMetrics}
          </div>
          <div className="workflow-guide-actions">{materialActions}</div>
        </article>
        {structureStage && structureJob ? (
          <article
            className={`workflow-card workflow-card-structure stage-${structureStage}`}
            data-stage={structureStage}
            aria-label="知识结构状态"
          >
            <span className="workflow-guide-icon">{structureIcon}</span>
            <div className="workflow-guide-copy">
              <span className="workflow-guide-kicker">{structureKicker}</span>
              <Typography.Title level={3}>{structureTitle}</Typography.Title>
              <Typography.Paragraph>
                {structureDescription}
              </Typography.Paragraph>
              {structureMetrics}
            </div>
            <div className="workflow-guide-actions">{structureActions}</div>
          </article>
        ) : structureStage === "job-status-error" ? (
          <article
            className="workflow-card workflow-card-structure stage-job-status-error"
            data-stage="job-status-error"
            aria-label="知识结构状态"
          >
            <span className="workflow-guide-icon">{structureIcon}</span>
            <div className="workflow-guide-copy">
              <span className="workflow-guide-kicker">{structureKicker}</span>
              <Typography.Title level={3}>{structureTitle}</Typography.Title>
              <Typography.Paragraph>
                {structureDescription}
              </Typography.Paragraph>
            </div>
            <div className="workflow-guide-actions">{structureActions}</div>
          </article>
        ) : null}
      </section>
    );
  })();
  if (!knowledgeBase) {
    return (
      <div className="empty-workspace">
        <div className="empty-plant">
          <span className="plant-leaf leaf-left" />
          <span className="plant-leaf leaf-right" />
          <span className="plant-stem" />
        </div>
        <Typography.Title level={2}>创建你的第一个知识库</Typography.Title>
        <Typography.Paragraph type="secondary">
          为一个正在学习、研究或热爱的主题创建空间，从第一份资料开始积累。
        </Typography.Paragraph>
        <Button
          type="primary"
          size="large"
          icon={<PlusOutlined />}
          onClick={onCreateKnowledgeBase}
        >
          新建知识库
        </Button>
      </div>
    );
  }

  const processingCount = counts
    ? counts.pending + counts.finalizing
    : 0;
  const attentionCount = counts ? counts.failed + counts.cancelled : 0;
  const rootTopics = topics.filter((node) => !node.parent_id);
  const topTopics = [...rootTopics, ...topics.filter((node) => node.parent_id)];

  return (
    <div className="overview-view view-enter">
      <section className="overview-hero">
        <div>
          <span className="eyebrow">
            {knowledgeBase.category || "知识库概览"}
          </span>
          <Typography.Title>
            {knowledgeBase.name}
            <span className="title-spark">✦</span>
          </Typography.Title>
          <Typography.Paragraph>
            {knowledgeBase.description ||
              "把新发现收进来，让它们在这里慢慢连接、生长。"}
          </Typography.Paragraph>
          {knowledgeBase.tags.length > 0 && (
            <div className="hero-tags">
              {knowledgeBase.tags.map((tag) => (
                <Tag bordered={false} key={tag}>
                  {tag}
                </Tag>
              ))}
            </div>
          )}
        </div>
        <Space wrap className="overview-hero-actions">
          <Button onClick={() => onViewMaterials()}>全部资料</Button>
          <Button
            type="primary"
            size="large"
            icon={<PlusOutlined />}
            onClick={onImport}
            className="hero-add-button"
          >
            添加资料
          </Button>
        </Space>
      </section>

      <section className="insight-grid">
        <article
          className="stat-card stat-card-sage"
          data-state={statsState}
          aria-busy={statsLoading || undefined}
        >
          <div className="stat-icon">
            <BookOutlined />
          </div>
          <div>
            <span>资料</span>
            <strong
              className={
                statsLoading
                  ? "stat-pending"
                  : statsUnavailable
                    ? "stat-unavailable"
                    : undefined
              }
            >
              {statsLoading
                ? "读取中…"
                : statsUnavailable
                  ? "—"
                  : stats?.content_count ?? 0}
            </strong>
            <small>
              {statsLoading
                ? "正在读取统计"
                : statsUnavailable
                  ? "统计暂时不可用"
                  : "份资料"}
            </small>
          </div>
        </article>
        <article
          className="stat-card stat-card-sky"
          data-state={statsState}
          aria-busy={statsLoading || undefined}
        >
          <div className="stat-icon">
            <StarOutlined />
          </div>
          <div>
            <span>知识点</span>
            <strong
              className={
                statsLoading
                  ? "stat-pending"
                  : statsUnavailable
                    ? "stat-unavailable"
                    : undefined
              }
            >
              {statsLoading
                ? "读取中…"
                : statsUnavailable
                  ? "—"
                  : stats?.knowledge_point_count ?? 0}
            </strong>
            <small>
              {statsLoading
                ? "正在读取统计"
                : statsUnavailable
                  ? "统计暂时不可用"
                  : "由 AI 提炼"}
            </small>
          </div>
        </article>
        <article
          className={`growth-card ${statsUnavailable ? "is-error" : ""}`}
          data-state={statsState}
          aria-busy={statsLoading || undefined}
        >
          <div className="growth-copy">
            <span>近 7 天新增资料</span>
            {statsLoading ? (
              <strong className="stat-pending">读取中…</strong>
            ) : statsUnavailable ? (
              <strong className="growth-error-title">统计加载失败</strong>
            ) : (
              <strong>
                +{growthTotal}
                <small> 份</small>
              </strong>
            )}
            {statsUnavailable && (
              <small className="growth-error-detail">
                {statsError || "请稍后重试"}
              </small>
            )}
          </div>
          {statsLoading ? (
            <div
              className="mini-bars is-loading"
              aria-label="正在读取近七天统计"
            >
              <span>正在读取…</span>
            </div>
          ) : statsUnavailable ? (
            <Button
              size="small"
              className="growth-retry"
              onClick={onRefresh}
            >
              重试统计
            </Button>
          ) : (
            <div className="mini-bars" aria-label="近七天新增资料">
              {growth.map((item) => (
                <div className="mini-bar-column" key={item.label}>
                  <span
                    className="mini-bar"
                    style={{ height: `${Math.max(12, item.height)}%` }}
                    title={`${item.label}：${item.value} 份`}
                  />
                  <small>{item.label}</small>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>

      {loadError ? (
        <Alert
          className="overview-alert"
          type="error"
          showIcon
          message={loadError}
          action={<Button onClick={onRefresh}>重试</Button>}
        />
      ) : (
        <>
          {counts?.failed ? (
            <Alert
              className="overview-alert"
              type="error"
              showIcon
              message={`${counts.failed} 份资料整理失败`}
              description="打开资料详情可以查看原因并重新整理。"
              action={
                <Button size="small" onClick={() => onViewMaterials("failed")}>
                  查看并重试
                </Button>
              }
            />
          ) : null}
          {counts?.cancelled ? (
            <Alert
              className="overview-alert"
              type="warning"
              showIcon
              message={`${counts.cancelled} 份资料已停止整理`}
              description="需要时可以打开资料重新整理。"
              action={
                <Button
                  size="small"
                  onClick={() => onViewMaterials("cancelled")}
                >
                  去处理
                </Button>
              }
            />
          ) : null}
          {processingCount > 0 ? (
            <Alert
              className="overview-alert"
              type="info"
              showIcon
              message={`${processingCount} 份资料正在整理`}
              description="整理完成后，摘要和知识点会自动更新。"
              action={
                <Button size="small" onClick={() => onViewMaterials()}>
                  查看
                </Button>
              }
            />
          ) : null}
        </>
      )}

      {workflowGuide}

      <section className="content-section overview-recent">
        <div className="section-heading-row">
          <div>
            <Typography.Title level={3}>最近添加</Typography.Title>
            <Typography.Text type="secondary">
              {recentTotal
                ? `当前知识库共 ${recentTotal} 份资料，先看看最近收进来的内容。`
                : "收进来的资料会按时间出现在这里。"}
            </Typography.Text>
          </div>
          <Space>
            <Button type="text" icon={<ReloadOutlined />} onClick={onRefresh}>
              刷新
            </Button>
            <Button type="link" onClick={() => onViewMaterials()}>
              查看全部 <ArrowRightOutlined />
            </Button>
          </Space>
        </div>

        {countsLoading ? (
          <div className="overview-recent-list">
            {[1, 2, 3].map((item) => (
              <div className="recent-content-item is-skeleton" key={item}>
                <Skeleton active paragraph={{ rows: 1 }} />
              </div>
            ))}
          </div>
        ) : loadError ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="最近资料暂时读取失败"
          >
            <Button onClick={onRefresh}>重试</Button>
          </Empty>
        ) : recent.length ? (
          <div className="overview-recent-list">
            {recent.map((item) => (
              <RecentContentItem
                key={item.id}
                item={item}
                onOpen={onOpenContent}
              />
            ))}
          </div>
        ) : (
          <div className="content-empty">
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="还没有资料，先添加第一份资料吧"
            >
              <Button type="primary" icon={<PlusOutlined />} onClick={onImport}>
                添加资料
              </Button>
            </Empty>
          </div>
        )}
      </section>

      <section className="overview-lower-grid">
        <article className="overview-panel overview-quick-panel">
          <Typography.Title level={3}>快捷入口</Typography.Title>
          <div className="quick-actions">
            <button
              className="quick-action-button"
              aria-label="添加新资料"
              onClick={onImport}
            >
              <PlusOutlined />
              <span>添加资料</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开我的资料"
              onClick={() => onViewMaterials()}
            >
              <FileTextOutlined />
              <span>我的资料</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开知识脉络"
              onClick={() => onNavigate("knowledge")}
            >
              <BranchesOutlined />
              <span>知识脉络</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开 AI 问答"
              onClick={() => onNavigate("ask")}
            >
              <MessageOutlined />
              <span>AI 问答</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开精选问答"
              onClick={() => onNavigate("wiki")}
            >
              <ReadOutlined />
              <span>精选问答</span>
            </button>
            <button
              className="quick-action-button"
              aria-label="打开搜索"
              onClick={() => onNavigate("search")}
            >
              <SearchOutlined />
              <span>搜索</span>
            </button>
          </div>
        </article>

        <article className="overview-panel">
          <Typography.Title level={3}>整理状态</Typography.Title>
          {countsLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : counts ? (
            <>
              <p className="overview-panel-note">
                {recentTotal === 0
                  ? "还没有资料。添加资料后，这里会显示整理进度和需要处理的项目。"
                  : attentionCount === 0 && processingCount === 0
                    ? "当前资料均已整理完成，没有需要处理的失败或已停止项目。"
                    : `待整理 ${attentionCount} 份，正在整理 ${processingCount} 份。`}
              </p>
              <ul className="status-list">
                <li>
                  <span>整理中（含正在写入）</span>
                  <strong>{processingCount}</strong>
                </li>
                <li>
                  <span>整理失败</span>
                  <strong>{counts.failed}</strong>
                </li>
                <li>
                  <span>已停止</span>
                  <strong>{counts.cancelled}</strong>
                </li>
              </ul>
              {attentionCount > 0 && (
                <Button
                  type="link"
                  className="panel-link-button"
                  onClick={() =>
                    onViewMaterials(counts.failed > 0 ? "failed" : "cancelled")
                  }
                >
                  查看待处理资料 <ArrowRightOutlined />
                </Button>
              )}
            </>
          ) : (
            <p className="overview-panel-note">整理状态暂时无法读取。</p>
          )}
        </article>

        <article className="overview-panel">
          <Typography.Title level={3}>结构概况</Typography.Title>
          {topicsLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} />
          ) : topicsError ? (
            <>
              <p className="overview-panel-note">{topicsError}</p>
              <Button
                type="link"
                className="panel-link-button"
                onClick={retryTree}
              >
                重试
              </Button>
            </>
          ) : topics.length ? (
            <>
              <p className="overview-panel-note">
                已保存 {topics.length} 个章节，其中 {rootTopics.length}{" "}
                个顶层章节。
                {statsReady
                  ? `共 ${stats?.knowledge_point_count ?? 0} 个知识点。`
                  : statsLoading
                    ? "知识点数量读取中。"
                    : "知识点数量暂时不可用。"}
              </p>
              <div className="overview-topic-tags">
                {topTopics.slice(0, 6).map((node) => (
                  <Tag bordered={false} key={node.id}>
                    {node.parent_id ? "↳ " : ""}
                    {node.name}
                  </Tag>
                ))}
                {topics.length > 6 && <Tag>+{topics.length - 6}</Tag>}
              </div>
              <div
                className={`overview-summary-stale${
                  staleSummaryTopics.length === 0 ? " is-clean" : ""
                }`}
                data-stale-count={staleSummaryTopics.length}
              >
                <span>
                  <strong>{staleSummaryTopics.length}</strong>{" "}
                  章最新综述待更新
                </span>
                {staleSummaryTopics.length > 0 && (
                  <>
                    <span className="overview-summary-stale-names">
                      涉及：
                      {staleSummaryTopics.map((node) => node.name).join("、")}
                    </span>
                    <Button
                      type="link"
                      size="small"
                      className="overview-summary-locate"
                      aria-label="定位待更新综述"
                      onClick={() => {
                        const target = staleSummaryTopics[0];
                        if (!target) return;
                        if (onLocateSummary) onLocateSummary(target.id);
                        else onNavigate("knowledge");
                      }}
                    >
                      定位待更新综述 <ArrowRightOutlined />
                    </Button>
                  </>
                )}
              </div>
              <Button
                type="link"
                className="panel-link-button"
                onClick={() => onNavigate("knowledge")}
              >
                查看知识脉络 <ArrowRightOutlined />
              </Button>
            </>
          ) : (
            <>
              <p className="overview-panel-note">
                还没有保存的章节。可以到知识脉络手动创建章节，或按需使用 AI 生成。
              </p>
              <Button
                type="link"
                className="panel-link-button"
                onClick={() => onNavigate("knowledge")}
              >
                打开知识脉络 <ArrowRightOutlined />
              </Button>
            </>
          )}
        </article>
      </section>

    </div>
  );
}

function RecentContentItem({
  item,
  onOpen,
}: {
  item: ContentItem;
  onOpen: (id: string) => void;
}) {
  const meta = sourceMeta[item.source_type] || sourceMeta.text;
  const icon =
    item.source_type === "url" ? (
      <LinkOutlined />
    ) : item.source_type === "image" ? (
      <FileImageOutlined />
    ) : (
      <FileTextOutlined />
    );
  const statusText =
    item.status === "failed"
      ? "整理失败，可打开重试"
      : item.status === "cancelled"
        ? "整理已停止，可重新整理"
        : item.status === "pending"
          ? "AI 正在整理…"
          : item.status === "finalizing"
            ? "正在写入结果…"
            : item.summary
              ? truncate(item.summary, 110)
              : "暂无摘要，打开查看内容";

  return (
    <button className="recent-content-item" onClick={() => onOpen(item.id)}>
      <span className={`content-source-icon ${meta.className}`}>{icon}</span>
      <span className="recent-content-copy">
        <strong>{item.title}</strong>
        <small
          className={
            item.status === "failed" || item.status === "cancelled"
              ? "is-attention"
              : ""
          }
        >
          {statusText}
        </small>
      </span>
      <span className="recent-content-meta">
        <Tag bordered={false} className={`source-tag ${meta.className}`}>
          {meta.label}
        </Tag>
        <small>{formatRelativeDate(item.created_at)}</small>
      </span>
      <ArrowRightOutlined className="recent-content-arrow" />
    </button>
  );
}

function buildGrowthData(growth: KnowledgeBaseStats["daily_growth"]) {
  const days = growth.map((day) => {
    const date = new Date(`${day.date}T12:00:00Z`);
    return {
      key: day.date,
      label: new Intl.DateTimeFormat("zh-CN", {
        weekday: "short",
        timeZone: "UTC",
      })
        .format(date)
        .replace("周", ""),
      value: day.count,
      height: 0,
    };
  });

  const max = Math.max(...days.map((day) => day.value), 1);
  return days.map((day) => ({
    ...day,
    height: Math.round((day.value / max) * 100),
  }));
}
