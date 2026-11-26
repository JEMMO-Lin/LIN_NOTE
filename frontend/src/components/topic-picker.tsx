"use client";

import { useCallback, useEffect, useState } from "react";
import { App, Button, Form, Input, Modal, TreeSelect } from "antd";
import { ApiError, topicApi, type TopicTree } from "@/services/api";

type Props = {
  kbId: string;
  value?: string | null;
  onChange?: (value: string | null) => void;
  onVersion?: (version: number) => void;
  disabled?: boolean;
};

export function TopicPicker({
  kbId,
  value,
  onChange,
  onVersion,
  disabled,
}: Props) {
  const { message } = App.useApp();
  const [tree, setTree] = useState<TopicTree | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<{
    name: string;
    description: string;
    parent_id?: string;
  }>();
  const [revision, setRevision] = useState(0);
  const report = useCallback(
    (error: unknown) =>
      message.error(error instanceof ApiError ? error.message : "章节加载失败"),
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
    if (tree) onVersion?.(tree.version);
  }, [onVersion, tree]);
  const options =
    tree?.nodes.map((node) => ({
      id: node.id,
      pId: node.parent_id || undefined,
      value: node.id,
      title: node.name,
    })) || [];
  const create = async () => {
    if (!tree) return;
    try {
      const values = await form.validateFields();
      setSaving(true);
      const result = await topicApi.create(kbId, {
        name: values.name.trim(),
        description: values.description || "",
        parent_id: values.parent_id || null,
        expected_version: tree.version,
      });
      setTree({
        ...tree,
        version: tree.version + 1,
        nodes: [...tree.nodes, result.data],
      });
      onChange?.(result.data.id);
      setOpen(false);
    } catch (error) {
      if (error instanceof ApiError) {
        report(error);
        setRevision((value) => value + 1);
      }
    } finally {
      setSaving(false);
    }
  };
  return (
    <div>
      <TreeSelect
        aria-label="收藏章节"
        treeDataSimpleMode
        treeData={options}
        value={value || undefined}
        allowClear
        disabled={disabled || !tree}
        style={{ width: "100%" }}
        onChange={(value) => onChange?.(value || null)}
        placeholder="AI 建议（先保存为未归类）"
      />
      <Button
        type="link"
        disabled={disabled || !tree}
        onClick={() => {
          form.resetFields();
          setOpen(true);
        }}
      >
        新建章节
      </Button>
      <Modal
        open={open}
        title="新建收藏章节"
        onCancel={() => setOpen(false)}
        onOk={create}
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
            <TreeSelect treeDataSimpleMode treeData={options} allowClear />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}
