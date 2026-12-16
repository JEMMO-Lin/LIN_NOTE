"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppstoreOutlined,
  BulbOutlined,
  BranchesOutlined,
  DeleteOutlined,
  DownOutlined,
  EditOutlined,
  EllipsisOutlined,
  FileTextOutlined,
  FolderOutlined,
  FormOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MessageOutlined,
  PlusOutlined,
  ReadOutlined,
  SearchOutlined,
  SettingOutlined,
  SwapOutlined,
  DownloadOutlined,
} from "@ant-design/icons";
import {
  Avatar,
  Button,
  Dropdown,
  Input,
  Tooltip,
  type InputRef,
} from "antd";

import type { Folder } from "@/services/api";
import type { KnowledgeBase, User } from "@/types";

export type WorkspaceView =
  | "libraries"
  | "overview"
  | "materials"
  | "search"
  | "knowledge"
  | "ask"
  | "templates"
  | "wiki"
  | "settings"
  | "export";

type Props = {
  collapsed: boolean;
  mobileOpen: boolean;
  user: User | null;
  activeView: WorkspaceView;
  knowledgeBases: KnowledgeBase[];
  folders: Folder[];
  libraryStatus: "loading" | "success" | "error";
  libraryError: string | null;
  foldersStatus: "loading" | "success" | "error";
  foldersError: string | null;
  activeKnowledgeBaseId: string | null;
  onCollapse: () => void;
  onCloseMobile: () => void;
  onViewChange: (view: WorkspaceView) => void;
  onKnowledgeBaseChange: (id: string) => void;
  onImport: () => void;
  onRetryLibraries: () => void;
  onRetryFolders: () => void;
  onCreateKnowledgeBase: () => void;
  onEditKnowledgeBase: (item: KnowledgeBase) => void;
  onDeleteKnowledgeBase: (item: KnowledgeBase) => void;
  onSignOut: () => void;
};

const colorClasses = ["sage", "sky", "peach", "lilac", "butter"];
const RECENT_LIMIT = 5;
const RECENT_STORAGE_PREFIX = "knowflow-recent-kbs:";

const libraryNavigation = [
  { view: "overview", label: "概览", icon: <AppstoreOutlined /> },
  { view: "materials", label: "我的资料", icon: <FileTextOutlined /> },
  { view: "knowledge", label: "知识脉络", icon: <BranchesOutlined /> },
  { view: "ask", label: "AI 问答", icon: <MessageOutlined /> },
  { view: "wiki", label: "精选问答", icon: <ReadOutlined /> },
] satisfies Array<{
  view: WorkspaceView;
  label: string;
  icon: React.ReactNode;
}>;

const globalNavigation = [
  { view: "libraries", label: "我的空间", icon: <AppstoreOutlined /> },
  { view: "templates", label: "总结模板", icon: <FormOutlined /> },
  { view: "export", label: "数据导出", icon: <DownloadOutlined /> },
] satisfies Array<{
  view: WorkspaceView;
  label: string;
  icon: React.ReactNode;
}>;

function readRecentLibraries(
  storageKey: string | null,
  knowledgeBases: KnowledgeBase[],
) {
  if (!storageKey || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const validIds = new Set(knowledgeBases.map((kb) => kb.id));
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of parsed) {
      if (typeof value !== "string" || !validIds.has(value)) continue;
      if (seen.has(value)) continue;
      seen.add(value);
      result.push(value);
      if (result.length >= RECENT_LIMIT) break;
    }
    return result;
  } catch {
    return [];
  }
}

export function Sidebar({
  collapsed: desktopCollapsed,
  mobileOpen,
  user,
  activeView,
  knowledgeBases,
  folders,
  libraryStatus,
  libraryError,
  foldersStatus,
  foldersError,
  activeKnowledgeBaseId,
  onCollapse,
  onCloseMobile,
  onViewChange,
  onKnowledgeBaseChange,
  onImport,
  onRetryLibraries,
  onRetryFolders,
  onCreateKnowledgeBase,
  onEditKnowledgeBase,
  onDeleteKnowledgeBase,
  onSignOut,
}: Props) {
  const collapsed = desktopCollapsed && !mobileOpen;
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<InputRef>(null);
  const switcherRef = useRef<HTMLDivElement>(null);
  const storageKey = user?.id ? `${RECENT_STORAGE_PREFIX}${user.id}` : null;
  const activeKnowledgeBase =
    knowledgeBases.find((kb) => kb.id === activeKnowledgeBaseId) || null;

  useEffect(() => {
    if (!mobileOpen) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseMobile();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [mobileOpen, onCloseMobile]);

  useEffect(() => {
    const task = window.setTimeout(() => {
      setRecentIds(readRecentLibraries(storageKey, knowledgeBases));
    }, 0);
    return () => window.clearTimeout(task);
  }, [knowledgeBases, storageKey]);

  useEffect(() => {
    if (!storageKey || !activeKnowledgeBaseId) return;
    if (!knowledgeBases.some((kb) => kb.id === activeKnowledgeBaseId)) return;
    const stored = readRecentLibraries(storageKey, knowledgeBases);
    const next = [
      activeKnowledgeBaseId,
      ...stored.filter((id) => id !== activeKnowledgeBaseId),
    ].slice(0, RECENT_LIMIT);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Storage can be unavailable in private browsing; the switcher still works.
    }
    const task = window.setTimeout(() => setRecentIds(next), 0);
    return () => window.clearTimeout(task);
  }, [activeKnowledgeBaseId, knowledgeBases, storageKey]);

  useEffect(() => {
    if (!switcherOpen || collapsed) return;
    const task = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(task);
  }, [switcherOpen, collapsed]);

  useEffect(() => {
    if (mobileOpen) return;
    const task = window.setTimeout(() => setSwitcherOpen(false), 0);
    return () => window.clearTimeout(task);
  }, [mobileOpen]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!switcherRef.current || !target) return;
      if (switcherRef.current.contains(target)) return;
      if (target.closest(".ant-dropdown")) return;
      setSwitcherOpen(false);
      setQuery("");
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [switcherOpen]);

  useEffect(() => {
    const closeOnShortcut = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k"
      ) {
        setSwitcherOpen(false);
        setQuery("");
      }
    };
    window.addEventListener("keydown", closeOnShortcut);
    return () => window.removeEventListener("keydown", closeOnShortcut);
  }, []);

  const closeSwitcher = (restoreFocus: boolean) => {
    setSwitcherOpen(false);
    setQuery("");
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const changeView = (view: WorkspaceView) => {
    closeSwitcher(false);
    onViewChange(view);
    onCloseMobile();
  };

  const selectKnowledgeBase = (id: string) => {
    onKnowledgeBaseChange(id);
    setSwitcherOpen(false);
    setQuery("");
    onCloseMobile();
    if (!mobileOpen) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const toggleSwitcher = () => {
    if (collapsed) {
      onCollapse();
      setSwitcherOpen(true);
      return;
    }
    if (switcherOpen) {
      closeSwitcher(false);
      return;
    }
    setSwitcherOpen(true);
  };

  const openCreateKnowledgeBase = () => {
    setSwitcherOpen(false);
    setQuery("");
    onCloseMobile();
    onCreateKnowledgeBase();
  };

  const handleAddAction = () => {
    setSwitcherOpen(false);
    setQuery("");
    if (activeKnowledgeBase) {
      onCloseMobile();
      onImport();
      return;
    }
    if (libraryStatus === "success") {
      onCloseMobile();
      onCreateKnowledgeBase();
      return;
    }
    if (libraryStatus === "error") onRetryLibraries();
  };

  const normalizedQuery = query.trim().toLowerCase();
  const recentLibraries = recentIds
    .filter((id) => id !== activeKnowledgeBaseId)
    .map((id) => knowledgeBases.find((kb) => kb.id === id))
    .filter((kb): kb is KnowledgeBase => Boolean(kb))
    .slice(0, RECENT_LIMIT);
  const knownFolderIds = new Set(folders.map((folder) => folder.id));
  const sortedFolders = useMemo(
    () =>
      [...folders].sort(
        (left, right) =>
          left.position - right.position || left.name.localeCompare(right.name),
      ),
    [folders],
  );
  const matchesQuery = (kb: KnowledgeBase) =>
    !normalizedQuery || kb.name.toLowerCase().includes(normalizedQuery);
  const folderGroups = sortedFolders
    .map((folder) => ({
      id: folder.id,
      name: folder.name,
      libraries: knowledgeBases.filter(
        (kb) => kb.folder_id === folder.id && matchesQuery(kb),
      ),
    }))
    .filter((group) => !normalizedQuery || group.libraries.length > 0);
  const ungroupedLibraries = knowledgeBases.filter(
    (kb) =>
      (!kb.folder_id || !knownFolderIds.has(kb.folder_id)) && matchesQuery(kb),
  );
  const matchCount =
    folderGroups.reduce((total, group) => total + group.libraries.length, 0) +
    ungroupedLibraries.length;

  const colorFor = (id: string) => {
    const index = Math.max(
      0,
      knowledgeBases.findIndex((kb) => kb.id === id),
    );
    return colorClasses[index % colorClasses.length];
  };

  const renderLibraryRow = (kb: KnowledgeBase) => {
    const active = kb.id === activeKnowledgeBaseId;
    return (
      <div
        className={`kb-switcher-row ${active ? "active" : ""}`}
        key={kb.id}
      >
        <button
          type="button"
          className={`kb-switcher-item ${active ? "active" : ""}`}
          aria-label={kb.name}
          aria-current={active ? "true" : undefined}
          title={kb.name}
          onClick={() => selectKnowledgeBase(kb.id)}
        >
          <span className={`kb-color-dot ${colorFor(kb.id)}`} />
          <span className="kb-switcher-item-name">{kb.name}</span>
          {active && <span className="kb-switcher-current">当前</span>}
        </button>
        <Dropdown
          trigger={["click"]}
          menu={{
            items: [
              {
                key: "edit",
                label: "编辑",
                icon: <EditOutlined />,
                onClick: () => {
                  closeSwitcher(false);
                  onCloseMobile();
                  onEditKnowledgeBase(kb);
                },
              },
              {
                key: "delete",
                label: "删除",
                icon: <DeleteOutlined />,
                danger: true,
                onClick: () => {
                  closeSwitcher(false);
                  onCloseMobile();
                  onDeleteKnowledgeBase(kb);
                },
              },
            ],
          }}
        >
          <Button
            type="text"
            size="small"
            className="kb-switcher-more"
            aria-label={`管理知识库 ${kb.name}`}
            icon={<EllipsisOutlined />}
          />
        </Dropdown>
      </div>
    );
  };

  const renderGroups = () => (
    <>
      {folderGroups.map((group) => (
        <section
          className="kb-switcher-group"
          aria-label={`文件夹 ${group.name}`}
          key={group.id}
        >
          <div className="kb-switcher-group-title">
            <FolderOutlined />
            <span>{group.name}</span>
          </div>
          {group.libraries.length ? (
            group.libraries.map(renderLibraryRow)
          ) : (
            <div className="kb-switcher-group-empty">暂无知识库</div>
          )}
        </section>
      ))}
      {ungroupedLibraries.length > 0 && (
        <section className="kb-switcher-group" aria-label="未分组">
          <div className="kb-switcher-group-title">
            <span>未分组</span>
          </div>
          {ungroupedLibraries.map(renderLibraryRow)}
        </section>
      )}
    </>
  );

  const libraryTriggerLabel = activeKnowledgeBase?.name
    ? activeKnowledgeBase.name
    : libraryStatus === "error"
      ? "知识库读取失败"
      : libraryStatus === "loading"
        ? "正在读取知识库…"
        : "还没有知识库";
  const switcherAriaLabel = activeKnowledgeBase
    ? `切换知识库：${activeKnowledgeBase.name}`
    : libraryStatus === "error"
      ? "切换知识库：知识库读取失败"
      : libraryStatus === "loading"
        ? "切换知识库：正在读取知识库"
        : "切换知识库：还没有知识库";
  const switcherTrigger = (
    <button
      ref={triggerRef}
      type="button"
      className="kb-switcher-trigger"
      aria-label={switcherAriaLabel}
      aria-expanded={collapsed ? undefined : switcherOpen}
      aria-controls={switcherOpen && !collapsed ? "kb-switcher-panel" : undefined}
      onClick={toggleSwitcher}
    >
      {collapsed ? (
        <span className="kb-switcher-mark">
          <FolderOutlined />
        </span>
      ) : (
        <>
          <span className="kb-switcher-mark">
            <FolderOutlined />
          </span>
          <span className="kb-switcher-copy">
            <small>当前知识库</small>
            <strong>{libraryTriggerLabel}</strong>
          </span>
          <DownOutlined
            className={`kb-switcher-chevron ${switcherOpen ? "is-open" : ""}`}
          />
        </>
      )}
    </button>
  );

  const addButtonLabel = activeKnowledgeBase
    ? "添加资料"
    : libraryStatus === "success"
      ? "创建知识库"
      : libraryStatus === "error"
        ? "重试读取知识库"
        : "正在读取知识库";
  const addButton = (
    <Button
      type="primary"
      block={!collapsed}
      className="sidebar-add-material"
      aria-label={addButtonLabel}
      icon={<PlusOutlined />}
      disabled={!activeKnowledgeBase && libraryStatus === "loading"}
      onClick={handleAddAction}
    >
      {!collapsed && addButtonLabel}
    </Button>
  );

  return (
    <>
      {mobileOpen && (
        <button
          aria-label="关闭侧栏遮罩"
          className="sidebar-scrim"
          onClick={onCloseMobile}
        />
      )}
      <aside
        id="workspace-sidebar"
        aria-label="工作区导航"
        className={[
          "workspace-sidebar",
          collapsed ? "is-collapsed" : "",
          mobileOpen ? "is-mobile-open" : "",
        ].join(" ")}
      >
        <div className="sidebar-fixed-header">
        <div className="sidebar-brand-row">
          <div className="sidebar-brand">
            <span className="brand-mark">
              <BulbOutlined />
            </span>
            {!collapsed && <span>KnowFlow</span>}
          </div>
          <Tooltip
            title={
              mobileOpen ? "关闭侧栏" : collapsed ? "展开侧栏" : "收起侧栏"
            }
            placement="right"
          >
            <Button
              type="text"
              className="collapse-button"
              aria-label={
                mobileOpen ? "关闭侧栏" : collapsed ? "展开侧栏" : "收起侧栏"
              }
              aria-expanded={!collapsed}
              icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={mobileOpen ? onCloseMobile : onCollapse}
            />
          </Tooltip>
        </div>

        <div
          className="kb-switcher"
          ref={switcherRef}
          onKeyDown={(event) => {
            if (event.key === "Escape" && switcherOpen) {
              event.stopPropagation();
              event.preventDefault();
              closeSwitcher(true);
            }
          }}
        >
          {collapsed ? (
            <Tooltip title={switcherAriaLabel} placement="right">
              {switcherTrigger}
            </Tooltip>
          ) : (
            switcherTrigger
          )}
          {!collapsed && switcherOpen && (
            <div
              id="kb-switcher-panel"
              className="kb-switcher-panel"
              role="dialog"
              aria-label="切换知识库"
            >
              {knowledgeBases.length === 0 ? (
                libraryStatus === "error" ? (
                  <div className="kb-switcher-empty" role="alert">
                    <p>
                      知识库读取失败
                      {libraryError ? `：${libraryError}` : ""}
                    </p>
                    <Button
                      type="primary"
                      aria-label="重试读取知识库"
                      onClick={onRetryLibraries}
                    >
                      重试读取知识库
                    </Button>
                  </div>
                ) : libraryStatus === "loading" ? (
                  <div className="kb-switcher-empty" role="status">
                    <p>正在读取知识库…</p>
                  </div>
                ) : (
                  <div className="kb-switcher-empty">
                    <p>还没有知识库，创建一个开始积累。</p>
                    <Button
                      type="primary"
                      aria-label="创建你的第一个知识库"
                      icon={<PlusOutlined />}
                      onClick={openCreateKnowledgeBase}
                    >
                      创建你的第一个知识库
                    </Button>
                  </div>
                )
              ) : (
                <>
                  <Input
                    ref={searchRef}
                    allowClear
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    prefix={<SearchOutlined />}
                    placeholder="按库名搜索"
                    aria-label="按库名搜索知识库"
                    className="kb-switcher-search"
                  />
                  {foldersStatus === "error" && (
                    <div
                      className="kb-switcher-notice is-error"
                      role="alert"
                      title={foldersError || undefined}
                    >
                      <span>文件夹分组加载失败，仍可直接切换知识库。</span>
                      <Button
                        type="link"
                        size="small"
                        aria-label="重试文件夹分组"
                        onClick={onRetryFolders}
                      >
                        重试
                      </Button>
                    </div>
                  )}
                  {foldersStatus === "loading" && (
                    <div className="kb-switcher-notice" role="status">
                      正在读取文件夹分组…
                    </div>
                  )}
                  <div className="kb-switcher-scroll">
                    {normalizedQuery ? (
                      matchCount > 0 ? (
                        renderGroups()
                      ) : (
                        <div className="kb-switcher-no-match" role="status">
                          没有匹配的知识库
                        </div>
                      )
                    ) : (
                      <>
                        {recentLibraries.length > 0 && (
                          <section
                            className="kb-switcher-group"
                            aria-label="最近访问"
                          >
                            <div className="kb-switcher-group-title">
                              <span>最近访问</span>
                            </div>
                            {recentLibraries.map(renderLibraryRow)}
                          </section>
                        )}
                        {renderGroups()}
                      </>
                    )}
                  </div>
                  <div className="kb-switcher-footer">
                    <Button
                      type="text"
                      size="small"
                      aria-label="新建知识库"
                      icon={<PlusOutlined />}
                      onClick={openCreateKnowledgeBase}
                    >
                      新建知识库
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className={`sidebar-add-row ${collapsed ? "is-collapsed" : ""}`}>
          {collapsed ? (
            <Tooltip title={addButtonLabel} placement="right">
              {addButton}
            </Tooltip>
          ) : (
            addButton
          )}
        </div>
        </div>

        <nav className="main-nav sidebar-library-nav" aria-label="当前库功能">
          {libraryNavigation.map((item) => (
            <SidebarNavItem
              key={item.view}
              collapsed={collapsed}
              active={activeView === item.view}
              icon={item.icon}
              label={item.label}
              onClick={() => changeView(item.view)}
            />
          ))}
        </nav>

        <div className="sidebar-divider" />

        <nav className="main-nav sidebar-global-nav" aria-label="全局功能">
          {globalNavigation.map((item) => (
            <SidebarNavItem
              key={item.view}
              collapsed={collapsed}
              active={activeView === item.view}
              icon={item.icon}
              label={item.label}
              onClick={() => changeView(item.view)}
            />
          ))}
        </nav>

        <div className="sidebar-flex-spacer" />

        <div className="sidebar-bottom">
          <SidebarNavItem
            collapsed={collapsed}
            active={activeView === "settings"}
            icon={<SettingOutlined />}
            label="设置"
            onClick={() => changeView("settings")}
          />
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                {
                  key: "switch",
                  icon: <SwapOutlined />,
                  label: "切换账号",
                  onClick: onSignOut,
                },
                {
                  key: "logout",
                  icon: <LogoutOutlined />,
                  label: "退出登录",
                  onClick: onSignOut,
                },
              ],
            }}
          >
            <button className="sidebar-profile" aria-label="账户菜单">
              <Avatar
                className="profile-avatar"
                src={user?.avatar || undefined}
              >
                {user?.username?.[0] || "K"}
              </Avatar>
              {!collapsed && (
                <span className="profile-copy">
                  <strong>{user?.username || "我的知识空间"}</strong>
                  <small>本地私有空间</small>
                </span>
              )}
            </button>
          </Dropdown>
        </div>
      </aside>
    </>
  );
}

function SidebarNavItem({
  collapsed,
  active,
  icon,
  label,
  shortcut,
  onClick,
}: {
  collapsed: boolean;
  active: boolean;
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}) {
  const button = (
    <button
      aria-label={label}
      aria-current={active ? "page" : undefined}
      className={`sidebar-nav-item ${active ? "active" : ""}`}
      onClick={onClick}
    >
      <span className="nav-icon">{icon}</span>
      {!collapsed && (
        <>
          <span>{label}</span>
          {shortcut && <kbd>{shortcut}</kbd>}
        </>
      )}
    </button>
  );
  return collapsed ? (
    <Tooltip title={label} placement="right">
      {button}
    </Tooltip>
  ) : (
    button
  );
}
