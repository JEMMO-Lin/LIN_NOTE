"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  Skeleton,
  Tag,
} from "antd";
import { DownOutlined, RightOutlined } from "@ant-design/icons";
import {
  ApiError,
  userModelApi,
  type UserModelConfig,
  type UserModelDraft,
  type UserModelTestDraft,
  type UserModels,
} from "@/services/api";

type ProviderPreset = {
  value: string;
  label: string;
  defaultUrl: string;
  models: string[];
};

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    value: "openai",
    label: "OpenAI",
    defaultUrl: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4o"],
  },
  {
    value: "deepseek",
    label: "DeepSeek",
    defaultUrl: "https://api.deepseek.com/v1",
    models: ["deepseek-chat", "deepseek-reasoner"],
  },
  {
    value: "moonshot",
    label: "Moonshot (Kimi)",
    defaultUrl: "https://api.moonshot.cn/v1",
    models: ["moonshot-v1-8k", "moonshot-v1-32k"],
  },
  {
    value: "qwen",
    label: "通义千问",
    defaultUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-turbo", "qwen-plus", "qwen-max"],
  },
  {
    value: "anthropic",
    label: "Anthropic Claude",
    defaultUrl: "https://api.anthropic.com",
    models: ["claude-3-5-haiku-20241022", "claude-3-5-sonnet-20241022"],
  },
  {
    value: "custom",
    label: "自定义 OpenAI 兼容服务",
    defaultUrl: "",
    models: [],
  },
];

const PROVIDER_OPTIONS = PROVIDER_PRESETS.map(({ value, label }) => ({
  value,
  label,
}));

function findProvider(value?: string) {
  return PROVIDER_PRESETS.find((preset) => preset.value === value);
}

function providerLabel(value: string) {
  return findProvider(value)?.label || value;
}

function normalizeUrl(value?: string) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function effectiveAddress(provider: string, baseUrl?: string) {
  return normalizeUrl(baseUrl || findProvider(provider)?.defaultUrl || "");
}

function addressProblem(provider: string, baseUrl?: string) {
  const value = String(baseUrl || "").trim();
  if (!value) {
    return provider === "custom" ? "自定义供应商需要填写服务地址。" : null;
  }
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      return "服务地址需为完整的 HTTP(S) 地址。";
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return "服务地址不能包含账号密码、查询参数或片段。";
    }
  } catch {
    return "服务地址格式不正确，请填写完整的 HTTP(S) 地址。";
  }
  return null;
}

function canReuseSavedKey(
  editing: UserModelConfig | null,
  provider: string,
  baseUrl?: string,
) {
  if (!editing) return false;
  return (
    editing.provider === provider &&
    effectiveAddress(provider, baseUrl) === normalizeUrl(editing.base_url)
  );
}

type ModelFormValues = {
  name: string;
  provider: string;
  model: string;
  base_url?: string;
  api_key?: string;
  enabled: boolean;
  set_default: boolean;
};

type DraftTestState = {
  status: "idle" | "testing" | "success" | "error";
  message: string;
};

type RowTestState = {
  status: "testing" | "success" | "error";
  message: string;
};

type FormError = {
  title: string;
  message: string;
};

const IDLE_TEST_MESSAGE = "测试只验证当前输入，不会保存配置或更改当前模型来源。";

export function UserModelSettings() {
  const { message } = App.useApp();
  const [data, setData] = useState<UserModels>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<UserModelConfig | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [draftTesting, setDraftTesting] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [formError, setFormError] = useState<FormError | null>(null);
  const [formTest, setFormTest] = useState<DraftTestState>({
    status: "idle",
    message: IDLE_TEST_MESSAGE,
  });
  const [rowTests, setRowTests] = useState<Record<string, RowTestState>>({});
  const [form] = Form.useForm<ModelFormValues>();
  const savingRef = useRef(false);
  const draftTestingRef = useRef(false);
  const providerRef = useRef("openai");
  const watchedProvider = Form.useWatch("provider", form) as string | undefined;
  const watchedModel = Form.useWatch("model", form) as string | undefined;
  const activeProvider = watchedProvider || "openai";
  const activePreset = findProvider(activeProvider);
  const presetModels = activePreset?.models || [];

  const report = useCallback(
    (error: unknown) =>
      message.error(
        error instanceof ApiError ? error.message : "模型配置操作失败",
      ),
    [message],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setData((await userModelApi.list()).data);
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "模型配置读取失败";
      setLoadError(detail);
      report(error);
    } finally {
      setLoading(false);
    }
  }, [report]);

  useEffect(() => {
    let active = true;
    userModelApi
      .list()
      .then((result) => {
        if (!active) return;
        setData(result.data);
        setLoadError(null);
      })
      .catch((error) => {
        if (!active) return;
        const detail =
          error instanceof ApiError ? error.message : "模型配置读取失败";
        setLoadError(detail);
        report(error);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [report]);

  const markInputChanged = () => {
    setFormError(null);
    setFormTest((current) =>
      current.status === "idle"
        ? current
        : {
            status: "idle",
            message: "输入已更改，请重新测试当前输入（尚未保存）。",
          },
    );
  };

  const act = async (id: string, task: () => Promise<unknown>) => {
    if (busy) return;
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
    const preset = findProvider(row?.provider || "openai");
    const hasCustomAddress = Boolean(
      row &&
        row.base_url &&
        normalizeUrl(row.base_url) !== normalizeUrl(preset?.defaultUrl),
    );
    setEditing(row || null);
    providerRef.current = row?.provider || "openai";
    setAdvancedOpen(Boolean(hasCustomAddress) || row?.provider === "custom");
    setFormError(null);
    setFormTest({ status: "idle", message: IDLE_TEST_MESSAGE });
    form.resetFields();
    form.setFieldsValue(
      row
        ? {
            name: row.name,
            provider: row.provider,
            model: row.model,
            base_url: row.base_url || "",
            api_key: "",
            enabled: row.enabled,
            set_default: false,
          }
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

  const closeModal = () => {
    if (savingRef.current || draftTestingRef.current || saving || draftTesting) {
      return;
    }
    setOpen(false);
    setFormError(null);
    setFormTest({ status: "idle", message: IDLE_TEST_MESSAGE });
    form.resetFields();
  };

  const handleProviderChange = (provider: string) => {
    const oldProvider = providerRef.current;
    providerRef.current = provider;
    const oldPreset = findProvider(oldProvider);
    const newPreset = findProvider(provider);
    const currentModelValue = String(form.getFieldValue("model") || "");
    if (
      oldPreset &&
      currentModelValue &&
      oldPreset.models.includes(currentModelValue) &&
      !(newPreset?.models || []).includes(currentModelValue)
    ) {
      form.setFieldValue("model", "");
    }
    const currentBase = String(form.getFieldValue("base_url") || "").trim();
    if (
      oldPreset &&
      currentBase &&
      normalizeUrl(currentBase) === normalizeUrl(oldPreset.defaultUrl)
    ) {
      form.setFieldValue("base_url", "");
    }
    if (provider === "custom") setAdvancedOpen(true);
    markInputChanged();
  };

  const testCurrentInput = async () => {
    if (
      savingRef.current ||
      saving ||
      draftTestingRef.current ||
      draftTesting
    ) {
      return;
    }
    setFormError(null);
    try {
      await form.validateFields([
        "provider",
        "model",
        ...(advancedOpen ? ["base_url"] : []),
        ...(editing ? [] : ["api_key"]),
      ]);
    } catch {
      return;
    }
    const all = form.getFieldsValue(true) as ModelFormValues;
    const provider = all.provider || "openai";
    const model = String(all.model || "").trim();
    const rawBaseUrl = String(all.base_url || "").trim();
    const addressErr = addressProblem(provider, rawBaseUrl);
    if (addressErr) {
      if (provider === "custom" && !rawBaseUrl) setAdvancedOpen(true);
      if (advancedOpen) {
        form.setFields([{ name: "base_url", errors: [addressErr] }]);
      }
      setFormError({ title: "无法测试当前输入", message: addressErr });
      return;
    }
    if (!model) {
      form.setFields([{ name: "model", errors: ["请输入模型名称"] }]);
      return;
    }
    const suppliedKey = String(all.api_key || "").trim();
    const reuseSavedKey = canReuseSavedKey(editing, provider, rawBaseUrl);
    if (!suppliedKey && !reuseSavedKey) {
      const detail = editing
        ? "更换供应商或服务地址后，请重新填写 API Key；已保存的密钥不会用于新供应商或新地址。"
        : "请先填写 API Key 再测试。";
      form.setFields([{ name: "api_key", errors: [detail] }]);
      setFormError({ title: "无法测试当前输入", message: detail });
      return;
    }
    const payload: UserModelTestDraft = {
      provider,
      model,
      base_url: rawBaseUrl,
      api_key: suppliedKey,
    };
    if (editing && !suppliedKey && reuseSavedKey) {
      payload.config_id = editing.id;
    }
    draftTestingRef.current = true;
    setDraftTesting(true);
    setFormTest({
      status: "testing",
      message: "正在测试当前输入，不会保存配置或更改当前模型来源…",
    });
    try {
      const result = await userModelApi.testDraft(payload);
      const usedSaved = result.data.used_saved_key
        ? "（复用该配置已保存的密钥）"
        : "";
      setFormTest({
        status: "success",
        message: `测试通过（尚未保存）：${
          result.data.provider || provider
        } / ${result.data.model}${usedSaved}`,
      });
    } catch (error) {
      const detail =
        error instanceof ApiError
          ? error.message
          : "模型连接测试失败，请检查供应商、密钥、地址和模型；输入内容已保留。";
      setFormTest({
        status: "error",
        message: `测试失败（输入已保留）：${detail}`,
      });
    } finally {
      setDraftTesting(false);
      draftTestingRef.current = false;
    }
  };

  const saveConfig = async () => {
    if (
      savingRef.current ||
      saving ||
      draftTestingRef.current ||
      draftTesting
    ) {
      return;
    }
    setFormError(null);
    let validated: Partial<ModelFormValues>;
    try {
      validated = await form.validateFields([
        "name",
        "provider",
        "model",
        ...(advancedOpen ? ["base_url"] : []),
        ...(editing ? [] : ["api_key"]),
      ]);
    } catch {
      return;
    }
    const all = form.getFieldsValue(true) as ModelFormValues;
    const values = { ...all, ...validated };
    const provider = values.provider || "openai";
    const name = String(values.name || "").trim();
    const model = String(values.model || "").trim();
    const rawBaseUrl = String(values.base_url || "").trim();
    const addressErr = addressProblem(provider, rawBaseUrl);
    if (addressErr) {
      if (provider === "custom" && !rawBaseUrl) setAdvancedOpen(true);
      if (advancedOpen) {
        form.setFields([{ name: "base_url", errors: [addressErr] }]);
      }
      setFormError({ title: "保存失败", message: addressErr });
      return;
    }
    const suppliedKey = String(values.api_key || "").trim();
    const reuseSavedKey = canReuseSavedKey(editing, provider, rawBaseUrl);
    if (!editing && !suppliedKey) {
      const detail = "新增模型配置需要填写 API Key。";
      form.setFields([{ name: "api_key", errors: [detail] }]);
      setFormError({ title: "保存失败", message: detail });
      return;
    }
    if (editing && !suppliedKey && !reuseSavedKey) {
      const detail =
        "更换供应商或服务地址后，请重新填写 API Key；已保存的密钥不会用于新供应商或新地址。";
      form.setFields([{ name: "api_key", errors: [detail] }]);
      setFormError({ title: "保存失败", message: detail });
      return;
    }
    const payload: UserModelDraft = {
      name,
      provider,
      model,
      base_url: rawBaseUrl,
      api_key: suppliedKey,
      enabled: Boolean(values.enabled),
      set_default: Boolean(values.set_default),
    };
    savingRef.current = true;
    setSaving(true);
    try {
      let savedId = editing?.id;
      if (editing) {
        await userModelApi.update(editing.id, {
          ...payload,
          expected_version: editing.version,
        });
      } else {
        const result = await userModelApi.create(payload);
        savedId = result.data?.id;
      }
      setOpen(false);
      setFormError(null);
      setFormTest({ status: "idle", message: IDLE_TEST_MESSAGE });
      form.setFieldValue("api_key", "");
      if (savedId) {
        setRowTests((current) => {
          const next = { ...current };
          delete next[savedId as string];
          return next;
        });
      }
      await load();
      message.success("模型配置已保存");
    } catch (error) {
      const detail =
        error instanceof ApiError
          ? error.message
          : "保存失败，请检查输入后重试；已填写内容会保留。";
      setFormError({ title: "保存失败", message: detail });
      message.error(detail);
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  };

  const testSaved = async (row: UserModelConfig) => {
    if (busy) return;
    setBusy(row.id);
    setRowTests((current) => ({
      ...current,
      [row.id]: { status: "testing", message: "正在测试已保存配置…" },
    }));
    try {
      const result = await userModelApi.test(row.id);
      setRowTests((current) => ({
        ...current,
        [row.id]: {
          status: "success",
          message: `已保存配置连接通过：${
            result.data.provider || row.provider
          } / ${result.data.model}`,
        },
      }));
      message.success("已保存配置连接测试通过");
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "已保存配置连接测试失败";
      setRowTests((current) => ({
        ...current,
        [row.id]: { status: "error", message: detail },
      }));
      report(error);
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="model-settings">
      <Alert
        className="model-boundary-alert"
        type="info"
        showIcon
        message="个人对话模型与共享服务的数据边界"
        description={
          <ul className="model-boundary-list">
            <li>
              个人配置仅用于你的对话、整理、摘要、知识点、结构生成和问答等文本生成；个人配置失败不会改用部署付费聊天模型，未选择时普通整理可能使用标注的本地降级或返回配置提示。
            </li>
            <li>
              共享向量索引的 embedding、网页解析（如 Jina）等仍使用部署配置，可能向部署方配置的外部服务发送内容或产生部署费用；图片 OCR 默认使用本地 Tesseract。自带聊天
              Key 不代表完全本地运行。
            </li>
            <li>
              密钥只发送到所选供应商接口，由后端加密保存；浏览器只看到掩码提示，不返回明文或密文，不写入导出和日志。编辑时留空仅在同一供应商和同一服务地址下保留旧密钥；切换供应商或地址必须重新填写。
            </li>
          </ul>
        }
      />
      {loadError && (
        <Alert
          className="model-load-error"
          type="error"
          showIcon
          message="模型配置读取失败"
          description={loadError}
          action={
            <Button
              size="small"
              disabled={loading}
              aria-busy={loading || undefined}
              onClick={() => void load()}
            >
              {loading && (
                <span className="button-spinner" aria-hidden="true" />
              )}
              重新加载配置
            </Button>
          }
        />
      )}
      {!data && !loadError ? (
        <div className="settings-card model-loading" role="status">
          <Skeleton active paragraph={{ rows: 3 }} />
          <span>正在读取模型配置…</span>
        </div>
      ) : null}
      {data && (
        <>
          {!data.key_storage_available && (
            <Alert
              className="model-storage-alert"
              type="warning"
              showIcon
              message="管理员尚未配置 USER_MODEL_MASTER_KEY，暂时不能保存个人密钥"
              description="仍可查看已有配置或明确使用部署默认模型；保存个人密钥前请让管理员配置主密钥并妥善备份。"
            />
          )}
          <div className="model-source-card">
            <div className="model-source-head">
              <div>
                <strong>当前聊天模型来源</strong>
                <span>
                  仅作用于你的对话和整理任务，不改变共享向量服务与网页解析配置。
                </span>
              </div>
            </div>
            <Select
              aria-label="聊天模型来源"
              className="model-source-select"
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
            <p className="model-source-note">
              只有明确选择“部署默认模型”才会使用部署方聊天配置；个人配置失败不会偷偷切换过去。
            </p>
          </div>
          <div className="model-toolbar">
            <div>
              <strong>我的个人模型配置</strong>
              <span>
                {data.configs.length
                  ? `已保存 ${data.configs.length} 个配置`
                  : "还没有保存的个人配置"}
              </span>
            </div>
            <Button
              type="primary"
              onClick={() => edit()}
              disabled={!data.key_storage_available || !!busy}
            >
              新增个人模型
            </Button>
          </div>
          {data.configs.length ? (
            <div className="model-config-list">
              {data.configs.map((row) => {
                const rowTest = rowTests[row.id];
                return (
                  <article key={row.id} className="model-config-card">
                    <div className="model-config-head">
                      <strong>{row.name}</strong>
                      <Tag bordered={false}>{providerLabel(row.provider)}</Tag>
                      <Tag bordered={false} className="model-provider-model">
                        {row.model}
                      </Tag>
                      <Tag>{row.has_key ? row.key_hint : "无密钥"}</Tag>
                      <Tag
                        bordered={false}
                        color={data.selected === row.id ? "success" : "default"}
                      >
                        {data.selected === row.id
                          ? "当前来源"
                          : row.enabled
                            ? "已保存"
                            : "已禁用"}
                      </Tag>
                    </div>
                    <div className="model-config-meta">
                      <span>供应商：{providerLabel(row.provider)}</span>
                      <span>服务地址：{row.base_url}</span>
                    </div>
                    <div className="model-config-actions">
                      <Button onClick={() => edit(row)} disabled={!!busy}>
                        编辑配置
                      </Button>
                      <Button
                        aria-busy={busy === row.id || undefined}
                        disabled={
                          !row.enabled || !row.has_key || !!busy
                        }
                        onClick={() => void testSaved(row)}
                      >
                        {busy === row.id && (
                          <span className="button-spinner" aria-hidden="true" />
                        )}
                        测试已保存连接
                      </Button>
                      <Button
                        disabled={
                          !row.enabled || !row.has_key || !!busy
                        }
                        onClick={() =>
                          void act(
                            "select",
                            () => userModelApi.select(row.id),
                          )
                        }
                      >
                        设为默认
                      </Button>
                      <Popconfirm
                        okText="删除"
                        cancelText="保留"
                        title="删除密钥并禁用此配置？"
                        onConfirm={() =>
                          void act(row.id, () => userModelApi.deleteKey(row.id))
                        }
                      >
                        <Button danger disabled={!!busy}>
                          删除密钥
                        </Button>
                      </Popconfirm>
                      <Popconfirm
                        okText="删除"
                        cancelText="保留"
                        title="删除模型配置？不会切换到部署模型。"
                        onConfirm={() =>
                          void act(row.id, () => userModelApi.remove(row.id))
                        }
                      >
                        <Button danger disabled={!!busy}>
                          删除配置
                        </Button>
                      </Popconfirm>
                    </div>
                    {rowTest && (
                      <div
                        className={`model-row-test-state is-${rowTest.status}`}
                        role={rowTest.status === "error" ? "alert" : "status"}
                      >
                        <strong>
                          {rowTest.status === "testing"
                            ? "正在测试已保存配置…"
                            : rowTest.status === "success"
                              ? "已保存配置：连接通过"
                              : "已保存配置：连接失败"}
                        </strong>
                        <span>{rowTest.message}</span>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <Empty description="还没有个人模型配置" />
          )}
        </>
      )}

      <Modal
        open={open}
        centered
        forceRender
        className="soft-modal model-config-modal"
        title={editing ? "编辑个人模型" : "新增个人模型"}
        onCancel={closeModal}
        footer={
          <div className="model-modal-footer">
            <Button
              htmlType="button"
              disabled={saving || draftTesting}
              onClick={closeModal}
            >
              取消
            </Button>
            <Button
              type="primary"
              htmlType="button"
              disabled={saving || draftTesting}
              aria-busy={saving || undefined}
              onClick={() => void saveConfig()}
            >
              {saving && (
                <span className="button-spinner" aria-hidden="true" />
              )}
              保存配置
            </Button>
          </div>
        }
      >
        <p className="modal-intro">
          选择供应商，填写 API Key，再从常用模型选择或直接手填模型名称；高级服务地址默认折叠，按需展开。
        </p>
        {formError && (
          <Alert
            className="model-form-error"
            type="error"
            showIcon
            message={formError.title}
            description={formError.message}
          />
        )}
        <Form
          form={form}
          layout="vertical"
          requiredMark={false}
          onValuesChange={markInputChanged}
        >
          <Form.Item
            name="name"
            label="配置名称"
            rules={[
              {
                required: true,
                whitespace: true,
                message: "请输入配置名称",
              },
            ]}
          >
            <Input
              aria-label="配置名称"
              maxLength={100}
              placeholder="例如：我的日常模型"
            />
          </Form.Item>
          <div className="model-form-grid">
            <Form.Item
              name="provider"
              label="供应商"
              rules={[{ required: true, message: "请选择供应商" }]}
            >
              <Select
                className="model-provider-select"
                aria-label="供应商"
                options={PROVIDER_OPTIONS}
                onChange={handleProviderChange}
              />
            </Form.Item>
            {presetModels.length > 0 && (
              <Form.Item label="常用模型">
                <Select
                  className="model-preset-select"
                  aria-label="常用模型"
                  placeholder="选择后自动填入模型名称"
                  value={
                    presetModels.includes(watchedModel || "")
                      ? watchedModel
                      : undefined
                  }
                  options={presetModels.map((model) => ({
                    value: model,
                    label: model,
                  }))}
                  onChange={(value) => {
                    form.setFieldValue("model", value);
                    markInputChanged();
                  }}
                />
              </Form.Item>
            )}
          </div>
          <Form.Item
            name="model"
            label="模型名称"
            extra="可选择上方常用模型，也可手动填写模型 ID。"
            rules={[
              {
                required: true,
                whitespace: true,
                message: "请输入模型名称",
              },
            ]}
          >
            <Input
              aria-label="模型名称"
              maxLength={150}
              placeholder="例如：gpt-4o-mini"
            />
          </Form.Item>
          <Form.Item
            name="api_key"
            label={editing ? "新密钥（留空保留现有值）" : "API Key"}
            extra={
              editing
                ? "密钥不会回显；留空仅在同一供应商和同一服务地址下保留已保存密钥，更换供应商或地址必须重新填写。"
                : "密钥仅加密保存在后端，不回显、不写入导出或日志。"
            }
            rules={
              editing
                ? []
                : [
                    {
                      required: true,
                      whitespace: true,
                      message: "请输入 API Key",
                    },
                  ]
            }
          >
            <Input.Password
              aria-label="API Key"
              autoComplete="new-password"
              placeholder={
                editing
                  ? "留空保留现有密钥（仅同供应商同地址）"
                  : "输入供应商提供的 API Key"
              }
            />
          </Form.Item>
          <div className="model-advanced-block">
            <Button
              type="text"
              className="model-advanced-toggle"
              htmlType="button"
              aria-label="高级地址设置"
              aria-expanded={advancedOpen}
              aria-controls="model-advanced-address"
              icon={advancedOpen ? <DownOutlined /> : <RightOutlined />}
              onClick={() => setAdvancedOpen((current) => !current)}
            >
              高级地址设置（可选）
            </Button>
            {!advancedOpen && (
              <p className="model-advanced-hint">
                官方供应商默认使用其官方地址；自定义服务或代理地址可展开填写。
              </p>
            )}
            {advancedOpen && (
              <div id="model-advanced-address" className="model-advanced-panel">
                <Form.Item
                  name="base_url"
                  label="服务地址"
                  extra={
                    activeProvider === "custom"
                      ? "自定义 OpenAI 兼容服务需要填写完整 HTTP(S) 地址；生产环境要求 HTTPS。"
                      : "留空使用官方默认地址；填写后将覆盖默认地址，并只使用本次填写的密钥测试。"
                  }
                >
                  <Input
                    aria-label="服务地址"
                    maxLength={500}
                    placeholder={
                      activePreset?.defaultUrl || "https://example.com/v1"
                    }
                  />
                </Form.Item>
                {activePreset?.defaultUrl && (
                  <p className="model-default-url">
                    默认地址：{activePreset.defaultUrl}
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="model-form-toggles">
            <Form.Item name="enabled" valuePropName="checked">
              <Checkbox>启用配置</Checkbox>
            </Form.Item>
            <Form.Item name="set_default" valuePropName="checked">
              <Checkbox>保存后设为默认</Checkbox>
            </Form.Item>
          </div>
        </Form>
        <div
          className={`model-draft-test-state is-${formTest.status}`}
          role={formTest.status === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          <strong>
            {formTest.status === "idle"
              ? "尚未测试当前输入"
              : formTest.status === "testing"
                ? "正在测试当前输入"
                : formTest.status === "success"
                  ? "测试通过（尚未保存）"
                  : "测试失败（输入已保留）"}
          </strong>
          <span>{formTest.message}</span>
        </div>
        <div className="model-draft-actions">
          <Button
            htmlType="button"
            onClick={() => void testCurrentInput()}
            disabled={saving || draftTesting}
            aria-busy={draftTesting || undefined}
          >
            {draftTesting && (
              <span className="button-spinner" aria-hidden="true" />
            )}
            测试当前输入
          </Button>
          <span>测试不会保存配置，也不会更改“当前聊天模型来源”。</span>
        </div>
      </Modal>
    </div>
  );
}
