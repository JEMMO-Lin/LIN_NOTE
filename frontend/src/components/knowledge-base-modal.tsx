"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, App, Button, Form, Input, Modal, Select } from "antd";

import { ApiError, knowledgeBaseApi, type Folder } from "@/services/api";
import type { KnowledgeBase } from "@/types";

const UNGROUPED_FOLDER = "__ungrouped__";

type KnowledgeBaseFormValues = {
  name: string;
  description?: string;
  category?: string;
  tags?: string[];
  folder_id?: string;
};

type Props = {
  open: boolean;
  editing?: KnowledgeBase | null;
  folders?: Folder[];
  foldersStatus?: "loading" | "success" | "error";
  foldersError?: string | null;
  defaultFolderId?: string | null;
  onClose: () => void;
  onSaved: (item: KnowledgeBase) => void;
  onRetryFolders?: () => void;
};

const categoryOptions = [
  "学习成长",
  "工作项目",
  "设计灵感",
  "生活记录",
  "兴趣探索",
  "其他",
].map((value) => ({ value, label: value }));

export function KnowledgeBaseModal({
  open,
  editing,
  folders = [],
  foldersStatus = "success",
  foldersError,
  defaultFolderId = null,
  onClose,
  onSaved,
  onRetryFolders,
}: Props) {
  const [form] = Form.useForm<KnowledgeBaseFormValues>();
  const { message } = App.useApp();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const submittingRef = useRef(false);
  const wasOpenRef = useRef(false);
  const userChangedFolderRef = useRef(false);
  const pendingTargetRef = useRef<string | null>(null);
  const selectedFolderId = Form.useWatch("folder_id", form) as
    | string
    | undefined;
  const foldersComplete = foldersStatus === "success";
  const selectedFolderMissing = Boolean(
    selectedFolderId &&
      selectedFolderId !== UNGROUPED_FOLDER &&
      !folders.some((folder) => folder.id === selectedFolderId),
  );
  const defaultTargetMissing = Boolean(
    defaultFolderId &&
      !folders.some((folder) => folder.id === defaultFolderId),
  );
  const folderSelectionUnavailable =
    open &&
    !editing &&
    foldersComplete &&
    (selectedFolderId
      ? selectedFolderMissing
      : defaultFolderId
        ? defaultTargetMissing
        : false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      submittingRef.current = false;
      userChangedFolderRef.current = false;
      pendingTargetRef.current = null;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    submittingRef.current = false;
    userChangedFolderRef.current = false;
    setSaveError("");
    const targetFolderAvailable = Boolean(
      !editing &&
        defaultFolderId &&
        foldersComplete &&
        folders.some((folder) => folder.id === defaultFolderId),
    );
    pendingTargetRef.current =
      !editing && defaultFolderId && !targetFolderAvailable
        ? defaultFolderId
        : null;
    const initialFolder = editing
      ? undefined
      : defaultFolderId
        ? targetFolderAvailable
          ? defaultFolderId
          : undefined
        : UNGROUPED_FOLDER;
    form.resetFields();
    form.setFieldsValue({
      name: editing?.name || "",
      description: editing?.description || "",
      category: editing?.category || undefined,
      tags: editing?.tags || [],
      folder_id: initialFolder,
    });
    // Reset only when the modal opens; folder refreshes while open must not overwrite input.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open || editing || foldersStatus !== "success") return;
    const pendingTarget = pendingTargetRef.current;
    if (pendingTarget) {
      pendingTargetRef.current = null;
      if (
        !userChangedFolderRef.current &&
        folders.some((folder) => folder.id === pendingTarget)
      ) {
        form.setFieldValue("folder_id", pendingTarget);
      }
      return;
    }
    if (selectedFolderMissing) {
      form.setFieldValue("folder_id", undefined);
    }
  }, [
    editing,
    folders,
    foldersStatus,
    form,
    open,
    selectedFolderMissing,
  ]);

  const closeModal = () => {
    if (saving || submittingRef.current) return;
    setSaveError("");
    onClose();
  };

  const submit = async () => {
    if (saving || submittingRef.current) return;
    submittingRef.current = true;
    try {
      const values = await form.validateFields();
      setSaving(true);
      setSaveError("");
      const baseValues = {
        name: values.name,
        description: values.description,
        category: values.category,
        tags: values.tags,
      };
      if (editing) {
        const result = await knowledgeBaseApi.update(editing.id, baseValues);
        message.success("知识库已更新");
        setSaveError("");
        onSaved(result.data);
        onClose();
      } else {
        const result = await knowledgeBaseApi.create({
          ...baseValues,
          folder_id:
            values.folder_id === UNGROUPED_FOLDER
              ? null
              : (values.folder_id as string),
        });
        message.success("新的知识库已创建");
        setSaveError("");
        onSaved(result.data);
        onClose();
      }
    } catch (error) {
      if ((error as { errorFields?: unknown }).errorFields) return;
      const detail =
        error instanceof ApiError ? error.message : "保存失败，请稍后重试";
      setSaveError(detail);
      message.error(error instanceof ApiError ? error.message : "保存失败");
      if (!editing && error instanceof ApiError && error.status === 404) {
        onRetryFolders?.();
      }
    } finally {
      setSaving(false);
      submittingRef.current = false;
    }
  };

  const folderStatusHelp = foldersComplete
    ? "选择“未分组”则暂不放入文件夹，之后可在我的空间移动。"
    : "文件夹分组读取完成后才能确认文件夹位置；也可手动选择“未分组”。";

  return (
    <Modal
      open={open}
      confirmLoading={saving}
      title={editing ? "编辑知识库" : "新建知识库"}
      okText={editing ? "保存修改" : "创建知识库"}
      cancelText="取消"
      onCancel={closeModal}
      onOk={submit}
      destroyOnHidden
      forceRender
      centered
      className="soft-modal"
    >
      <p className="modal-intro">
        给一类持续关注的主题留出独立空间，之后收进来的内容会在这里慢慢长成体系。
      </p>
      {saveError && (
        <Alert
          className="kb-modal-error"
          type="error"
          showIcon
          message="保存失败"
          description={saveError}
        />
      )}
      {!editing && foldersStatus === "error" && (
        <Alert
          className="kb-modal-folder-alert"
          type="warning"
          showIcon
          message="文件夹分组加载失败"
          description={`${foldersError ? `${foldersError}。` : ""}${
            defaultFolderId
              ? "无法确认目标文件夹，不会自动改存到未分组或其他文件夹。请重试读取，或手动选择“未分组”。"
              : "暂时无法确认文件夹分组；请重试读取后再选择文件夹，或手动选择“未分组”。"
          }`}
          action={
            onRetryFolders ? (
              <Button size="small" onClick={onRetryFolders}>
                重试读取
              </Button>
            ) : undefined
          }
        />
      )}
      {!editing && foldersStatus === "loading" && (
        <Alert
          className="kb-modal-folder-alert"
          type="info"
          showIcon
          message="正在读取文件夹分组"
          description={
            defaultFolderId
              ? "正在确认目标文件夹，读取完成前不会自动改存到其他位置。"
              : "读取完成前可先填写内容，稍后选择保存位置。"
          }
        />
      )}
      {folderSelectionUnavailable && (
        <Alert
          className="kb-modal-folder-alert"
          type="error"
          showIcon
          message={
            defaultFolderId ? "目标文件夹已不存在" : "请选择保存位置"
          }
          description="请重新选择保存位置；不会自动改存到未分组或其他文件夹。"
        />
      )}
      <Form form={form} layout="vertical" requiredMark={false}>
        <Form.Item
          name="name"
          label="知识库名称"
          rules={[
            { required: true, message: "请输入知识库名称" },
            { max: 100, message: "名称不能超过 100 个字符" },
          ]}
        >
          <Input placeholder="例如：产品设计灵感" autoFocus />
        </Form.Item>
        {!editing && (
          <Form.Item
            name="folder_id"
            label="保存到文件夹"
            extra={folderStatusHelp}
            rules={[
              {
                validator: async (_, value) => {
                  if (value === UNGROUPED_FOLDER) return;
                  if (!value) {
                    if (defaultFolderId && foldersStatus === "loading") {
                      throw new Error("正在读取文件夹，请稍候选择保存位置");
                    }
                    if (defaultFolderId && foldersStatus === "error") {
                      throw new Error(
                        "文件夹分组加载失败，无法确认目标文件夹；请重试读取或手动选择“未分组”",
                      );
                    }
                    if (defaultFolderId && foldersComplete) {
                      throw new Error(
                        "目标文件夹已不存在，请重新选择保存位置",
                      );
                    }
                    throw new Error("请选择保存位置");
                  }
                  if (!foldersComplete) {
                    throw new Error(
                      "文件夹分组尚未完整加载，请重试读取后再选择文件夹",
                    );
                  }
                  if (!folders.some((folder) => folder.id === value)) {
                    throw new Error("目标文件夹已不存在，请重新选择保存位置");
                  }
                },
              },
            ]}
          >
            <Select
              aria-label="保存到文件夹"
              placeholder={
                foldersStatus === "loading"
                  ? "正在读取文件夹…"
                  : "选择保存位置"
              }
              loading={foldersStatus === "loading"}
              notFoundContent={null}
              options={[
                { value: UNGROUPED_FOLDER, label: "未分组" },
                ...folders.map((folder) => ({
                  value: folder.id,
                  label: folder.name,
                  disabled:
                    !foldersComplete && folder.id !== selectedFolderId,
                })),
              ]}
              onChange={() => {
                userChangedFolderRef.current = true;
                setSaveError("");
              }}
            />
          </Form.Item>
        )}
        <Form.Item name="description" label="一句话描述">
          <Input.TextArea
            placeholder="这个空间准备收集什么？"
            autoSize={{ minRows: 3, maxRows: 5 }}
          />
        </Form.Item>
        <Form.Item name="category" label="分类">
          <Select
            allowClear
            showSearch
            placeholder="选择或输入分类"
            options={categoryOptions}
          />
        </Form.Item>
        <Form.Item name="tags" label="标签">
          <Select
            mode="tags"
            tokenSeparators={[",", "，"]}
            placeholder="输入后回车，可添加多个"
            maxCount={6}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}
