"use client";
import { useMemo, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  DownOutlined,
  FolderOutlined,
  PlusOutlined,
  RightOutlined,
} from "@ant-design/icons";
import {
  ApiError,
  folderApi,
  knowledgeBaseApi,
  type Folder,
} from "@/services/api";
import type { KnowledgeBase } from "@/types";

export function LibrarySpace({
  knowledgeBases,
  folders,
  foldersStatus,
  foldersError,
  onFoldersChange,
  onFolderCreated,
  onRetryFolders,
  onRefresh,
  onKnowledgeBaseUpdated,
  onCreate,
  onEnter,
}: {
  knowledgeBases: KnowledgeBase[];
  folders: Folder[];
  foldersStatus: "loading" | "success" | "error";
  foldersError: string | null;
  onFoldersChange: (
    updater: Folder[] | ((current: Folder[]) => Folder[]),
  ) => void;
  onFolderCreated: (folder: Folder) => void;
  onRetryFolders: () => void;
  onRefresh: () => void;
  onKnowledgeBaseUpdated: (item: KnowledgeBase) => void;
  onCreate: (folderId?: string | null) => void;
  onEnter: (id: string) => void;
}) {
  const { message } = App.useApp();
  const [editing, setEditing] = useState<Folder | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [collapsedGroups, setCollapsedGroups] = useState<
    Record<string, boolean>
  >({});
  const [form] = Form.useForm();
  const foldersComplete = foldersStatus === "success";
  const orderedFolders = useMemo(
    () =>
      [...folders].sort(
        (left, right) =>
          left.position - right.position || left.name.localeCompare(right.name),
      ),
    [folders],
  );
  const knownFolderIds = new Set(orderedFolders.map((folder) => folder.id));
  const ungroupedLibraries = knowledgeBases.filter(
    (kb) => !kb.folder_id || !knownFolderIds.has(kb.folder_id),
  );
  const groups = [
    ...orderedFolders.map((folder) => ({
      key: `folder-${folder.id}`,
      folder,
      libraries: knowledgeBases.filter((kb) => kb.folder_id === folder.id),
    })),
    {
      key: "ungrouped",
      folder: null,
      libraries: ungroupedLibraries,
    },
  ];
  const toggleGroup = (key: string) => {
    setCollapsedGroups((current) => ({
      ...current,
      [key]: !current[key],
    }));
  };
  const edit = (folder?: Folder) => {
    setEditing(folder || null);
    form.setFieldsValue(
      folder || {
        name: "",
        position: orderedFolders.length,
        auto_classify: false,
      },
    );
    setOpen(true);
  };
  const save = async () => {
    if (saving || savingRef.current) return;
    savingRef.current = true;
    let values: {
      name: string;
      position: number;
      auto_classify: boolean;
    };
    try {
      values = await form.validateFields();
    } catch {
      savingRef.current = false;
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const result = await folderApi.update(editing.id, {
          ...values,
          expected_version: editing.version,
        });
        onFoldersChange((current) =>
          current.map((item) =>
            item.id === result.data.id ? result.data : item,
          ),
        );
      } else {
        const result = await folderApi.create(values);
        onFolderCreated(result.data);
      }
      setOpen(false);
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "保存失败");
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  };
  const move = async (kb: KnowledgeBase, folderId?: string) => {
    try {
      const result = await knowledgeBaseApi.update(kb.id, {
        folder_id: folderId || null,
        expected_version: kb.version,
      });
      if (result.data) {
        onKnowledgeBaseUpdated({ ...kb, ...result.data });
      }
      onRefresh();
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "移动失败");
      onRefresh();
    }
  };
  const removeFolder = async (folder: Folder) => {
    try {
      await folderApi.remove(folder.id, folder.version);
      onFoldersChange((current) =>
        current.filter((item) => item.id !== folder.id),
      );
      onRefresh();
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "删除失败");
    }
  };

  return (
    <section className="templates-view space-view view-enter">
      <div className="space-heading">
        <div>
          <Typography.Title>我的空间</Typography.Title>
          <p>
            文件夹独立分区，可折叠查看当前库数；空文件夹也能直接创建知识库。移动或删除文件夹保留资料与已确认关联。
          </p>
        </div>
        <Space wrap className="space-toolbar-actions">
          <Button
            type="primary"
            aria-label="新建知识库"
            icon={<PlusOutlined />}
            onClick={() => onCreate(null)}
          >
            新建知识库
          </Button>
          <Button onClick={() => edit()}>新建文件夹</Button>
        </Space>
      </div>
      {foldersStatus === "error" && (
        <Alert
          className="space-folder-alert"
          type="warning"
          showIcon
          message="文件夹分组加载失败"
          description={
            foldersError ||
            "知识库仍可进入和移动；可重试读取文件夹分组。"
          }
          action={
            <Button size="small" onClick={onRetryFolders}>
              重试
            </Button>
          }
        />
      )}
      <div className="space-folder-list">
        {groups.map(({ key, folder, libraries }) => {
          const collapsed = Boolean(collapsedGroups[key]);
          const groupLabel = folder ? `文件夹 ${folder.name}` : "未分组";
          const bodyId = `space-group-${key}`;
          const toggleLabel = folder
            ? `${collapsed ? "展开" : "折叠"}文件夹 ${folder.name}`
            : `${collapsed ? "展开" : "折叠"}未分组`;
          const createLabel = folder
            ? `在文件夹「${folder.name}」新建知识库`
            : "在未分组新建知识库";
          return (
            <section
              key={key}
              className={`space-folder-section ${folder ? "" : "is-ungrouped"} ${collapsed ? "is-collapsed" : ""}`}
              aria-label={groupLabel}
            >
              <div className="space-folder-header">
                <div className="space-folder-identity">
                  <Button
                    type="text"
                    shape="circle"
                    className="space-folder-toggle"
                    aria-label={toggleLabel}
                    aria-expanded={!collapsed}
                    aria-controls={bodyId}
                    icon={
                      collapsed ? <RightOutlined /> : <DownOutlined />
                    }
                    onClick={() => toggleGroup(key)}
                  />
                  <span className="space-folder-mark" aria-hidden="true">
                    <FolderOutlined />
                  </span>
                  <div className="space-folder-title">
                    <Typography.Title level={3}>
                      {folder?.name || "未分组"}
                    </Typography.Title>
                    <div className="space-folder-meta">
                      <Tag className="space-count-tag">
                        {libraries.length} 个知识库
                      </Tag>
                      {folder && (
                        <Tag
                          bordered={false}
                          className={`space-auto-classify-tag ${folder.auto_classify ? "is-on" : "is-off"}`}
                        >
                          {folder.auto_classify
                            ? "允许自动跨库归类"
                            : "自动跨库归类关闭"}
                        </Tag>
                      )}
                    </div>
                  </div>
                </div>
                <div className="space-folder-actions">
                  <Button
                    type="primary"
                    ghost
                    icon={<PlusOutlined />}
                    aria-label={createLabel}
                    title={
                      foldersComplete
                        ? createLabel
                        : "文件夹分组尚未完整加载，请先重试读取"
                    }
                    disabled={!foldersComplete}
                    onClick={() => onCreate(folder?.id ?? null)}
                  >
                    新建知识库
                  </Button>
                  {folder && (
                    <>
                      <Button onClick={() => edit(folder)}>编辑文件夹</Button>
                      <Popconfirm
                        okText="删除"
                        cancelText="保留"
                        title="删除文件夹？知识库将移到未分组。"
                        onConfirm={() => removeFolder(folder)}
                      >
                        <Button danger>删除文件夹</Button>
                      </Popconfirm>
                    </>
                  )}
                </div>
              </div>
              <div
                id={bodyId}
                className="space-folder-body"
                hidden={collapsed}
              >
                {libraries.length > 0 ? (
                  <div className="space-library-grid">
                    {libraries.map((kb) => (
                      <article key={kb.id} className="space-library-card">
                        <div className="space-library-card-header">
                          <span
                            className="space-library-mark"
                            aria-hidden="true"
                          >
                            <FolderOutlined />
                          </span>
                          <div className="space-library-card-title">
                            <h3>{kb.name}</h3>
                            {kb.category && (
                              <Tag bordered={false}>{kb.category}</Tag>
                            )}
                          </div>
                        </div>
                        <p>{kb.description || "持续积累主题知识"}</p>
                        <div className="space-library-card-controls">
                          <Select
                            aria-label={`移动知识库 ${kb.name}`}
                            value={
                              kb.folder_id && knownFolderIds.has(kb.folder_id)
                                ? kb.folder_id
                                : undefined
                            }
                            allowClear
                            placeholder="未分组"
                            onChange={(value) => void move(kb, value)}
                            options={orderedFolders.map((item) => ({
                              value: item.id,
                              label: item.name,
                            }))}
                          />
                          <Button onClick={() => onEnter(kb.id)}>
                            进入知识库
                          </Button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="space-folder-empty">
                    <strong>还没有知识库</strong>
                    <p>
                      {folder
                        ? `可以直接在「${folder.name}」中创建第一个知识库。`
                        : "未分组中还没有知识库，可点击“新建知识库”并选择“未分组”。"}
                    </p>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <Modal
        okText="保存文件夹"
        cancelText="取消"
        title={editing ? "编辑文件夹" : "新建文件夹"}
        open={open}
        onCancel={() => {
          if (!savingRef.current) setOpen(false);
        }}
        onOk={save}
        confirmLoading={saving}
        forceRender
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label="文件夹名称"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input aria-label="文件夹名称" maxLength={100} />
          </Form.Item>
          <Form.Item name="position" label="排序（较小值在前）">
            <InputNumber min={0} />
          </Form.Item>
          <Alert
            type="warning"
            message="开启后允许同一用户、同一文件夹内的知识库自动建立知识点关联"
            description="不移动原始资料；含糊位置和新增章节仍需确认。关闭后仅停止后续自动关联，保留已确认关系。"
          />
          <Form.Item name="auto_classify" valuePropName="checked">
            <Checkbox>允许自动跨库归类（默认关闭）</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
