"use client";
import { useCallback, useEffect, useState } from "react";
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
  ApiError,
  folderApi,
  knowledgeBaseApi,
  type Folder,
} from "@/services/api";
import type { KnowledgeBase } from "@/types";

export function LibrarySpace({
  knowledgeBases,
  onRefresh,
  onCreate,
  onEnter,
}: {
  knowledgeBases: KnowledgeBase[];
  onRefresh: () => void;
  onCreate: () => void;
  onEnter: (id: string) => void;
}) {
  const { message } = App.useApp();
  const [folders, setFolders] = useState<Folder[]>([]);
  const [editing, setEditing] = useState<Folder | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const load = useCallback(async () => {
    try {
      setFolders((await folderApi.list()).data);
    } catch (error) {
      message.error(
        error instanceof ApiError ? error.message : "文件夹加载失败",
      );
    }
  }, [message]);
  useEffect(() => {
    let active = true;
    folderApi
      .list()
      .then((result) => {
        if (active) setFolders(result.data);
      })
      .catch(() => message.error("文件夹加载失败"));
    return () => {
      active = false;
    };
  }, [message]);
  const edit = (folder?: Folder) => {
    setEditing(folder || null);
    form.setFieldsValue(
      folder || { name: "", position: folders.length, auto_classify: false },
    );
    setOpen(true);
  };
  const save = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing)
        await folderApi.update(editing.id, {
          ...values,
          expected_version: editing.version,
        });
      else await folderApi.create(values);
      setOpen(false);
      await load();
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };
  const move = async (kb: KnowledgeBase, folderId?: string) => {
    try {
      await knowledgeBaseApi.update(kb.id, {
        folder_id: folderId || null,
        expected_version: kb.version,
      });
      onRefresh();
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "移动失败");
      onRefresh();
    }
  };
  return (
    <section className="templates-view view-enter">
      <Typography.Title>我的空间</Typography.Title>
      <p>单层文件夹组织知识库。移动或删除文件夹保留材料与已确认关联。</p>
      <Space>
        <Button onClick={onCreate}>新建知识库</Button>
        <Button onClick={() => edit()}>新建文件夹</Button>
      </Space>
      {[...folders, null].map((folder) => (
        <section key={folder?.id || "ungrouped"} style={{ marginTop: 24 }}>
          <Space wrap>
            <Typography.Title level={3}>
              {folder?.name || "未分组"}
            </Typography.Title>
            {folder && (
              <>
                <Tag>
                  {folder.auto_classify
                    ? "允许自动跨库归类"
                    : "自动跨库归类关闭"}
                </Tag>
                <Button onClick={() => edit(folder)}>编辑文件夹</Button>
                <Popconfirm
                  okText="删除"
                  cancelText="保留"
                  title="删除文件夹？知识库将移到未分组。"
                  onConfirm={async () => {
                    try {
                      await folderApi.remove(folder.id, folder.version);
                      await load();
                      onRefresh();
                    } catch (error) {
                      message.error(
                        error instanceof ApiError ? error.message : "删除失败",
                      );
                    }
                  }}
                >
                  <Button danger>删除文件夹</Button>
                </Popconfirm>
              </>
            )}
          </Space>
          <div className="template-grid">
            {knowledgeBases
              .filter((kb) => (kb.folder_id || null) === (folder?.id || null))
              .map((kb) => (
                <article key={kb.id} className="template-card">
                  <h3>{kb.name}</h3>
                  <p>{kb.description || "持续积累主题知识"}</p>
                  <Select
                    aria-label={`移动知识库 ${kb.name}`}
                    value={kb.folder_id || undefined}
                    allowClear
                    placeholder="未分组"
                    style={{ width: "100%", marginBottom: 12 }}
                    onChange={(value) => void move(kb, value)}
                    options={folders.map((item) => ({
                      value: item.id,
                      label: item.name,
                    }))}
                  />
                  <Button onClick={() => onEnter(kb.id)}>进入知识库</Button>
                </article>
              ))}
          </div>
        </section>
      ))}
      <Modal
        okText="保存文件夹"
        cancelText="取消"
        title={editing ? "编辑文件夹" : "新建文件夹"}
        open={open}
        onCancel={() => setOpen(false)}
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
            description="不移动原始材料；含糊位置和新增章节仍需确认。关闭后仅停止后续自动关联，保留已确认关系。"
          />
          <Form.Item name="auto_classify" valuePropName="checked">
            <Checkbox>允许自动跨库归类（默认关闭）</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
