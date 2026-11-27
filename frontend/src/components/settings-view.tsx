"use client";

import { useEffect, useState } from "react";
import {
  ApiOutlined,
  CloudServerOutlined,
  DatabaseOutlined,
  SafetyCertificateOutlined,
  DownloadOutlined,
  HistoryOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { App, Button, Form, Input, Skeleton, Tag, Typography } from "antd";

import {
  ApiError,
  authApi,
  downloadAuthenticatedFile,
  knowledgeBaseApi,
  llmApi,
  mergeApi,
} from "@/services/api";
import type { KnowledgeBase, LLMConfig, MergeHistory } from "@/types";
import { parseApiDate } from "@/utils/format";
import { UserModelSettings } from "@/components/user-model-settings";
import { useAppStore } from "@/stores/app-store";

export function SettingsView({
  onSignOut,
  knowledgeBase,
}: {
  onSignOut: () => void;
  knowledgeBase: KnowledgeBase | null;
}) {
  const { message } = App.useApp();
  const [config, setConfig] = useState<LLMConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState<MergeHistory[]>([]);
  const [form] = Form.useForm();
  const [passwordForm] = Form.useForm();
  const [savingProfile, setSavingProfile] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connection, setConnection] = useState<"idle" | "success" | "error">(
    "idle",
  );
  const [testMessage, setTestMessage] = useState("");
  const [showAllHistory, setShowAllHistory] = useState(false);
  const setUser = useAppStore((state) => state.setUser);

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

  const saveProfile = async () => {
    try {
      const values = await form.validateFields();
      setSavingProfile(true);
      const result = await authApi.updateMe(values);
      setUser(result.data);
      message.success("个人资料已保存");
    } catch (error) {
      if ((error as { errorFields?: unknown }).errorFields) return;
      message.error(error instanceof ApiError ? error.message : "保存失败");
    } finally {
      setSavingProfile(false);
    }
  };

  const changePassword = async () => {
    try {
      const values = await passwordForm.validateFields();
      setChangingPassword(true);
      await authApi.changePassword({
        current_password: values.current_password,
        new_password: values.new_password,
      });
      message.success("密码已修改，请使用新密码重新登录");
      onSignOut();
    } catch (error) {
      if (error instanceof ApiError) message.error(error.message);
    } finally {
      setChangingPassword(false);
    }
  };

  const testConnection = async () => {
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
    }
  };

  const exportKb = async (format: "markdown" | "json") => {
    if (!knowledgeBase) {
      message.info("请先选择知识库");
      return;
    }
    try {
      await downloadAuthenticatedFile(
        knowledgeBaseApi.exportUrl(knowledgeBase.id, format),
        `${knowledgeBase.name}.${format === "markdown" ? "md" : "json"}`,
      );
      message.success("导出文件已生成");
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "导出失败");
    }
  };

  return (
    <div className="settings-view view-enter">
      <div className="settings-heading">
        <span className="eyebrow">YOUR PRIVATE SPACE</span>
        <Typography.Title>设置</Typography.Title>
        <Typography.Paragraph>
          查看当前服务连接与 AI 能力。敏感配置只保存在后端，不会发送到浏览器。
        </Typography.Paragraph>
      </div>

      <section className="settings-section">
        <div className="settings-section-title">
          <UserOutlined />
          <div>
            <strong>个人资料</strong>
            <span>用于标识这个知识空间</span>
          </div>
        </div>
        <div className="settings-card">
          <Form form={form} layout="vertical" className="profile-form">
            <Form.Item
              name="username"
              label="昵称"
              rules={[{ required: true }, { min: 2 }]}
            >
              <Input placeholder="你的名字" />
            </Form.Item>
            <Form.Item name="avatar" label="头像地址">
              <Input placeholder="https://..." />
            </Form.Item>
            <Button
              type="primary"
              loading={savingProfile}
              onClick={saveProfile}
            >
              保存资料
            </Button>
          </Form>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">
          <ApiOutlined />
          <div>
            <strong>部署服务信息</strong>
            <span>部署默认模型信息；聊天来源以下方个人模型选择为准</span>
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
                  {config.available_providers.find(
                    (provider) => provider.provider === config.current_provider,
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
                <small>知识检索</small>
                {config.embedding_model || "默认"}
              </span>
            </div>
            <Button loading={testing} onClick={testConnection}>
              测试连接
            </Button>
            {testMessage && (
              <Typography.Paragraph
                className="connection-result"
                type={connection === "error" ? "danger" : "secondary"}
              >
                {testMessage}
              </Typography.Paragraph>
            )}
          </div>
        ) : null}
      </section>

      <UserModelSettings />
      <section className="settings-section">
        <div className="settings-section-title">
          <SafetyCertificateOutlined />
          <div>
            <strong>数据与隐私</strong>
            <span>KnowFlow 适合部署在你自己的设备或私有服务中</span>
          </div>
        </div>
        <div className="privacy-grid">
          <div className="settings-card privacy-card">
            <DatabaseOutlined />
            <div>
              <strong>私有存储</strong>
              <span>笔记内容由你的后端数据库保存</span>
            </div>
          </div>
          <div className="settings-card privacy-card">
            <SafetyCertificateOutlined />
            <div>
              <strong>密钥隔离</strong>
              <span>AI 密钥不会出现在前端和浏览器中</span>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">
          <DownloadOutlined />
          <div>
            <strong>数据导出</strong>
            <span>将当前知识库保存为可迁移的 Markdown 或 JSON</span>
          </div>
        </div>
        <div className="settings-card export-card">
          <div>
            <strong>{knowledgeBase?.name || "尚未选择知识库"}</strong>
            <span>导出包含摘要、原文和全部知识点。</span>
          </div>
          <span>
            <Button
              icon={<DownloadOutlined />}
              onClick={() => exportKb("markdown")}
            >
              Markdown
            </Button>
            <Button
              icon={<DownloadOutlined />}
              onClick={() => exportKb("json")}
            >
              JSON
            </Button>
          </span>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-title">
          <HistoryOutlined />
          <div>
            <strong>合并历史</strong>
            <span>追溯当前知识库中的内容整理记录</span>
          </div>
        </div>
        <div className="settings-card merge-history-list">
          {history.length ? (
            (showAllHistory ? history : history.slice(0, 10)).map((record) => (
              <div key={record.id}>
                <span className="history-mark">
                  <HistoryOutlined />
                </span>
                <div>
                  <strong>
                    合并了 {record.source_titles.length + 1} 条内容
                  </strong>
                  <span>{record.source_titles.join("、") || "内容合并"}</span>
                </div>
                <small>
                  {new Intl.DateTimeFormat("zh-CN").format(
                    parseApiDate(record.created_at),
                  )}
                </small>
              </div>
            ))
          ) : (
            <Typography.Text type="secondary">还没有合并记录</Typography.Text>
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
      </section>

      <section className="settings-section">
        <div className="settings-section-title">
          <SafetyCertificateOutlined />
          <div>
            <strong>修改密码</strong>
            <span>修改成功后需重新登录</span>
          </div>
        </div>
        <div className="settings-card">
          <Form form={passwordForm} layout="vertical" className="profile-form">
            <Form.Item
              name="current_password"
              label="当前密码"
              rules={[{ required: true }]}
            >
              <Input.Password autoComplete="current-password" />
            </Form.Item>
            <Form.Item
              name="new_password"
              label="新密码"
              rules={[{ required: true }, { min: 6, max: 72 }]}
            >
              <Input.Password autoComplete="new-password" />
            </Form.Item>
            <Form.Item
              name="confirm_password"
              label="确认新密码"
              dependencies={["new_password"]}
              rules={[
                { required: true },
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
              loading={changingPassword}
              onClick={changePassword}
            >
              修改密码
            </Button>
          </Form>
        </div>
      </section>

      <section className="settings-section account-section">
        <div>
          <strong>退出当前空间</strong>
          <span>退出后，本机保存的登录令牌会被清除。</span>
        </div>
        <Button onClick={onSignOut}>退出登录</Button>
      </section>
    </div>
  );
}
