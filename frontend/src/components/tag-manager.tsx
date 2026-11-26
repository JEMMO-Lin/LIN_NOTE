"use client";

import { useState } from "react";
import { App, Button, Empty, Input, Modal, Tag, Typography } from "antd";
import { ApiError, topicApi } from "@/services/api";

export function TagManager() {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState<
    Array<{ id: string; name: string; aliases: string[] }>
  >([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const load = async () => {
    try {
      setTags((await topicApi.tags()).data);
      setOpen(true);
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "标签加载失败");
    }
  };
  const add = async (id: string) => {
    if (!drafts[id]?.trim()) return;
    setSaving(id);
    try {
      await topicApi.addAlias(id, drafts[id].trim());
      setDrafts((current) => ({ ...current, [id]: "" }));
      await load();
    } catch (error) {
      message.error(error instanceof ApiError ? error.message : "别名保存失败");
    } finally {
      setSaving(null);
    }
  };
  return (
    <>
      <Button onClick={load}>标签与同义别名</Button>
      <Modal
        title="规范标签与同义别名"
        open={open}
        onCancel={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>关闭</Button>}
      >
        <Typography.Paragraph>
          后续提取与手动编辑会复用规范标签；别名不会变成主题目录，也不会自动合并不同来源的知识点。
        </Typography.Paragraph>
        {tags.length ? (
          tags.map((tag) => (
            <section key={tag.id} style={{ marginBottom: 18 }}>
              <Typography.Text strong>{tag.name}</Typography.Text>
              <div>
                {tag.aliases.map((alias) => (
                  <Tag key={alias}>{alias}</Tag>
                ))}
              </div>
              <Input
                aria-label={`${tag.name}的同义别名`}
                value={drafts[tag.id] || ""}
                maxLength={50}
                onChange={(event) =>
                  setDrafts((current) => ({
                    ...current,
                    [tag.id]: event.target.value,
                  }))
                }
                placeholder="添加同义别名"
                onPressEnter={() => add(tag.id)}
              />
              <Button
                loading={saving === tag.id}
                disabled={!drafts[tag.id]?.trim()}
                onClick={() => add(tag.id)}
              >
                添加别名
              </Button>
            </section>
          ))
        ) : (
          <Empty description="提取或手动添加知识点标签后，可在此维护别名" />
        )}
      </Modal>
    </>
  );
}
