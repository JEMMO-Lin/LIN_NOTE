"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BulbOutlined,
  BranchesOutlined,
  MenuOutlined,
  PlusOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import { App, Button, Modal, Skeleton, Typography } from "antd";

import { ContentDetailDrawer } from "@/components/content-detail-drawer";
import { ImportDrawer } from "@/components/import-drawer";
import { KnowledgeBaseModal } from "@/components/knowledge-base-modal";
import { KnowledgeView, type AskDraft } from "@/components/knowledge-view";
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
} from "@/services/api";
import { useAppStore } from "@/stores/app-store";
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
  const closeMobileSidebar = useCallback(() => {
    setMobileSidebarOpen(false);
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 820px)").matches
    ) {
      window.requestAnimationFrame(() => mobileMenuButtonRef.current?.focus());
    }
  }, []);
  const [kbModalOpen, setKbModalOpen] = useState(false);
  const [editingKb, setEditingKb] = useState<KnowledgeBase | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedContentId, setSelectedContentId] = useState<string | null>(
    null,
  );
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [proposalRequest, setProposalRequest] = useState<{
    kbId: string;
    jobId: string;
    nonce: number;
  } | null>(null);
  const proposalRequestSeq = useRef(0);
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
      setOnboardingOpen(
        window.localStorage.getItem("knowflow-onboarding-done") !== "true",
      );
    }, 0);
    return () => window.clearTimeout(task);
  }, [hydrated, token]);

  const openCreateKb = () => {
    setEditingKb(null);
    setKbModalOpen(true);
  };

  const openEditKb = (item: KnowledgeBase) => {
    setEditingKb(item);
    setKbModalOpen(true);
  };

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
    setAskDraft(null);
    setView(nextView);
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const openAskWithSources = (sources: QuerySourceLabel[]) => {
    if (!sources.length) return;
    setSelectedContentId(null);
    setImportOpen(false);
    setProposalRequest(null);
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
    if (!libraryView) setView("overview");
    window.requestAnimationFrame(() =>
      window.scrollTo({ top: 0, behavior: "smooth" }),
    );
  };

  const activePageLabel = VIEW_LABELS[view];
  const isLibraryView = LIBRARY_VIEWS.includes(view);
  const topbarLibraryLabel = isLibraryView
    ? activeKnowledgeBase?.name || "未选择知识库"
    : "KnowFlow";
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
      className={`workspace ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}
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
        onImport={() => setImportOpen(true)}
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
            onClick={() => setMobileSidebarOpen(true)}
          />
          <div className="mobile-context">
            <small>{topbarLibraryLabel}</small>
            <strong>{activePageLabel}</strong>
          </div>
          <div className="mobile-header-actions">
            {activeKnowledgeBase && isLibraryView ? (
              <Button
                type="primary"
                shape="circle"
                size="small"
                aria-label="添加资料"
                icon={<PlusOutlined />}
                onClick={() => setImportOpen(true)}
              />
            ) : null}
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
                onClick={() => setImportOpen(true)}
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
                  onImport={() => setImportOpen(true)}
                  onCreateKnowledgeBase={openCreateKb}
                  onOpenContent={setSelectedContentId}
                  onRefresh={refreshData}
                  onViewMaterials={openMaterials}
                  onNavigate={changeView}
                  onOpenProposal={openProposalInKnowledge}
                />
              )}
              {view === "materials" && (
                <MaterialsView
                  key={`${activeKnowledgeBaseId}-${materialsPreset.nonce}`}
                  knowledgeBase={activeKnowledgeBase}
                  refreshKey={refreshKey}
                  initialStatus={materialsPreset.status}
                  onImport={() => setImportOpen(true)}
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
                  onImport={() => setImportOpen(true)}
                  onOpenWiki={() => changeView("wiki")}
                  openProposalRequest={
                    view === "knowledge" ? proposalRequest : null
                  }
                  askDraft={view === "ask" ? askDraft : null}
                />
              )}
              {view === "templates" && (
                <TemplatesView knowledgeBases={knowledgeBases} />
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
                  knowledgeBase={activeKnowledgeBase}
                />
              )}
            </>
          )}
        </div>
      </div>

      <KnowledgeBaseModal
        open={kbModalOpen}
        editing={editingKb}
        onClose={() => setKbModalOpen(false)}
        onSaved={savedKnowledgeBase}
      />
      <ImportDrawer
        open={importOpen}
        knowledgeBase={activeKnowledgeBase}
        knowledgeBases={knowledgeBases}
        onClose={() => setImportOpen(false)}
        onImported={refreshData}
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
        centered
        width={680}
        className="onboarding-modal"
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
        <Button
          type="primary"
          size="large"
          onClick={() => {
            window.localStorage.setItem("knowflow-onboarding-done", "true");
            setOnboardingOpen(false);
            if (!knowledgeBases.length) openCreateKb();
          }}
        >
          {knowledgeBases.length ? "开始探索" : "创建你的第一个知识库"}
        </Button>
      </Modal>
    </main>
  );
}
