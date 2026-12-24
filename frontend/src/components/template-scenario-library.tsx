"use client";

import { EditOutlined, PlusOutlined } from "@ant-design/icons";
import { Button, Tag } from "antd";

import type { SummaryTemplate } from "@/types";
import {
  TEMPLATE_SCENARIOS,
  type TemplateScenario,
  type TemplateScenarioKey,
} from "@/utils/template-library";

const STYLE_LABEL: Record<TemplateScenario["default_style"], string> = {
  brief: "简明",
  medium: "中等",
  detailed: "详细",
};

export function TemplateScenarioLibrary({
  existingByKey,
  similarByKey,
  recommendedKeys,
  onSelectScenario,
}: {
  existingByKey: Partial<Record<TemplateScenarioKey, SummaryTemplate>>;
  similarByKey: Partial<Record<TemplateScenarioKey, SummaryTemplate[]>>;
  recommendedKeys: TemplateScenarioKey[];
  onSelectScenario: (
    scenario: TemplateScenario,
    existing?: SummaryTemplate,
  ) => void;
}) {
  return (
    <section
      className="template-library-section"
      aria-labelledby="template-library-heading"
    >
      <div className="template-section-heading">
        <div>
          <span className="template-section-eyebrow">模板库</span>
          <h2 id="template-library-heading">按使用场景上手</h2>
          <p>
            对照输入示例和输出示例，选择最接近你资料的一种。点选后会带入现有模板编辑器，可继续改名、增删字段、调整详略后再保存；保存后才会用于后续导入和重新整理。
          </p>
        </div>
      </div>
      <div className="scenario-grid">
        {TEMPLATE_SCENARIOS.map((scenario) => {
          const existing = existingByKey[scenario.key];
          const similarCount = similarByKey[scenario.key]?.length || 0;
          const recommended = recommendedKeys.includes(scenario.key);
          return (
            <article
              className="scenario-card"
              key={scenario.key}
              aria-label={`${scenario.name}场景`}
            >
              <div className="scenario-card-head">
                <div>
                  <span className="scenario-tagline">{scenario.tagline}</span>
                  <h3>{scenario.name}</h3>
                </div>
                <div className="scenario-tags">
                  {recommended && (
                    <Tag bordered={false} color="green">
                      与你相关
                    </Tag>
                  )}
                  {existing ? (
                    <Tag bordered={false}>已创建</Tag>
                  ) : similarCount > 0 ? (
                    <Tag bordered={false} color="warning">
                      已有相似模板
                    </Tag>
                  ) : null}
                </div>
              </div>
              <p className="scenario-description">{scenario.description}</p>
              <div className="scenario-example-grid">
                <div className="scenario-example scenario-example-input">
                  <span className="scenario-example-label">输入示例</span>
                  <p>{scenario.inputExample}</p>
                </div>
                <div className="scenario-example scenario-example-output">
                  <span className="scenario-example-label">输出示例</span>
                  <dl className="scenario-output-list">
                    {scenario.fields.map((field) => (
                      <div key={field.name}>
                        <dt>{field.label}</dt>
                        <dd>{scenario.outputExample[field.name]}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
              <div className="scenario-actions">
                <span className="scenario-field-summary">
                  {scenario.fields.length} 个字段 ·{" "}
                  {STYLE_LABEL[scenario.default_style]}
                </span>
                <Button
                  type={existing ? "default" : "primary"}
                  icon={existing ? <EditOutlined /> : <PlusOutlined />}
                  aria-label={
                    existing
                      ? `编辑已创建模板：${scenario.name}`
                      : `使用场景创建模板：${scenario.name}`
                  }
                  onClick={() => onSelectScenario(scenario, existing)}
                >
                  {existing ? "编辑已创建模板" : "使用此场景"}
                </Button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
