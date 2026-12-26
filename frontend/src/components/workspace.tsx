"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AppstoreOutlined,
  BranchesOutlined,
  BulbOutlined,
  EllipsisOutlined,
  FileTextOutlined,
  MessageOutlined,
  MenuOutlined,
  PlusOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { App, Button, Modal, Skeleton, Typography } from "antd";

import { ContentDetailDrawer } from "@/components/content-detail-drawer";
import { ImportDrawer } from "@/components/import-drawer";
import { KnowledgeBaseModal } from "@/components/knowledge-base-modal";
import { KnowledgeView, type AskDraft } from "@/components/knowledge-view";
import type { SummaryLocateRequest } from "@/components/topic-tree-panel";
import { MaterialsView } from "@/components/materials-view";
import { OverviewView, type MaterialsStatusPreset } from "@/components/overview-view";
import { SearchView } from "@/components/search-view";
import { SettingsView } from "@/components/settings-view";
import { Sidebar, type WorkspaceView } from "@/components/sidebar";
import { TemplatesView } from "@/components/templates-view";
import { WikiView } from "@/components/wiki-view";
import { LibrarySpace } from "@/components/library-space";
import { ExportView } from "@/components/export-view";
import {
  wikiScopeFromEntry,
  type QuerySourceLabel,
} from "@/components/query-scope-picker";
import {
  ApiError,
  authApi,
  folderApi,
  knowledgeBaseApi,
  type Folder,
  type TopicNode,
} from "@/services/api";
import { useAppStore } from "@/stores/app-store";
import {
  hasCompletedOnboarding,
  markOnboardingDone,
  saveScenarioInterests,
  TEMPLATE_SCENARIOS,
  type TemplateScenarioKey,
} from "@/utils/template-library";
import type {
  KnowledgeBase,
  KnowledgeBaseStats,
  WikiEntry,
} from "@/types";

const VIEW_LABELS: Record<WorkspaceView, string> = {
  libraries: "我的空间",
  overview: "概览",
  materials: "我的资料",
  search: "搜索",
  knowledge: "知识脉络",
  ask: "AI 问答",
  wiki: "精选问答",
  templates: "总结模板",
  export: "数据导出",
  settings: "设置",
};

const LIBRARY_VIEWS: WorkspaceView[] = [
  "overview",
  "materials",
  "search",
  "knowledge",
  "ask",
  "wiki",
];

function isEditableControl(target: Element | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.matches(
        "textarea, input:not([type='checkbox']):not([type='radio']):not([type='button']):not([type='submit'])",
      ) ||
      Boolean(target.closest(".ant-select-focused")))
  );
}

function revealFocusedEditableControl() {
  const target = document.activeElement;
  if (!isEditableControl(target)) return;
  const viewport = window.visualViewport;
  const visibleTop = viewport?.offsetTop ?? 0;
  const height = viewport?.height ?? window.innerHeight;
  if (
    !Number.isFinite(visibleTop) ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return;
  }
  const visibleBottom = visibleTop + height;
  let topBoundary = visibleTop;
  const header = document.querySelector(".mobile-header");
  if (header instanceof HTMLElement) {
    const headerStyle = window.getComputedStyle(header);
    const headerRect = header.getBoundingClientRect();
    if (
      headerStyle.display !== "none" &&
      headerRect.height > 0 &&
      headerRect.bottom > visibleTop &&
      headerRect.top < visibleBottom
    ) {
      topBoundary = Math.max(topBoundary, headerRect.bottom);
    }
  }
  const margin = 12;
  const bottomLimit = visibleBottom - margin;
  const topLimit = topBoundary + margin;
  const composer = target.closest(".ask-composer");
  const rect = (
    composer instanceof HTMLElement ? composer : target
  ).getBoundingClientRect();
  let delta = 0;
  if (rect.bottom > bottomLimit) {
    delta = Math.ceil(rect.bottom - bottomLimit);
  } else if (rect.top < topLimit) {
    delta = Math.floor(rect.top - topLimit);
  }
  if (Math.abs(delta) >= 1) {
    window.scrollBy({ top: delta, left: 0, behavior: "auto" });
  }
}

export function Workspace() {
  const router = useRouter();
  const { message, modal } = App.useApp();
  const hydrated = useAppStore((state) => state.hydrated);
  const token = useAppStore((state) => state.token);
  const user = useAppStore((state) => state.user);
  const setUser = useAppStore((state) => state.setUser);
  const knowledgeBases = useAppStore((state) => state.knowledgeBases);
  const activeKnowledgeBaseId = useAppStore(
    (state) => state.activeKnowledgeBaseId,
  );
  const sidebarCollapsed = useAppStore((state) => state.sidebarCollapsed);
  const signOut = useAppStore((state) => state.signOut);
  const setKnowledgeBases = useAppStore((state) => state.setKnowledgeBases);
  const setActiveKnowledgeBaseId = useAppStore(
    (state) => state.setActiveKnowledgeBaseId,
  );
  const setSidebarCollapsed = useAppStore((state) => state.setSidebarCollapsed);

  const [view, setView] = useState<WorkspaceView>("overview");
  const [folders, setFolders] = useState<Folder[]>([]);
  const [libraryStatus, setLibraryStatus] = useState<
    "loading" | "success" | "error"
  >("loading");
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [foldersStatus, setFoldersStatus] = useState<
    "loading" | "success" | "error"
  >("loading");
  const [foldersError, setFoldersError] = useState<string | null>(null);
  const foldersRequestSeq = useRef(0);
  const foldersCompleteRef = useRef(false);
  const librariesRequestSeq = useRef(0);
  const mobileMenuButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement>(
    null,
  );
  const mobileMoreButtonRef = useRef<HTMLButtonElement>(null);
  const mobileSidebarTriggerRef = useRef<
    HTMLButtonElement | HTMLAnchorElement
  >(null);
  const [materialsPreset, setMaterialsPreset] = useState<{
    status: MaterialsStatusPreset;
    nonce: number;
  }>({ status: "all", nonce: 0 });
  const [loadingShell, setLoadingShell] = useState(true);
  const [statsState, setStatsState] = useState<{
    kbId: string;
    status: "loading" | "success" | "error";
    data: KnowledgeBaseStats | null;
    error: string | null;
  } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const refreshData = useCallback(
    () => setRefreshKey((value) => value + 1),
    [],
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileKeyboard, setMobileKeyboard] = useState({
    open: false,
    inset: 0,
    offsetTop: 0,
  });
  const mobileKeyboardRef = useRef({ open: false, inset: 0, offsetTop: 0 });
  const mobileRevealFrameRef = useRef(0);
  const scheduleRevealMobileControl = useCallback(() => {
    window.cancelAnimationFrame(mobileRevealFrameRef.current);
    mobileRevealFrameRef.current = window.requestAnimationFrame(() => {
      revealFocusedEditableControl();
    });
  }, []);
  const openMobileSidebar = useCallback(
    (trigger: HTMLButtonElement | HTMLAnchorElement | null) => {
      mobileSidebarTriggerRef.current = trigger;
      setMobileSidebarOpen(true);
    },
    [],
  );
  const closeMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 820px)").matches
    ) {
      const trigger =
        mobileSidebarTriggerRef.current || mobileMenuButtonRef.current;
      window.requestAnimationFrame(() => trigger?.focus());
    }
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let lastHeight = viewport.height;
    let lastOffsetTop = viewport.offsetTop || 0;
    const pressGesture = { active: false, startX: 0, startY: 0 };
    let clickReleaseFrame = 0;
    const updateMobileKeyboard = (forceReveal = false) => {
      const height = viewport.height;
      const offsetTop = viewport.offsetTop || 0;
      const editing = isEditableControl(document.activeElement);
      const shrunk = window.innerHeight - height > 120;
      const open = Boolean(editing && shrunk);
      const covered = Math.max(0, window.innerHeight - (offsetTop + height));
      const inset = open ? Math.ceil(covered) : 0;
      const visibleOffsetTop = open ? Math.max(0, offsetTop) : 0;
      const current = mobileKeyboardRef.current;
      const changed =
        current.open !== open ||
        current.inset !== inset ||
        current.offsetTop !== visibleOffsetTop;
      if (changed) {
        const next = { open, inset, offsetTop: visibleOffsetTop };
        mobileKeyboardRef.current = next;
        setMobileKeyboard(next);
      }
      if (open && (forceReveal || changed)) {
        scheduleRevealMobileControl();
      }
    };
    const beginPressGesture = (x: number, y: number) => {
      pressGesture.active = true;
      pressGesture.startX = x;
      pressGesture.startY = y;
    };
    const cancelPressGesture = () => {
      if (!pressGesture.active) return;
      pressGesture.active = false;
      updateMobileKeyboard(false);
    };
    const movePressGesture = (x: number, y: number) => {
      if (!pressGesture.active) return;
      if (Math.hypot(x - pressGesture.startX, y - pressGesture.startY) > 10) {
        cancelPressGesture();
      }
    };
    const releasePressGestureAfterClick = () => {
      if (!pressGesture.active) return;
      pressGesture.active = false;
      window.cancelAnimationFrame(clickReleaseFrame);
      clickReleaseFrame = window.requestAnimationFrame(() => {
        if (!pressGesture.active) updateMobileKeyboard(false);
      });
    };
    const handleViewportResize = () => {
      lastHeight = viewport.height;
      lastOffsetTop = viewport.offsetTop || 0;
      updateMobileKeyboard(true);
    };
    const handleViewportScroll = () => {
      const height = viewport.height;
      const offsetTop = viewport.offsetTop || 0;
      if (height === lastHeight && offsetTop === lastOffsetTop) return;
      lastHeight = height;
      lastOffsetTop = offsetTop;
      updateMobileKeyboard(true);
    };
    const handleFocusIn = () => {
      lastHeight = viewport.height;
      lastOffsetTop = viewport.offsetTop || 0;
      if (pressGesture.active && !isEditableControl(document.activeElement)) {
        return;
      }
      updateMobileKeyboard(true);
    };
    const handleFocusOut = () => {
      if (pressGesture.active) return;
      updateMobileKeyboard(false);
    };
    const handleWindowResize = () => {
      lastHeight = viewport.height;
      lastOffsetTop = viewport.offsetTop || 0;
      updateMobileKeyboard(false);
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      beginPressGesture(event.clientX, event.clientY);
    };
    const handlePointerMove = (event: PointerEvent) => {
      movePressGesture(event.clientX, event.clientY);
    };
    const handleTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!pressGesture.active && touch) {
        beginPressGesture(touch.clientX, touch.clientY);
      }
    };
    const handleTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (touch) movePressGesture(touch.clientX, touch.clientY);
    };
    const handleMouseDown = (event: MouseEvent) => {
      if (event.button !== 0 || pressGesture.active) return;
      beginPressGesture(event.clientX, event.clientY);
    };
    const handleClickCapture = () => {
      releasePressGestureAfterClick();
    };
    const handleWindowBlur = () => {
      cancelPressGesture();
    };
    viewport.addEventListener("resize", handleViewportResize);
    viewport.addEventListener("scroll", handleViewportScroll);
    window.addEventListener("focusin", handleFocusIn);
    window.addEventListener("focusout", handleFocusOut);
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointercancel", cancelPressGesture);
    window.addEventListener("touchstart", handleTouchStart, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: true });
    window.addEventListener("touchcancel", cancelPressGesture);
    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("click", handleClickCapture, true);
    window.addEventListener("blur", handleWindowBlur);
    return () => {
      viewport.removeEventListener("resize", handleViewportResize);
      viewport.removeEventListener("scroll", handleViewportScroll);
      window.removeEventListener("focusin", handleFocusIn);
      window.removeEventListener("focusout", handleFocusOut);
      window.removeEventListener("resize", handleWindowResize);
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointercancel", cancelPressGesture);
      window.removeEventListener("touchstart", handleTouchStart);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchcancel", cancelPressGesture);
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("click", handleClickCapture, true);
      window.removeEventListener("blur", handleWindowBlur);
      window.cancelAnimationFrame(clickReleaseFrame);
      window.cancelAnimationFrame(mobileRevealFrameRef.current);
    };
  }, [scheduleRevealMobileControl]);

  useEffect(() => {
    const root = document.documentElement;
    if (!mobileKeyboard.open) {
      root.style.removeProperty("--mobile-keyboard-inset");
      root.style.removeProperty("--mobile-keyboard-offset-top");
      return;
    }
    root.style.setProperty(
      "--mobile-keyboard-inset",
      `${mobileKeyboard.inset}px`,
    );
    root.style.setProperty(
      "--mobile-keyboard-offset-top",
      `${mobileKeyboard.offsetTop}px`,
    );
    return () => {
      root.style.removeProperty("--mobile-keyboard-inset");
      root.style.removeProperty("--mobile-keyboard-offset-top");
    };
  }, [mobileKeyboard.inset, mobileKeyboard.offsetTop, mobileKeyboard.open]);

  useEffect(() => {
    if (!mobileKeyboard.open) return;
    scheduleRevealMobileControl();
  }, [
    mobileKeyboard.inset,
    mobileKeyboard.offsetTop,
    mobileKeyboard.open,
    scheduleRevealMobileControl,
  ]);
  const [kbModalOpen, setKbModalOpen] = useState(false);
  const [editingKb, setEditingKb] = useState<KnowledgeBase | null>(null);
  const [kbModalFolderId, setKbModalFolderId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importContext, setImportContext] = useState<{
    nonce: number;
    kbId: string | null;
    topicId: string | null;
    topicName: string | null;
  }>({ nonce: 0, kbId: null, topicId: null, topicName: null });
  const importSeq = useRef(0);
  const [selectedContentId, setSelectedContentId] = useState<string | null>(
    null,
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [onboardingInterests, setOnboardingInterests] = useState<
    TemplateScenarioKey[]
  >([]);
  const [proposalRequest, setProposalRequest] = useState<{
    kbId: string;
    jobId: string;
    nonce: number;
  } | null>(null);
  const proposalRequestSeq = useRef(0);
  const [summaryLocateRequest, setSummaryLocateRequest] =
    useState<SummaryLocateRequest | null>(null);
  const summaryLocateSeq = useRef(0);
  const [askDraft, setAskDraft] = useState<AskDraft | null>(null);
  const askDraftSeq = useRef(0);

  const activeKnowledgeBase = useMemo(
    () =>
      knowledgeBases.find((item) => item.id === activeKnowledgeBaseId) || null,
    [activeKnowledgeBaseId, knowledgeBases],
  );

  const resetUserScopedState = useCallback(() => {
    foldersRequestSeq.current += 1;
    foldersCompleteRef.current = false;
    librariesRequestSeq.current += 1;
    setFolders([]);
    setFoldersStatus("loading");
    setFoldersError(null);
    setLibraryStatus("loading");
    setLibraryError(null);
  }, []);

  const handleSessionError = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        resetUserScopedState();
        signOut();
        message.info("登录状态已失效，请重新登录");
        router.replace("/login");
        return true;
      }
      return false;
    },
    [message, resetUserScopedState, router, signOut],
  );

  const loadFolders = useCallback(async () => {
    const requestId = ++foldersRequestSeq.current;
    foldersCompleteRef.current = false;
    setFoldersStatus("loading");
    setFoldersError(null);
    try {
      const result = await folderApi.list();
      if (requestId !== foldersRequestSeq.current) return;
      setFolders(result.data);
      setFoldersStatus("success");
      foldersCompleteRef.current = true;
    } catch (error) {
      if (requestId !== foldersRequestSeq.current) return;
      if (handleSessionError(error)) return;
      foldersCompleteRef.current = false;
      const detail =
        error instanceof ApiError ? error.message : "文件夹加载失败";
      setFoldersStatus("error");
      setFoldersError(detail);
    }
  }, [handleSessionError]);

  const replaceFolders = useCallback(
    (updater: Folder[] | ((current: Folder[]) => Folder[])) => {
      const listWasComplete = foldersCompleteRef.current;
      foldersRequestSeq.current += 1;
      setFolders(updater);
      if (listWasComplete) {
        setFoldersStatus("success");
        setFoldersError(null);
      } else {
        setFoldersStatus("error");
        setFoldersError(
          (current) => current || "文件夹列表尚未完整加载，请重试",
        );
      }
    },
    [],
  );

  const addFolderFromCreate = useCallback(
    (created: Folder) => {
      const listWasComplete = foldersCompleteRef.current;
      foldersRequestSeq.current += 1;
      setFolders((current) => [
        ...current.filter((item) => item.id !== created.id),
        created,
      ]);
      if (listWasComplete) {
        setFoldersStatus("success");
        setFoldersError(null);
        return;
      }
      void loadFolders();
    },
    [loadFolders],
  );

  const loadKnowledgeBases = useCallback(async () => {
    const requestId = ++librariesRequestSeq.current;
    setLibraryStatus("loading");
    setLibraryError(null);
    const [kbResult, meResult] = await Promise.allSettled([
      knowledgeBaseApi.list(),
      authApi.me(),
    ]);
    if (requestId !== librariesRequestSeq.current) return;
    let sessionExpired = false;
    if (kbResult.status === "rejected" && handleSessionError(kbResult.reason))
      sessionExpired = true;
    if (meResult.status === "rejected" && handleSessionError(meResult.reason))
      sessionExpired = true;
    if (sessionExpired) {
      setLoadingShell(false);
      return;
    }
    if (kbResult.status === "fulfilled") {
      setKnowledgeBases(kbResult.value.data);
      setLibraryStatus("success");
    } else {
      const detail =
        kbResult.reason instanceof ApiError
          ? kbResult.reason.message
          : "知识库加载失败";
      setLibraryStatus("error");
      setLibraryError(detail);
      message.error(detail);
    }
    if (meResult.status === "fulfilled") {
      setUser(meResult.value.data);
    } else {
      message.error(
        meResult.reason instanceof ApiError
          ? meResult.reason.message
          : "账户资料加载失败",
      );
    }
    setLoadingShell(false);
  }, [handleSessionError, message, setKnowledgeBases, setUser]);

  useEffect(() => {
    if (!hydrated) return;
    if (!token) {
      router.replace("/login");
      return;
    }
    const task = window.setTimeout(() => {
      void loadKnowledgeBases();
      void loadFolders();
    }, 0);
    return () => window.clearTimeout(task);
  }, [hydrated, loadFolders, loadKnowledgeBases, router, token]);

  useEffect(() => {
    if (!token || loadingShell || !activeKnowledgeBaseId) return;
    const kbId = activeKnowledgeBaseId;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      setStatsState({ kbId, status: "loading", data: null, error: null });
      knowledgeBaseApi
        .stats(kbId)
        .then((result) => {
          if (!active) return;
          setStatsState({
            kbId,
            status: "success",
            data: result.data,
            error: null,
          });
        })
        .catch((error) => {
          if (!active) return;
          if (handleSessionError(error)) return;
          const detail =
            error instanceof ApiError ? error.message : "统计加载失败";
          setStatsState({ kbId, status: "error", data: null, error: detail });
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    activeKnowledgeBaseId,
    handleSessionError,
    loadingShell,
    refreshKey,
    token,
  ]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 820px)");
    const closeOnDesktop = () => {
      if (!media.matches) closeMobileSidebar();
    };
    media.addEventListener("change", closeOnDesktop);
    return () => media.removeEventListener("change", closeOnDesktop);
  }, [closeMobileSidebar]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        closeMobileSidebar();
        setView("search");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeMobileSidebar]);

  useEffect(() => {
    if (!hydrated || !token) return;
    const task = window.setTimeout(() => {
      setOnboardingOpen(!hasCompletedOnboarding(user?.id));
    }, 0);
    return () => window.clearTimeout(task);
  }, [hydrated, token, user?.id]);

  const finishOnboarding = (saveSelections: boolean) => {
    markOnboardingDone(user?.id);
    if (saveSelections) {
      saveScenarioInterests(user?.id, onboardingInterests);
    }
    setOnboardingOpen(false);
    setOnboardingInterests([]);
  };

  const openCreateKb = (folderId?: string | null) => {
    setEditingKb(null);
    setKbModalFolderId(typeof folderId === "string" ? folderId : null);
    setKbModalOpen(true);
  };

  const openEditKb = (item: KnowledgeBase) => {
    setEditingKb(item);
    setKbModalFolderId(null);
    setKbModalOpen(true);
  };

  const mergeKnowledgeBase = useCallback(
    (updated: KnowledgeBase) => {
      setKnowledgeBases(
        knowledgeBases.map((kb) =>
          kb.id === updated.id ? { ...kb, ...updated } : kb,
        ),
      );
    },
    [knowledgeBases, setKnowledgeBases],
  );

  const savedKnowledgeBase = (item: KnowledgeBase) => {
    const exists = knowledgeBases.some((kb) => kb.id === item.id);
    const next = exists
      ? knowledgeBases.map((kb) => (kb.id === item.id ? item : kb))
      : [item, ...knowledgeBases];
    setKnowledgeBases(next);
    setActiveKnowledgeBaseId(item.id);
    setView("overview");
  };

  const deleteKnowledgeBase = (item: KnowledgeBase) => {
    modal.confirm({
      title: `删除「${item.name}」？`,
      content: "知识库里的内容和知识点也会一起删除，这个操作无法撤销。",
      okText: "确认删除",
      cancelText: "保留",
      okButtonProps: { danger: true },
      centered: true,
      async onOk() {
        try {
          await knowledgeBaseApi.remove(item.id);
          const next = knowledgeBases.filter((kb) => kb.id !== item.id);
          setKnowledgeBases(next);
          if (item.id === activeKnowledgeBaseId) {
            setSelectedContentId(null);
            setMaterialsPreset({ status: "all", nonce: 0 });
            if (!next.length) setView("overview");
          }
          message.success("知识库已删除");
        } catch (error) {
          message.error(error instanceof ApiError ? error.message : "删除失败");
          throw error;
        }
      },
    });
  };

  const logout = () => {
    resetUserScopedState();
    signOut();
    router.replace("/login");
  };

  const changeView = (nextView: WorkspaceView) => {
    if (nextView === "materials") {
      setMaterialsPreset((current) => ({
        status: "all",
        nonce: current.nonce + 1,
      }));
    }
    setProposalRequest(null);
    setSummaryLocateRequest(null);
    setAskDraft(null);
    setView(nextView);
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const openImport = (target?: {
    kbId?: string | null;
    topicId?: string | null;
    topicName?: string | null;
  }) => {
    importSeq.current += 1;
    setImportContext({
      nonce: importSeq.current,
      kbId: target?.kbId ?? activeKnowledgeBaseId ?? null,
      topicId: target?.topicId ?? null,
      topicName: target?.topicName ?? null,
    });
    setImportOpen(true);
  };

  const openChapterImport = (chapter: TopicNode) => {
    if (
      !activeKnowledgeBaseId ||
      (chapter.kb_id && chapter.kb_id !== activeKnowledgeBaseId)
    ) {
      message.warning("目标章节不属于当前知识库，请刷新后重试");
      return;
    }
    openImport({
      kbId: activeKnowledgeBaseId,
      topicId: chapter.id,
      topicName: chapter.name,
    });
  };

  const openChapterAsk = (chapter: TopicNode) => {
    if (
      !activeKnowledgeBaseId ||
      (chapter.kb_id && chapter.kb_id !== activeKnowledgeBaseId)
    ) {
      message.warning("目标章节不属于当前知识库，请刷新后重试");
      return;
    }
    setSelectedContentId(null);
    setImportOpen(false);
    setProposalRequest(null);
    setSummaryLocateRequest(null);
    askDraftSeq.current += 1;
    setAskDraft({
      nonce: askDraftSeq.current,
      topicName: chapter.name,
      scope: { kind: "topic", topicId: chapter.id },
    });
    setView("ask");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const handleMobileAdd = () => {
    if (activeKnowledgeBase) {
      openImport();
      return;
    }
    if (libraryStatus === "success") {
      openCreateKb();
      return;
    }
    if (libraryStatus === "error") {
      void loadKnowledgeBases();
    }
  };

  const openAskWithSources = (sources: QuerySourceLabel[]) => {
    if (!sources.length) return;
    setSelectedContentId(null);
    setImportOpen(false);
    setProposalRequest(null);
    setSummaryLocateRequest(null);
    askDraftSeq.current += 1;
    setAskDraft({
      nonce: askDraftSeq.current,
      scope: {
        kind: "sources",
        contentIds: Array.from(
          new Set(sources.map((source) => source.contentId)),
        ),
        sources,
      },
    });
    setView("ask");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const openWikiReuse = (entry: WikiEntry) => {
    const scope = wikiScopeFromEntry(entry);
    if (!scope) return;
    let targetKbId = activeKnowledgeBaseId;
    if (scope.kind === "current") {
      if (
        !entry.kb_id ||
        !knowledgeBases.some((kb) => kb.id === entry.kb_id)
      ) {
        return;
      }
      targetKbId = entry.kb_id;
    } else if (scope.kind === "topic" || scope.kind === "sources") {
      if (
        entry.kb_id &&
        knowledgeBases.some((kb) => kb.id === entry.kb_id)
      ) {
        targetKbId = entry.kb_id;
      }
    }
    if (
      targetKbId &&
      targetKbId !== activeKnowledgeBaseId &&
      knowledgeBases.some((kb) => kb.id === targetKbId)
    ) {
      setActiveKnowledgeBaseId(targetKbId);
    }
    setSelectedContentId(null);
    setImportOpen(false);
    setProposalRequest(null);
    setSummaryLocateRequest(null);
    askDraftSeq.current += 1;
    setAskDraft({
      nonce: askDraftSeq.current,
      question: entry.question,
      scope,
    });
    setView("ask");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const openMaterials = (status: MaterialsStatusPreset = "all") => {
    setMaterialsPreset((current) => ({ status, nonce: current.nonce + 1 }));
    setProposalRequest(null);
    setSummaryLocateRequest(null);
    setView("materials");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const openProposalInKnowledge = (kbId: string, jobId: string) => {
    if (!kbId || !jobId) return;
    setSelectedContentId(null);
    setImportOpen(false);
    setMaterialsPreset({ status: "all", nonce: 0 });
    setActiveKnowledgeBaseId(kbId);
    setSummaryLocateRequest(null);
    proposalRequestSeq.current += 1;
    setProposalRequest({
      kbId,
      jobId,
      nonce: proposalRequestSeq.current,
    });
    setView("knowledge");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const openSummaryInKnowledge = (topicId: string) => {
    const kbId = activeKnowledgeBaseId;
    if (!kbId || !topicId) return;
    setSelectedContentId(null);
    setImportOpen(false);
    setMaterialsPreset({ status: "all", nonce: 0 });
    setProposalRequest(null);
    summaryLocateSeq.current += 1;
    setSummaryLocateRequest({
      kbId,
      topicId,
      nonce: summaryLocateSeq.current,
    });
    setView("knowledge");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const changeKnowledgeBase = (id: string) => {
    const switching = id !== activeKnowledgeBaseId;
    const libraryView = LIBRARY_VIEWS.includes(view);
    if (switching) {
      setActiveKnowledgeBaseId(id);
      setAskDraft(null);
    }
    if (!switching && libraryView) return;
    setSelectedContentId(null);
    setImportOpen(false);
    setMaterialsPreset({ status: "all", nonce: 0 });
    setProposalRequest(null);
    setSummaryLocateRequest(null);
    if (!libraryView) setView("overview");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const activePageLabel = VIEW_LABELS[view];
  const isLibraryView = LIBRARY_VIEWS.includes(view);
  const topbarLibraryLabel =
    activeKnowledgeBase?.name ||
    (libraryStatus === "error"
      ? "知识库读取失败"
      : libraryStatus === "loading"
        ? "正在读取知识库…"
        : "未选择知识库");
  const bottomNavMoreActive = !["overview", "materials", "ask"].includes(view);
  const mobileAddLabel = activeKnowledgeBase
    ? "添加资料"
    : libraryStatus === "error"
      ? "重试读取知识库"
      : libraryStatus === "loading"
        ? "正在读取知识库"
        : "创建知识库";
  const mobileAddDisabled =
    !activeKnowledgeBase && libraryStatus === "loading";
  const statsForActive =
    activeKnowledgeBaseId && statsState?.kbId === activeKnowledgeBaseId
      ? statsState
      : null;
  const statsStatus: "idle" | "loading" | "success" | "error" =
    activeKnowledgeBaseId ? statsForActive?.status || "loading" : "idle";
  const statsData =
    statsForActive?.status === "success" ? statsForActive.data : null;
  const statsError =
    statsForActive?.status === "error" ? statsForActive.error : null;
  const showLibraryState =
    knowledgeBases.length === 0 &&
    (libraryStatus === "loading" || libraryStatus === "error") &&
    view !== "settings";

  if (!hydrated || (token && loadingShell)) {
    return (
      <div className="app-loading">
        <div className="loading-brand">
          <span className="loading-seed" />
          <strong>KnowFlow</strong>
        </div>
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    );
  }

  if (!token) return null;

  return (
    <main
      className={[
        "workspace",
        sidebarCollapsed ? "sidebar-collapsed" : "",
        mobileSidebarOpen ? "mobile-sidebar-open" : "",
        mobileKeyboard.open ? "mobile-keyboard-open" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <Sidebar
        user={user}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileSidebarOpen}
        activeView={view}
        knowledgeBases={knowledgeBases}
        folders={folders}
        libraryStatus={libraryStatus}
        libraryError={libraryError}
        foldersStatus={foldersStatus}
        foldersError={foldersError}
        activeKnowledgeBaseId={activeKnowledgeBaseId}
        onCollapse={() => setSidebarCollapsed(!sidebarCollapsed)}
        onCloseMobile={closeMobileSidebar}
        onViewChange={changeView}
        onKnowledgeBaseChange={changeKnowledgeBase}
        onImport={() => openImport()}
        onRetryLibraries={() => void loadKnowledgeBases()}
        onRetryFolders={() => void loadFolders()}
        onCreateKnowledgeBase={openCreateKb}
        onEditKnowledgeBase={openEditKb}
        onDeleteKnowledgeBase={deleteKnowledgeBase}
        onSignOut={logout}
      />

      <div className="workspace-main">
        <header className="mobile-header">
          <Button
            ref={mobileMenuButtonRef}
            type="text"
            aria-label="打开侧栏"
            aria-expanded={mobileSidebarOpen}
            aria-controls="workspace-sidebar"
            icon={<MenuOutlined />}
            onClick={() => openMobileSidebar(mobileMenuButtonRef.current)}
          />
          <div className="mobile-context">
            <small title={topbarLibraryLabel}>{topbarLibraryLabel}</small>
            <strong title={activePageLabel}>{activePageLabel}</strong>
          </div>
          <div className="mobile-header-actions">
            <Button
              className="mobile-header-add"
              type="primary"
              shape="circle"
              size="small"
              aria-label={mobileAddLabel}
              title={mobileAddLabel}
              disabled={mobileAddDisabled}
              icon={<PlusOutlined />}
              onClick={handleMobileAdd}
            />
            <Button
              type="text"
              shape="circle"
              aria-label="打开搜索"
              icon={<SearchOutlined />}
              onClick={() => changeView("search")}
            />
          </div>
        </header>

        <header className="workspace-topbar">
          <div className="workspace-topbar-context">
            <span className="topbar-kb" title={topbarLibraryLabel}>
              {topbarLibraryLabel}
            </span>
            <span className="topbar-sep" aria-hidden="true">
              /
            </span>
            <strong className="topbar-page">{activePageLabel}</strong>
          </div>
          <div className="workspace-topbar-actions">
            <button
              type="button"
              className="topbar-search"
              aria-label="打开搜索"
              onClick={() => changeView("search")}
            >
              <SearchOutlined />
              <span>搜索</span>
              <kbd>Ctrl / ⌘ K</kbd>
            </button>
            {activeKnowledgeBase && isLibraryView ? (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => openImport()}
              >
                添加资料
              </Button>
            ) : null}
          </div>
        </header>

        <div className="workspace-scroll">
          {showLibraryState ? (
            <section className="workspace-state-panel view-enter">
              {libraryStatus === "loading" ? (
                <>
                  <Typography.Title level={2}>
                    正在读取知识库…
                  </Typography.Title>
                  <Skeleton active paragraph={{ rows: 4 }} />
                </>
              ) : (
                <>
                  <Typography.Title level={2}>
                    知识库加载失败
                  </Typography.Title>
                  <Typography.Paragraph type="secondary">
                    {libraryError ||
                      "暂时无法读取知识库，请检查服务连接后重试。"}
                  </Typography.Paragraph>
                  <Button
                    type="primary"
                    onClick={() => void loadKnowledgeBases()}
                  >
                    重试加载知识库
                  </Button>
                </>
              )}
            </section>
          ) : (
            <>
              {view === "libraries" && (
                <LibrarySpace
                  knowledgeBases={knowledgeBases}
                  folders={folders}
                  foldersStatus={foldersStatus}
                  foldersError={foldersError}
                  onFoldersChange={replaceFolders}
                  onFolderCreated={addFolderFromCreate}
                  onRetryFolders={() => void loadFolders()}
                  onRefresh={() => void loadKnowledgeBases()}
                  onKnowledgeBaseUpdated={mergeKnowledgeBase}
                  onCreate={openCreateKb}
                  onEnter={(id) => {
                    setActiveKnowledgeBaseId(id);
                    setSelectedContentId(null);
                    setImportOpen(false);
                    setMaterialsPreset({ status: "all", nonce: 0 });
                    setView("overview");
                  }}
                />
              )}
              {view === "overview" && (
                <OverviewView
                  key={activeKnowledgeBaseId}
                  knowledgeBase={activeKnowledgeBase}
                  stats={statsData}
                  statsStatus={statsStatus}
                  statsError={statsError}
                  refreshKey={refreshKey}
                  onImport={() => openImport()}
                  onCreateKnowledgeBase={openCreateKb}
                  onOpenContent={setSelectedContentId}
                  onRefresh={refreshData}
                  onViewMaterials={openMaterials}
                  onNavigate={changeView}
                  onOpenProposal={openProposalInKnowledge}
                  onLocateSummary={openSummaryInKnowledge}
                />
              )}
              {view === "materials" && (
                <MaterialsView
                  key={`${activeKnowledgeBaseId}-${materialsPreset.nonce}`}
                  knowledgeBase={activeKnowledgeBase}
                  refreshKey={refreshKey}
                  initialStatus={materialsPreset.status}
                  onImport={() => openImport()}
                  onCreateKnowledgeBase={openCreateKb}
                  onOpenContent={(id) => {
                    setSelectedContentId(id);
                  }}
                  onRefresh={refreshData}
                />
              )}
              {view === "search" && (
                <SearchView
                  key={activeKnowledgeBaseId}
                  knowledgeBases={knowledgeBases}
                  activeKnowledgeBaseId={activeKnowledgeBaseId}
                  onOpenContent={setSelectedContentId}
                  onAskWithSources={openAskWithSources}
                />
              )}
              {(view === "knowledge" || view === "ask") && (
                <KnowledgeView
                  key={`${activeKnowledgeBaseId}-${view}`}
                  knowledgeBase={activeKnowledgeBase}
                  knowledgeBases={knowledgeBases}
                  mode={view === "ask" ? "ask" : "tree"}
                  onOpenContent={setSelectedContentId}
                  onImport={() => openImport()}
                  onAddToChapter={openChapterImport}
                  onAskChapter={openChapterAsk}
                  onOpenWiki={() => changeView("wiki")}
                  openProposalRequest={
                    view === "knowledge" ? proposalRequest : null
                  }
                  summaryLocateRequest={
                    view === "knowledge" ? summaryLocateRequest : null
                  }
                  askDraft={view === "ask" ? askDraft : null}
                  refreshKey={refreshKey}
                />
              )}
              {view === "templates" && (
                <TemplatesView
                  knowledgeBases={knowledgeBases}
                  activeKnowledgeBaseId={activeKnowledgeBaseId}
                  userId={user?.id || null}
                  onKnowledgeBaseUpdated={mergeKnowledgeBase}
                />
              )}
              {view === "export" && (
                <ExportView knowledgeBases={knowledgeBases} />
              )}
              {view === "wiki" && (
                <WikiView
                  key={activeKnowledgeBaseId}
                  knowledgeBase={activeKnowledgeBase}
                  knowledgeBases={knowledgeBases}
                  folders={folders}
                  onOpenContent={setSelectedContentId}
                  onReuse={openWikiReuse}
                />
              )}
              {view === "settings" && (
                <SettingsView
                  onSignOut={logout}
                  onOpenExport={() => changeView("export")}
                  knowledgeBase={activeKnowledgeBase}
                />
              )}
            </>
          )}
        </div>
      </div>

      <nav
        className="mobile-bottom-nav"
        aria-label="移动端快捷导航"
        aria-hidden={mobileSidebarOpen || undefined}
      >
        <button
          type="button"
          className={`mobile-bottom-nav-item ${view === "overview" ? "active" : ""}`}
          aria-label="概览"
          aria-current={view === "overview" ? "page" : undefined}
          onClick={() => changeView("overview")}
        >
          <AppstoreOutlined aria-hidden="true" />
          <span>概览</span>
        </button>
        <button
          type="button"
          className={`mobile-bottom-nav-item ${view === "materials" ? "active" : ""}`}
          aria-label="资料"
          aria-current={view === "materials" ? "page" : undefined}
          onClick={() => changeView("materials")}
        >
          <FileTextOutlined aria-hidden="true" />
          <span>资料</span>
        </button>
        <button
          type="button"
          className="mobile-bottom-nav-item mobile-bottom-nav-add"
          aria-label="添加"
          title={mobileAddLabel}
          disabled={mobileAddDisabled}
          onClick={handleMobileAdd}
        >
          <span className="mobile-bottom-nav-add-icon" aria-hidden="true">
            <PlusOutlined />
          </span>
          <span>添加</span>
        </button>
        <button
          type="button"
          className={`mobile-bottom-nav-item ${view === "ask" ? "active" : ""}`}
          aria-label="问答"
          aria-current={view === "ask" ? "page" : undefined}
          onClick={() => changeView("ask")}
        >
          <MessageOutlined aria-hidden="true" />
          <span>问答</span>
        </button>
        <button
          ref={mobileMoreButtonRef}
          type="button"
          className={`mobile-bottom-nav-item ${bottomNavMoreActive ? "active" : ""}`}
          aria-label="更多"
          aria-controls="workspace-sidebar"
          aria-expanded={mobileSidebarOpen}
          aria-current={bottomNavMoreActive ? "true" : undefined}
          onClick={() => openMobileSidebar(mobileMoreButtonRef.current)}
        >
          <EllipsisOutlined aria-hidden="true" />
          <span>更多</span>
        </button>
      </nav>

      <KnowledgeBaseModal
        open={kbModalOpen}
        editing={editingKb}
        folders={folders}
        foldersStatus={foldersStatus}
        foldersError={foldersError}
        defaultFolderId={kbModalFolderId}
        onClose={() => {
          setKbModalOpen(false);
          setKbModalFolderId(null);
        }}
        onSaved={savedKnowledgeBase}
        onRetryFolders={() => void loadFolders()}
      />
      <ImportDrawer
        key={`import-${importContext.nonce}`}
        open={importOpen}
        knowledgeBase={activeKnowledgeBase}
        knowledgeBases={knowledgeBases}
        initialKbId={importContext.kbId}
        initialTopicId={importContext.topicId}
        initialTopicName={importContext.topicName}
        onClose={() => setImportOpen(false)}
        onImported={refreshData}
        onOpenTemplates={() => {
          setImportOpen(false);
          changeView("templates");
        }}
        onKnowledgeBaseUpdated={mergeKnowledgeBase}
      />
      <ContentDetailDrawer
        key={selectedContentId}
        contentId={selectedContentId}
        onClose={() => setSelectedContentId(null)}
        onDeleted={refreshData}
        onUpdated={refreshData}
      />
      <Modal
        open={onboardingOpen}
        title={null}
        footer={null}
        closable={false}
        maskClosable={false}
        centered
        width={680}
        className="onboarding-modal"
        onCancel={() => finishOnboarding(false)}
      >
        <span className="onboarding-mark">
          <BulbOutlined />
        </span>
        <h2>欢迎来到 KnowFlow</h2>
        <p>用三步建立你的知识库。</p>
        <div className="onboarding-steps">
          <article>
            <strong>01</strong>
            <span>
              <b>创建知识库</b>为一个长期关注的主题留出空间。
            </span>
          </article>
          <article>
            <strong>02</strong>
            <span>
              <b>添加资料</b>保存后 AI 会先提炼摘要与知识点。
            </span>
          </article>
          <article>
            <strong>03</strong>
            <span>
              <b>建立知识脉络</b>
              <BranchesOutlined /> 在知识脉络页主动生成结构，预览并确认后再浏览或提问。
            </span>
          </article>
        </div>
        <div className="onboarding-interests">
          <strong>你主要想整理什么？（可选）</strong>
          <p>
            可多选，仅用于在总结模板库标记相关场景；不选也能直接开始，不会强制填写画像，也不会自动调用模型。
          </p>
          <div
            className="onboarding-interest-options"
            role="group"
            aria-label="可选：你主要想整理什么"
          >
            {TEMPLATE_SCENARIOS.map((scenario) => {
              const selected = onboardingInterests.includes(scenario.key);
              return (
                <button
                  type="button"
                  key={scenario.key}
                  className={`onboarding-interest-option ${selected ? "selected" : ""}`}
                  aria-pressed={selected}
                  onClick={() =>
                    setOnboardingInterests((current) =>
                      current.includes(scenario.key)
                        ? current.filter((key) => key !== scenario.key)
                        : [...current, scenario.key],
                    )
                  }
                >
                  {scenario.name}
                </button>
              );
            })}
          </div>
        </div>
        <div className="onboarding-actions">
          <Button size="large" onClick={() => finishOnboarding(false)}>
            跳过引导
          </Button>
          <Button
            type="primary"
            size="large"
            onClick={() => {
              finishOnboarding(true);
              if (!knowledgeBases.length) openCreateKb();
            }}
          >
            {knowledgeBases.length ? "开始探索" : "创建你的第一个知识库"}
          </Button>
        </div>
      </Modal>
    </main>
  );
}
