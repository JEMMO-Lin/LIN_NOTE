"use client";
import { useState } from "react";
import { Alert, App, Button, Modal, Select, Space } from "antd";
import {
  ApiError,
  knowledgeApi,
  topicApi,
  type TopicTree,
} from "@/services/api";
import type { KnowledgeBase, KnowledgePoint } from "@/types";

export function CrossLibraryLinker({
  kbId,
  knowledgeBases,
  onChanged,
}: {
  kbId: string;
  knowledgeBases: KnowledgeBase[];
  onChanged: () => void;
}) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [points, setPoints] = useState<KnowledgePoint[]>([]);
  const [sourceVersion, setSourceVersion] = useState(0);
  const [pointId, setPointId] = useState<string>();
  const [targetId, setTargetId] = useState<string>();
  const [topicId, setTopicId] = useState<string>();
  const [target, setTarget] = useState<TopicTree>();
  const [busy, setBusy] = useState(false);
  const report = (error: unknown) =>
    message.error(error instanceof ApiError ? error.message : "关联操作失败");
  const start = async () => {
    try {
      const [result, source] = await Promise.all([
        knowledgeApi.points(kbId),
        topicApi.tree(kbId),
      ]);
      setPoints(result.data);
      setSourceVersion(source.data.version);
      setPointId(undefined);
      setTargetId(undefined);
      setTopicId(undefined);
      setTarget(undefined);
      setOpen(true);
    } catch (error) {
      report(error);
    }
  };
  const selectTarget = async (id: string) => {
    setTargetId(id);
    setTopicId(undefined);
    setTarget(undefined);
    try {
      setTarget((await topicApi.tree(id)).data);
    } catch (error) {
      report(error);
    }
  };
  const save = async () => {
    if (!pointId || !topicId || !target) return;
    setBusy(true);
    try {
      await topicApi.place(pointId, topicId, sourceVersion, {
        is_primary: false,
        expected_target_version: target.version,
      });
      setOpen(false);
      onChanged();
      message.success("跨库关联已确认，自动归类开关保持原设置");
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button disabled={knowledgeBases.length < 2} onClick={start}>
        建立跨库关联
      </Button>
      <Modal
        title="确认单次跨库关联"
        open={open}
        onCancel={() => setOpen(false)}
        onOk={save}
        okText="确认建立关联"
        confirmLoading={busy}
        okButtonProps={{ disabled: !pointId || !topicId || !target }}
      >
        <Alert
          type="info"
          message="只建立关联位置，不移动原文或主要位置，也不开启自动跨库归类"
        />
        <Space direction="vertical" style={{ width: "100%", marginTop: 16 }}>
          <Select
            aria-label="跨库关联知识点"
            style={{ width: "100%" }}
            value={pointId}
            onChange={setPointId}
            options={points.map((point) => ({
              value: point.id,
              label: point.title,
            }))}
            placeholder="选择当前库知识点"
          />
          <Select
            aria-label="跨库目标知识库"
            style={{ width: "100%" }}
            value={targetId}
            onChange={(id) => void selectTarget(id)}
            options={knowledgeBases
              .filter((kb) => kb.id !== kbId)
              .map((kb) => ({ value: kb.id, label: kb.name }))}
            placeholder="选择目标知识库"
          />
          <Select
            aria-label="跨库目标章节"
            style={{ width: "100%" }}
            value={topicId}
            onChange={setTopicId}
            disabled={!target}
            options={target?.nodes.map((node) => ({
              value: node.id,
              label: node.name,
            }))}
            placeholder="选择已有目标章节"
          />
        </Space>
      </Modal>
    </>
  );
}
