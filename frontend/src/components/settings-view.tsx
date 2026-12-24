"use client";

import { useEffect, useRef, useState } from "react";
import {
  ApiOutlined,
  CloudServerOutlined,
  DownloadOutlined,
  HistoryOutlined,
  SafetyCertificateOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Alert, App, Button, Form, Input, Skeleton, Tag, Typography } from "antd";

import { ApiError, authApi, llmApi, mergeApi } from "@/services/api";
import type { KnowledgeBase, LLMConfig, MergeHistory } from "@/types";
import { parseApiDate } from "@/utils/format";
import { UserModelSettings } from "@/components/user-model-settings";
import { useAppStore } from "@/stores/app-store";

const SECTION_LINKS = [
  { id: "settings-profile", label: "个人信息" },
  { id: "settings-ai", label: "AI 模型" },
  { id: "settings-security", label: "账户安全" },
  { id: "settings-export", label: "数据导出" },
];

export function SettingsView({
  onSignOut,
  onOpenExport,
  knowledgeBase,
}: {
  onSignOut: () => void;
  onOpenExport: () => void;
  knowledgeBase: KnowledgeBase | null;
}) {
  const { message } = App.useApp();
  const [config, setConfig] = useState<LLMConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState<MergeHistory[]>([]);
  const [form] = Form.useForm();
  const [passwordForm] = Form.useForm();
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<"idle" | "success" | "error">(
    "idle",
  );
  const [testMessage, setTestMessage] = useState("");
  const [showAllHistory, setShowAllHistory] = useState(false);
  const savingProfileRef = useRef(false);
  const passwordRef = useRef(false);
  const testingRef = useRef(false);
  const setUser = useAppStore((state) => state.setUser);
  const user = useAppStore((state) => state.user);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      llmApi.config(),
      authApi.me(),
      mergeApi.history(knowledgeBase?.id),
    ])
      .then(([configResult, userResult, historyResult]) => {
        if (!active) return;
        if (configResult.status === "fulfilled")
          setConfig(configResult.value.data);
        if (historyResult.status === "fulfilled")
          setHistory(historyResult.value.data);
        if (userResult.status === "fulfilled") {
          setUser(userResult.value.data);
          form.setFieldsValue(userResult.value.data);
        }
        if (
          [configResult, userResult, historyResult].some(
            (result) => result.status === "rejected",
          )
        )
          message.error("部分设置读取失败，请重新进入设置重试");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [form, knowledgeBase?.id, message, setUser]);

  const jumpToSection = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => target.focus({ preventScroll: true }), 0);
  };

  const saveProfile = async () => {
    if (savingProfileRef.current || savingProfile) return;
    let values;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    savingProfileRef.current = true;
    setSavingProfile(true);
    setProfileError(null);
    try {
      const result = await authApi.updateMe(values);
      setUser(result.data);
      form.setFieldsValue(result.data);
      message.success("个人资料已保存");
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "保存失败，请稍后重试";
      setProfileError(detail);
      message.error(detail);
    } finally {
      setSavingProfile(false);
      savingProfileRef.current = false;
    }
  };

  const changePassword = async () => {
    if (passwordRef.current || changingPassword) return;
    let values;
    try {
      values = await passwordForm.validateFields();
    } catch {
      return;
    }
    passwordRef.current = true;
    setChangingPassword(true);
    setPasswordError(null);
    try {
      await authApi.changePassword({
        current_password: values.current_password,
        new_password: values.new_password,
      });
      message.success("密码已修改，请使用新密码重新登录");
      onSignOut();
    } catch (error) {
      const detail =
        error instanceof ApiError ? error.message : "修改密码失败，请稍后重试";
      setPasswordError(detail);
      message.error(detail);
    } finally {
      setChangingPassword(false);
      passwordRef.current = false;
    }
  };

  const testConnection = async () => {
    if (testingRef.current || testing) return;
    testingRef.current = true;
    setTesting(true);
    try {
      const result = await llmApi.test();
      setConnection("success");
      setTestMessage(`连接成功：${result.data.source} / ${result.data.model}`);
    } catch (error) {
      setConnection("error");
      setTestMessage(
        error instanceof ApiError ? error.message : "连接测试失败",
      );
    } finally {
      setTesting(false);
      testingRef.current = false;
    }
  };

  return (
    <div className="settings-view view-enter">
      <div className="settings-heading">
        <Typography.Title>设置</Typography.Title>
        <Typography.Paragraph>
          在这里管理个人信息、自己的 AI 模型密钥与默认来源、账户安全和数据导出；浏览设置不会调用模型。
        </Typography.Paragraph>
      </div>

      <nav className="settings-subnav" aria-label="设置分区">
        {SECTION_LINKS.map((item) => (
          <a
            key={item.id}
            href={`#${item.id}`}
            onClick={(event) => {
              event.preventDefault();
              jumpToSection(item.id);
            }}
          >
            {item.label}
          </a>
        ))}
      </nav>

      <section
        id="settings-profile"
        className="settings-block"
        aria-labelledby="settings-profile-title"
        tabIndex={-1}
      >
        <div className="settings-section-title">
          <UserOutlined />
          <div>
            <h2 id="settings-profile-title" className="settings-section-heading">
              个人信息
            </h2>
            <span>用于标识这个知识空间；后续可在此扩展资料偏好与用户画像</span>
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-profile-email">
            <span>登录邮箱</span>
            <strong>{user?.email || "读取中…"}</strong>
          </div>
          {profileError && (
            <Alert
              className="settings-inline-error"
              type="error"
              showIcon
              message="保存资料失败"
              description={`${profileError}。已填写内容已保留，可直接重试。`}
            />
          )}
          <Form
            form={form}
            layout="vertical"
            className="profile-form"
            onValuesChange={() => setProfileError(null)}
          >
            <Form.Item
              name="username"
              label="昵称"
              rules={[
                { required: true, message: "请输入昵称" },
                { min: 2, message: "昵称至少 2 个字符" },
              ]}
            >
              <Input placeholder="你的名字" />
            </Form.Item>
            <Form.Item name="avatar" label="头像地址">
              <Input placeholder="https://..." />
            </Form.Item>
            <Button
              type="primary"
              disabled={savingProfile}
              aria-busy={savingProfile || undefined}
              onClick={() => void saveProfile()}
            >
              {savingProfile && (
                <span className="button-spinner" aria-hidden="true" />
              )}
              保存资料
            </Button>
          </Form>
        </div>
      </section>

      <section
        id="settings-ai"
        className="settings-block"
        aria-labelledby="settings-ai-title"
        tabIndex={-1}
      >
        <div className="settings-section-title">
          <ApiOutlined />
          <div>
            <h2 id="settings-ai-title" className="settings-section-heading">
              AI 模型
            </h2>
            <span>
              填写自己的 API Key、选择供应商和模型，显式测试后再保存；高级地址按需展开
            </span>
          </div>
        </div>
        {loading ? (
          <div className="settings-card">
            <Skeleton active />
          </div>
        ) : config ? (
          <div className="settings-card provider-card">
            <div className="provider-main">
              <span className="provider-logo">
                <CloudServerOutlined />
              </span>
              <div>
                <strong>
                  部署默认模型 ·{" "}
                  {config.available_providers.find(
                    (provider) =>
                      provider.provider === config.current_provider,
                  )?.display_name || config.current_provider}
                </strong>
                <span>
                  {config.model_balanced ||
                    config.model_fast ||
                    "使用服务端默认模型"}
                </span>
              </div>
            </div>
            <Tag
              color={
                connection === "success"
                  ? "success"
                  : connection === "error"
                    ? "error"
                    : "default"
              }
              bordered={false}
            >
              {connection === "success"
                ? "连接成功"
                : connection === "error"
                  ? "连接失败"
                  : "尚未测试连接"}
            </Tag>
            {config.current_provider !== config.default_provider && (
              <Typography.Paragraph type="warning">
                默认厂商 {config.default_provider} 未配置，当前使用{" "}
                {config.current_provider}。
              </Typography.Paragraph>
            )}
            <div className="model-details">
              <span>
                <small>快速任务</small>
                {config.model_fast || "默认"}
              </span>
              <span>
                <small>深度整理</small>
                {config.model_quality || "默认"}
              </span>
              <span>
                <small>共享向量模型（部署配置）</small>
                {config.embedding_model || "默认"}
              </span>
            </div>
            <div className="provider-actions">
              <Button
                disabled={testing}
                aria-busy={testing || undefined}
                onClick={() => void testConnection()}
              >
                {testing && (
                  <span className="button-spinner" aria-hidden="true" />
                )}
                测试连接
              </Button>
              <span>测试当前已选择的聊天模型来源（不会自动保存个人配置）</span>
            </div>
            {testMessage && (
              <Typography.Paragraph
                className="connection-result"
                type={connection === "error" ? "danger" : "secondary"}
              >
                {testMessage}
              </Typography.Paragraph>
            )}
          </div>
        ) : (
          <Alert
            type="warning"
            showIcon
            message="部署默认模型信息读取失败"
            description="可重新进入设置重试；个人模型配置仍可在下方单独读取。"
          />
        )}
        <UserModelSettings />
      </section>

      <section
        id="settings-security"
        className="settings-block"
        aria-labelledby="settings-security-title"
        tabIndex={-1}
      >
        <div className="settings-section-title">
          <SafetyCertificateOutlined />
          <div>
            <h2
              id="settings-security-title"
              className="settings-section-heading"
            >
              账户安全
            </h2>
            <span>独立修改密码并核验原密码；修改成功后所有已登录设备的旧会话失效</span>
          </div>
        </div>
        <div className="settings-card">
          <div className="security-summary">
            <div>
              <strong>当前账号</strong>
              <span>{user?.email || "读取中…"}</span>
            </div>
            <div>
              <strong>当前会话</strong>
              <span>
                使用浏览器登录令牌；修改密码或管理员重置后旧令牌立即失效，需要重新登录。当前不提供逐设备会话列表。
              </span>
            </div>
            <div>
              <strong>私有部署管理员重置</strong>
              <span>
                如忘记密码，请联系部署管理员在服务器通过管理命令重置，不提供公开邮箱自助找回。
              </span>
            </div>
          </div>
          {passwordError && (
            <Alert
              className="settings-inline-error"
              type="error"
              showIcon
              message="修改密码失败"
              description={`${passwordError}。输入内容已保留，可直接重试。`}
            />
          )}
          <Form
            form={passwordForm}
            layout="vertical"
            className="profile-form security-password-form"
            onValuesChange={() => setPasswordError(null)}
          >
            <Form.Item
              name="current_password"
              label="当前密码"
              rules={[{ required: true, message: "请输入当前密码" }]}
            >
              <Input.Password autoComplete="current-password" />
            </Form.Item>
            <Form.Item
              name="new_password"
              label="新密码"
              rules={[
                { required: true, message: "请输入新密码" },
                { min: 6, max: 72, message: "新密码需为 6 至 72 个字符" },
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="confirm_password"
              label="确认新密码"
              dependencies={["new_password"]}
              rules={[
                { required: true, message: "请再次输入新密码" },
                ({ getFieldValue }) => ({
                  validator(_, value) {
                    return !value || getFieldValue("new_password") === value
                      ? Promise.resolve()
                      : Promise.reject(new Error("两次密码不一致"));
                  },
                }),
              ]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Button
              type="primary"
              disabled={changingPassword}
              aria-busy={changingPassword || undefined}
              onClick={() => void changePassword()}
            >
              {changingPassword && (
                <span className="button-spinner" aria-hidden="true" />
              )}
              修改密码
            </Button>
          </Form>
        </div>
        <div className="settings-card settings-logout-row">
          <div>
            <strong>退出当前空间</strong>
            <span>退出后，本机保存的登录令牌会被清除。</span>
          </div>
          <Button onClick={onSignOut}>退出登录</Button>
        </div>
      </section>

      <section
        id="settings-export"
        className="settings-block"
        aria-labelledby="settings-export-title"
        tabIndex={-1}
      >
        <div className="settings-section-title">
          <DownloadOutlined />
          <div>
            <h2 id="settings-export-title" className="settings-section-heading">
              数据导出
            </h2>
            <span>复用现有数据导出页的三模式导出、章节范围和隐私保护</span>
          </div>
        </div>
        <div className="settings-card settings-export-card">
          <div className="settings-export-copy">
            <strong>
              {knowledgeBase
                ? `当前知识库：${knowledgeBase.name}`
                : "尚未选择当前知识库"}
            </strong>
            <span>
              支持结构化 JSON（兼容）、纯净 Markdown 笔记和完整学习笔记；可按章节范围选择、按需附加摘要/问答/来源/标签/原文，并保护跨范围共享资料。请前往数据导出页选择和下载。
            </span>
          </div>
          <Button
            type="primary"
            aria-label="前往数据导出"
            icon={<DownloadOutlined />}
            onClick={onOpenExport}
          >
            前往数据导出
          </Button>
        </div>
        <details className="settings-history-details">
          <summary>
            <HistoryOutlined aria-hidden="true" />
            合并记录（当前知识库）
            {history.length ? ` · ${history.length} 条` : ""}
          </summary>
          <div className="settings-card merge-history-list">
            {history.length ? (
              (showAllHistory ? history : history.slice(0, 10)).map(
                (record) => (
                  <div key={record.id}>
                    <span className="history-mark">
                      <HistoryOutlined />
                    </span>
                    <div>
                      <strong>
                        合并了 {record.source_titles.length + 1} 条内容
                      </strong>
                      <span>
                        {record.source_titles.join("、") || "内容合并"}
                      </span>
                    </div>
                    <small>
                      {new Intl.DateTimeFormat("zh-CN").format(
                        parseApiDate(record.created_at),
                      )}
                    </small>
                  </div>
                ),
              )
            ) : (
              <Typography.Text type="secondary">
                当前知识库还没有合并记录
              </Typography.Text>
            )}
            {history.length > 10 && (
              <Button
                type="link"
                onClick={() => setShowAllHistory((value) => !value)}
              >
                {showAllHistory
                  ? "收起记录"
                  : `查看全部 ${history.length} 条记录`}
              </Button>
            )}
          </div>
        </details>
      </section>
    </div>
  );
}
