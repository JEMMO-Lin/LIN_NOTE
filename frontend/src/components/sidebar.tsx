"use client";

import { useEffect } from "react";
import {
  AppstoreOutlined,
  BulbOutlined,
  BranchesOutlined,
  DeleteOutlined,
  EditOutlined,
  EllipsisOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PlusOutlined,
  SearchOutlined,
  SettingOutlined,
  FormOutlined,
  ReadOutlined,
  SwapOutlined,
  DownloadOutlined,
  MessageOutlined,
  FileTextOutlined,
} from "@ant-design/icons";
import { Avatar, Button, Dropdown, Tooltip } from "antd";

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
  activeKnowledgeBaseId: string | null;
  onCollapse: () => void;
  onCloseMobile: () => void;
  onViewChange: (view: WorkspaceView) => void;
  onKnowledgeBaseChange: (id: string) => void;
  onCreateKnowledgeBase: () => void;
  onEditKnowledgeBase: (item: KnowledgeBase) => void;
  onDeleteKnowledgeBase: (item: KnowledgeBase) => void;
  onSignOut: () => void;
};

const colorClasses = ["sage", "sky", "peach", "lilac", "butter"];
const navigation = [
  { view: "libraries", label: "我的空间", icon: <AppstoreOutlined /> },
  {
    view: "search",
    label: "搜索",
    icon: <SearchOutlined />,
    shortcut: "Ctrl / ⌘ K",
  },
  { view: "templates", label: "总结模板", icon: <FormOutlined /> },
  { view: "export", label: "数据导出", icon: <DownloadOutlined /> },
] satisfies Array<{
  view: WorkspaceView;
  label: string;
  icon: React.ReactNode;
  shortcut?: string;
}>;

export function Sidebar({
  collapsed: desktopCollapsed,
  mobileOpen,
  user,
  activeView,
  knowledgeBases,
  activeKnowledgeBaseId,
  onCollapse,
  onCloseMobile,
  onViewChange,
  onKnowledgeBaseChange,
  onCreateKnowledgeBase,
  onEditKnowledgeBase,
  onDeleteKnowledgeBase,
  onSignOut,
}: Props) {
  const collapsed = desktopCollapsed && !mobileOpen;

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

  const changeView = (view: WorkspaceView) => {
    onViewChange(view);
    onCloseMobile();
  };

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
        <nav className="main-nav">
          {navigation.map((item) => (
            <SidebarNavItem
              key={item.view}
              collapsed={collapsed}
              active={activeView === item.view}
              icon={item.icon}
              label={item.label}
              shortcut={item.shortcut}
              onClick={() => changeView(item.view)}
            />
          ))}
        </nav>
        {!collapsed && (
          <div className="sidebar-section-title">
            当前库 ·{" "}
            {knowledgeBases.find((kb) => kb.id === activeKnowledgeBaseId)
              ?.name || "未选择"}
          </div>
        )}
        <nav className="main-nav" aria-label="当前库功能">
          {(
            [
              { view: "overview", label: "概览", icon: <AppstoreOutlined /> },
              {
                view: "materials",
                label: "我的资料",
                icon: <FileTextOutlined />,
              },
              {
                view: "knowledge",
                label: "知识脉络",
                icon: <BranchesOutlined />,
              },
              { view: "ask", label: "AI 问答", icon: <MessageOutlined /> },
              { view: "wiki", label: "精选问答", icon: <ReadOutlined /> },
            ] as const
          ).map((item) => (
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
        <div className="kb-nav-section">
          {!collapsed ? (
            <div className="sidebar-section-title">
              <span>知识库</span>
              <Tooltip title="新建知识库">
                <Button
                  type="text"
                  size="small"
                  aria-label="新建知识库"
                  icon={<PlusOutlined />}
                  onClick={() => {
                    onCloseMobile();
                    onCreateKnowledgeBase();
                  }}
                />
              </Tooltip>
            </div>
          ) : (
            <Tooltip title="新建知识库" placement="right">
              <Button
                type="text"
                className="collapsed-add"
                aria-label="新建知识库"
                icon={<PlusOutlined />}
                onClick={onCreateKnowledgeBase}
              />
            </Tooltip>
          )}
          <div className="kb-list">
            {knowledgeBases.map((kb, index) => {
              const active = kb.id === activeKnowledgeBaseId;
              const button = (
                <button
                  className={`kb-nav-item ${active ? "active" : ""}`}
                  aria-label={kb.name}
                  aria-current={active ? "true" : undefined}
                  onClick={() => {
                    onKnowledgeBaseChange(kb.id);
                    onCloseMobile();
                  }}
                >
                  <span
                    className={`kb-color-dot ${colorClasses[index % colorClasses.length]}`}
                  />
                  {!collapsed && <span className="kb-nav-name">{kb.name}</span>}
                </button>
              );
              return (
                <div
                  className={`kb-nav-row ${active ? "active" : ""}`}
                  key={kb.id}
                >
                  {collapsed ? (
                    <Tooltip title={kb.name} placement="right">
                      {button}
                    </Tooltip>
                  ) : (
                    button
                  )}
                  {!collapsed && (
                    <Dropdown
                      trigger={["click"]}
                      menu={{
                        items: [
                          {
                            key: "edit",
                            label: "编辑",
                            icon: <EditOutlined />,
                            onClick: () => {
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
                        className="kb-more"
                        aria-label={`管理知识库 ${kb.name}`}
                        icon={<EllipsisOutlined />}
                      />
                    </Dropdown>
                  )}
                </div>
              );
            })}
          </div>
        </div>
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
