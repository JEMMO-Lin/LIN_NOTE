"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
  Popover,
  Progress,
  Select,
  Skeleton,
  Space,
  Tag,
  Tree,
  TreeSelect,
  Typography,
} from "antd";
import type { DataNode } from "antd/es/tree";
import {
  ArrowLeftOutlined,
  BranchesOutlined,
  EllipsisOutlined,
  FileTextOutlined,
  MessageOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import {
  ApiError,
  contentApi,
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

export type ProposalJumpRequest = {
  kbId: string;
  jobId: string;
  nonce: number;
};

export type SummaryLocateRequest = {
  kbId: string;
  topicId: string;
  nonce: number;
};

type Props = {
  kbId: string;
  onOpenContent: (id: string) => void;
  onImport?: () => void;
  onAddToChapter?: (chapter: TopicNode) => void;
  onAskChapter?: (chapter: TopicNode) => void;
  knowledgeBases?: KnowledgeBase[];
  openProposalRequest?: ProposalJumpRequest | null;
  summaryLocateRequest?: SummaryLocateRequest | null;
  refreshKey?: number;
};

function proposalTargetError(
  job: OrganizationJob | null | undefined,
  kbId: string,
  treeVersion: number,
  expectedJobId: string,
) {
  if (!job) {
    return "没有读取到目标结构建议，未打开预览；请刷新结构后重试。";
  }
  if (job.id !== expectedJobId) {
    return "返回的任务与目标建议不一致，未打开预览；请刷新结构后重试。";
  }
  if (job.kb_id !== kbId) {
    return "目标建议不属于当前知识库，未打开预览；请刷新结构后重试。";
  }
  if (job.kind !== "generate" && job.kind !== "classify") {
    return "目标任务不是结构生成或归类建议，未打开预览；请刷新结构后重试。";
  }
  if (job.status === "failed") {
    return "目标建议对应的任务已失败，未打开预览；请刷新结构后重试。";
  }
  if (job.status === "cancelled") {
    return "目标建议对应的任务已停止，未打开预览；请刷新结构后重试。";
  }
  if (job.status !== "succeeded") {
    return "目标建议尚未完成，暂时无法预览；请刷新结构后重试。";
  }
  if (!job.scope?.proposal) {
    return "目标建议没有可预览的章节或归类内容，未打开预览；请刷新结构后重试。";
  }
  if (job.scope?.applied) {
    return "目标建议已应用，无需重复确认。";
  }
  if (job.scope?.rejected) {
    return "目标建议已拒绝，未打开预览；请刷新结构后重试。";
  }
  if (job.input_version !== treeVersion) {
    return "当前章节结构已变化，目标建议基于旧版本，未打开预览；请刷新结构后重新整理。";
  }
  return null;
}

function proposalWriteError(
  job: OrganizationJob | null | undefined,
  kbId: string,
  treeVersion: number,
  expectedJobId: string,
  accept: boolean,
) {
  if (!job) {
    return "写入前没有读取到最新目标建议，未提交操作；已刷新真实状态，请核对后重试。";
  }
  if (job.id !== expectedJobId) {
    return "写入前返回的任务与目标建议不一致，未提交操作；已刷新真实状态，请核对后重试。";
  }
  if (job.kb_id !== kbId) {
    return "目标建议不属于当前知识库，未提交操作；已刷新真实状态。";
  }
  if (job.kind !== "generate" && job.kind !== "classify") {
    return "目标任务不是结构生成或归类建议，未提交操作；已刷新真实状态。";
  }
  if (job.status !== "succeeded") {
    return "目标建议当前不可处理，未提交操作；已刷新真实状态，请核对后重试。";
  }
  if (job.scope?.applied) {
    return accept
      ? "该建议已应用，无需重复确认；未提交操作，已刷新真实状态。"
      : "该建议已应用，无需重复拒绝；未提交操作，已刷新真实状态。";
  }
  if (job.scope?.rejected) {
    return accept
      ? "该建议已被拒绝，无法接受；未提交操作，已刷新真实状态。"
      : "该建议已拒绝，无需重复拒绝；未提交操作，已刷新真实状态。";
  }
  if (!job.scope?.proposal) {
    return "目标建议没有可提交的章节或归类内容，未提交操作；已刷新真实状态。";
  }
  if (job.input_version !== treeVersion) {
    return "当前章节结构已变化，目标建议基于旧版本，未提交操作；已刷新真实状态，请重新整理。";
  }
  return null;
}

function responseMatchesProposalJob(
  response: OrganizationJob | null | undefined,
  expectedId: string,
  kbId: string,
  expectedVersion: number,
) {
  return Boolean(
    response &&
      response.id === expectedId &&
      response.kb_id === kbId &&
      (response.kind === "generate" || response.kind === "classify") &&
      response.status === "succeeded" &&
      response.input_version === expectedVersion,
  );
}
function failedSingleRetryContentId(
  job: OrganizationJob | null | undefined,
  kbId: string,
) {
  if (!job || job.kb_id !== kbId || job.kind !== "classify") return null;
  if (job.status !== "failed" && job.status !== "cancelled") return null;
  const contentId = job.scope?.content_id;
  return typeof contentId === "string" && contentId.trim()
    ? contentId.trim()
    : null;
}

type SingleRetryTarget = {
  contentId: string;
  state: "loading" | "ready" | "invalid";
  title?: string;
  reason?: string;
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

function collectSubtreeIds(nodes: TopicNode[], rootId: string) {
  const ids = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of nodes) {
      if (
        node.parent_id &&
        ids.has(node.parent_id) &&
        !ids.has(node.id)
      ) {
        ids.add(node.id);
        changed = true;
      }
    }
  }
  return ids;
}

export function TopicTreePanel({
  kbId,
  onOpenContent,
  onImport,
  onAddToChapter,
  onAskChapter,
  knowledgeBases = [],
  openProposalRequest = null,
  summaryLocateRequest = null,
  refreshKey = 0,
}: Props) {
  const { message, modal } = App.useApp();
  const [tree, setTree] = useState<TopicTree | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [treeError, setTreeError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TopicDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<TopicNode | null>(null);
  const [saving, setSaving] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeTarget, setMergeTarget] = useState<string>();
  const [mergeSource, setMergeSource] = useState<TopicNode | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveNode, setMoveNode] = useState<TopicNode | null>(null);
  const [moveParentId, setMoveParentId] = useState<string | undefined>();
  const [points, setPoints] = useState<KnowledgePoint[]>([]);
  const [placementOpen, setPlacementOpen] = useState(false);
  const [pointId, setPointId] = useState<string>();
  const [placementTopic, setPlacementTopic] = useState<string>();
  const [form] = Form.useForm<Editor>();
  const [job, setJob] = useState<OrganizationJob | null>(null);
  const [jobsError, setJobsError] = useState("");
  const [starting, setStarting] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [chapterMenuOpen, setChapterMenuOpen] = useState(false);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [materialState, setMaterialState] = useState<
    "loading" | "success" | "error"
  >("loading");
  const [materialTotal, setMaterialTotal] = useState(0);
  const [materialError, setMaterialError] = useState("");
  const [materialRetryKey, setMaterialRetryKey] = useState(0);
  const [detailError, setDetailError] = useState("");
  const [detailRetryKey, setDetailRetryKey] = useState(0);
  const [deleteError, setDeleteError] = useState<{
    title: string;
    description: string;
    nodeId: string;
    nodeName: string;
  } | null>(null);
  const [deleteRetrying, setDeleteRetrying] = useState(false);
  const outlineScrollRef = useRef<HTMLDivElement>(null);
  const outlineScrollTopRef = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const deleteOpSeq = useRef(0);
  const activeDeleteOpRef = useRef<{
    id: number;
    kbId: string;
    nodeId: string;
    nodeName: string;
    expectedVersion: number;
  } | null>(null);
  const deleteConfirmRef = useRef<{ destroy: () => void } | null>(null);
  const [proposalOpen, setProposalOpen] = useState(false);
  const [proposalJob, setProposalJob] = useState<OrganizationJob | null>(null);
  const [proposalNotice, setProposalNotice] = useState<string | null>(null);
  const [proposalAttempt, setProposalAttempt] = useState(0);
  const [previewChecking, setPreviewChecking] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewPoints, setReviewPoints] = useState<KnowledgePoint[]>([]);
  const [history, setHistory] = useState<TopicSummary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const handledProposalRequest = useRef("");
  const handledSummaryLocate = useRef("");
  const summaryStartInFlightRef = useRef(false);
  const applyingRef = useRef(false);
  const mountedRef = useRef(true);
  const kbIdRef = useRef(kbId);
  const retryTargetSeq = useRef(0);
  const retryOpSeq = useRef(0);
  const retryInFlightRef = useRef(false);
  const [retryTarget, setRetryTarget] = useState<SingleRetryTarget | null>(null);
  const [retryStarting, setRetryStarting] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const retryContentId = failedSingleRetryContentId(job, kbId);
  const readHistory = async (page: number, topicId = selected) => {
    if (!topicId) return;
    try {
      const result = await topicApi.history(topicId, page);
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
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      deleteOpSeq.current += 1;
      activeDeleteOpRef.current = null;
      deleteConfirmRef.current?.destroy();
      deleteConfirmRef.current = null;
    };
  }, []);

  useEffect(() => {
    selectedRef.current = selected;
    const op = activeDeleteOpRef.current;
    if (op && selected !== op.nodeId) {
      deleteOpSeq.current += 1;
      activeDeleteOpRef.current = null;
      deleteConfirmRef.current?.destroy();
      deleteConfirmRef.current = null;
    }
  }, [selected]);

  useLayoutEffect(() => {
    kbIdRef.current = kbId;
  }, [kbId]);

  useEffect(() => {
    retryTargetSeq.current += 1;
    retryOpSeq.current += 1;
    retryInFlightRef.current = false;
    summaryStartInFlightRef.current = false;
    const timer = window.setTimeout(() => {
      setRetryStarting(false);
      setRetryError(null);
      setRetryTarget(null);
      setStarting(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [kbId]);

  useEffect(() => {
    retryTargetSeq.current += 1;
    const requestId = retryTargetSeq.current;
    const contentId = retryContentId;
    const requestKbId = kbId;
    let active = true;
    const timer = window.setTimeout(() => {
      if (
        !active ||
        requestId !== retryTargetSeq.current ||
        kbIdRef.current !== requestKbId
      ) {
        return;
      }
      setRetryError(null);
      if (!contentId) {
        setRetryTarget(null);
        return;
      }
      setRetryTarget({ contentId, state: "loading" });
      contentApi
        .detail(contentId)
        .then((result) => {
          if (
            !active ||
            requestId !== retryTargetSeq.current ||
            kbIdRef.current !== requestKbId
          )
            return;
          const item = result.data;
          if (!item || item.id !== contentId) {
            setRetryTarget({
              contentId,
              state: "invalid",
              reason: "目标资料已删除或不存在，不能仅重试这份资料。",
            });
            return;
          }
          if (item.kb_id !== requestKbId) {
            setRetryTarget({
              contentId,
              state: "invalid",
              reason: "目标资料不属于当前知识库，不能仅重试这份资料。",
            });
            return;
          }
          if (item.merge_status !== "active") {
            setRetryTarget({
              contentId,
              state: "invalid",
              reason: "目标资料已合并或已失效，不能仅重试这份资料。",
            });
            return;
          }
          if (item.status !== "processed") {
            setRetryTarget({
              contentId,
              state: "invalid",
              reason: "目标资料当前不可用于单份归类重试。",
            });
            return;
          }
          setRetryTarget({
            contentId,
            state: "ready",
            title: item.title,
          });
        })
        .catch((error) => {
          if (
            !active ||
            requestId !== retryTargetSeq.current ||
            kbIdRef.current !== requestKbId
          )
            return;
          setRetryTarget({
            contentId,
            state: "invalid",
            reason:
              error instanceof ApiError && error.status === 404
                ? "目标资料已删除或不存在，不能仅重试这份资料。"
                : "暂时无法核对目标资料，不能仅重试这份资料；请刷新后重试。",
          });
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [kbId, retryContentId]);

  useEffect(() => {
    const anyModalOpen =
      editorOpen ||
      moveOpen ||
      mergeOpen ||
      placementOpen ||
      reviewOpen ||
      historyOpen ||
      proposalOpen;
    if (!anyModalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (proposalOpen) setProposalOpen(false);
      else if (historyOpen) setHistoryOpen(false);
      else if (reviewOpen) setReviewOpen(false);
      else if (placementOpen) setPlacementOpen(false);
      else if (mergeOpen) {
        setMergeOpen(false);
        setMergeSource(null);
        setMergeTarget(undefined);
      } else if (moveOpen) {
        setMoveOpen(false);
        setMoveNode(null);
        setMoveParentId(undefined);
      } else if (editorOpen) setEditorOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editorOpen,
    moveOpen,
    mergeOpen,
    placementOpen,
    reviewOpen,
    historyOpen,
    proposalOpen,
  ]);

  useEffect(() => {
    let active = true;
    topicApi
      .tree(kbId)
      .then((result) => {
        if (!active) return;
        setTree(result.data);
        setTreeError("");
      })
      .catch((error) => {
        if (!active) return;
        setTree(null);
        setTreeError(
          error instanceof ApiError ? error.message : "章节加载失败",
        );
      })
      .finally(() => {
        if (active) setTreeLoading(false);
      });
    return () => {
      active = false;
    };
  }, [kbId, refreshKey, report, revision]);

  useEffect(() => {
    let active = true;
    topicApi
      .jobs(kbId)
      .then((result) => {
        if (!active) return;
        setJob(result.data[0] || null);
        setJobsError("");
      })
      .catch((error) => {
        if (!active) return;
        setJob(null);
        setJobsError(
          error instanceof ApiError ? error.message : "整理任务读取失败",
        );
      });
    return () => {
      active = false;
    };
  }, [kbId, refreshKey, revision]);

  useEffect(() => {
    let active = true;
    contentApi
      .list(kbId, 1, 1)
      .then((result) => {
        if (!active) return;
        setMaterialTotal(result.total);
        setMaterialState("success");
        setMaterialError("");
      })
      .catch((error) => {
        if (!active) return;
        setMaterialTotal(0);
        setMaterialState("error");
        setMaterialError(
          error instanceof ApiError ? error.message : "资料数量读取失败",
        );
      });
    return () => {
      active = false;
    };
  }, [kbId, refreshKey, revision, materialRetryKey]);

  useEffect(() => {
    const request = openProposalRequest;
    if (!request) return;
    const attemptKey = `${request.nonce}:${proposalAttempt}`;
    if (handledProposalRequest.current === attemptKey) return;
    if (request.kbId !== kbId) {
      handledProposalRequest.current = attemptKey;
      const task = window.setTimeout(
        () =>
          setProposalNotice(
            "目标建议不属于当前知识库，未打开预览；请刷新结构后重试。",
          ),
        0,
      );
      return () => window.clearTimeout(task);
    }
    if (treeLoading || !tree || treeError) return;
    let active = true;
    topicApi
      .job(request.jobId)
      .then((result) => {
        if (!active || !mountedRef.current) return;
        handledProposalRequest.current = attemptKey;
        const target = result.data;
        const reason = proposalTargetError(
          target,
          kbId,
          tree.version,
          request.jobId,
        );
        if (reason) {
          setProposalJob(null);
          setProposalOpen(false);
          setProposalNotice(reason);
          setJob((current) =>
            current && current.id === request.jobId ? null : current,
          );
          return;
        }
        setProposalJob(target);
        setProposalNotice(null);
        setProposalOpen(true);
      })
      .catch((error) => {
        if (!active || !mountedRef.current) return;
        handledProposalRequest.current = attemptKey;
        setProposalJob(null);
        setProposalOpen(false);
        setProposalNotice(
          `读取目标结构建议失败，未打开预览；请刷新结构后重试。${
            error instanceof ApiError ? `（${error.message}）` : ""
          }`,
        );
      });
    return () => {
      active = false;
    };
  }, [
    kbId,
    openProposalRequest,
    proposalAttempt,
    report,
    tree,
    treeError,
    treeLoading,
  ]);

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

  const startJob = async (
    kind: "generate" | "classify" | "summary",
    topicId?: string,
  ) => {
    if (!tree || summaryStartInFlightRef.current) return;
    summaryStartInFlightRef.current = true;
    setStarting(true);
    try {
      setJob(
        (
          await topicApi.start(
            kbId,
            kind,
            tree.version,
            kind === "summary" ? topicId || selected || undefined : undefined,
          )
        ).data,
      );
      setJobsError("");
    } catch (error) {
      report(error);
    } finally {
      summaryStartInFlightRef.current = false;
      setStarting(false);
    }
  };

  const retrySingleMaterial = async () => {
    const target = retryTarget;
    if (
      !tree ||
      !target ||
      target.state !== "ready" ||
      !retryContentId ||
      target.contentId !== retryContentId ||
      retryStarting ||
      retryInFlightRef.current
    ) {
      return;
    }
    const requestKbId = kbId;
    const requestVersion = tree.version;
    const opId = ++retryOpSeq.current;
    retryInFlightRef.current = true;
    setRetryStarting(true);
    setRetryError(null);
    try {
      const result = await topicApi.start(
        requestKbId,
        "classify",
        requestVersion,
        undefined,
        target.contentId,
      );
      if (
        !mountedRef.current ||
        kbIdRef.current !== requestKbId ||
        opId !== retryOpSeq.current
      ) {
        return;
      }
      const returned = result.data;
      if (
        !returned ||
        returned.kb_id !== requestKbId ||
        returned.kind !== "classify" ||
        returned.scope?.content_id !== target.contentId ||
        returned.scope?.automatic === true
      ) {
        setRetryError(
          "重试返回的任务与当前目标资料不一致或不是手动任务，未切换任务，也未改用全库整理；请刷新后重试。",
        );
        return;
      }
      setRetryError(null);
      setJob(returned);
      setJobsError("");
    } catch (error) {
      if (
        !mountedRef.current ||
        kbIdRef.current !== requestKbId ||
        opId !== retryOpSeq.current
      ) {
        return;
      }
      const detail =
        error instanceof ApiError ? error.message : "单份资料重试失败";
      const status = error instanceof ApiError ? error.status : 0;
      if (status === 409) {
        setRetryError(
          `版本冲突：${detail}。未自动重试，也未改用全库整理；已刷新最新章节，请核对后再次点击“仅重试这份资料”。`,
        );
        try {
          const latestTree = await topicApi.tree(requestKbId);
          if (
            mountedRef.current &&
            kbIdRef.current === requestKbId &&
            opId === retryOpSeq.current
          ) {
            setTree(latestTree.data);
            setTreeError("");
            setTreeLoading(false);
          }
        } catch {
          // Keep the original conflict visible; the user can refresh and retry manually.
        }
      } else if (status === 422) {
        setRetryError(
          `目标资料校验失败：${detail}。未自动重试，也未改用全库整理。`,
        );
      } else {
        setRetryError(
          `单份资料重试失败：${detail}。未自动重试，也未改用全库整理。`,
        );
      }
      report(error);
    } finally {
      if (opId === retryOpSeq.current) {
        retryInFlightRef.current = false;
        if (mountedRef.current) setRetryStarting(false);
      }
    }
  };

  const applyProposal = async (accept: boolean) => {
    const target = proposalJob;
    if (!target || applyingRef.current) return;
    const actionKbId = kbId;
    applyingRef.current = true;
    setSaving(true);
    const clearProposal = () => {
      if (!mountedRef.current) return;
      setProposalOpen(false);
      setProposalJob(null);
    };
    const clearStaleJob = () => {
      if (!mountedRef.current) return;
      setJob((current) =>
        current && current.id === target.id ? null : current,
      );
    };
    try {
      let latestTree: TopicTree;
      let latestJob: OrganizationJob;
      try {
        const [treeResult, jobResult] = await Promise.all([
          topicApi.tree(actionKbId),
          topicApi.job(target.id),
        ]);
        if (!mountedRef.current) return;
        latestTree = treeResult.data;
        latestJob = jobResult.data;
      } catch {
        if (!mountedRef.current) return;
        const text =
          "写入前无法核对最新建议状态，未提交操作；已刷新真实状态，请核对后重试。";
        clearProposal();
        setProposalNotice(text);
        message.warning(text);
        refreshPanelData();
        return;
      }
      const reason = proposalWriteError(
        latestJob,
        actionKbId,
        latestTree.version,
        target.id,
        accept,
      );
      if (reason) {
        clearProposal();
        setProposalNotice(reason);
        message.warning(reason);
        clearStaleJob();
        refreshPanelData();
        return;
      }
      if (!mountedRef.current) return;
      setTree(latestTree);
      setTreeError("");
      setTreeLoading(false);
      let response: OrganizationJob;
      try {
        response = (
          await (accept
            ? topicApi.accept(latestJob.id)
            : topicApi.reject(latestJob.id))
        ).data;
      } catch (error) {
        if (!mountedRef.current) return;
        const detail =
          error instanceof ApiError ? error.message : "请求没有成功";
        const status = error instanceof ApiError ? error.status : 0;
        const text =
          status === 409 || status === 422
            ? `${accept ? "接受" : "拒绝"}未生效：${detail}。已刷新真实状态，请核对后再操作。`
            : `${accept ? "接受" : "拒绝"}结果无法确认：${detail}。未自动重试，已只读刷新真实状态，请核对后再操作。`;
        clearProposal();
        setProposalNotice(text);
        message.warning(text);
        clearStaleJob();
        refreshPanelData();
        return;
      }
      if (!mountedRef.current) return;
      clearProposal();
      const matched = responseMatchesProposalJob(
        response,
        target.id,
        actionKbId,
        latestJob.input_version,
      );
      const responseApplied = Boolean(response?.scope?.applied);
      const responseRejected = Boolean(response?.scope?.rejected);
      if (accept) {
        if (matched && responseApplied && !responseRejected) {
          setJob((current) =>
            current && current.id === response.id ? response : current,
          );
          setProposalNotice(null);
          message.success("已接受建议，可浏览知识脉络或向资料提问");
        } else if (matched && responseRejected) {
          const text =
            "该建议已被拒绝，接受未生效；已刷新真实状态，请核对后再操作。";
          setProposalNotice(text);
          message.warning(text);
          clearStaleJob();
        } else {
          const text =
            "无法确认接受结果，未自动重试；已只读刷新真实状态，请核对后再操作。";
          setProposalNotice(text);
          message.warning(text);
          clearStaleJob();
        }
      } else if (matched && responseApplied) {
        const text =
          "该建议已应用，此次未拒绝；已刷新真实状态，请核对后再操作。";
        setProposalNotice(text);
        message.warning(text);
        clearStaleJob();
      } else if (matched && responseRejected && !responseApplied) {
        setJob((current) =>
          current && current.id === response.id ? response : current,
        );
        setProposalNotice(null);
        message.success("已拒绝本次结构建议");
      } else {
        const text =
          "无法确认拒绝结果，未自动重试；已只读刷新真实状态，请核对后再操作。";
        setProposalNotice(text);
        message.warning(text);
        clearStaleJob();
      }
      refreshPanelData();
    } finally {
      applyingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  useEffect(() => {
    if (!selected) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoadingDetail(true);
      setDetailError("");
      topicApi
        .detail(selected)
        .then((result) => {
          if (!active) return;
          setDetail(result.data);
          setDetailError("");
        })
        .catch((error) => {
          if (!active) return;
          setDetail(null);
          setDetailError(
            error instanceof ApiError ? error.message : "章节内容读取失败",
          );
        })
        .finally(() => {
          if (active) setLoadingDetail(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [selected, revision, detailRetryKey, refreshKey]);

  const refresh = () => setRevision((value) => value + 1);
  const refreshPanelData = () => {
    refresh();
  };
  const reloadTree = () => {
    setTree(null);
    setTreeError("");
    setTreeLoading(true);
    refresh();
  };
  const retryFromNotice = () => {
    setProposalNotice(null);
    setProposalJob(null);
    setProposalOpen(false);
    if (openProposalRequest) {
      setProposalAttempt((value) => value + 1);
    }
    reloadTree();
  };
  const openProposalForJob = async (jobId: string) => {
    if (previewChecking) return;
    setPreviewChecking(true);
    setProposalNotice(null);
    try {
      const [treeResult, jobResult] = await Promise.all([
        topicApi.tree(kbId),
        topicApi.job(jobId),
      ]);
      if (!mountedRef.current) return;
      const latestTree = treeResult.data;
      const target = jobResult.data;
      setTree(latestTree);
      setTreeError("");
      setTreeLoading(false);
      const reason = proposalTargetError(
        target,
        kbId,
        latestTree.version,
        jobId,
      );
      if (reason) {
        setProposalJob(null);
        setProposalOpen(false);
        setProposalNotice(reason);
        setJob((current) =>
          current && current.id === jobId ? null : current,
        );
        refreshPanelData();
        return;
      }
      setProposalJob(target);
      setProposalOpen(true);
    } catch (error) {
      if (!mountedRef.current) return;
      setProposalJob(null);
      setProposalOpen(false);
      setProposalNotice(
        `读取目标结构建议失败，未打开预览；请刷新结构后重试。${
          error instanceof ApiError ? `（${error.message}）` : ""
        }`,
      );
    } finally {
      if (mountedRef.current) setPreviewChecking(false);
    }
  };
  const openEditor = (node?: TopicNode) => {
    setEditing(node || null);
    form.resetFields();
    form.setFieldsValue(
      node
        ? {
            name: node.name,
            description: node.description || "",
            parent_id: node.parent_id,
            protected: node.protected,
          }
        : {
            name: "",
            description: "",
            parent_id: selected || undefined,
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
      if (editing) {
        await topicApi.update(editing.id, {
          name: values.name.trim(),
          description: values.description || "",
          protected: Boolean(values.protected),
          expected_version: tree.version,
        });
        setEditorOpen(false);
      } else {
        const created = (
          await topicApi.create(kbId, {
            name: values.name.trim(),
            description: values.description || "",
            parent_id: values.parent_id || null,
            expected_version: tree.version,
          })
        ).data;
        setEditorOpen(false);
        selectedRef.current = created.id;
        setSelected(created.id);
        setDetail(null);
        setMobileDetailOpen(false);
      }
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
  const openMove = (node: TopicNode) => {
    setMoveNode(node);
    setMoveParentId(node.parent_id || undefined);
    setMoveOpen(true);
  };
  const move = async () => {
    if (!tree || !moveNode) return;
    setSaving(true);
    try {
      await topicApi.update(moveNode.id, {
        parent_id: moveParentId || null,
        expected_version: tree.version,
      });
      setMoveOpen(false);
      setMoveNode(null);
      setMoveParentId(undefined);
      refresh();
    } catch (error) {
      report(error);
      refresh();
    } finally {
      setSaving(false);
    }
  };
  const openMerge = (node: TopicNode) => {
    setMergeSource(node);
    setMergeTarget(undefined);
    setMergeOpen(true);
  };
  const merge = async () => {
    if (!mergeSource || !mergeTarget || !tree) return;
    setSaving(true);
    try {
      await topicApi.merge(mergeSource.id, mergeTarget, tree.version);
      selectedRef.current = mergeTarget;
      setSelected(mergeTarget);
      setDetail(null);
      setDeleteError(null);
      setMergeOpen(false);
      setMergeSource(null);
      setMergeTarget(undefined);
      refresh();
    } catch (error) {
      report(error);
      refresh();
    } finally {
      setSaving(false);
    }
  };
  const closeDeleteConfirm = () => {
    const current = deleteConfirmRef.current;
    deleteConfirmRef.current = null;
    if (current) {
      try {
        current.destroy();
      } catch {
        // Confirmation is already closed.
      }
    }
  };
  const invalidateDeleteOperation = () => {
    deleteOpSeq.current += 1;
    activeDeleteOpRef.current = null;
    closeDeleteConfirm();
    return deleteOpSeq.current;
  };
  const failDeleteOperation = (
    op: {
      id: number;
      kbId: string;
      nodeId: string;
      nodeName: string;
      expectedVersion: number;
    },
    error: unknown,
    title: string,
    descriptionPrefix: string,
  ) => {
    if (
      !mountedRef.current ||
      activeDeleteOpRef.current?.id !== op.id ||
      kbId !== op.kbId
    ) {
      return;
    }
    activeDeleteOpRef.current = null;
    closeDeleteConfirm();
    const detail =
      error instanceof ApiError ? error.message : "请求没有成功";
    const isConflict = error instanceof ApiError && error.status === 409;
    const description = isConflict
      ? "知识结构已更新，章节未删除。已刷新真实章节，请重新核对影响后再确认删除。"
      : `${descriptionPrefix}${detail}。未自动重试，请重新核对影响后再确认。`;
    setDeleteError({
      title: isConflict ? "删除未生效" : title,
      description,
      nodeId: op.nodeId,
      nodeName: op.nodeName,
    });
    message.error(
      isConflict ? "知识结构已更新，请刷新后重试" : `${title}：${detail}`,
    );
    refresh();
  };
  const beginDeleteConfirmation = async (
    node: TopicNode,
    expectedVersion: number,
    opId: number,
  ) => {
    const op = {
      id: opId,
      kbId,
      nodeId: node.id,
      nodeName: node.name,
      expectedVersion,
    };
    activeDeleteOpRef.current = op;
    let impact: {
      children: string[];
      point_ids: string[];
      content_ids: string[];
    };
    try {
      impact = (await topicApi.impact(node.id)).data;
    } catch (error) {
      if (
        !mountedRef.current ||
        activeDeleteOpRef.current?.id !== opId ||
        kbId !== op.kbId ||
        selectedRef.current !== node.id
      ) {
        return;
      }
      activeDeleteOpRef.current = null;
      const detail =
        error instanceof ApiError ? error.message : "无法读取删除影响";
      setDeleteError({
        title: "删除章节失败",
        description: `无法读取删除影响：${detail}。未提交删除，请重新核对后重试。`,
        nodeId: node.id,
        nodeName: node.name,
      });
      message.error(`读取删除影响失败：${detail}`);
      return;
    }
    if (
      !mountedRef.current ||
      activeDeleteOpRef.current?.id !== opId ||
      kbId !== op.kbId ||
      selectedRef.current !== node.id
    ) {
      if (activeDeleteOpRef.current?.id === opId) {
        activeDeleteOpRef.current = null;
      }
      return;
    }
    let confirmInstance: { destroy: () => void } | null = null;
    const belongsToOperation = () =>
      mountedRef.current &&
      activeDeleteOpRef.current?.id === opId &&
      kbId === op.kbId &&
      selectedRef.current === op.nodeId;
    confirmInstance = modal.confirm({
      title: "删除章节？",
      content: `将删除「${node.name}」：会重新安置 ${impact.children.length} 个子章节、${impact.point_ids.length} 个知识点关联和 ${impact.content_ids.length} 份资料；不会删除知识。`,
      okText: "删除章节",
      cancelText: "保留章节",
      okButtonProps: { danger: true },
      onCancel: () => {
        if (activeDeleteOpRef.current?.id === opId) {
          activeDeleteOpRef.current = null;
        }
        if (deleteConfirmRef.current === confirmInstance) {
          deleteConfirmRef.current = null;
        }
      },
      onOk: async () => {
        if (!belongsToOperation()) {
          if (deleteConfirmRef.current === confirmInstance) {
            deleteConfirmRef.current = null;
          }
          confirmInstance?.destroy();
          return;
        }
        let latestTree: TopicTree;
        try {
          latestTree = (await topicApi.tree(kbId)).data;
        } catch (error) {
          failDeleteOperation(
            op,
            error,
            "删除章节失败",
            "确认前无法读取最新章节结构，未提交删除：",
          );
          return;
        }
        if (!belongsToOperation()) {
          if (deleteConfirmRef.current === confirmInstance) {
            deleteConfirmRef.current = null;
          }
          confirmInstance?.destroy();
          return;
        }
        setTree(latestTree);
        setTreeError("");
        setTreeLoading(false);
        const latestTarget = latestTree.nodes.find(
          (item) => item.id === op.nodeId,
        );
        if (!latestTarget) {
          activeDeleteOpRef.current = null;
          if (deleteConfirmRef.current === confirmInstance) {
            deleteConfirmRef.current = null;
          }
          setDeleteError({
            title: "删除章节失败",
            description: "目标章节已不存在，未提交删除；已刷新真实章节。",
            nodeId: op.nodeId,
            nodeName: op.nodeName,
          });
          message.warning("目标章节已不存在，已刷新章节列表");
          refresh();
          return;
        }
        if (latestTree.version !== op.expectedVersion) {
          const conflict = new ApiError(
            "知识结构已更新，请刷新后重试",
            409,
            "VERSION_CONFLICT",
          );
          failDeleteOperation(
            op,
            conflict,
            "删除未生效",
            "确认前发现结构版本变化：",
          );
          return;
        }
        try {
          await topicApi.remove(op.nodeId, latestTree.version);
          if (!belongsToOperation()) return;
          if (activeDeleteOpRef.current?.id === opId) {
            activeDeleteOpRef.current = null;
          }
          if (deleteConfirmRef.current === confirmInstance) {
            deleteConfirmRef.current = null;
          }
          setDeleteError(null);
          setSelected((current) => (current === op.nodeId ? null : current));
          if (selectedRef.current === op.nodeId) {
            selectedRef.current = null;
            setDetail(null);
            setMobileDetailOpen(false);
          }
          message.success("章节已删除");
          refresh();
        } catch (error) {
          failDeleteOperation(
            op,
            error,
            "删除章节失败",
            "删除未完成：",
          );
        }
      },
    });
    if (
      !mountedRef.current ||
      activeDeleteOpRef.current?.id !== opId ||
      kbId !== op.kbId
    ) {
      confirmInstance?.destroy();
      return;
    }
    deleteConfirmRef.current = confirmInstance;
  };
  const removeChapter = (node: TopicNode) => {
    if (!tree || selectedRef.current !== node.id) return;
    const opId = invalidateDeleteOperation();
    setDeleteError(null);
    void beginDeleteConfirmation(node, tree.version, opId);
  };
  const retryDelete = async () => {
    const info = deleteError;
    const actionKbId = kbId;
    if (!info || deleteRetrying || !mountedRef.current) return;
    if (selectedRef.current !== info.nodeId) {
      setDeleteError(null);
      return;
    }
    const opId = invalidateDeleteOperation();
    activeDeleteOpRef.current = {
      id: opId,
      kbId: actionKbId,
      nodeId: info.nodeId,
      nodeName: info.nodeName,
      expectedVersion: -1,
    };
    const isCurrentRetry = () =>
      mountedRef.current &&
      kbId === actionKbId &&
      activeDeleteOpRef.current?.id === opId &&
      selectedRef.current === info.nodeId;
    setDeleteError(null);
    setDeleteRetrying(true);
    try {
      const latestTree = (await topicApi.tree(actionKbId)).data;
      if (!isCurrentRetry()) return;
      setTree(latestTree);
      setTreeError("");
      setTreeLoading(false);
      const node = latestTree.nodes.find((item) => item.id === info.nodeId);
      if (!node) {
        if (!isCurrentRetry()) return;
        activeDeleteOpRef.current = null;
        setDeleteError(null);
        message.info("目标章节已不存在，已刷新章节列表");
        refresh();
        return;
      }
      if (!isCurrentRetry()) return;
      await beginDeleteConfirmation(node, latestTree.version, opId);
    } catch (error) {
      if (!isCurrentRetry()) return;
      activeDeleteOpRef.current = null;
      const detail =
        error instanceof ApiError ? error.message : "无法读取最新章节结构";
      setDeleteError({
        ...info,
        title: "删除章节失败",
        description: `无法读取最新章节结构：${detail}。未提交删除，请重试。`,
      });
      message.error(`读取最新章节结构失败：${detail}`);
    } finally {
      if (mountedRef.current) setDeleteRetrying(false);
    }
  };
  const openReview = async () => {
    try {
      setReviewPoints((await topicApi.review(kbId)).data);
      setReviewOpen(true);
    } catch (error) {
      report(error);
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
  const retryMaterials = () => {
    setMaterialError("");
    setMaterialState("loading");
    setMaterialRetryKey((value) => value + 1);
  };
  const selectNode = useCallback((nodeId: string) => {
    setChapterMenuOpen(false);
    setDeleteError(null);
    const isSameSelected = selectedRef.current === nodeId;
    if (window.matchMedia("(max-width: 820px)").matches) {
      outlineScrollTopRef.current = outlineScrollRef.current?.scrollTop ?? 0;
      setMobileDetailOpen(true);
    } else {
      setMobileDetailOpen(false);
    }
    selectedRef.current = nodeId;
    setSelected(nodeId);
    if (isSameSelected) {
      if (detailError) {
        setDetailError("");
        setDetail(null);
        setDetailRetryKey((value) => value + 1);
      } else if (!detail && !loadingDetail) {
        setDetailRetryKey((value) => value + 1);
      }
    } else {
      setDetail(null);
      setDetailError("");
    }
  }, [detail, detailError, loadingDetail]);
  const backToOutline = () => {
    setMobileDetailOpen(false);
    invalidateDeleteOperation();
    setDeleteError(null);
    window.requestAnimationFrame(() => {
      const scroll = outlineScrollRef.current;
      if (scroll) scroll.scrollTop = outlineScrollTopRef.current;
      const selectedTitle =
        scroll?.querySelector<HTMLElement>(
          `[data-topic-id="${selected || ""}"]`,
        ) || null;
      selectedTitle?.scrollIntoView({ block: "nearest" });
      selectedTitle?.focus({ preventScroll: true });
    });
  };
  useEffect(() => {
    if (!summaryLocateRequest || !tree) return;
    if (summaryLocateRequest.kbId !== kbId) return;
    const key = `${summaryLocateRequest.nonce}:${summaryLocateRequest.topicId}`;
    if (handledSummaryLocate.current === key) return;
    if (
      !tree.nodes.some((node) => node.id === summaryLocateRequest.topicId)
    ) {
      return;
    }
    const targetId = summaryLocateRequest.topicId;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      handledSummaryLocate.current = key;
      selectNode(targetId);
      window.requestAnimationFrame(() => {
        if (!active) return;
        const selectedTitle =
          outlineScrollRef.current?.querySelector<HTMLElement>(
            `[data-topic-id="${targetId}"]`,
          ) || null;
        selectedTitle?.scrollIntoView({ block: "nearest" });
        selectedTitle?.focus({ preventScroll: true });
      });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [kbId, selectNode, summaryLocateRequest, tree]);
  const cancelJob = async (jobId: string) => {
    try {
      setJob((await topicApi.cancel(jobId)).data);
    } catch (error) {
      report(error);
    }
  };

  if (!tree) {
    return (
      <section className="topic-tree-panel">
        {treeError ? (
          <Alert
            className="topic-state-alert"
            type="error"
            showIcon
            message="章节加载失败"
            description={`${treeError}。暂时无法核对或修改结构，请重试。`}
            action={<Button onClick={reloadTree}>重试读取章节</Button>}
          />
        ) : (
          <div
            className="topic-state-card is-loading"
            aria-busy="true"
            aria-label="正在加载章节目录"
          >
            <Skeleton active paragraph={{ rows: 4 }} />
            <Typography.Text type="secondary">
              正在读取章节目录…
            </Typography.Text>
          </div>
        )}
      </section>
    );
  }
  const current = tree.nodes.find((node) => node.id === selected);
  const data = treeData(tree.nodes);
  const hasTree = tree.nodes.length > 0;
  const selectData = tree.nodes.map((node) => ({
    value: node.id,
    title: node.name,
    key: node.id,
  }));
  const activeJob = Boolean(
    job && ["pending", "running", "finalizing"].includes(job.status),
  );
  const pendingProposal = Boolean(
    job &&
      job.status === "succeeded" &&
      job.scope.proposal &&
      !job.scope.applied &&
      !job.scope.rejected,
  );
  const showJobPanel = Boolean(
    jobsError ||
      (job &&
        (activeJob ||
          job.status === "failed" ||
          job.status === "cancelled" ||
          job.error ||
          pendingProposal)),
  );
  const moveExcluded = moveNode
    ? collectSubtreeIds(tree.nodes, moveNode.id)
    : new Set<string>();
  const moveTreeData = treeData(
    tree.nodes.filter((node) => !moveExcluded.has(node.id)),
  );
  const mergeExcluded = mergeSource
    ? collectSubtreeIds(tree.nodes, mergeSource.id)
    : new Set<string>();
  const mergeOptions = tree.nodes
    .filter((node) => !mergeExcluded.has(node.id))
    .map((node) => ({ value: node.id, label: node.name }));

  const moreMenuContent = (
    <div className="chapter-more-menu" aria-label="更多操作">
      <div className="chapter-more-meta">
        <strong>结构版本 {tree.version}</strong>
        <span>浏览不会生成或修改结构</span>
      </div>
      <Button
        type="text"
        block
        onClick={() => {
          setMoreOpen(false);
          void openPlacement();
        }}
      >
        移动知识点
      </Button>
      <Button
        type="text"
        block
        onClick={() => {
          setMoreOpen(false);
          void openReview();
        }}
      >
        待确认的历史知识点
      </Button>
      <div className="chapter-more-divider" />
      <Button
        type="text"
        block
        onClick={() => {
          setMoreOpen(false);
          refresh();
        }}
      >
        刷新结构
      </Button>
      <div className="chapter-more-divider" />
      <div className="chapter-more-widget">
        <CrossLibraryLinker
          kbId={kbId}
          knowledgeBases={knowledgeBases}
          onChanged={refresh}
        />
      </div>
      <div className="chapter-more-widget">
        <TagManager />
      </div>
    </div>
  );

  return (
    <section className="topic-tree-panel">
      {hasTree && (
        <header className="topic-panel-top">
          <div className="topic-panel-meta">
            <Typography.Text type="secondary">
              已保存 {tree.nodes.length} 个章节
            </Typography.Text>
          </div>
          <div className="topic-panel-actions">
            <Button
              type="primary"
              aria-label="整理新增资料"
              title="手动整理当前知识库全库全部有效资料，不限于某一份资料；完成后保留建议预览确认"
              icon={<BranchesOutlined />}
              loading={starting}
              disabled={activeJob || pendingProposal}
              onClick={() => void startJob("classify")}
            >
              AI 整理新增资料（全库）
            </Button>
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              trigger="click"
              placement="bottomRight"
              content={moreMenuContent}
            >
              <Button
                icon={<EllipsisOutlined />}
                aria-label="更多"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
              >
                更多
              </Button>
            </Popover>
          </div>
        </header>
      )}
      {proposalNotice && (
        <Alert
          className="proposal-target-notice"
          type="warning"
          showIcon
          message="无法打开该结构建议"
          description={proposalNotice}
          action={
            <Button size="small" onClick={retryFromNotice}>
              刷新并重试
            </Button>
          }
        />
      )}
      {deleteError && (
        <Alert
          className="delete-error-alert"
          type="error"
          showIcon
          message={deleteError.title}
          description={deleteError.description}
          action={
            <Space wrap>
              <Button
                size="small"
                loading={deleteRetrying}
                onClick={() => void retryDelete()}
              >
                重试删除
              </Button>
              <Button size="small" onClick={() => setDeleteError(null)}>
                关闭
              </Button>
            </Space>
          }
        />
      )}
      {showJobPanel && (
        <section
          className="topic-job-panel"
          aria-label="整理任务"
          data-status={jobsError ? "error" : job?.status || "unknown"}
        >
          {jobsError ? (
            <Alert
              type="error"
              showIcon
              message="整理任务读取失败"
              description={jobsError}
              action={
                <Button size="small" onClick={refresh}>
                  重试读取任务
                </Button>
              }
            />
          ) : job ? (
            <>
              <div className="topic-job-head">
                <div className="topic-job-title">
                  <strong>
                    {job.kind === "summary"
                      ? "章节综述任务"
                      : job.kind === "classify"
                        ? "整理新增资料任务"
                        : "生成知识脉络任务"}
                  </strong>
                  <Typography.Text type="secondary">
                    整理状态：{job.status}
                  </Typography.Text>
                </div>
                {["pending", "running"].includes(job.status) && (
                  <Button
                    size="small"
                    onClick={() => void cancelJob(job.id)}
                  >
                    停止整理
                  </Button>
                )}
              </div>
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
              {job.error && (
                <Alert
                  className="topic-job-error"
                  type="error"
                  showIcon
                  message={job.error}
                />
              )}
              {job.kind === "classify" &&
                ["failed", "cancelled"].includes(job.status) &&
                retryContentId && (
                  <div
                    className="topic-single-retry"
                    data-target-content-id={retryContentId}
                  >
                    <div className="topic-single-retry-copy">
                      <strong>仅重试这份资料</strong>
                      {retryTarget?.contentId === retryContentId &&
                      retryTarget.state === "ready" ? (
                        <span>
                          目标资料：「{retryTarget.title}
                          」。仅重新整理这份资料的有效知识点，仍需预览确认；不会回退或改用全库整理。
                        </span>
                      ) : retryTarget?.contentId === retryContentId &&
                        retryTarget.state === "invalid" ? (
                        <span role="alert">{retryTarget.reason}</span>
                      ) : (
                        <span>正在核对目标资料…</span>
                      )}
                      {retryError && (
                        <span
                          className="topic-single-retry-error"
                          role="alert"
                        >
                          {retryError}
                        </span>
                      )}
                    </div>
                    <Button
                      aria-label="仅重试这份资料"
                      loading={retryStarting}
                      disabled={
                        retryStarting ||
                        !tree ||
                        !retryTarget ||
                        retryTarget.contentId !== retryContentId ||
                        retryTarget.state !== "ready" ||
                        activeJob ||
                        pendingProposal
                      }
                      title={
                        retryTarget?.state === "ready"
                          ? "仅提交当前目标资料的分类重试；需手动点击，不会自动改用全库"
                          : "目标资料未通过核对，不能执行单份重试"
                      }
                      onClick={() => void retrySingleMaterial()}
                    >
                      仅重试这份资料
                    </Button>
                  </div>
                )}
              {job.kind === "classify" &&
                ["failed", "cancelled"].includes(job.status) &&
                !retryContentId && (
                  <div className="topic-single-retry topic-single-retry-unavailable">
                    <div className="topic-single-retry-copy">
                      <strong>无可定位的单一来源资料</strong>
                      <span>
                        该任务没有明确的来源资料，不能执行单份重试，也不会自动改用全库；如需继续整理，请使用“AI
                        整理新增资料（全库）”手动操作（会处理当前知识库全部资料）。
                      </span>
                    </div>
                  </div>
                )}
              {pendingProposal && (
                <div className="topic-proposal-row">
                  <div className="topic-proposal-copy">
                    <strong>整理建议待确认</strong>
                    <span>
                      先预览新增章节与知识点归类，再决定接受或拒绝；接受前不会改动已保存章节。
                    </span>
                    {job.input_version !== tree.version && (
                      <Tag color="warning">
                        来源或结构已变化，请重新整理
                      </Tag>
                    )}
                  </div>
                  <Button
                    type="primary"
                    loading={previewChecking}
                    disabled={
                      previewChecking || job.input_version !== tree.version
                    }
                    onClick={() => void openProposalForJob(job.id)}
                  >
                    预览归类与结构建议
                  </Button>
                </div>
              )}
            </>
          ) : null}
        </section>
      )}
      {hasTree ? (
        <div
          className={`topic-layout ${
            mobileDetailOpen ? "is-mobile-detail" : ""
          }`}
        >
          <aside className="topic-outline" aria-label="章节目录">
            <div className="topic-outline-heading">
              <div>
                <strong>章节目录</strong>
                <Typography.Text type="secondary">
                  {tree.nodes.length} 个章节
                </Typography.Text>
              </div>
              <Button
                type="primary"
                aria-label="新建章节"
                icon={<PlusOutlined />}
                onClick={() => openEditor()}
              >
                新建章节
              </Button>
            </div>
            <div className="topic-tree-scroll" ref={outlineScrollRef}>
              <Tree
                treeData={data}
                selectedKeys={selected ? [selected] : []}
                defaultExpandAll
                titleRender={(node) => {
                  const topicId = String(node.key);
                  const title = String(node.title ?? "");
                  const summaryState = tree.summary_states?.[topicId];
                  const summaryStale = Boolean(
                    summaryState &&
                      (summaryState.needs_update ||
                        summaryState.dirty ||
                        summaryState.unavailable),
                  );
                  return (
                    <span
                      className="topic-tree-title"
                      data-topic-id={topicId}
                      tabIndex={-1}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          event.stopPropagation();
                          selectNode(topicId);
                        }
                      }}
                    >
                      <span className="topic-tree-title-text">{title}</span>
                      {summaryStale && (
                        <span
                          className={`topic-summary-stale${
                            summaryState?.unavailable ? " is-unavailable" : ""
                          }`}
                          role="button"
                          tabIndex={0}
                          aria-label={`定位待更新综述：${title}`}
                          title={
                            summaryState?.unavailable
                              ? "最新综述来源已失效，待更新；点击定位章节"
                              : "最新综述待更新；点击定位章节"
                          }
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            selectNode(topicId);
                          }}
                          onKeyDown={(event) => {
                            if (
                              event.key === "Enter" ||
                              event.key === " "
                            ) {
                              event.preventDefault();
                              event.stopPropagation();
                              selectNode(topicId);
                            }
                          }}
                        >
                          综述待更新
                        </span>
                      )}
                    </span>
                  );
                }}
                onSelect={(keys) => {
                  if (keys[0]) {
                    selectNode(String(keys[0]));
                  } else if (
                    selected &&
                    window.matchMedia("(max-width: 820px)").matches
                  ) {
                    selectNode(selected);
                  }
                }}
              />
            </div>
          </aside>
          <section className="topic-detail" aria-label="章节内容">
            <Button
              className="topic-mobile-back"
              type="text"
              aria-label="返回目录"
              icon={<ArrowLeftOutlined />}
              onClick={backToOutline}
            >
              返回目录
            </Button>
            {current ? (
              <>
                <header className="chapter-detail-header">
                  <div className="chapter-detail-heading">
                    <div className="chapter-title-row">
                      <Typography.Title level={3}>
                        {current.name}
                      </Typography.Title>
                      <Tag color={current.protected ? "green" : undefined}>
                        {current.protected ? "人工保护" : "允许 AI 调整"}
                      </Tag>
                    </div>
                    <Typography.Paragraph>
                      {current.description || "尚未填写章节说明"}
                    </Typography.Paragraph>
                  </div>
                  <div className="chapter-detail-actions">
                    {onAddToChapter && (
                      <Button
                        aria-label="在本章添加资料"
                        icon={<PlusOutlined aria-hidden="true" />}
                        onClick={() => onAddToChapter(current)}
                      >
                        在本章添加资料
                      </Button>
                    )}
                    {onAskChapter && (
                      <Button
                        aria-label="向本章提问"
                        icon={<MessageOutlined aria-hidden="true" />}
                        onClick={() => onAskChapter(current)}
                      >
                        向本章提问
                      </Button>
                    )}
                    <Popover
                      open={chapterMenuOpen}
                      onOpenChange={setChapterMenuOpen}
                      trigger="click"
                      placement="bottomRight"
                      content={
                        <div className="chapter-action-menu" aria-label="章节菜单">
                          <Button
                            type="text"
                            block
                            onClick={() => {
                              setChapterMenuOpen(false);
                              openEditor(current);
                            }}
                          >
                            编辑章节
                          </Button>
                          <Button
                            type="text"
                            block
                            onClick={() => {
                              setChapterMenuOpen(false);
                              openMove(current);
                            }}
                          >
                            移动章节
                          </Button>
                          <Button
                            type="text"
                            block
                            onClick={() => {
                              setChapterMenuOpen(false);
                              openMerge(current);
                            }}
                          >
                            合并章节
                          </Button>
                          <Button
                            type="text"
                            danger
                            block
                            onClick={() => {
                              setChapterMenuOpen(false);
                              void removeChapter(current);
                            }}
                          >
                            删除章节
                          </Button>
                        </div>
                      }
                    >
                      <Button
                        icon={<EllipsisOutlined />}
                        aria-label="章节菜单"
                      >
                        章节菜单
                      </Button>
                    </Popover>
                  </div>
                </header>
                {loadingDetail || (!detail && !detailError) ? (
                  <Skeleton active paragraph={{ rows: 5 }} />
                ) : detailError ? (
                  <Alert
                    type="error"
                    showIcon
                    message="章节内容读取失败"
                    description={`${detailError}。暂时无法显示章节综述、知识点和来源资料。`}
                    action={
                      <Button
                        size="small"
                        onClick={() => {
                          setDetailError("");
                          setDetailRetryKey((value) => value + 1);
                        }}
                      >
                        重试读取章节内容
                      </Button>
                    }
                  />
                ) : detail ? (
                  <div className="chapter-detail-sections">
                    <section className="chapter-section chapter-summary-section">
                      <div className="chapter-section-heading">
                        <div>
                          <Typography.Title level={4}>
                            章节综述
                          </Typography.Title>
                          <Typography.Text type="secondary">
                            根据当前章节及子章节关联的有效知识点生成（含跨库关联），可追溯到来源资料；仅手动点击后生成或更新。
                          </Typography.Text>
                        </div>
                        <Space wrap>
                          <Button
                            aria-label="生成 / 更新综述"
                            loading={starting}
                            disabled={activeJob}
                            title="仅在你手动点击后调用模型生成或更新当前章节综述；不会自动批量重建"
                            onClick={() =>
                              void startJob("summary", current.id)
                            }
                          >
                            生成 / 更新综述
                          </Button>
                          <Button
                            onClick={() =>
                              void readHistory(1, current.id)
                            }
                          >
                            查看综述历史
                          </Button>
                        </Space>
                      </div>
                      <Typography.Paragraph className="chapter-summary-body">
                        {detail.summary?.body || "尚未生成章节综述"}
                      </Typography.Paragraph>
                      {detail.summary?.unavailable && (
                        <Alert
                          type="warning"
                          showIcon
                          message="旧综述的来源已删除或不可访问，请重新生成。"
                        />
                      )}
                      {detail.summary?.dirty && (
                        <Tag color="warning">来源已变化，综述待更新</Tag>
                      )}
                      {detail.summary?.sources.length ? (
                        <div className="chapter-summary-sources">
                          <Typography.Text type="secondary">
                            综述来源：
                          </Typography.Text>
                          {detail.summary.sources.map((source) => (
                            <Button
                              key={source.point_id}
                              type="link"
                              onClick={() =>
                                onOpenContent(source.content_id)
                              }
                            >
                              {source.title}
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </section>
                    <section className="chapter-section chapter-points-section">
                      <div className="chapter-section-heading">
                        <div>
                          <Typography.Title level={4}>
                            知识点（含当前章节及子章节）
                          </Typography.Title>
                          <Typography.Text type="secondary">
                            共 {detail.points.length} 个知识点
                          </Typography.Text>
                        </div>
                      </div>
                      {detail.points.length ? (
                        <div className="chapter-point-list">
                          {detail.points.map((point) => (
                            <article
                              key={point.id}
                              className="chapter-point-card"
                            >
                              <div className="chapter-point-heading">
                                <Typography.Text strong>
                                  {point.title}
                                </Typography.Text>
                                <Tag>
                                  来源库：
                                  {knowledgeBases.find(
                                    (kb) => kb.id === point.kb_id,
                                  )?.name || point.kb_id}
                                </Tag>
                              </div>
                              <Typography.Paragraph>
                                {point.content}
                              </Typography.Paragraph>
                              <div className="chapter-point-meta">
                                {point.tags?.map((tag) => (
                                  <Tag key={tag}>{tag}</Tag>
                                ))}
                                {point.extraction_source === "local" && (
                                  <Tag color="warning">
                                    本地提取，未做语义归类
                                  </Tag>
                                )}
                              </div>
                              <Button
                                type="link"
                                onClick={() =>
                                  onOpenContent(point.content_id)
                                }
                              >
                                查看来源资料
                              </Button>
                            </article>
                          ))}
                        </div>
                      ) : (
                        <Empty description="暂无已确认归类的知识点" />
                      )}
                    </section>
                    <section className="chapter-section chapter-materials-section">
                      <div className="chapter-section-heading">
                        <div>
                          <Typography.Title level={4}>
                            来源资料
                          </Typography.Title>
                          <Typography.Text type="secondary">
                            共 {detail.materials.length} 份相关资料
                          </Typography.Text>
                        </div>
                      </div>
                      {detail.materials.length ? (
                        <div className="chapter-material-list">
                          {detail.materials.map((item) => (
                            <div
                              key={item.id}
                              className="chapter-material-row"
                            >
                              <Button
                                type="link"
                                onClick={() => onOpenContent(item.id)}
                              >
                                {item.title}
                              </Button>
                              <Tag>
                                {item.direct ? "本章节" : "关联 / 子章节"}
                              </Tag>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <Empty description="暂无相关来源资料" />
                      )}
                    </section>
                  </div>
                ) : (
                  <Empty description="暂无章节详情" />
                )}
              </>
            ) : (
              <div className="topic-detail-empty">
                <Empty description="选择左侧章节查看概述、知识点和来源资料" />
              </div>
            )}
          </section>
        </div>
      ) : materialState === "loading" ? (
        <div
          className="topic-state-card is-loading"
          aria-busy="true"
          aria-label="正在加载资料与章节"
        >
          <Skeleton active paragraph={{ rows: 3 }} />
          <Typography.Text type="secondary">
            正在读取资料与章节目录…
          </Typography.Text>
        </div>
      ) : materialState === "error" ? (
        <div className="topic-state-card" aria-label="资料状态异常">
          <Alert
            type="error"
            showIcon
            message="资料数量读取失败"
            description={
              materialError ||
              "暂时无法确认知识库里的资料情况，请重试。"
            }
            action={
              <Button size="small" onClick={retryMaterials}>
                重试读取资料
              </Button>
            }
          />
        </div>
      ) : materialTotal === 0 ? (
        <section
          className="topic-state-card topic-empty-state"
          data-state="no-materials"
          aria-label="无资料引导"
        >
          <span className="topic-state-icon">
            <FileTextOutlined />
          </span>
          <span className="topic-state-kicker">第 1 步 · 添加资料</span>
          <Typography.Title level={4}>
            先添加资料，建立知识脉络
          </Typography.Title>
          <Typography.Paragraph>
            知识库还没有资料。先添加一份资料，保存后 AI
            会先提炼摘要与知识点；之后再让 AI 整理章节，或手动创建章节。
          </Typography.Paragraph>
          <div className="topic-state-actions">
            {onImport && (
              <Button
                type="primary"
                size="large"
                aria-label="添加资料"
                icon={<PlusOutlined />}
                onClick={onImport}
              >
                添加资料
              </Button>
            )}
            <Button
              size="large"
              aria-label="新建章节"
              onClick={() => openEditor()}
            >
              新建章节
            </Button>
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              trigger="click"
              placement="bottomRight"
              content={moreMenuContent}
            >
              <Button
                size="large"
                icon={<EllipsisOutlined />}
                aria-label="更多"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
              >
                更多
              </Button>
            </Popover>
          </div>
        </section>
      ) : (
        <section
          className="topic-state-card topic-empty-state"
          data-state="no-structure"
          aria-label="无章节结构引导"
        >
          <span className="topic-state-icon">
            <BranchesOutlined />
          </span>
          <span className="topic-state-kicker">AI 整理知识脉络</span>
          <Typography.Title level={4}>
            还没有章节，可以手动新建
          </Typography.Title>
          <Typography.Paragraph>
            已有 {materialTotal}{" "}
            份资料。可以让 AI 根据资料生成章节与归类建议，生成后可先预览，再决定接受或拒绝，不会直接改动已保存章节；也可以手动创建章节。
          </Typography.Paragraph>
          <div className="topic-state-actions">
            <Button
              type="primary"
              size="large"
              aria-label="AI 生成知识脉络"
              title="手动整理当前知识库全库全部有效资料；完成后保留建议预览确认"
              icon={<BranchesOutlined />}
              loading={starting}
              disabled={activeJob || pendingProposal}
              onClick={() => void startJob("generate")}
            >
              AI 生成知识脉络（全库）
            </Button>
            <Button
              size="large"
              aria-label="新建章节"
              icon={<PlusOutlined />}
              onClick={() => openEditor()}
            >
              新建章节
            </Button>
            <Popover
              open={moreOpen}
              onOpenChange={setMoreOpen}
              trigger="click"
              placement="bottomRight"
              content={moreMenuContent}
            >
              <Button
                size="large"
                icon={<EllipsisOutlined />}
                aria-label="更多"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
              >
                更多
              </Button>
            </Popover>
          </div>
          {pendingProposal && (
            <Typography.Text type="secondary">
              已有待确认的整理建议，请在上方预览后决定接受或拒绝。
            </Typography.Text>
          )}
        </section>
      )}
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
            <Input aria-label="章节名称" />
          </Form.Item>
          <Form.Item name="description" label="章节说明">
            <Input.TextArea aria-label="章节说明" maxLength={2000} />
          </Form.Item>
          {!editing && (
            <Form.Item name="parent_id" label="父章节">
              <TreeSelect
                aria-label="父章节"
                allowClear
                treeData={data.map((node) => ({
                  ...node,
                  value: String(node.key),
                }))}
                placeholder="留空为顶层章节"
              />
            </Form.Item>
          )}
          {editing && (
            <Form.Item name="protected" valuePropName="checked">
              <Checkbox>保护此章节，AI 不自动改名或移动</Checkbox>
            </Form.Item>
          )}
        </Form>
      </Modal>
      <Modal
        title="移动章节"
        open={moveOpen}
        onCancel={() => {
          setMoveOpen(false);
          setMoveNode(null);
          setMoveParentId(undefined);
        }}
        onOk={move}
        confirmLoading={saving}
        okButtonProps={{ disabled: !moveNode }}
      >
        <Typography.Paragraph>
          {moveNode
            ? `将「${moveNode.name}」移动到所选父章节下；留空设为顶层章节。`
            : "选择新的父章节；留空设为顶层章节。"}
        </Typography.Paragraph>
        <Form layout="vertical">
          <Form.Item label="父章节">
            <TreeSelect
              aria-label="父章节"
              allowClear
              treeDefaultExpandAll
              style={{ width: "100%" }}
              treeData={moveTreeData.map((node) => ({
                ...node,
                value: String(node.key),
              }))}
              value={moveParentId}
              onChange={setMoveParentId}
              placeholder="留空为顶层章节"
            />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        title="合并到其他章节"
        open={mergeOpen}
        onCancel={() => {
          setMergeOpen(false);
          setMergeSource(null);
          setMergeTarget(undefined);
        }}
        onOk={merge}
        confirmLoading={saving}
        okButtonProps={{ disabled: !mergeTarget || !mergeSource }}
      >
        <Typography.Paragraph>
          {mergeSource
            ? `将「${mergeSource.name}」合并到另一个章节；合并后原章节不再保留，知识点和资料会重新安置。`
            : "选择一个目标章节；合并后原章节不再保留。"}
        </Typography.Paragraph>
        <Select
          aria-label="合并目标章节"
          style={{ width: "100%" }}
          value={mergeTarget}
          onChange={setMergeTarget}
          options={mergeOptions}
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
        open={proposalOpen && Boolean(proposalJob)}
        onCancel={() => setProposalOpen(false)}
        confirmLoading={saving}
        onOk={() => applyProposal(true)}
        okText="接受建议"
        cancelText="关闭"
      >
        <Typography.Paragraph>
          {proposalJob?.scope.automatic &&
          proposalJob.kind === "classify" &&
          proposalJob.scope.proposal
            ? "这是自动归类未直接应用而保留下来的建议。接受后新增建议章节并归类知识点；人工确认位置保持不变。模型置信分数不是正确概率。"
            : "接受后新增建议章节并归类知识点；人工确认位置保持不变。模型置信分数不是正确概率。"}
        </Typography.Paragraph>
        {proposalJob?.scope.proposal?.nodes.map((node) => (
          <div key={node.key}>
            <Tag>新增章节</Tag>
            {node.name}
          </div>
        ))}
        {proposalJob?.scope.proposal?.placements.map((item, index) => (
          <Typography.Paragraph key={index}>
            <Tag>{item.ambiguous ? "需确认" : "归类建议"}</Tag>
            {item.reason || item.point_id} →{" "}
            {proposalJob?.scope.proposal?.nodes.find(
              (node) => node.key === item.topic_key,
            )?.name ||
              tree.nodes.find((node) => node.id === item.topic_key)?.name ||
              proposalJob?.scope.destinations?.[item.topic_key]?.name ||
              item.topic_key}
            {proposalJob?.scope.destinations?.[item.topic_key]?.kb_id !==
              kbId &&
              proposalJob?.scope.destinations?.[item.topic_key] && (
                <Tag>
                  关联库：
                  {knowledgeBases.find(
                    (kb) =>
                      kb.id ===
                      proposalJob?.scope.destinations?.[item.topic_key]?.kb_id,
                  )?.name ||
                    proposalJob?.scope.destinations?.[item.topic_key]?.kb_id}
                </Tag>
              )}
          </Typography.Paragraph>
        ))}
        <Button danger disabled={saving} onClick={() => applyProposal(false)}>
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
            onChange={(page) => void readHistory(page)}
            showSizeChanger={false}
          />
        )}
      </Modal>
    </section>
  );
}
