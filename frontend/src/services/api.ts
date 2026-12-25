import type {
  ApiResponse,
  ContentItem,
  KnowledgeBase,
  KnowledgeBaseInput,
  KnowledgeBaseStats,
  LLMConfig,
  KnowledgePoint,
  KnowledgeTree,
  AskResponse,
  MergeHistory,
  MergePreview,
  PaginatedResponse,
  SearchMode,
  SearchResult,
  TokenResponse,
  SimilarContent,
  SummaryTemplate,
  TemplateField,
  User,
  WikiEntry,
} from "@/types";
import { useAppStore } from "@/stores/app-store";
import type { BrowserCapturePayload } from "@/utils/browser-capture";

const API_BASE =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000/api/v1";

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function getToken() {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem("knowflow-token");
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  authenticated = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();

  if (!(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (authenticated && token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      "暂时连接不到服务，请确认后端已启动",
      0,
      "NETWORK_ERROR",
    );
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || (body?.code && body.code !== "OK")) {
    if (
      authenticated &&
      response.status === 401 &&
      typeof window !== "undefined"
    ) {
      useAppStore.getState().signOut();
    }
    throw new ApiError(
      body?.message || body?.detail?.[0]?.msg || "请求没有成功，请稍后重试",
      response.status,
      body?.code,
    );
  }
  return body as T;
}

export const authApi = {
  login: (payload: { email: string; password: string }) =>
    request<ApiResponse<TokenResponse>>(
      "/auth/login",
      { method: "POST", body: JSON.stringify(payload) },
      false,
    ),

  register: (payload: { username: string; email: string; password: string }) =>
    request<ApiResponse<User>>(
      "/auth/register",
      { method: "POST", body: JSON.stringify(payload) },
      false,
    ),

  me: () => request<ApiResponse<User>>("/auth/me"),

  changePassword: (payload: {
    current_password: string;
    new_password: string;
  }) =>
    request<ApiResponse<null>>("/auth/password", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateMe: (
    payload: Partial<Pick<User, "username" | "avatar" | "settings">>,
  ) =>
    request<ApiResponse<User>>("/auth/me", {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
};

export const knowledgeBaseApi = {
  list: () => request<PaginatedResponse<KnowledgeBase>>("/kb"),

  create: (payload: KnowledgeBaseInput) =>
    request<ApiResponse<KnowledgeBase>>("/kb", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  update: (id: string, payload: Partial<KnowledgeBaseInput>) =>
    request<ApiResponse<KnowledgeBase>>(`/kb/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  remove: (id: string) =>
    request<ApiResponse<null>>(`/kb/${id}`, { method: "DELETE" }),

  stats: (id: string) =>
    request<ApiResponse<KnowledgeBaseStats>>(`/kb/${id}/stats`),

  exportUrl: (id: string, format: "markdown" | "json") =>
    `${API_BASE}/kb/${id}/export?format=${format}`,
};

export const contentApi = {
  list: (
    kbId: string,
    page = 1,
    pageSize = 50,
    filters?: {
      status?: string;
      source_type?: string;
      keyword?: string;
      sort_by?: "newest" | "oldest" | "title";
      include_merged?: boolean;
      topic_id?: string;
      unclassified?: boolean;
    },
  ) => {
    const params = new URLSearchParams({
      kb_id: kbId,
      page: String(page),
      page_size: String(pageSize),
    });
    Object.entries(filters || {}).forEach(([key, value]) => {
      if (value !== undefined && value !== "") params.set(key, String(value));
    });
    return request<PaginatedResponse<ContentItem>>(
      `/contents?${params.toString()}`,
    );
  },

  detail: (id: string) => request<ApiResponse<ContentItem>>(`/contents/${id}`),

  importText: (payload: {
    kb_id: string;
    title: string;
    collection_topic_id?: string | null;
    text: string;
    summary_style?: "brief" | "medium" | "detailed";
    template_id?: string;
  }) =>
    request<ApiResponse<ContentItem>>("/contents/text", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  importUrl: (payload: {
    kb_id: string;
    url: string;
    title: string;
    collection_topic_id?: string | null;
  }) =>
    request<ApiResponse<ContentItem>>("/contents/url", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  importImage: (
    kbId: string,
    file: File,
    title: string,
    topicId?: string | null,
  ) => {
    const form = new FormData();
    form.append("file", file);
    form.append("title", title);
    if (topicId) form.append("collection_topic_id", topicId);
    return request<ApiResponse<ContentItem>>(
      `/contents/image?kb_id=${encodeURIComponent(kbId)}`,
      { method: "POST", body: form },
    );
  },

  importBrowserCapture: (
    kbId: string,
    payload: BrowserCapturePayload,
    topicId?: string | null,
  ) =>
    request<ApiResponse<ContentItem>>("/contents/browser-capture", {
      method: "POST",
      body: JSON.stringify({
        kb_id: kbId,
        url: payload.url,
        title: payload.title.trim(),
        collection_topic_id: topicId || null,
        text: payload.text,
        page_type: payload.page_type,
        image_urls: payload.image_urls,
        has_video: payload.has_video,
        subtitle_text: payload.subtitle_text,
        video_duration: payload.video_duration,
        captured_at: payload.captured_at,
      }),
    }),

  process: (
    id: string,
    payload: {
      summary_style?: "brief" | "medium" | "detailed";
      template_id?: string;
    } = {},
  ) =>
    request<ApiResponse<ContentItem>>(`/contents/${id}/process`, {
      method: "POST",
      body: JSON.stringify({
        summary_style: payload.summary_style || "medium",
        template_id: payload.template_id,
      }),
    }),

  cancelProcessing: (id: string) =>
    request<ApiResponse<ContentItem>>(`/contents/${id}/process/cancel`, {
      method: "POST",
    }),

  update: (
    id: string,
    payload: Partial<
      Pick<
        ContentItem,
        | "title"
        | "original_text"
        | "summary"
        | "extracted_knowledge"
        | "metadata"
      >
    >,
  ) =>
    request<ApiResponse<ContentItem>>(`/contents/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  remove: (id: string) =>
    request<ApiResponse<null>>(`/contents/${id}`, { method: "DELETE" }),
};

export const searchApi = {
  search: (payload: {
    kb_ids?: string[];
    folder_id?: string;
    topic_id?: string;
    content_ids?: string[];
    query: string;
    kb_id?: string;
    mode?: SearchMode;
    top_k?: number;
  }) =>
    request<ApiResponse<SearchResult[]>>("/search", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

export const llmApi = {
  config: () => request<ApiResponse<LLMConfig>>("/llm/config"),
  test: () =>
    request<ApiResponse<{ source: string; model: string; connected: boolean }>>(
      "/llm/test",
      {
        method: "POST",
        body: JSON.stringify({}),
      },
    ),
};

export const wikiApi = {
  list: (kbId?: string) =>
    request<PaginatedResponse<WikiEntry>>(
      `/wiki?published_only=false${kbId ? `&kb_id=${encodeURIComponent(kbId)}` : ""}`,
    ),
  update: (
    id: string,
    payload: { question?: string; answer?: string; is_published?: boolean },
  ) =>
    request<ApiResponse<WikiEntry>>(`/wiki/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (id: string) =>
    request<ApiResponse<null>>(`/wiki/${id}`, { method: "DELETE" }),
};

export const templateApi = {
  preview: (payload: {
    name: string;
    fields: TemplateField[];
    default_style: string;
    content_id: string;
  }) =>
    request<
      ApiResponse<{
        result: Record<string, unknown>;
        content_title: string;
        configuration_label?: string;
      }>
    >("/templates/preview", { method: "POST", body: JSON.stringify(payload) }),
  list: () => request<PaginatedResponse<SummaryTemplate>>("/templates"),
  create: (payload: {
    name: string;
    description?: string;
    fields: TemplateField[];
    default_style: "brief" | "medium" | "detailed";
    is_default?: boolean;
  }) =>
    request<ApiResponse<SummaryTemplate>>("/templates", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (id: string, payload: Partial<SummaryTemplate>) =>
    request<ApiResponse<SummaryTemplate>>(`/templates/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (id: string) =>
    request<ApiResponse<null>>(`/templates/${id}`, { method: "DELETE" }),
};

export const knowledgeApi = {
  points: (kbId: string, contentId?: string) => {
    const params = new URLSearchParams({ kb_id: kbId });
    if (contentId) params.set("content_id", contentId);
    return request<PaginatedResponse<KnowledgePoint>>(
      `/points?${params.toString()}`,
    );
  },
  updatePoint: (
    id: string,
    payload: Partial<KnowledgePoint> & { expected_version: number },
  ) =>
    request<ApiResponse<KnowledgePoint>>(`/points/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  removePoint: (id: string) =>
    request<ApiResponse<null>>(`/points/${id}`, { method: "DELETE" }),
  tree: (kbId: string) =>
    request<ApiResponse<KnowledgeTree>>(`/points/tree/${kbId}`),
  ask: (payload: {
    kb_ids?: string[];
    folder_id?: string;
    content_ids?: string[];
    question: string;
    kb_id?: string;
    top_k?: number;
    topic_id?: string;
  }) =>
    request<ApiResponse<AskResponse>>("/points/ask", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

export type TopicNode = {
  id: string;
  kb_id: string;
  parent_id: string | null;
  name: string;
  description: string;
  position: number;
  origin: string;
  protected: boolean;
};
export type TopicSummaryState = {
  version: number;
  input_version: number;
  dirty: boolean;
  unavailable: boolean;
  needs_update?: boolean;
};
export type TopicTree = {
  version: number;
  nodes: TopicNode[];
  placements: Array<{
    point_id: string;
    topic_id: string;
    is_primary: boolean;
    status: string;
    origin: string;
  }>;
  summary_states?: Record<string, TopicSummaryState>;
};
export type TopicDetail = {
  points: KnowledgePoint[];
  materials: Array<{ id: string; title: string; direct: boolean }>;
  summary: TopicSummary | null;
};
export type TopicSummary = {
  body: string;
  version: number;
  input_version: number;
  dirty: boolean;
  unavailable: boolean;
  sources: Array<{
    point_id: string;
    title: string;
    content_id: string;
    kb_id: string;
  }>;
  created_at: string;
};
export type OrganizationJob = {
  input_version: number;
  id: string;
  kb_id: string;
  kind: string;
  status: string;
  progress: number;
  error: string | null;
  scope: {
    destinations?: Record<string, { name: string; kb_id: string }>;
    topic_id?: string | null;
    content_id?: string | null;
    automatic?: boolean;
    applied?: boolean;
    rejected?: boolean;
    proposal?: {
      nodes: Array<{ key: string; name: string; parent_key: string | null }>;
      placements: Array<{
        point_id: string;
        topic_key: string;
        ambiguous: boolean;
        reason: string;
      }>;
    };
  };
};
export const topicApi = {
  history: (nodeId: string, page = 1) =>
    request<
      ApiResponse<{ versions: TopicSummary[]; total: number; page: number }>
    >(`/organization/topics/${nodeId}/summaries?page=${page}`),
  tags: () =>
    request<
      ApiResponse<Array<{ id: string; name: string; aliases: string[] }>>
    >("/organization/tags"),
  addAlias: (tagId: string, name: string) =>
    request<ApiResponse<null>>(`/organization/tags/${tagId}/aliases`, {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  review: (kbId: string) =>
    request<ApiResponse<KnowledgePoint[]>>(`/organization/kb/${kbId}/review`),
  jobs: (kbId: string) =>
    request<ApiResponse<OrganizationJob[]>>(`/organization/kb/${kbId}/jobs`),
  job: (id: string) =>
    request<ApiResponse<OrganizationJob>>(`/organization/jobs/${id}`),
  start: (
    kbId: string,
    kind: "generate" | "classify" | "summary",
    version: number,
    topicId?: string,
    contentId?: string,
  ) =>
    request<ApiResponse<OrganizationJob>>(`/organization/kb/${kbId}/jobs`, {
      method: "POST",
      body: JSON.stringify({
        kind,
        expected_version: version,
        request_key: crypto.randomUUID(),
        topic_id: topicId || null,
        ...(contentId ? { content_id: contentId } : {}),
      }),
    }),
  cancel: (id: string) =>
    request<ApiResponse<OrganizationJob>>(`/organization/jobs/${id}/cancel`, {
      method: "POST",
    }),
  accept: (id: string) =>
    request<ApiResponse<OrganizationJob>>(`/organization/jobs/${id}/accept`, {
      method: "POST",
    }),
  reject: (id: string) =>
    request<ApiResponse<OrganizationJob>>(`/organization/jobs/${id}/reject`, {
      method: "POST",
    }),
  tree: (kbId: string) =>
    request<ApiResponse<TopicTree>>(`/organization/kb/${kbId}/tree`),
  detail: (id: string) =>
    request<ApiResponse<TopicDetail>>(`/organization/topics/${id}`),
  create: (
    kbId: string,
    payload: {
      name: string;
      description: string;
      parent_id: string | null;
      expected_version: number;
    },
  ) =>
    request<ApiResponse<TopicNode>>(`/organization/kb/${kbId}/topics`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (
    id: string,
    payload: {
      name?: string;
      description?: string;
      parent_id?: string | null;
      protected?: boolean;
      expected_version: number;
    },
  ) =>
    request<ApiResponse<TopicNode>>(`/organization/topics/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  impact: (id: string) =>
    request<
      ApiResponse<{
        children: string[];
        point_ids: string[];
        content_ids: string[];
      }>
    >(`/organization/topics/${id}/impact`),
  remove: (id: string, version: number) =>
    request<ApiResponse<null>>(
      `/organization/topics/${id}?expected_version=${version}`,
      { method: "DELETE" },
    ),
  merge: (id: string, targetId: string, version: number) =>
    request<ApiResponse<null>>(`/organization/topics/${id}/merge`, {
      method: "POST",
      body: JSON.stringify({ target_id: targetId, expected_version: version }),
    }),
  place: (
    pointId: string,
    topicId: string | null,
    version: number,
    extra?: { is_primary: boolean; expected_target_version?: number },
  ) =>
    request<ApiResponse<null>>(`/organization/points/${pointId}/placement`, {
      method: "POST",
      body: JSON.stringify({
        topic_id: topicId,
        expected_version: version,
        ...extra,
      }),
    }),
};

export const mergeApi = {
  similar: (contentId: string, threshold = 0.35) =>
    request<ApiResponse<SimilarContent[]>>(
      `/merge/${contentId}/similar?threshold=${threshold}`,
    ),
  preview: (targetId: string, sourceIds: string[]) =>
    request<ApiResponse<MergePreview>>("/merge/preview", {
      method: "POST",
      body: JSON.stringify({ target_id: targetId, source_ids: sourceIds }),
    }),
  merge: (targetId: string, sourceIds: string[]) =>
    request<ApiResponse<ContentItem>>("/merge", {
      method: "POST",
      body: JSON.stringify({ target_id: targetId, source_ids: sourceIds }),
    }),
  history: (kbId?: string) =>
    request<PaginatedResponse<MergeHistory>>(
      `/merge/history/list${kbId ? `?kb_id=${encodeURIComponent(kbId)}` : ""}`,
    ),
};

export type Folder = {
  id: string;
  name: string;
  position: number;
  auto_classify: boolean;
  version: number;
};
export const folderApi = {
  list: () => request<ApiResponse<Folder[]>>("/folders"),
  create: (payload: {
    name: string;
    position: number;
    auto_classify: boolean;
  }) =>
    request<ApiResponse<Folder>>("/folders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (
    id: string,
    payload: {
      name: string;
      position: number;
      auto_classify: boolean;
      expected_version: number;
    },
  ) =>
    request<ApiResponse<Folder>>(`/folders/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  remove: (id: string, version: number) =>
    request<ApiResponse<null>>(`/folders/${id}?expected_version=${version}`, {
      method: "DELETE",
    }),
};
export type UserModelConfig = {
  id: string;
  name: string;
  provider: string;
  model: string;
  base_url: string;
  enabled: boolean;
  version: number;
  has_key: boolean;
  key_hint: string;
};
export type UserModelDraft = {
  name: string;
  provider: string;
  model: string;
  base_url?: string;
  api_key?: string;
  enabled: boolean;
  set_default: boolean;
};
export type UserModelTestDraft = {
  provider: string;
  model: string;
  base_url?: string;
  api_key?: string;
  config_id?: string;
};
export type UserModelTestResult = {
  provider?: string;
  model: string;
  connected?: boolean;
  used_saved_key?: boolean;
};
export type UserModels = {
  configs: UserModelConfig[];
  selected: string;
  key_storage_available: boolean;
};
export const userModelApi = {
  list: () => request<ApiResponse<UserModels>>("/user-models"),
  create: (payload: UserModelDraft) =>
    request<ApiResponse<UserModelConfig>>("/user-models", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  update: (
    id: string,
    payload: UserModelDraft & { expected_version: number },
  ) =>
    request<ApiResponse<UserModelConfig>>(`/user-models/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  select: (config_id: string) =>
    request<ApiResponse<null>>("/user-models/selection", {
      method: "POST",
      body: JSON.stringify({ config_id }),
    }),
  remove: (id: string) =>
    request<ApiResponse<null>>(`/user-models/${id}`, { method: "DELETE" }),
  deleteKey: (id: string) =>
    request<ApiResponse<null>>(`/user-models/${id}/key`, { method: "DELETE" }),
  test: (id: string) =>
    request<ApiResponse<UserModelTestResult>>(`/user-models/${id}/test`, {
      method: "POST",
    }),
  testDraft: (payload: UserModelTestDraft) =>
    request<ApiResponse<UserModelTestResult>>("/user-models/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

export async function downloadAuthenticatedFile(
  url: string,
  fallbackName: string,
) {
  const token = getToken();
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError("导出失败", response.status);
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fallbackName;
  anchor.click();
  URL.revokeObjectURL(objectUrl);
}

export type ExportFormat =
  | "json"
  | "markdown"
  | "clean_markdown"
  | "full_notes";

export type ExportPayload = {
  kb_ids: string[];
  format: ExportFormat;
  include_original: boolean;
  include_history: boolean;
  include_summaries?: boolean;
  include_wiki?: boolean;
  include_sources?: boolean;
  include_tags?: boolean;
  topic_ids?: Record<string, string[]>;
};

export const exportApi = {
  download: async (payload: ExportPayload) => {
    const response = await fetch(`${API_BASE}/exports`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getToken()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      if (response.status === 401) useAppStore.getState().signOut();
      const body = await response.json().catch(() => null);
      throw new ApiError(body?.message || "导出失败", response.status);
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "knowflow-export.zip";
    anchor.click();
    URL.revokeObjectURL(url);
  },
};
