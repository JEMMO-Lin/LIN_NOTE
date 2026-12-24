"use client";

import { useRef, useState } from "react";
import { LoadingOutlined } from "@ant-design/icons";
import { Alert, App, Button, Select } from "antd";

import { ApiError, knowledgeBaseApi } from "@/services/api";
import type { KnowledgeBase, SummaryTemplate } from "@/types";
import { getLibraryTemplatePreference } from "@/utils/template-library";

type PreferenceAction = "save" | "clear";
type DraftState = {
  kbId: string;
  templateId: string | undefined;
};

export function TemplateLibraryPreference({
  knowledgeBases,
  activeKnowledgeBaseId,
  templates,
  templatesLoaded,
  templatesLoading,
  templatesError,
  onKnowledgeBaseUpdated,
}: {
  knowledgeBases: KnowledgeBase[];
  activeKnowledgeBaseId?: string | null;
  templates: SummaryTemplate[];
  templatesLoaded: boolean;
  templatesLoading: boolean;
  templatesError: string;
  onKnowledgeBaseUpdated?: (item: KnowledgeBase) => void;
}) {
  const { message } = App.useApp();
  const [userSelectedKbId, setUserSelectedKbId] = useState<string | null>(
    null,
  );
  const selectedKbId =
    userSelectedKbId &&
    knowledgeBases.some((item) => item.id === userSelectedKbId)
      ? userSelectedKbId
      : activeKnowledgeBaseId &&
          knowledgeBases.some((item) => item.id === activeKnowledgeBaseId)
        ? activeKnowledgeBaseId
        : knowledgeBases[0]?.id || null;
  const [draftState, setDraftState] = useState<DraftState | null>(null);
  const [overrides, setOverrides] = useState<Record<string, KnowledgeBase>>({});
  const [busyAction, setBusyAction] = useState<PreferenceAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorAction, setErrorAction] = useState<PreferenceAction>("save");
  const busyRef = useRef(false);

  const propLibrary =
    knowledgeBases.find((item) => item.id === selectedKbId) || null;
  const selectedLibrary = propLibrary
    ? overrides[propLibrary.id] || propLibrary
    : null;
  const preferenceId = getLibraryTemplatePreference(selectedLibrary);
  const preferenceTemplate = preferenceId
    ? templates.find((item) => item.id === preferenceId)
    : undefined;
  const preferenceInvalid = Boolean(
    preferenceId &&
      templatesLoaded &&
      !templatesError &&
      !preferenceTemplate,
  );
  const defaultTemplate = templates.find((item) => item.is_default);
  const draftTemplateId =
    draftState && draftState.kbId === selectedKbId
      ? draftState.templateId
      : templatesLoaded
        ? preferenceTemplate?.id
        : undefined;

  const updatePreference = async (
    action: PreferenceAction,
    templateId: string | null,
  ) => {
    if (busyRef.current || !selectedLibrary) return;
    busyRef.current = true;
    setBusyAction(action);
    setError(null);
    setErrorAction(action);
    try {
      const result = await knowledgeBaseApi.update(selectedLibrary.id, {
        summary_template_id: templateId,
      });
      setOverrides((current) => ({
        ...current,
        [result.data.id]: result.data,
      }));
      onKnowledgeBaseUpdated?.(result.data);
      setDraftState(null);
      message.success(
        templateId === null
          ? "已清除知识库偏好，将跟随个人默认模板"
          : "知识库偏好已保存",
      );
    } catch (reason) {
      const detail =
        reason instanceof ApiError
          ? reason.message
          : "保存失败，请稍后重试";
      setError(detail);
      setErrorAction(action);
      message.error(detail);
    } finally {
      busyRef.current = false;
      setBusyAction(null);
    }
  };

  const savePreference = () => {
    if (!draftTemplateId) return;
    void updatePreference("save", draftTemplateId);
  };

  const clearPreference = () => {
    void updatePreference("clear", null);
  };

  const busy = busyAction !== null;
  const canSave =
    Boolean(selectedLibrary) &&
    templatesLoaded &&
    !templatesLoading &&
    !templatesError &&
    Boolean(draftTemplateId) &&
    draftTemplateId !== preferenceId;
  const canClear =
    Boolean(selectedLibrary) &&
    !busy &&
    !templatesLoading &&
    preferenceId !== undefined;

  return (
    <section
      className="template-library-section template-preference-section"
      aria-labelledby="template-preference-heading"
    >
      <div className="template-section-heading">
        <div>
          <span className="template-section-eyebrow">按库偏好</span>
          <h2 id="template-preference-heading">为知识库指定默认模板</h2>
          <p>
            可以给不同知识库设置不同模板，也可以不设置。导入和重新整理时，手动选择的模板优先于知识库偏好，其次才是个人默认模板；这里只影响当前账号下的所选知识库。
          </p>
        </div>
      </div>
      <div className="template-preference-card">
        {knowledgeBases.length === 0 ? (
          <p className="template-preference-note">
            还没有知识库。请先到「我的空间」创建知识库，再回来设置按库偏好。
          </p>
        ) : (
          <>
            <div className="template-preference-grid">
              <label className="template-preference-field">
                <span>选择知识库</span>
                <Select
                  aria-label="选择要设置模板偏好的知识库"
                  value={selectedKbId}
                  disabled={busy}
                  onChange={(value) => {
                    setUserSelectedKbId(value);
                    setDraftState(null);
                    setError(null);
                  }}
                  options={knowledgeBases.map((item) => ({
                    value: item.id,
                    label: item.name,
                  }))}
                />
              </label>
              <label className="template-preference-field">
                <span>知识库偏好模板</span>
                <Select
                  aria-label="知识库偏好模板"
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={
                    templatesLoading
                      ? "正在读取模板…"
                      : "未设置（跟随个人默认）"
                  }
                  value={draftTemplateId}
                  disabled={
                    busy ||
                    !selectedLibrary ||
                    !templatesLoaded ||
                    Boolean(templatesError)
                  }
                  onChange={(value) => {
                    if (!selectedKbId) return;
                    setDraftState(
                      value
                        ? { kbId: selectedKbId, templateId: value }
                        : null,
                    );
                    setError(null);
                  }}
                  options={templates.map((item) => ({
                    value: item.id,
                    label: item.name,
                  }))}
                />
              </label>
            </div>

            <div className="template-preference-status" aria-live="polite">
              <span className="template-preference-status-label">
                当前生效
              </span>
              {!templatesLoaded || templatesLoading ? (
                <span>正在读取模板列表…</span>
              ) : templatesError ? (
                <span>模板列表读取失败，暂时无法校验偏好</span>
              ) : preferenceInvalid ? (
                <strong>知识库偏好模板已失效</strong>
              ) : preferenceTemplate ? (
                <strong>
                  知识库偏好「{preferenceTemplate.name}」
                </strong>
              ) : defaultTemplate ? (
                <span>
                  未设库偏好，导入时跟随个人默认「{defaultTemplate.name}」
                </span>
              ) : (
                <span>未设库偏好，使用系统默认整理结构（中等）</span>
              )}
            </div>
            <p className="template-preference-priority">
              优先级：手动选择模板 → 当前知识库偏好 → 个人默认模板。清除偏好后恢复个人默认，历史资料与已有模板保持不变。
            </p>

            {templatesError && (
              <Alert
                className="template-preference-error"
                type="error"
                showIcon
                message="模板列表读取失败，暂时无法设置或校验库偏好"
                description={templatesError}
              />
            )}
            {preferenceInvalid && !templatesError && (
              <Alert
                className="template-preference-invalid"
                type="warning"
                showIcon
                message="当前知识库的偏好模板已失效"
                description="直接导入或重新整理时会明确提示失效，不会静默改用个人默认。请重新选择并保存，或清除偏好。"
                action={
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={clearPreference}
                  >
                    清除失效偏好
                  </Button>
                }
              />
            )}
            {error && (
              <Alert
                className="template-preference-error"
                type="error"
                showIcon
                message={
                  errorAction === "clear"
                    ? "清除库偏好失败"
                    : "保存库偏好失败"
                }
                description={error}
                action={
                  <Button
                    size="small"
                    disabled={busy}
                    onClick={
                      errorAction === "clear"
                        ? clearPreference
                        : savePreference
                    }
                  >
                    {errorAction === "clear"
                      ? "重试清除偏好"
                      : "重试保存偏好"}
                  </Button>
                }
              />
            )}
            <div className="template-preference-actions">
              <Button
                type="primary"
                disabled={busy || !canSave}
                aria-busy={busyAction === "save" || undefined}
                icon={
                  busyAction === "save" ? (
                    <LoadingOutlined spin aria-hidden="true" />
                  ) : undefined
                }
                onClick={savePreference}
              >
                保存库偏好
              </Button>
              <Button
                disabled={busy || !canClear}
                aria-busy={busyAction === "clear" || undefined}
                icon={
                  busyAction === "clear" ? (
                    <LoadingOutlined spin aria-hidden="true" />
                  ) : undefined
                }
                onClick={clearPreference}
              >
                清除偏好
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
