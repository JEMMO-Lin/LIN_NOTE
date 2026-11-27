"use client";
import { useCallback, useEffect, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  ApiError,
  userModelApi,
  type UserModels,
  type UserModelConfig,
  type UserModelDraft,
} from "@/services/api";

export function UserModelSettings() {
  const { message } = App.useApp();
  const [data, setData] = useState<UserModels>();
  const [editing, setEditing] = useState<UserModelConfig | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [form] = Form.useForm<UserModelDraft>();
  const report = useCallback(
    (error: unknown) =>
      message.error(
        error instanceof ApiError ? error.message : "模型配置操作失败",
      ),
    [message],
  );
  const load = useCallback(async () => {
    try {
      setData((await userModelApi.list()).data);
    } catch (error) {
      report(error);
    }
  }, [report]);
  useEffect(() => {
    let active = true;
    userModelApi
      .list()
      .then((result) => {
        if (active) setData(result.data);
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [report]);
  const act = async (id: string, task: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await task();
      await load();
      message.success("操作成功");
    } catch (error) {
      report(error);
    } finally {
      setBusy(undefined);
    }
  };
  const edit = (row?: UserModelConfig) => {
    setEditing(row || null);
    form.setFieldsValue(
      row
        ? { ...row, api_key: "", set_default: false }
        : {
            name: "",
            provider: "openai",
            model: "",
            base_url: "",
            api_key: "",
            enabled: true,
            set_default: true,
          },
    );
    setOpen(true);
  };
  const save = async () => {
    const values = await form.validateFields();
    setBusy("save");
    try {
      if (editing)
        await userModelApi.update(editing.id, {
          ...values,
          expected_version: editing.version,
        });
      else await userModelApi.create(values);
      setOpen(false);
      form.setFieldValue("api_key", "");
      await load();
    } catch (error) {
      report(error);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="settings-section">
      <Typography.Title level={3}>个人模型配置</Typography.Title>
      <Alert
        type="info"
        message="选择聊天模型来源"
        description="个人模型失败不会改用部署方付费模型。共享索引 embedding、网页解析仍使用部署配置，自带 Key 不代表完全本地运行。"
      />
      {!data ? (
        <Button onClick={load}>重新加载配置</Button>
      ) : (
        <>
          {!data.key_storage_available && (
            <Alert
              type="warning"
              message="管理员尚未配置 USER_MODEL_MASTER_KEY，暂时不能保存个人密钥"
            />
          )}
          <Select
            aria-label="聊天模型来源"
            style={{ width: "100%", margin: "16px 0" }}
            value={data.selected}
            disabled={!!busy}
            onChange={(value) =>
              void act("select", () => userModelApi.select(value))
            }
            options={[
              { value: "none", label: "未选择 · 使用本地降级或返回配置提示" },
              {
                value: "deployment",
                label: "明确使用部署默认模型（可能产生费用）",
              },
              ...data.configs.map((row) => ({
                value: row.id,
                label: `${row.name} · ${row.model}`,
                disabled: !row.enabled || !row.has_key,
              })),
            ]}
          />
          <Button onClick={() => edit()} disabled={!data.key_storage_available}>
            新增个人模型
          </Button>
          {data.configs.length ? (
            data.configs.map((row) => (
              <article key={row.id} className="settings-card">
                <strong>{row.name}</strong>{" "}
                <Tag>
                  {row.provider} / {row.model}
                </Tag>
                <Tag>{row.has_key ? row.key_hint : "无密钥"}</Tag>
                <p>{row.base_url}</p>
                <Space wrap>
                  <Button onClick={() => edit(row)}>编辑配置</Button>
                  <Button
                    loading={busy === row.id}
                    disabled={!row.enabled || !row.has_key}
                    onClick={() =>
                      void act(row.id, () => userModelApi.test(row.id))
                    }
                  >
                    测试个人连接
                  </Button>
                  <Button
                    disabled={!row.enabled || !row.has_key}
                    onClick={() =>
                      void act(row.id, () => userModelApi.select(row.id))
                    }
                  >
                    设为默认
                  </Button>
                  <Popconfirm
                    okText="删除"
                    cancelText="保留"
                    title="删除密钥并禁用此配置？"
                    onConfirm={() =>
                      act(row.id, () => userModelApi.deleteKey(row.id))
                    }
                  >
                    <Button danger>删除密钥</Button>
                  </Popconfirm>
                  <Popconfirm
                    okText="删除"
                    cancelText="保留"
                    title="删除模型配置？不会切换到部署模型。"
                    onConfirm={() =>
                      act(row.id, () => userModelApi.remove(row.id))
                    }
                  >
                    <Button danger>删除配置</Button>
                  </Popconfirm>
                </Space>
              </article>
            ))
          ) : (
            <Empty description="还没有个人模型配置" />
          )}
        </>
      )}
      <Modal
        okText="保存配置"
        cancelText="取消"
        title={editing ? "编辑个人模型" : "新增个人模型"}
        open={open}
        onCancel={() => {
          setOpen(false);
          form.setFieldValue("api_key", "");
        }}
        onOk={save}
        confirmLoading={busy === "save"}
        forceRender
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label="配置名称"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input aria-label="配置名称" maxLength={100} />
          </Form.Item>
          <Form.Item name="provider" label="厂商" rules={[{ required: true }]}>
            <Select
              options={[
                "openai",
                "anthropic",
                "deepseek",
                "moonshot",
                "qwen",
                "custom",
              ].map((value) => ({ value, label: value }))}
            />
          </Form.Item>
          <Form.Item
            name="model"
            label="模型名称"
            rules={[{ required: true, whitespace: true }]}
          >
            <Input aria-label="模型名称" maxLength={150} />
          </Form.Item>
          <Form.Item
            name="base_url"
            label="服务地址（官方厂商留空使用默认地址）"
          >
            <Input placeholder="https://example.com/v1" maxLength={500} />
          </Form.Item>
          <Form.Item
            name="api_key"
            label={editing ? "新密钥（留空保留现有值）" : "API Key"}
            rules={editing ? [] : [{ required: true, whitespace: true }]}
          >
            <Input.Password aria-label="API Key" autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="enabled" valuePropName="checked">
            <Checkbox>启用配置</Checkbox>
          </Form.Item>
          <Form.Item name="set_default" valuePropName="checked">
            <Checkbox>保存后设为默认</Checkbox>
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
