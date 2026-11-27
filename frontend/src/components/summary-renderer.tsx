"use client";
import { Typography } from "antd";
import type { TemplateField } from "@/types";

export function SummaryRenderer({
  result,
  fields = [],
}: {
  result: Record<string, unknown>;
  fields?: TemplateField[];
}) {
  const keys = fields.length
    ? fields.map((field) => field.name)
    : Object.keys(result).filter((key) => key !== "distillation");
  return (
    <div className="custom-result-grid">
      {keys.map((key, index) => {
        const value = result[key];
        return (
          <article key={`${key}-${index}`}>
            <strong>
              {fields.find((field) => field.name === key)?.label ||
                key ||
                "未命名字段"}
            </strong>
            <Typography.Paragraph style={{ whiteSpace: "pre-wrap" }}>
              {value == null
                ? "未返回此字段"
                : Array.isArray(value)
                  ? value.join("；")
                  : typeof value === "object"
                    ? JSON.stringify(value, null, 2)
                    : String(value)}
            </Typography.Paragraph>
          </article>
        );
      })}
    </div>
  );
}
