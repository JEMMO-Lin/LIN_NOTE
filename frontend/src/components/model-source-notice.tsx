"use client";
import { useEffect, useState } from "react";
import { Alert } from "antd";
import { userModelApi } from "@/services/api";

export function ModelSourceNotice() {
  const [text, setText] = useState("正在读取当前模型来源…");
  useEffect(() => {
    let active = true;
    userModelApi
      .list()
      .then(({ data }) => {
        if (!active) return;
        const config = data.configs.find((item) => item.id === data.selected);
        setText(
          data.selected === "deployment"
            ? "当前使用部署默认聊天模型（可能产生费用）"
            : config && (!config.enabled || !config.has_key)
              ? `已选择个人配置「${config.name}」，但配置已停用或没有密钥；不会改用部署模型。`
              : config
                ? `当前使用个人模型：${config.name} / ${config.model}`
                : "尚未选择聊天模型：请到设置选择；普通整理可能使用本地降级，模型生成操作将提示配置错误。",
        );
      })
      .catch(() => {
        if (active) setText("模型来源读取失败，请到设置检查后再生成。");
      });
    return () => {
      active = false;
    };
  }, []);
  return <Alert type="info" message={text} style={{ margin: "12px 0" }} />;
}
