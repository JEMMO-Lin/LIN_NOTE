import type {
  KnowledgeBase,
  SummaryTemplate,
  TemplateField,
} from "@/types";

export type TemplateScenarioKey =
  | "learning"
  | "art"
  | "code"
  | "work"
  | "research"
  | "life";

export type TemplateScenario = {
  key: TemplateScenarioKey;
  name: string;
  tagline: string;
  description: string;
  default_style: "brief" | "medium" | "detailed";
  fields: TemplateField[];
  inputExample: string;
  outputExample: Record<string, string>;
};

export const TEMPLATE_SCENARIOS: TemplateScenario[] = [
  {
    key: "learning",
    name: "学习笔记",
    tagline: "课程、读书与复习",
    description:
      "把课堂、读书或课程资料整理成可复习的笔记：摘要、核心概念、例子和复习问题。",
    default_style: "medium",
    fields: [
      { name: "summary", label: "内容摘要", required: true, max_length: 300 },
      { name: "key_concepts", label: "核心概念", required: true, max_length: 500 },
      { name: "examples", label: "例子与应用", required: true, max_length: 400 },
      { name: "review_questions", label: "复习问题", required: true, max_length: 300 },
    ],
    inputExample:
      "光合作用是植物利用光能，将二氧化碳和水转化为有机物并释放氧气的过程。叶绿体中的叶绿素吸收光能，光反应产生 ATP 和 NADPH，暗反应固定二氧化碳合成葡萄糖。",
    outputExample: {
      summary: "光合作用是植物把光能转化为有机物并释放氧气的过程。",
      key_concepts: "光反应、暗反应、叶绿素、ATP 和 NADPH。",
      examples: "可结合“光照增强时氧气释放增加”理解光反应。",
      review_questions: "光反应与暗反应分别发生在哪里、各需要什么条件？",
    },
  },
  {
    key: "art",
    name: "艺术设计笔记",
    tagline: "绘画、设计、摄影与手工",
    description:
      "整理视觉艺术资料时，保留视觉元素、技法步骤、灵感应用和可执行的练习建议。",
    default_style: "medium",
    fields: [
      { name: "summary", label: "内容摘要", required: true, max_length: 300 },
      { name: "visual_elements", label: "视觉元素", required: true, max_length: 400 },
      { name: "techniques", label: "技法步骤", required: true, max_length: 500 },
      { name: "inspiration", label: "灵感与应用", required: true, max_length: 400 },
      { name: "practice", label: "练习建议", required: false, max_length: 300 },
    ],
    inputExample:
      "互补色是色相环上相对的两种颜色。绘画时先确定主色，再用小面积互补色提亮或强调视觉中心，避免两种颜色面积相近造成冲突。",
    outputExample: {
      summary: "互补色用于制造对比并突出视觉中心。",
      visual_elements: "色相环、主色、互补色、色彩面积比例。",
      techniques:
        "先确定主色；再用小面积互补色提亮或强调视觉中心；控制面积避免势均力敌。",
      inspiration: "适合用于海报标题、插画焦点和摆盘配色。",
      practice: "用一个主色配一种小面积互补色，做三组配色小稿。",
    },
  },
  {
    key: "code",
    name: "编程技术笔记",
    tagline: "语言、框架、算法与工程实践",
    description:
      "整理技术资料时，保留核心原理、可复用的用法示例、常见坑和实践建议。",
    default_style: "medium",
    fields: [
      { name: "summary", label: "内容摘要", required: true, max_length: 300 },
      { name: "principle", label: "核心原理", required: true, max_length: 500 },
      { name: "usage", label: "用法示例", required: true, max_length: 500 },
      { name: "pitfalls", label: "注意事项", required: true, max_length: 400 },
      { name: "practice", label: "实践建议", required: false, max_length: 300 },
    ],
    inputExample:
      "在 JavaScript 中，async/await 基于 Promise。await 会暂停当前 async 函数的执行，等待 Promise 完成后恢复，但不会阻塞其他任务；在循环中串行 await 可能比 Promise.all 更慢。",
    outputExample: {
      summary: "async/await 用同步写法组织 Promise 异步流程，但串行等待会影响性能。",
      principle:
        "await 暂停当前 async 函数并等待 Promise 完成，不阻塞其他任务；async 函数返回 Promise。",
      usage: "async function load(url) { const res = await fetch(url); return res.json(); }",
      pitfalls: "容易忽略错误处理；循环中的串行 await 可能比 Promise.all 慢。",
      practice: "把互不依赖的请求改为 Promise.all，并比较前后耗时。",
    },
  },
  {
    key: "work",
    name: "工作项目记录",
    tagline: "会议纪要、方案、流程与复盘",
    description:
      "把会议、项目方案和流程文档整理成方便跟进的结构：摘要、决策、行动项和风险。",
    default_style: "medium",
    fields: [
      { name: "summary", label: "内容摘要", required: true, max_length: 300 },
      { name: "decisions", label: "关键决策", required: true, max_length: 500 },
      { name: "action_items", label: "行动项", required: true, max_length: 500 },
      { name: "risks", label: "风险与依赖", required: true, max_length: 400 },
    ],
    inputExample:
      "评审会决定本周先上线导出功能，模板库延后到下周。前端负责补充导出字段说明，后端周三前完成接口联调；如果测试环境未就绪，则先发布内测版并记录阻塞项。",
    outputExample: {
      summary: "评审会确定导出功能优先上线，模板库顺延。",
      decisions: "本周先上线导出功能；模板库延后到下周。",
      action_items: "前端补充导出字段说明；后端周三前完成接口联调。",
      risks: "测试环境未就绪时需延后正式发布，可先发布内测版并记录阻塞项。",
    },
  },
  {
    key: "research",
    name: "阅读研究笔记",
    tagline: "论文、研究报告与深度文章",
    description:
      "按研究问题、方法、结论和局限梳理长文，适合论文阅读、文献综述和研究型资料。",
    default_style: "detailed",
    fields: [
      { name: "summary", label: "内容摘要", required: true, max_length: 300 },
      { name: "research_question", label: "研究问题", required: true, max_length: 300 },
      { name: "methods", label: "研究方法", required: true, max_length: 500 },
      { name: "findings", label: "主要结论", required: true, max_length: 500 },
      { name: "limitations", label: "局限", required: false, max_length: 300 },
    ],
    inputExample:
      "本研究选取 120 名大学生，通过四周间隔重复练习与对照组比较，发现间隔重复组的单词保持率显著更高；样本仅来自一所大学，长期效果仍需验证。",
    outputExample: {
      summary: "四周间隔重复练习提升了单词保持率，但样本范围有限。",
      research_question: "间隔重复练习能否提高大学生的单词保持率？",
      methods: "选取 120 名大学生，随机分为间隔重复组与对照组，进行四周对比。",
      findings: "间隔重复组的单词保持率显著高于对照组。",
      limitations: "样本仅来自一所大学，长期效果仍需进一步验证。",
    },
  },
  {
    key: "life",
    name: "生活实用记录",
    tagline: "菜谱、健康、旅行与日常经验",
    description:
      "把生活经验整理成能直接照着做的步骤，同时保留实用要点和容易忽略的提醒。",
    default_style: "medium",
    fields: [
      { name: "summary", label: "内容摘要", required: true, max_length: 300 },
      { name: "key_points", label: "实用要点", required: true, max_length: 400 },
      { name: "steps", label: "具体步骤", required: true, max_length: 500 },
      { name: "tips", label: "提醒与注意", required: false, max_length: 300 },
    ],
    inputExample:
      "番茄炒蛋：鸡蛋加少许盐打散，热锅冷油炒至刚凝固盛出；番茄切块下锅炒出汁，再加回鸡蛋，放少许糖和盐翻匀即可。",
    outputExample: {
      summary: "番茄炒蛋先炒蛋再炒番茄，最后合炒调味。",
      key_points: "鸡蛋加盐打散；热锅冷油；番茄先炒出汁；最后加少许糖和盐。",
      steps: "1. 鸡蛋打散加盐炒至刚凝固盛出；2. 番茄切块炒出汁；3. 加回鸡蛋调味翻匀。",
      tips: "鸡蛋不要炒得过老，番茄充分出汁后再合炒。",
    },
  },
];

export const SUMMARY_TEMPLATE_PREFERENCE_KEY = "summary_template_id";
export const LEGACY_ONBOARDING_DONE_KEY = "knowflow-onboarding-done";
const SCENARIO_INTERESTS_PREFIX = "knowflow-template-interests:";
const SCENARIO_MAP_PREFIX = "knowflow-template-scenario-map:";

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  return window.localStorage;
}

export function onboardingDoneStorageKey(userId?: string | null) {
  return userId
    ? `${LEGACY_ONBOARDING_DONE_KEY}:${userId}`
    : LEGACY_ONBOARDING_DONE_KEY;
}

export function hasCompletedOnboarding(userId?: string | null) {
  const browserStorage = storage();
  if (!browserStorage) return false;
  if (
    browserStorage.getItem(LEGACY_ONBOARDING_DONE_KEY) === "true"
  ) {
    return true;
  }
  return userId
    ? browserStorage.getItem(onboardingDoneStorageKey(userId)) === "true"
    : false;
}

export function markOnboardingDone(userId?: string | null) {
  const browserStorage = storage();
  if (!browserStorage) return;
  browserStorage.setItem(onboardingDoneStorageKey(userId), "true");
}

export function readScenarioInterests(
  userId?: string | null,
): TemplateScenarioKey[] {
  const browserStorage = storage();
  if (!browserStorage || !userId) return [];
  try {
    const parsed = JSON.parse(
      browserStorage.getItem(`${SCENARIO_INTERESTS_PREFIX}${userId}`) || "[]",
    );
    if (!Array.isArray(parsed)) return [];
    const known = new Set(TEMPLATE_SCENARIOS.map((scenario) => scenario.key));
    return parsed.filter(
      (key): key is TemplateScenarioKey =>
        typeof key === "string" && known.has(key as TemplateScenarioKey),
    );
  } catch {
    return [];
  }
}

export function saveScenarioInterests(
  userId: string | null | undefined,
  keys: TemplateScenarioKey[],
) {
  const browserStorage = storage();
  if (!browserStorage || !userId) return;
  const unique = Array.from(new Set(keys));
  const key = `${SCENARIO_INTERESTS_PREFIX}${userId}`;
  if (unique.length) browserStorage.setItem(key, JSON.stringify(unique));
  else browserStorage.removeItem(key);
}

function readScenarioMap(
  userId?: string | null,
): Partial<Record<TemplateScenarioKey, string>> {
  const browserStorage = storage();
  if (!browserStorage || !userId) return {};
  try {
    const parsed = JSON.parse(
      browserStorage.getItem(`${SCENARIO_MAP_PREFIX}${userId}`) || "{}",
    );
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Partial<Record<TemplateScenarioKey, string>> = {};
    TEMPLATE_SCENARIOS.forEach((scenario) => {
      const value = (parsed as Record<string, unknown>)[scenario.key];
      if (typeof value === "string" && value.trim()) {
        result[scenario.key] = value;
      }
    });
    return result;
  } catch {
    return {};
  }
}

function writeScenarioMap(
  userId: string | null | undefined,
  map: Partial<Record<TemplateScenarioKey, string>>,
) {
  const browserStorage = storage();
  if (!browserStorage || !userId) return;
  const key = `${SCENARIO_MAP_PREFIX}${userId}`;
  if (Object.keys(map).length) browserStorage.setItem(key, JSON.stringify(map));
  else browserStorage.removeItem(key);
}

export function linkScenarioTemplate(
  userId: string | null | undefined,
  scenarioKey: TemplateScenarioKey,
  templateId: string,
) {
  const map = readScenarioMap(userId);
  map[scenarioKey] = templateId;
  writeScenarioMap(userId, map);
}

export function unlinkScenarioTemplate(
  userId: string | null | undefined,
  templateId: string,
) {
  const map = readScenarioMap(userId);
  let changed = false;
  TEMPLATE_SCENARIOS.forEach((scenario) => {
    if (map[scenario.key] === templateId) {
      delete map[scenario.key];
      changed = true;
    }
  });
  if (changed) writeScenarioMap(userId, map);
}

export function findSimilarScenarioTemplates(
  templates: SummaryTemplate[],
  scenario: TemplateScenario,
): SummaryTemplate[] {
  const normalizedName = scenario.name.trim().toLowerCase();
  const sameName = templates.filter(
    (item) => item.name.trim().toLowerCase() === normalizedName,
  );
  const sameNameIds = new Set(sameName.map((item) => item.id));
  const byFieldContainment = templates.filter((item) => {
    if (sameNameIds.has(item.id)) return false;
    const names = new Set(item.fields.map((field) => field.name));
    return scenario.fields.every((field) => names.has(field.name));
  });
  return [...sameName, ...byFieldContainment];
}

export function getScenarioTemplate(
  templates: SummaryTemplate[],
  scenario: TemplateScenario,
  userId?: string | null,
) {
  // 只有用户通过场景保存/明确关联过的模板才算“已创建”；同名或字段包含只作为相似提示。
  const mappedId = readScenarioMap(userId)[scenario.key];
  if (!mappedId) return undefined;
  return templates.find((item) => item.id === mappedId);
}

export function getLibraryTemplatePreference(
  knowledgeBase?: KnowledgeBase | null,
): string | undefined {
  const value = knowledgeBase?.settings?.[SUMMARY_TEMPLATE_PREFERENCE_KEY];
  return typeof value === "string" && value.trim() ? value : undefined;
}
