"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  EditOutlined,
  LoadingOutlined,
  PlusOutlined,
  StarFilled,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Tag,
  Typography,
} from "antd";

import { ApiError, templateApi } from "@/services/api";
import type {
  KnowledgeBase,
  SummaryTemplate,
  TemplateField,
} from "@/types";
import { TemplatePreview } from "@/components/template-preview";

const MAX_TEMPLATE_FIELDS = 12;
const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const MAX_LENGTH_ERROR = "字数上限必须为 20 至 5000 的整数，或留空";

function maxLengthError(value: unknown) {
  if (value === null || value === undefined || value === "") return "";
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 20 ||
    value > 5000
  ) {
    return MAX_LENGTH_ERROR;
  }
  return "";
}

function firstInvalidMaxLengthIndex(fields: TemplateField[]) {
  return fields.findIndex((field) => Boolean(maxLengthError(field?.max_length)));
}

const DEFAULT_FIELDS: TemplateField[] = [
  {
    name: "summary",
    label: "内容摘要",
    required: true,
    max_length: 300,
  },
  {
    name: "points",
    label: "核心知识点",
    required: true,
    max_length: 800,
  },
];

const PAPER_PRESET_FIELDS: TemplateField[] = [
  {
    name: "research_background",
    label: "研究背景",
    required: true,
    max_length: 300,
  },
  {
    name: "research_methods",
    label: "研究方法",
    required: true,
    max_length: 500,
  },
  {
    name: "experimental_results",
    label: "实验结果",
    required: true,
    max_length: 500,
  },
  {
    name: "innovations",
    label: "创新点",
    required: true,
    max_length: 300,
  },
  {
    name: "limitations",
    label: "局限",
    required: false,
    max_length: 300,
  },
];

function nextCustomFieldName(fields: TemplateField[]) {
  const used = new Set(
    fields
      .map((field) => field?.name)
      .filter((name): name is string => Boolean(name)),
  );
  let index = 1;
  while (used.has(`field_${index}`)) index += 1;
  return `field_${index}`;
}

export function TemplatesView({
  knowledgeBases = [],
}: {
  knowledgeBases?: KnowledgeBase[];
}) {
  const { message } = App.useApp();
  const [items, setItems] = useState<SummaryTemplate[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [editing, setEditing] = useState<SummaryTemplate | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [maxLengthFocusRequest, setMaxLengthFocusRequest] = useState<{
    index: number;
  } | null>(null);
  const [form] = Form.useForm();
  const watchedFields = (Form.useWatch("fields", form) || []) as TemplateField[];
  const currentFields = Array.isArray(watchedFields) ? watchedFields : [];

  useEffect(() => {
    if (!open || !advancedOpen || !maxLengthFocusRequest) return;
    const target = document.getElementById(
      `fields_${maxLengthFocusRequest.index}_max_length`,
    );
    if (!(target instanceof HTMLElement)) return;
    target.focus();
    target.scrollIntoView({ block: "center" });
  }, [advancedOpen, maxLengthFocusRequest, open]);

  const load = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const result = await templateApi.list();
      setItems(result.data);
      setLoaded(true);
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "模板加载失败";
      setLoadError(detail);
      message.error(detail);
    } finally {
      setLoading(false);
    }
  };

  const openEditor = (item?: SummaryTemplate) => {
    setEditing(item || null);
    setAdvancedOpen(false);
    setMaxLengthFocusRequest(null);
    setSaveError("");
    setSaving(false);
    form.resetFields();
    form.setFieldsValue(
      item
        ? {
            ...item,
            description: item.description || "",
            fields: item.fields.map((field) => ({ ...field })),
          }
        : {
            name: "",
            description: "",
            default_style: "medium",
            is_default: false,
            fields: DEFAULT_FIELDS.map((field) => ({ ...field })),
          },
    );
    setOpen(true);
  };

  const revealInvalidMaxLength = (index: number) => {
    setAdvancedOpen(true);
    setMaxLengthFocusRequest({ index });
  };

  const closeEditor = () => {
    if (saving) return;
    setOpen(false);
    setSaveError("");
  };

  const save = async () => {
    if (saving) return;
    let values:
      | {
          name?: string;
          description?: string | null;
          default_style?: "brief" | "medium" | "detailed";
          is_default?: boolean;
          fields?: TemplateField[];
        }
      | undefined;
    let formError: unknown = null;
    try {
      values = await form.validateFields();
    } catch (error) {
      formError = error;
    }
    const rawFields = (form.getFieldsValue(true).fields || []) as TemplateField[];
    const invalidMaxLength = firstInvalidMaxLengthIndex(rawFields);
    if (invalidMaxLength >= 0) {
      revealInvalidMaxLength(invalidMaxLength);
      return;
    }
    if (formError) {
      if ((formError as { errorFields?: unknown }).errorFields) return;
      const detail =
        formError instanceof Error ? formError.message : "请检查模板内容";
      setSaveError(detail);
      return;
    }
    if (!values) return;
    const fields = (values.fields || []).map((field) => ({
      name: field.name,
      label: (field.label || "").trim(),
      required: Boolean(field.required),
      max_length:
        typeof field.max_length === "number" ? field.max_length : null,
    }));
    const payload = {
      name: (values.name || "").trim(),
      description: values.description ?? "",
      default_style: values.default_style || "medium",
      is_default: Boolean(values.is_default),
      fields,
    };
    setSaving(true);
    setSaveError("");
    try {
      const result = editing
        ? await templateApi.update(editing.id, payload)
        : await templateApi.create(payload);
      setItems((current) => {
        const withoutDefault = result.data.is_default
          ? current.map((item) => ({ ...item, is_default: false }))
          : current;
        return editing
          ? withoutDefault.map((item) =>
              item.id === result.data.id ? result.data : item,
            )
          : [result.data, ...withoutDefault];
      });
      message.success(editing ? "模板已更新" : "模板已保存");
      setSaveError("");
      setOpen(false);
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "保存失败，请稍后重试";
      setSaveError(detail);
      message.error(detail);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await templateApi.remove(id);
      setItems((current) => current.filter((item) => item.id !== id));
      message.success("模板已删除");
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "删除失败");
    }
  };

  useEffect(() => {
    if (loaded) return;
    const task = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(task);
    // Only load once when entering this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  return (
    <div className="templates-view view-enter">
      <div className="templates-heading">
        <div>
          <Typography.Title>总结模板</Typography.Title>
          <Typography.Paragraph>
            定义 AI 每次应该提取哪些字段，以及内容需要多详细。可勾选论文阅读等常用提取项，按需调整顺序和高级选项。
          </Typography.Paragraph>
        </div>
        <Button
          aria-label="新建模板"
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => openEditor()}
        >
          新建模板
        </Button>
      </div>

      {loading ? (
        <div className="template-grid">
          {[1, 2, 3].map((value) => (
            <div className="template-card" key={value}>
              <Skeleton active />
            </div>
          ))}
        </div>
      ) : loadError ? (
        <Alert
          type="error"
          showIcon
          message="模板加载失败"
          description={loadError}
          action={<Button onClick={() => void load()}>重试读取模板</Button>}
        />
      ) : items.length ? (
        <div className="template-grid">
          {items.map((item) => (
            <article className="template-card" key={item.id}>
              <div className="template-card-top">
                <span className="template-mark">
                  {item.is_default ? <StarFilled /> : "✦"}
                </span>
                {item.is_default && <Tag bordered={false}>默认</Tag>}
              </div>
              <h3>{item.name}</h3>
              <p>{item.description || "自定义知识整理字段"}</p>
              <div className="template-fields">
                {item.fields.map((field) => (
                  <span key={field.name}>{field.label}</span>
                ))}
              </div>
              <div className="template-footer">
                <Tag bordered={false}>
                  {item.default_style === "brief"
                    ? "简明"
                    : item.default_style === "detailed"
                      ? "详细"
                      : "中等"}
                </Tag>
                <span>
                  <Button
                    type="text"
                    aria-label={`编辑模板：${item.name}`}
                    icon={<EditOutlined />}
                    onClick={() => openEditor(item)}
                  />
                  <Popconfirm
                    title="删除这个模板？"
                    okText="删除"
                    cancelText="保留"
                    onConfirm={() => remove(item.id)}
                  >
                    <Button
                      type="text"
                      danger
                      aria-label={`删除模板：${item.name}`}
                      icon={<DeleteOutlined />}
                    />
                  </Popconfirm>
                </span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="content-empty">
          <Empty description="还没有自定义模板">
            <Button type="primary" onClick={() => openEditor()}>
              创建第一个模板
            </Button>
          </Empty>
        </div>
      )}

      <Modal
        confirmLoading={saving}
        open={open}
        title={editing ? "编辑总结模板" : "新建总结模板"}
        onCancel={closeEditor}
        footer={
          <>
            <Button
              htmlType="button"
              disabled={saving}
              onClick={closeEditor}
            >
              取消
            </Button>
            <Button
              htmlType="button"
              type="primary"
              disabled={saving}
              aria-busy={saving || undefined}
              icon={
                saving ? <LoadingOutlined spin aria-hidden="true" /> : undefined
              }
              onClick={() => void save()}
            >
              保存模板
            </Button>
          </>
        }
        width={1100}
        destroyOnHidden
        forceRender
      >
        {saveError && (
          <Alert
            className="template-save-error"
            type="error"
            showIcon
            message="模板保存失败"
            description={saveError}
            action={
              <Button size="small" onClick={() => void save()}>
                重试保存
              </Button>
            }
          />
        )}
        <div className="template-editor-layout">
          <Form form={form} layout="vertical" requiredMark={false}>
            <div className="template-form-grid">
              <Form.Item
                name="name"
                label="模板名称"
                rules={[
                  { required: true, whitespace: true, message: "填写模板名称" },
                  { max: 100, message: "模板名称最多 100 个字符" },
                ]}
              >
                <Input placeholder="例如：论文阅读模板" />
              </Form.Item>
              <Form.Item name="default_style" label="默认详略">
                <Select
                  options={[
                    { value: "brief", label: "简明" },
                    { value: "medium", label: "中等" },
                    { value: "detailed", label: "详细" },
                  ]}
                />
              </Form.Item>
            </div>
            <Form.Item name="description" label="使用说明">
              <Input.TextArea placeholder="这个模板适合整理什么内容？" />
            </Form.Item>
            <Form.List
              name="fields"
              rules={[
                {
                  validator: async (_, fields) => {
                    if (!fields || !fields.length) {
                      throw new Error("至少保留一个提取字段");
                    }
                  },
                },
              ]}
            >
              {(fields, { add, move, remove: removeField }, { errors }) => {
                const liveFields = (
                  form.getFieldValue("fields") || currentFields
                ) as TemplateField[];
                const addPreset = (preset: TemplateField) => {
                  const latest = (
                    form.getFieldValue("fields") || []
                  ) as TemplateField[];
                  if (latest.some((field) => field?.name === preset.name)) {
                    return;
                  }
                  if (latest.length >= MAX_TEMPLATE_FIELDS) {
                    message.info("最多添加 12 个提取字段");
                    return;
                  }
                  add({ ...preset });
                };
                const removePreset = (name: string) => {
                  const latest = (
                    form.getFieldValue("fields") || []
                  ) as TemplateField[];
                  const index = latest.findIndex(
                    (field) => field?.name === name,
                  );
                  if (index >= 0) removeField(index);
                };
                const addCustom = () => {
                  const latest = (
                    form.getFieldValue("fields") || []
                  ) as TemplateField[];
                  if (latest.length >= MAX_TEMPLATE_FIELDS) {
                    message.info("最多添加 12 个提取字段");
                    return;
                  }
                  add({
                    name: nextCustomFieldName(latest),
                    label: "",
                    required: true,
                    max_length: null,
                  });
                };
                return (
                  <div className="field-builder">
                    <div className="field-builder-heading">
                      <div className="field-builder-title">
                        <strong>提取字段</strong>
                        <span>
                          调整顺序或修改显示名称不会重写已有字段标识；新字段自动生成唯一英文标识。
                        </span>
                      </div>
                      <Button
                        htmlType="button"
                        type="dashed"
                        size="small"
                        aria-label="添加字段"
                        icon={<PlusOutlined />}
                        disabled={fields.length >= MAX_TEMPLATE_FIELDS}
                        onClick={addCustom}
                      >
                        添加字段
                      </Button>
                    </div>

                    <div className="template-preset-section">
                      <div className="template-preset-heading">
                        <strong>论文阅读常用提取项</strong>
                        <span>
                          例如：研究背景、研究方法、实验结果、创新点、局限；勾选添加，取消勾选移除。
                        </span>
                      </div>
                      <div
                        className="template-preset-grid"
                        role="group"
                        aria-label="论文阅读常用提取项"
                      >
                        {PAPER_PRESET_FIELDS.map((preset) => {
                          const checked = currentFields.some(
                            (field) => field?.name === preset.name,
                          );
                          return (
                            <Checkbox
                              key={preset.name}
                              checked={checked}
                              disabled={
                                !checked &&
                                fields.length >= MAX_TEMPLATE_FIELDS
                              }
                              onChange={(event) => {
                                if (event.target.checked) addPreset(preset);
                                else removePreset(preset.name);
                              }}
                            >
                              {preset.label}
                            </Checkbox>
                          );
                        })}
                      </div>
                    </div>

                    <div className="template-field-list">
                      {fields.map((field, index) => {
                        const { key, ...fieldProps } = field;
                        return (
                          <div className="field-row template-field-row" key={key}>
                            <span
                              className="template-field-order"
                              aria-hidden="true"
                            >
                              {index + 1}
                            </span>
                            <Form.Item
                              {...fieldProps}
                              name={[fieldProps.name, "label"]}
                              rules={[
                                {
                                  required: true,
                                  whitespace: true,
                                  message: "填写显示名称",
                                },
                                { max: 50, message: "显示名称最多 50 个字符" },
                              ]}
                            >
                              <Input
                                placeholder="提取项名称，例如：研究背景"
                                aria-label={`提取项 ${fieldProps.name + 1} 显示名称`}
                              />
                            </Form.Item>
                            <div className="template-field-actions">
                              <Button
                                htmlType="button"
                                aria-label={`上移字段 ${fieldProps.name + 1}`}
                                disabled={fieldProps.name === 0}
                                icon={<ArrowUpOutlined />}
                                onClick={() =>
                                  move(fieldProps.name, fieldProps.name - 1)
                                }
                              />
                              <Button
                                htmlType="button"
                                aria-label={`下移字段 ${fieldProps.name + 1}`}
                                disabled={
                                  fieldProps.name === fields.length - 1
                                }
                                icon={<ArrowDownOutlined />}
                                onClick={() =>
                                  move(fieldProps.name, fieldProps.name + 1)
                                }
                              />
                              <Button
                                htmlType="button"
                                aria-label={`删除字段 ${fieldProps.name + 1}`}
                                danger
                                type="text"
                                icon={<DeleteOutlined />}
                                onClick={() => removeField(fieldProps.name)}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <Form.ErrorList errors={errors} />

                    <div className="template-advanced-section">
                      <Button
                        htmlType="button"
                        type="text"
                        className="template-advanced-toggle"
                        aria-expanded={advancedOpen}
                        aria-controls="template-advanced-fields"
                        icon={
                          advancedOpen ? (
                            <ArrowUpOutlined />
                          ) : (
                            <ArrowDownOutlined />
                          )
                        }
                        onClick={() => setAdvancedOpen((value) => !value)}
                      >
                        高级编辑（字段标识、字数与必填）
                      </Button>
                      {advancedOpen && (
                        <div
                          id="template-advanced-fields"
                          className="template-advanced-panel"
                        >
                          <p className="template-advanced-note">
                            字段标识自动生成并保持唯一、只读；重排或修改显示名称不会改写已有标识，以保留历史模板和导入参数。
                          </p>
                          {fields.map((field) => {
                            const { key, ...fieldProps } = field;
                            const value =
                              liveFields[fieldProps.name] ||
                              currentFields[fieldProps.name];
                            const lengthError = maxLengthError(value?.max_length);
                            return (
                              <div
                                className="template-advanced-row"
                                key={`advanced-${key}`}
                              >
                                <span className="template-advanced-label">
                                  {value?.label?.trim() ||
                                    `提取项 ${fieldProps.name + 1}`}
                                </span>
                                <Form.Item
                                  {...fieldProps}
                                  className="template-advanced-name"
                                  name={[fieldProps.name, "name"]}
                                  rules={[
                                    {
                                      required: true,
                                      message: "缺少字段标识",
                                    },
                                    {
                                      pattern: FIELD_NAME_PATTERN,
                                      message: "字段标识需为英文字母开头的字母、数字或下划线",
                                    },
                                  ]}
                                >
                                  <Input
                                    readOnly
                                    aria-label={`字段标识 ${fieldProps.name + 1}`}
                                  />
                                </Form.Item>
                                <Form.Item
                                  {...fieldProps}
                                  className="template-advanced-length"
                                  name={[fieldProps.name, "max_length"]}
                                  validateStatus={
                                    lengthError ? "error" : undefined
                                  }
                                  help={lengthError || undefined}
                                >
                                  <InputNumber
                                    changeOnBlur={false}
                                    placeholder="字数上限（可选）"
                                    aria-label={`字数上限 ${fieldProps.name + 1}`}
                                    aria-invalid={
                                      lengthError ? "true" : undefined
                                    }
                                  />
                                </Form.Item>
                                <Form.Item
                                  {...fieldProps}
                                  className="template-advanced-required"
                                  name={[fieldProps.name, "required"]}
                                  valuePropName="checked"
                                >
                                  <Checkbox>必填</Checkbox>
                                </Form.Item>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              }}
            </Form.List>
            <Form.Item name="is_default" valuePropName="checked">
              <Checkbox>设为默认模板</Checkbox>
            </Form.Item>
          </Form>
          {open && (
            <TemplatePreview
              key={editing?.id || "new"}
              form={form}
              knowledgeBases={knowledgeBases}
              onBeforeGenerate={() => {
                const rawFields = (form.getFieldsValue(true).fields ||
                  []) as TemplateField[];
                const invalidMaxLength =
                  firstInvalidMaxLengthIndex(rawFields);
                if (invalidMaxLength >= 0) {
                  revealInvalidMaxLength(invalidMaxLength);
                  return false;
                }
                return true;
              }}
            />
          )}
        </div>
      </Modal>
    </div>
  );
}
