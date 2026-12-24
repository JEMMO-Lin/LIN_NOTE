"use client";

import { ModelSourceNotice } from "@/components/model-source-notice";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CopyOutlined,
  LinkOutlined,
  LoadingOutlined,
  ReadOutlined,
  StarOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Collapse,
  Drawer,
  Form,
  Input,
  Segmented,
  Select,
  Typography,
  Upload,
} from "antd";
import type { UploadFile } from "antd";

import {
  ApiError,
  contentApi,
  knowledgeBaseApi,
  templateApi,
} from "@/services/api";
import type { ContentItem, KnowledgeBase, SummaryTemplate } from "@/types";
import { createBrowserCollectorBookmarklet } from "@/utils/browser-capture";
import { getLibraryTemplatePreference } from "@/utils/template-library";
import { TopicPicker } from "@/components/topic-picker";

type ImportMode = "text" | "url" | "image" | "browser";
type ImportFeedback = {
  type: "error" | "warning";
  message: string;
  description?: string;
};

const STYLE_LABEL: Record<"brief" | "medium" | "detailed", string> = {
  brief: "简明",
  medium: "中等",
  detailed: "详细",
};

const MAX_IMAGE_COUNT = 10;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const SUPPORTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : "导入失败，请稍后重试";
}

function isSupportedImage(file: File) {
  return (
    SUPPORTED_IMAGE_TYPES.has(file.type) ||
    /\.(png|jpe?g|webp)$/i.test(file.name)
  );
}

type Props = {
  open: boolean;
  knowledgeBase: KnowledgeBase | null;
  knowledgeBases?: KnowledgeBase[];
  initialKbId?: string | null;
  initialTopicId?: string | null;
  initialTopicName?: string | null;
  onClose: () => void;
  onImported: (item: ContentItem) => void;
  onOpenTemplates?: () => void;
  onKnowledgeBaseUpdated?: (item: KnowledgeBase) => void;
};

export function ImportDrawer({
  open,
  knowledgeBase,
  knowledgeBases = [],
  initialKbId = null,
  initialTopicId = null,
  initialTopicName = null,
  onClose,
  onImported,
  onOpenTemplates,
  onKnowledgeBaseUpdated,
}: Props) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [mode, setMode] = useState<ImportMode>("text");
  const [loading, setLoading] = useState(false);
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [templates, setTemplates] = useState<SummaryTemplate[]>([]);
  const [feedback, setFeedback] = useState<ImportFeedback | null>(null);
  const [imageProgress, setImageProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [bookmarklet, setBookmarklet] = useState("");
  const [selectedKbId, setSelectedKbId] = useState<string | null>(
    initialKbId || null,
  );
  const selectedTopicId = Form.useWatch("collection_topic_id", form) as
    | string
    | null
    | undefined;
  const [advancedKeys, setAdvancedKeys] = useState<string[]>([]);
  const [templateState, setTemplateState] = useState<
    "idle" | "loading" | "success" | "error"
  >("idle");
  const [manualTemplateId, setManualTemplateId] = useState<string | undefined>();
  const [manualStyleValue, setManualStyleValue] = useState<
    string | undefined
  >();
  const [clearingPreference, setClearingPreference] = useState(false);
  const [libraryOverrides, setLibraryOverrides] = useState<
    Record<string, KnowledgeBase>
  >({});
  const bookmarkletRef = useRef<HTMLAnchorElement>(null);
  const submittingRef = useRef(false);
  const preferenceFixRef = useRef(false);
  const templateRequestSeq = useRef(0);
  const explicitStyleRef = useRef(false);
  const explicitTemplateRef = useRef(false);
  const libraries = useMemo(
    () =>
      knowledgeBases.length > 0
        ? knowledgeBases
        : knowledgeBase
          ? [knowledgeBase]
          : [],
    [knowledgeBases, knowledgeBase],
  );
  const effectiveLibraries = useMemo(
    () =>
      libraries.map((item) => libraryOverrides[item.id] || item),
    [libraries, libraryOverrides],
  );
  const targetKnowledgeBase =
    effectiveLibraries.find((kb) => kb.id === selectedKbId) ||
    effectiveLibraries.find((kb) => kb.id === knowledgeBase?.id) ||
    effectiveLibraries[0] ||
    null;
  const targetKbIdRef = useRef<string | null>(targetKnowledgeBase?.id || null);
  const librariesRef = useRef<KnowledgeBase[]>(effectiveLibraries);
  useEffect(() => {
    librariesRef.current = effectiveLibraries;
    targetKbIdRef.current = targetKnowledgeBase?.id || null;
  }, [effectiveLibraries, targetKnowledgeBase]);
  const libraryPreferenceId = getLibraryTemplatePreference(targetKnowledgeBase);
  const libraryPreferenceTemplate = libraryPreferenceId
    ? templates.find((item) => item.id === libraryPreferenceId)
    : undefined;
  const templatePreferenceInvalid =
    templateState === "success" &&
    Boolean(libraryPreferenceId) &&
    !libraryPreferenceTemplate;
  const defaultTemplate = templates.find((item) => item.is_default);
  const autoTemplate = libraryPreferenceId
    ? libraryPreferenceTemplate
    : defaultTemplate;
  const manualTemplate = manualTemplateId
    ? templates.find((item) => item.id === manualTemplateId)
    : undefined;
  const templateSourceLabel =
    manualTemplateId
      ? `手动选择：${manualTemplate?.name || "已选模板"}`
      : templatePreferenceInvalid
        ? "自动带入：当前知识库偏好已失效，未手选时不会导入"
        : libraryPreferenceTemplate
          ? `自动带入：当前知识库偏好「${libraryPreferenceTemplate.name}」`
          : defaultTemplate
            ? `自动带入：个人默认模板「${defaultTemplate.name}」`
            : "自动：未设置知识库偏好或个人默认，使用系统默认结构";
  const styleSourceLabel = manualStyleValue
    ? manualStyleValue === "__default__"
      ? "手动选择：跟随当前生效模板的默认详略"
      : "手动选择：显式整理详略优先于模板默认"
    : autoTemplate
      ? `自动带入：沿用当前生效模板「${autoTemplate.name}」的默认详略（${STYLE_LABEL[autoTemplate.default_style]}）`
      : "自动：沿用当前生效模板的默认详略";
  const showChapterContext = Boolean(
    initialTopicId &&
      initialTopicName &&
      targetKnowledgeBase?.id === (initialKbId || knowledgeBase?.id) &&
      selectedTopicId === initialTopicId,
  );

  const reset = () => {
    templateRequestSeq.current += 1;
    explicitStyleRef.current = false;
    explicitTemplateRef.current = false;
    preferenceFixRef.current = false;
    targetKbIdRef.current = null;
    form.resetFields();
    setFileList([]);
    setMode("text");
    setFeedback(null);
    setImageProgress(null);
    setSelectedKbId(null);
    setAdvancedKeys([]);
    setTemplates([]);
    setTemplateState("idle");
    setManualTemplateId(undefined);
    setManualStyleValue(undefined);
    setClearingPreference(false);
    setLibraryOverrides({});
  };

  const applyTemplateDefaultsTo = (
    kb: KnowledgeBase | null,
    availableTemplates: SummaryTemplate[],
  ) => {
    if (explicitTemplateRef.current) return;
    const prefId = getLibraryTemplatePreference(kb);
    if (prefId) {
      const preferred = availableTemplates.find((item) => item.id === prefId);
      if (preferred) {
        form.setFieldValue("template_id", preferred.id);
        if (!explicitStyleRef.current) {
          form.setFieldValue("summary_style", preferred.default_style);
        }
        return;
      }
      // 失效的库偏好不能静默落到个人默认；交给后端与界面明确提示，除非用户手动选择模板。
      form.setFieldValue("template_id", undefined);
      if (!explicitStyleRef.current) {
        form.setFieldValue("summary_style", undefined);
      }
      return;
    }
    const fallback = availableTemplates.find((item) => item.is_default);
    if (fallback) {
      form.setFieldValue("template_id", fallback.id);
      if (!explicitStyleRef.current) {
        form.setFieldValue("summary_style", fallback.default_style);
      }
      return;
    }
    form.setFieldValue("template_id", undefined);
    if (
      !explicitStyleRef.current &&
      form.getFieldValue("summary_style") !== undefined
    ) {
      form.setFieldValue("summary_style", undefined);
    }
  };

  const applyTemplateDefaults = (
    libraryId: string,
    availableTemplates: SummaryTemplate[],
    overrideKb?: KnowledgeBase | null,
  ) => {
    if (explicitTemplateRef.current) return;
    const kb =
      overrideKb !== undefined
        ? overrideKb
        : librariesRef.current.find((item) => item.id === libraryId) || null;
    applyTemplateDefaultsTo(kb, availableTemplates);
  };

  const loadTemplates = async () => {
    const requestId = ++templateRequestSeq.current;
    setTemplateState("loading");
    try {
      const result = await templateApi.list();
      if (requestId !== templateRequestSeq.current) return;
      setTemplates(result.data);
      setTemplateState("success");
      applyTemplateDefaults(targetKbIdRef.current || "", result.data);
    } catch {
      if (requestId !== templateRequestSeq.current) return;
      setTemplateState("error");
    }
  };

  const selectTargetLibrary = (id: string) => {
    if (!targetKnowledgeBase || id === targetKnowledgeBase.id) return;
    setSelectedKbId(id);
    targetKbIdRef.current = id;
    form.setFieldValue("collection_topic_id", null);
    setFeedback(null);
    if (!explicitTemplateRef.current) {
      form.setFieldValue("template_id", undefined);
      if (!explicitStyleRef.current) {
        form.setFieldValue("summary_style", undefined);
      }
      if (templateState === "success") {
        applyTemplateDefaults(id, templates);
      }
    }
  };

  const clearInvalidPreference = async () => {
    if (!targetKnowledgeBase || preferenceFixRef.current) return;
    const targetId = targetKnowledgeBase.id;
    preferenceFixRef.current = true;
    setClearingPreference(true);
    setFeedback(null);
    try {
      const result = await knowledgeBaseApi.update(targetId, {
        summary_template_id: null,
      });
      setLibraryOverrides((current) => ({
        ...current,
        [result.data.id]: result.data,
      }));
      onKnowledgeBaseUpdated?.(result.data);
      librariesRef.current = librariesRef.current.map((item) =>
        item.id === result.data.id ? result.data : item,
      );
      if (templateState === "success") {
        applyTemplateDefaults(targetId, templates, result.data);
      }
      message.success("已清除失效的知识库偏好，将跟随个人默认模板");
    } catch (error) {
      const detail = errorMessage(error);
      setFeedback({
        type: "error",
        message: "清除知识库偏好失败",
        description: detail,
      });
      message.error(detail);
    } finally {
      preferenceFixRef.current = false;
      setClearingPreference(false);
    }
  };

  const submit = async () => {
    if (loading || submittingRef.current) return;
    if (mode === "browser") {
      window.open("/capture", "_blank", "noopener,noreferrer");
      return;
    }
    const destinationKb = targetKnowledgeBase;
    if (!destinationKb) {
      message.info("请先创建一个知识库");
      return;
    }
    const manualTemplateReady =
      mode === "text" &&
      Boolean(
        explicitTemplateRef.current &&
          manualTemplateId &&
          templates.some((item) => item.id === manualTemplateId),
      );
    if (templatePreferenceInvalid && !manualTemplateReady) {
      setFeedback({
        type: "error",
        message: "当前知识库的偏好模板已失效",
        description:
          mode === "text"
            ? "请先在“更多整理选项”中手动选择有效模板，或清除/更换知识库偏好后再导入。本次未保存资料，也未调用模型。"
            : "请先清除或更换知识库偏好后再导入。本次未保存资料，也未调用模型。",
      });
      return;
    }
    setFeedback(null);
    submittingRef.current = true;
    setLoading(true);
    try {
      const common = await form.validateFields([
        "title",
        "collection_topic_id",
      ]);
      if (mode === "text") {
        const values = await form.validateFields([
          "title",
          "text",
          "summary_style",
          "template_id",
        ]);
        // 自动带入只用于界面提示；只有用户手动选择的模板/详略才作为显式参数提交，
        // 其余交由后端按“知识库偏好 → 个人默认 → 系统默认”解析。
        const explicitTemplateId = explicitTemplateRef.current
          ? templates.some((item) => item.id === values.template_id)
            ? values.template_id
            : undefined
          : undefined;
        const explicitSummaryStyle =
          explicitStyleRef.current &&
          values.summary_style &&
          values.summary_style !== "__default__"
            ? values.summary_style
            : undefined;
        const result = await contentApi.importText({
          kb_id: destinationKb.id,
          title: common.title.trim(),
          collection_topic_id: common.collection_topic_id || null,
          text: values.text.trim(),
          summary_style: explicitSummaryStyle,
          template_id: explicitTemplateId,
        });
        onImported(result.data);
      } else if (mode === "url") {
        const values = await form.validateFields(["url"]);
        const result = await contentApi.importUrl({
          title: common.title.trim(),
          collection_topic_id: common.collection_topic_id || null,
          kb_id: destinationKb.id,
          url: values.url.trim(),
        });
        onImported(result.data);
      } else {
        const selectedFiles = fileList.filter(
          (item): item is UploadFile & { originFileObj: File } =>
            Boolean(item.originFileObj),
        );
        if (!selectedFiles.length) {
          setFeedback({
            type: "error",
            message: "请先选择至少一张图片",
          });
          return;
        }

        const imported: ContentItem[] = [];
        const failed: Array<{ file: UploadFile; reason: string }> = [];
        for (const [index, uploadFile] of selectedFiles.entries()) {
          setImageProgress({ current: index + 1, total: selectedFiles.length });
          try {
            const result = await contentApi.importImage(
              destinationKb.id,
              uploadFile.originFileObj,
              common.title.trim(),
              common.collection_topic_id || null,
            );
            imported.push(result.data);
          } catch (error) {
            failed.push({ file: uploadFile, reason: errorMessage(error) });
          }
        }

        imported.forEach(onImported);
        if (failed.length) {
          setFileList(
            failed.map(({ file, reason }) => ({
              ...file,
              status: "error",
              error: new Error(reason),
            })),
          );
          setFeedback({
            type: imported.length ? "warning" : "error",
            message: imported.length
              ? `已导入 ${imported.length} 张，${failed.length} 张失败`
              : `${failed.length} 张图片均未导入`,
            description: `${failed[0].file.name}：${failed[0].reason}${
              failed.length > 1 ? "。失败图片已保留，可直接重试。" : ""
            }`,
          });
          if (imported.length) {
            message.success(`已成功导入 ${imported.length} 张图片`);
          } else {
            message.error(failed[0].reason);
          }
          return;
        }

        message.success(
          selectedFiles.length === 1
            ? `图片已保存到「${destinationKb.name}」，正在提炼摘要与知识点`
            : `${selectedFiles.length} 张图片已保存到「${destinationKb.name}」，正在提炼摘要与知识点`,
        );
        reset();
        onClose();
        return;
      }

      message.success(
        `资料已保存到「${destinationKb.name}」，正在提炼摘要与知识点`,
      );
      reset();
      onClose();
    } catch (error) {
      if ((error as { errorFields?: unknown }).errorFields) return;
      const detail = errorMessage(error);
      setFeedback({
        type: "error",
        message: mode === "url" ? "网页导入失败" : "资料保存失败",
        description: detail,
      });
      message.error(detail);
    } finally {
      submittingRef.current = false;
      setLoading(false);
      setImageProgress(null);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={() => {
        if (loading) return;
        reset();
        onClose();
      }}
      afterOpenChange={(isOpen) => {
        if (isOpen) void loadTemplates();
        else reset();
      }}
      width="min(560px, 100vw)"
      title={null}
      className="import-drawer"
      closable={!loading}
      keyboard={!loading}
      maskClosable={!loading}
      footer={
        <div className="drawer-footer">
          <div className="ai-hint">
            <StarOutlined />
            <span>
              保存后先提炼摘要与知识点；已有章节时系统可能自动归类，结果请在知识脉络查看
            </span>
          </div>
          <Button
            type="primary"
            size="large"
            aria-label={mode === "browser" ? "打开采集接收页" : "保存并整理"}
            loading={loading}
            onClick={submit}
            icon={
              loading ? (
                <LoadingOutlined />
              ) : mode === "browser" ? (
                <ReadOutlined />
              ) : (
                <StarOutlined />
              )
            }
          >
            {loading && imageProgress
              ? `正在识别 ${imageProgress.current}/${imageProgress.total}`
              : mode === "browser"
                ? "打开采集接收页"
                : "保存并整理"}
          </Button>
        </div>
      }
    >
      <div className="drawer-heading">
        <Typography.Title level={2}>添加资料</Typography.Title>
        <Typography.Paragraph>
          先填写要保存的内容，再确认保存到哪个知识库和章节。保存后先提炼摘要与知识点；知识脉络的首次生成需到知识脉络页主动发起，已有章节时的归类结果请在知识脉络查看或确认。
        </Typography.Paragraph>
        {open && <ModelSourceNotice />}
      </div>

      <Segmented
        block
        disabled={loading}
        value={mode}
        onChange={(value) => {
          setMode(value as ImportMode);
          setFeedback(null);
          if (value === "browser") {
            setBookmarklet(
              createBrowserCollectorBookmarklet(
                `${window.location.origin}/capture`,
              ),
            );
          }
        }}
        options={[
          { label: "文本", value: "text" },
          { label: "网页", value: "url" },
          { label: "图片", value: "image" },
          { label: "网页采集", value: "browser" },
        ]}
      />

      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        className="import-form"
        initialValues={{ collection_topic_id: initialTopicId || null }}
        onValuesChange={(changedValues) => {
          if (changedValues.summary_style !== undefined) {
            explicitStyleRef.current = true;
            setManualStyleValue(changedValues.summary_style);
          }
          if (changedValues.template_id) {
            explicitTemplateRef.current = true;
            setManualTemplateId(changedValues.template_id);
          }
          setFeedback(null);
        }}
      >
        {feedback && (
          <Alert
            className="import-feedback"
            type={feedback.type}
            message={feedback.message}
            description={feedback.description}
            showIcon
            closable
            onClose={() => setFeedback(null)}
          />
        )}

        {mode !== "browser" && (
          <Form.Item
            name="title"
            label="资料标题"
            rules={[
              { required: true, whitespace: true, message: "请填写资料标题" },
              { max: 500 },
            ]}
          >
            <Input placeholder="为这份资料填写清楚的标题" />
          </Form.Item>
        )}

        {mode === "text" && (
          <Form.Item
            name="text"
            label="正文"
            rules={[{ required: true, message: "粘贴或输入一些内容吧" }]}
          >
            <Input.TextArea
              placeholder="一段文章、课堂笔记、会议记录，或刚刚冒出来的想法……"
              autoSize={{ minRows: 10, maxRows: 18 }}
              showCount
            />
          </Form.Item>
        )}

        {mode === "url" && (
          <>
            <Form.Item
              name="url"
              label="网页链接"
              rules={[
                { required: true, message: "请粘贴链接" },
                { type: "url", message: "请输入完整的网址" },
              ]}
            >
              <Input
                prefix={<LinkOutlined />}
                placeholder="https://..."
                size="large"
              />
            </Form.Item>
            <p className="import-mode-hint">
              系统会尝试读取网页正文；若平台限制读取，请改用文本方式粘贴内容。
            </p>
          </>
        )}

        {mode === "image" && (
          <div className="import-upload-block">
            <Upload.Dragger
              accept="image/png,image/jpeg,image/webp"
              multiple
              maxCount={MAX_IMAGE_COUNT}
              disabled={loading}
              fileList={fileList}
              beforeUpload={(file) => {
                if (!isSupportedImage(file)) {
                  setFeedback({
                    type: "error",
                    message: `${file.name} 不是支持的图片格式`,
                    description: "请选择 PNG、JPG、JPEG 或 WEBP 图片。",
                  });
                  return Upload.LIST_IGNORE;
                }
                if (file.size > MAX_IMAGE_SIZE) {
                  setFeedback({
                    type: "error",
                    message: `${file.name} 超过 10 MB`,
                    description: "请压缩图片后再试。",
                  });
                  return Upload.LIST_IGNORE;
                }
                setFeedback(null);
                return false;
              }}
              onChange={({ fileList: next }) => {
                setFileList(next.slice(0, MAX_IMAGE_COUNT));
              }}
            >
              <p className="ant-upload-drag-icon">
                <UploadOutlined />
              </p>
              <p className="ant-upload-text">拖到这里，或点击选择多张图片</p>
              <p className="ant-upload-hint">
                一次最多 {MAX_IMAGE_COUNT} 张，支持 PNG、JPG、WEBP，单张不超过
                10 MB
              </p>
            </Upload.Dragger>
          </div>
        )}

        {mode !== "browser" && (
          <section className="import-destination" aria-label="保存位置">
            <div className="import-section-heading">
              <strong>保存位置</strong>
              <span>资料先保存到所选知识库，并按所属章节归类。</span>
            </div>
            {targetKnowledgeBase ? (
              <div className="import-destination-grid">
                <div className="import-destination-field">
                  <label htmlFor="import-library-select">保存到知识库</label>
                  <Select
                    id="import-library-select"
                    aria-label="保存到知识库"
                    value={targetKnowledgeBase.id}
                    onChange={selectTargetLibrary}
                    disabled={loading}
                    options={effectiveLibraries.map((kb) => ({
                      value: kb.id,
                      label: kb.name,
                    }))}
                  />
                </div>
                <Form.Item
                  name="collection_topic_id"
                  label="所属章节"
                  className="import-topic-field"
                  extra="只决定这份资料的默认收藏位置，不会把整份资料拆开。"
                >
                  <TopicPicker
                    key={targetKnowledgeBase.id}
                    kbId={targetKnowledgeBase.id}
                    disabled={loading}
                  />
                </Form.Item>
              </div>
            ) : (
              <p className="import-destination-note">
                请先在「我的空间」创建知识库，再回来保存资料。
              </p>
            )}
            {showChapterContext && initialTopicName && (
              <div
                className="import-chapter-context"
                role="note"
                aria-label="章节添加说明"
              >
                <strong>从章节「{initialTopicName}」添加资料</strong>
                <span>
                  已预选保存到该知识库和章节。所属章节只是这份资料的默认收藏位置，不会拆开整份资料；整理出的知识点仍按内容归入合适章节，可以关联多个章节，不强制只留在本章。
                </span>
              </div>
            )}
            <p className="import-destination-note">
              <strong>所属章节</strong>是整份资料的默认收藏位置；
              <strong>知识点</strong>
              是整理后得到的独立内容，同一个知识点可以归到多个章节，原始资料只保存在当前知识库一份。
            </p>
            {mode !== "text" && (
              <p className="import-destination-note">
                当前导入方式沿用所选知识库的偏好模板；未设置偏好时使用个人默认模板与整理详略，保存后开始提炼。
              </p>
            )}
            {templatePreferenceInvalid && (
              <div
                className="import-template-preference-warning"
                role="alert"
              >
                <span>
                  {mode === "text"
                    ? "当前知识库的偏好模板已失效，未手动选择模板时不会静默改用个人默认，也不会在修复前保存资料；可在“更多整理选项”中手动选择有效模板绕过，或清除/更换知识库偏好。"
                    : "当前知识库的偏好模板已失效，不会静默改用个人默认，也不会在修复前保存资料；请先清除或更换知识库偏好。"}
                </span>
                <span className="import-template-preference-actions">
                  <Button
                    size="small"
                    disabled={clearingPreference}
                    aria-busy={clearingPreference || undefined}
                    icon={
                      clearingPreference ? (
                        <LoadingOutlined spin aria-hidden="true" />
                      ) : undefined
                    }
                    onClick={() => void clearInvalidPreference()}
                  >
                    清除失效偏好
                  </Button>
                  {onOpenTemplates && (
                    <Button size="small" onClick={onOpenTemplates}>
                      前往总结模板
                    </Button>
                  )}
                </span>
              </div>
            )}
          </section>
        )}

        {mode === "browser" && (
          <div className="import-mode-panel browser-capture-install">
            <div className="mode-illustration mode-browser">
              <ReadOutlined />
            </div>
            <Typography.Title level={4}>
              从已登录的网页采集内容
            </Typography.Title>
            <Typography.Paragraph type="secondary">
              适合小红书等限制服务端读取的平台。采集前会让你检查正文、图片和字幕，不会把登录
              Cookie 交给 KnowFlow。
            </Typography.Paragraph>

            <div className="bookmarklet-install-card">
              <strong>安装一次，以后随处使用</strong>
              <ol>
                <li>显示浏览器书签栏。</li>
                <li>把下面的按钮拖到书签栏。</li>
                <li>打开要保存的网页，点击这个书签。</li>
              </ol>
              <a
                ref={(element) => {
                  bookmarkletRef.current = element;
                  // React sanitizes javascript: URLs in JSX. This is a
                  // user-installed bookmarklet, so set it on the DOM node.
                  if (element && bookmarklet) {
                    element.setAttribute("href", bookmarklet);
                  }
                }}
                className="bookmarklet-button"
                draggable
                onClick={(event) => event.preventDefault()}
              >
                <ReadOutlined /> 保存到 KnowFlow
              </a>
              <Button
                icon={<CopyOutlined />}
                disabled={!bookmarklet}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(bookmarklet);
                    message.success("采集助手代码已复制，可粘贴为书签网址");
                  } catch {
                    setFeedback({
                      type: "error",
                      message: "无法复制采集助手代码",
                      description: "请直接把“保存到 KnowFlow”按钮拖到书签栏。",
                    });
                  }
                }}
              >
                复制书签网址
              </Button>
            </div>

            <Alert
              type="info"
              showIcon
              message="多图与视频的处理范围"
              description="多图会逐张 OCR 并合并为一条内容；视频会采集标题、文案、封面及网页已有字幕。页面没有字幕时暂不转写音轨，并会在导入前明确提示。"
            />
            <section
              className="import-destination import-destination-browser"
              aria-label="保存位置"
            >
              <div className="import-section-heading">
                <strong>保存位置</strong>
                <span>
                  打开采集接收页并检查预览后，再选择保存到哪个知识库与章节。
                </span>
              </div>
              <p className="import-destination-note">
                采集页会先让你核对标题、正文、图片和字幕，确认后再保存并开始整理；所属章节和知识点的关系与文本导入相同。
              </p>
            </section>
          </div>
        )}

        {mode === "text" && (
          <Collapse
            ghost
            className="import-advanced"
            activeKey={advancedKeys}
            onChange={(keys) =>
              setAdvancedKeys(
                (Array.isArray(keys) ? keys : [keys]).map((key) => String(key)),
              )
            }
            items={[
              {
                key: "advanced",
                label: "更多整理选项（模板与详略）",
                forceRender: true,
                children: (
                  <>
                    <div className="summary-options import-advanced-grid">
                    <Form.Item
                      name="summary_style"
                      label="整理详略"
                      extra={<span className="import-option-source">{styleSourceLabel}。自动详略会随目标库重算；手动选择优先于模板默认。</span>}
                    >
                      <Segmented
                        block
                        onChange={(value) => {
                          explicitStyleRef.current = true;
                          setManualStyleValue(String(value));
                        }}
                        options={[
                          { label: "跟随默认", value: "__default__" },
                          { label: "简明", value: "brief" },
                          { label: "中等", value: "medium" },
                          { label: "详细", value: "detailed" },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item
                      name="template_id"
                      label="总结模板"
                      extra={<span className="import-option-source">{templateSourceLabel}。自动模板仅作界面预选，切库会按新库重算，提交时由后端按“知识库偏好 → 个人默认 → 系统默认”解析；手动选择才作为显式模板提交。</span>}
                    >
                      <Select
                        aria-label="总结模板"
                        allowClear
                        loading={templateState === "loading"}
                        disabled={templateState === "loading"}
                        placeholder={
                          templateState === "loading"
                            ? "正在读取模板…"
                            : templatePreferenceInvalid
                              ? "偏好模板已失效，请选择模板或处理偏好"
                              : "自动：按知识库偏好或个人默认"
                        }
                        options={templates.map((item) => ({
                          value: item.id,
                          label: item.name,
                        }))}
                        onChange={(id) => {
                          const selected = templates.find(
                            (item) => item.id === id,
                          );
                          if (selected) {
                            explicitTemplateRef.current = true;
                            explicitStyleRef.current = true;
                            setManualTemplateId(selected.id);
                            setManualStyleValue(selected.default_style);
                            form.setFieldValue(
                              "summary_style",
                              selected.default_style,
                            );
                          } else {
                            explicitTemplateRef.current = false;
                            explicitStyleRef.current = false;
                            setManualTemplateId(undefined);
                            setManualStyleValue(undefined);
                            applyTemplateDefaults(
                              targetKbIdRef.current || "",
                              templates,
                            );
                          }
                        }}
                      />
                    </Form.Item>
                  </div>
                  {templateState === "error" && (
                    <div className="import-template-error" role="alert">
                      <span>
                        总结模板加载失败，将由后端按知识库偏好或个人默认模板与整理详略处理。
                      </span>
                      <Button
                        size="small"
                        onClick={() => void loadTemplates()}
                      >
                        重试加载模板
                      </Button>
                    </div>
                  )}
                </>
                ),
              },
            ]}
          />
        )}
      </Form>
    </Drawer>
  );
}
