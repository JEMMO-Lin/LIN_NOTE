import { test, expect, type Page, type Route } from "@playwright/test";

const stamp = "2026-11-24T08:00:00Z";
const kb = {
  id: "kb-one",
  user_id: "user-one",
  name: "测试知识库",
  tags: [],
  settings: {},
  created_at: stamp,
  updated_at: stamp,
};
const user = {
  id: "user-one",
  username: "测试用户",
  email: "test@example.com",
  settings: {},
};
const contents = Array.from({ length: 55 }, (_, index) => ({
  id: `content-${index}`,
  kb_id: kb.id,
  title: `知识内容 ${String(index).padStart(2, "0")}`,
  original_text: index === 54 ? "独有检索词" : "知识内容正文",
  source_type: "text",
  status: "processed",
  merge_status: "active",
  metadata: {},
  created_at: stamp,
  updated_at: stamp,
}));

async function mockWorkspace(page: Page, collapsed = false) {
  await page.addInitScript(
    ({ collapsed }) => {
      localStorage.setItem("knowflow-token", "test-session");
      localStorage.setItem("knowflow-onboarding-done", "true");
      if (!localStorage.getItem("knowflow-sidebar-collapsed")) {
        localStorage.setItem("knowflow-sidebar-collapsed", String(collapsed));
      }
    },
    { collapsed },
  );
  let profile = { ...user };
  let entries = [
    {
      id: "wiki-one",
      kb_id: kb.id,
      question: "如何整理知识？",
      answer: "按主题整理。",
      sources: [],
      ask_count: 3,
      is_published: false,
      published_at: null,
      created_at: stamp,
      updated_at: stamp,
    },
  ];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    const method = route.request().method();
    let data: unknown = null;
    let total: number | undefined;
    if (path.endsWith("/tree") && path.startsWith("/organization/"))
      data = { version: 0, nodes: [], placements: [] };
    else if (path.startsWith("/organization/")) data = [];
    else if (path === "/folders") data = [];
    else if (path === "/user-models")
      data = { configs: [], selected: "none", key_storage_available: true };
    else if (path === "/templates") data = [];
    else if (path === "/kb") data = [kb];
    else if (path === "/auth/me") {
      if (method === "PATCH")
        profile = { ...profile, ...route.request().postDataJSON() };
      data = profile;
    } else if (path.endsWith("/stats")) {
      data = {
        kb_id: kb.id,
        content_count: 55,
        knowledge_point_count: 6,
        daily_growth: [{ date: "2026-11-24", count: 55 }],
      };
    } else if (path === "/contents") {
      const statusFilter = url.searchParams.get("status");
      const kbFilter = url.searchParams.get("kb_id");
      const filtered = contents.filter(
        (item) =>
          item.kb_id === kbFilter &&
          (!statusFilter || item.status === statusFilter) &&
          `${item.title} ${item.original_text}`.includes(
            url.searchParams.get("keyword") || "",
          ),
      );
      const offset =
        (Number(url.searchParams.get("page")) - 1) *
        Number(url.searchParams.get("page_size"));
      total = filtered.length;
      data = filtered.slice(
        offset,
        offset + Number(url.searchParams.get("page_size")),
      );
    } else if (path === "/llm/config") {
      data = {
        default_provider: "openai",
        current_provider: "ollama",
        available_providers: [
          {
            provider: "ollama",
            display_name: "Ollama",
            available: true,
            models: {},
          },
        ],
        model_fast: "local-fast",
        model_balanced: "local",
        model_quality: "local-quality",
        embedding_model: "local-embedding",
      };
    } else if (path === "/llm/test") {
      await route.fulfill({
        json: { code: "LLM_ERROR", message: "测试模型连接失败", data: null },
      });
      return;
    } else if (path === "/merge/history/list") data = [];
    else if (path === "/wiki") data = entries;
    else if (path === "/wiki/wiki-one") {
      if (method === "DELETE") entries = [];
      else
        entries = entries.map((entry) => ({
          ...entry,
          ...route.request().postDataJSON(),
        }));
      data = entries[0];
    }
    await route.fulfill({
      json: {
        code: "OK",
        message: "",
        data,
        total: total ?? (Array.isArray(data) ? data.length : undefined),
        page: 1,
        page_size: 8,
      },
    });
  });
  await page.goto("/");
}

async function openLibrarySwitcher(page: Page) {
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  const panel = sidebar.locator("#kb-switcher-panel");
  if (!(await panel.isVisible().catch(() => false))) {
    await sidebar.locator(".kb-switcher-trigger").click();
  }
  await expect(panel).toBeVisible();
  return sidebar;
}

async function switchLibrary(page: Page, name: string) {
  const sidebar = await openLibrarySwitcher(page);
  await sidebar
    .getByRole("button", { name, exact: true })
    .last()
    .click();
}

test("desktop sidebar can be collapsed, expanded and restored after reload", async ({
  page,
}, testInfo) => {
  await mockWorkspace(page);
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "展开侧栏", exact: true }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "收起侧栏", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("sidebar wheel scrolls its own content without moving the page at either boundary", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await mockWorkspace(page);
  await page.route("**/api/v1/kb", (route) =>
    route.fulfill({
      json: {
        code: "OK",
        data: Array.from({ length: 20 }, (_, index) => ({
          ...kb,
          id: index === 0 ? kb.id : `kb-${index}`,
          name: `滚动测试知识库 ${index}`,
        })),
      },
    }),
  );
  await page.reload();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.locator(".kb-switcher-trigger").click();
  await expect(
    sidebar.getByRole("button", { name: "滚动测试知识库 19", exact: true }),
  ).toBeAttached();
  await page.keyboard.press("Escape");
  await expect(sidebar.locator("#kb-switcher-panel")).toHaveCount(0);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "测试连接", exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 150));
  const pageScroll = await page.evaluate(() => window.scrollY);
  expect(pageScroll).toBeGreaterThan(0);
  await sidebar.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.mouse.move(100, 100);
  await page.mouse.wheel(0, 350);
  await expect
    .poll(() => sidebar.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);

  await sidebar.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  await sidebar.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
});

test("sidebar wheel never scrolls the page when expanded or collapsed content fits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  await mockWorkspace(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "测试连接", exact: true }),
  ).toBeVisible();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  for (const collapsed of [false, true]) {
    if (collapsed)
      await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
    await expect
      .poll(() =>
        sidebar.evaluate(
          (element) => element.scrollHeight - element.clientHeight,
        ),
      )
      .toBe(0);
    await page.evaluate(() => window.scrollTo(0, 150));
    const pageScroll = await page.evaluate(() => window.scrollY);
    expect(pageScroll).toBeGreaterThan(0);
    await page.mouse.move(35, 200);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  }
});

test("mobile sidebar shows labels despite desktop collapse and closes correctly", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWorkspace(page, true);
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await expect(
    page.getByRole("button", { name: "我的空间", exact: true }),
  ).toHaveText("我的空间");
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.locator(".kb-switcher-trigger").click();
  await expect(
    page.getByRole("button", { name: "新建知识库", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("mobile.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "关闭侧栏", exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "工作区导航" }),
  ).toBeHidden();
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("complementary", { name: "工作区导航" }),
  ).toBeHidden();
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("button", { name: "关闭侧栏遮罩" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "展开侧栏", exact: true }),
  ).toBeVisible();
});

test("pagination and keyword filtering reach items beyond the first fifty", async ({
  page,
}) => {
  await mockWorkspace(page);
  await page.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText("共 55 份资料", { exact: false })).toBeVisible();
  await page.locator(".ant-pagination-item-7").click();
  await expect(page.getByText("知识内容 54", { exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "在当前知识库中筛选" })
    .fill("独有检索词");
  await expect(page.getByText("共 1 份资料", { exact: false })).toBeVisible();
  await expect(page.getByText("知识内容 54", { exact: true })).toBeVisible();
});

test("wiki supports editing, publishing and deleting", async ({
  page,
}, testInfo) => {
  await mockWorkspace(page);
  await page.getByRole("button", { name: "精选问答", exact: true }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("textbox", { name: /答案/ }).fill("更新后的知识答案。");
  await page.getByRole("button", { name: /保\s*存/, exact: true }).click();
  await expect(page.locator(".wiki-answer")).toHaveText("更新后的知识答案。");
  await page.getByRole("button", { name: "发布", exact: true }).click();
  await expect(page.getByText("已发布", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("wiki.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "取消发布", exact: true }).click();
  await expect(page.getByText("候选", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page
    .locator(".ant-popconfirm")
    .getByRole("button", { name: /删\s*除/ })
    .click();
  await expect(
    page.getByText("还没有精选问答条目", { exact: false }),
  ).toBeVisible();
});

test("settings reflect actual connection test and update sidebar profile", async ({
  page,
}) => {
  await mockWorkspace(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.getByText("尚未测试连接")).toBeVisible();
  await page.getByRole("button", { name: "测试连接", exact: true }).click();
  await expect(page.getByText("连接失败", { exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "昵称" }).fill("新的昵称");
  await page.getByRole("button", { name: "保存资料", exact: true }).click();
  await expect(page.locator(".profile-copy strong")).toHaveText("新的昵称");
});

test("login explains administrator password recovery", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "忘记密码？" }).click();
  await expect(page.getByRole("dialog")).toContainText("部署管理员");
  await expect(page.getByRole("dialog")).toContainText("注册邮箱");
});

test("sidebar knowledge navigation has no duplicate mode switch and never starts a model job", async ({
  page,
}) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/organization/") && request.method() !== "GET")
      mutations.push(request.url());
  });
  await mockWorkspace(page);
  await page.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(page.getByText("还没有章节，可以手动新建")).toBeVisible();
  await expect(page.locator(".knowledge-heading .ant-segmented")).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "向知识库提问" })).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "AI 问答", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "向知识库提问" }),
  ).toBeVisible();
  await expect(page.locator(".knowledge-heading .ant-segmented")).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("button", { name: "AI 生成知识脉络" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "AI 生成知识脉络" }),
  ).toBeVisible();
  expect(mutations).toEqual([]);
});

test("expired session in settings clears credentials and returns to login", async ({
  page,
}) => {
  await mockWorkspace(page);
  await expect(
    page.getByRole("button", { name: "设置", exact: true }),
  ).toBeVisible();
  await page.route("**/api/v1/llm/config", (route) =>
    route.fulfill({
      status: 401,
      json: { code: "AUTH_ERROR", message: "密码已变更，请重新登录" },
    }),
  );
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(
    await page.evaluate(() => localStorage.getItem("knowflow-token")),
  ).toBeNull();
});

test("password confirmation prevents mistakes and successful change signs out", async ({
  page,
}) => {
  await mockWorkspace(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.locator("#current_password").fill("old-secret123");
  await page.locator("#new_password").fill("new-secret123");
  await page.locator("#confirm_password").fill("different-secret123");
  await page.getByRole("button", { name: "修改密码", exact: true }).click();
  await expect(page.getByText("两次密码不一致")).toBeVisible();
  await page.locator("#confirm_password").fill("new-secret123");
  const request = page.waitForRequest((request) =>
    request.url().endsWith("/auth/password"),
  );
  await page.getByRole("button", { name: "修改密码", exact: true }).click();
  expect((await request).postDataJSON()).toEqual({
    current_password: "old-secret123",
    new_password: "new-secret123",
  });
  await expect(page).toHaveURL(/\/login$/);
});

test("template preview reacts to field edits and only calls models explicitly", async ({
  page,
}, testInfo) => {
  await mockWorkspace(page);
  let modelCalls = 0;
  await page.route("**/api/v1/templates/preview", async (route) => {
    modelCalls += 1;
    await route.fulfill({
      json: {
        code: "OK",
        data: {
          result: { summary: "实际生成摘要", points: "保留证据" },
          content_title: "知识内容 00",
        },
      },
    });
  });
  await page.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#name").fill("学习模板");
  await dialog.locator("#fields_0_label").fill("今日所得");
  await expect(dialog.locator(".template-preview")).toContainText("今日所得");
  await dialog.getByRole("button", { name: "下移字段 1" }).click();
  expect(modelCalls).toBe(0);
  await dialog.getByRole("combobox", { name: "试用资料", exact: true }).click();
  await page.getByTitle("知识内容 00", { exact: true }).click();
  await dialog.getByRole("button", { name: "使用真实资料试生成" }).click();
  await expect(dialog.getByText("实际生成摘要", { exact: true })).toBeVisible();
  expect(modelCalls).toBe(1);
  await dialog.locator("#fields_0_label").fill("调整后的字段");
  await expect(
    dialog.getByText("模板已修改，实际预览已过期，请重新生成"),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("template-preview.png"),
    fullPage: true,
  });
});

test("export selects owned libraries and downloads only on request", async ({
  page,
}) => {
  await mockWorkspace(page);
  let payload: unknown;
  await page.route("**/api/v1/exports", async (route) => {
    payload = route.request().postDataJSON();
    await route.fulfill({
      contentType: "application/zip",
      headers: {
        "Content-Disposition": 'attachment; filename="knowflow-export.zip"',
      },
      body: Buffer.from("PK-test-export"),
    });
  });
  await page.getByRole("button", { name: "数据导出", exact: true }).click();
  const downloadButton = page.getByRole("button", { name: "下载所选知识库" });
  await expect(downloadButton).toBeDisabled();
  await page.getByRole("combobox", { name: "选择导出知识库" }).click();
  await page.getByTitle(kb.name, { exact: true }).click();
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await downloadButton.click();
  expect((await download).suggestedFilename()).toBe("knowflow-export.zip");
  expect(payload).toEqual({
    kb_ids: [kb.id],
    format: "json",
    include_original: false,
    include_history: false,
  });
});

test("mobile template editor stacks its preview without horizontal overflow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWorkspace(page);
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const layout = page.locator(".template-editor-layout");
  const form = await layout.locator("form").boundingBox();
  const preview = await layout.locator(".template-preview").boundingBox();
  expect(form).toBeTruthy();
  expect(preview).toBeTruthy();
  expect(preview!.y).toBeGreaterThan(form!.y + form!.height - 1);
  expect(
    await page
      .getByRole("dialog")
      .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("mobile-template.png"),
    fullPage: true,
  });
});

test("folders organize libraries and deletion keeps the library", async ({
  page,
}) => {
  await mockWorkspace(page);
  let folder: {
    id: string;
    name: string;
    position: number;
    auto_classify: boolean;
    version: number;
  } | null = null;
  let library = { ...kb, folder_id: null as string | null, version: 0 };
  await page.route("**/api/v1/folders**", async (route) => {
    const method = route.request().method();
    if (method === "POST") {
      const payload = route.request().postDataJSON();
      expect(payload.auto_classify).toBe(false);
      folder = { ...payload, id: "folder-one", version: 0 };
    } else if (method === "DELETE") {
      folder = null;
      library = { ...library, folder_id: null, version: library.version + 1 };
    }
    await route.fulfill({
      json: {
        code: "OK",
        data: method === "GET" ? (folder ? [folder] : []) : folder,
      },
    });
  });
  await page.route("**/api/v1/kb", (route) =>
    route.fulfill({ json: { code: "OK", data: [library], total: 1 } }),
  );
  await page.route("**/api/v1/kb/kb-one", async (route) => {
    const payload = route.request().postDataJSON();
    expect(payload.expected_version).toBe(library.version);
    library = {
      ...library,
      folder_id: payload.folder_id,
      version: library.version + 1,
    };
    await route.fulfill({ json: { code: "OK", data: library } });
  });
  await page.getByRole("button", { name: "我的空间", exact: true }).click();
  await page.getByRole("button", { name: "新建文件夹", exact: true }).click();
  await page.getByRole("textbox", { name: "文件夹名称" }).fill("艺术学习");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "保存文件夹", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "艺术学习", exact: true }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: `移动知识库 ${kb.name}` }).click();
  await page.getByTitle("艺术学习", { exact: true }).click();
  await expect(
    page
      .getByRole("combobox", { name: `移动知识库 ${kb.name}` })
      .locator("..")
      .locator(".."),
  ).toContainText("艺术学习");
  await page.getByRole("button", { name: "删除文件夹", exact: true }).click();
  await page
    .locator(".ant-popconfirm")
    .getByRole("button", { name: /删\s*除/, exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "艺术学习", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: kb.name, exact: true }),
  ).toBeVisible();
});

test("personal model settings mask saved keys and support revoking", async ({
  page,
}) => {
  await mockWorkspace(page);
  let config: {
    id: string;
    name: string;
    provider: string;
    model: string;
    base_url: string;
    enabled: boolean;
    version: number;
    has_key: boolean;
    key_hint: string;
  } | null = null;
  let selected = "none";
  await page.route("**/api/v1/user-models**", async (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    if (method === "POST" && path.endsWith("/selection"))
      selected = route.request().postDataJSON().config_id;
    else if (method === "POST" && path.endsWith("/user-models")) {
      const payload = route.request().postDataJSON();
      expect(payload.api_key).toBe("private-browser-test-key");
      config = {
        id: "model-one",
        name: payload.name,
        provider: payload.provider,
        model: payload.model,
        base_url: "https://api.openai.com/v1",
        enabled: true,
        has_key: true,
        key_hint: "••••-key",
        version: 0,
      };
      selected = config.id;
    } else if (method === "DELETE" && path.endsWith("/key") && config)
      config = { ...config, has_key: false, enabled: false, key_hint: "" };
    await route.fulfill({
      json: {
        code: "OK",
        data:
          method === "GET"
            ? {
                configs: config ? [config] : [],
                selected,
                key_storage_available: true,
              }
            : config,
      },
    });
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "新增个人模型", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "配置名称" }).fill("我的聊天模型");
  await dialog.getByRole("textbox", { name: "模型名称" }).fill("example-model");
  await dialog
    .getByLabel("API Key", { exact: true })
    .fill("private-browser-test-key");
  await dialog.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("••••-key", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    "private-browser-test-key",
  );
  await page.getByRole("button", { name: "删除密钥", exact: true }).click();
  await page
    .locator(".ant-popconfirm")
    .getByRole("button", { name: /删\s*除/, exact: true })
    .click();
  await expect(page.getByText("无密钥", { exact: true })).toBeVisible();
});

test("folder question scope is explicit", async ({ page }) => {
  await mockWorkspace(page);
  await page.route("**/api/v1/folders", (route) =>
    route.fulfill({
      json: {
        code: "OK",
        data: [
          {
            id: "folder-one",
            name: "联合学习",
            auto_classify: false,
            position: 0,
            version: 0,
          },
        ],
      },
    }),
  );
  let asked: unknown;
  await page.route("**/api/v1/points/ask", async (route) => {
    asked = route.request().postDataJSON();
    await route.fulfill({
      json: {
        code: "OK",
        data: { answer: "按范围回答", sources: [], wiki_hit: false },
      },
    });
  });
  await page.getByRole("button", { name: "AI 问答", exact: true }).click();
  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("搜索整个文件夹", { exact: true }).click();
  await page.getByRole("combobox", { name: "选择文件夹" }).click();
  await page.getByTitle("联合学习", { exact: true }).click();
  await page.getByRole("textbox").fill("如何理解主题知识？");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("按范围回答", { exact: true })).toBeVisible();
  expect(asked).toEqual({
    question: "如何理解主题知识？",
    folder_id: "folder-one",
    top_k: 8,
  });
});

test("manual cross-library association confirms a secondary location", async ({
  page,
}) => {
  await mockWorkspace(page);
  const target = { ...kb, id: "kb-two", name: "绘画" };
  await page.route("**/api/v1/kb", (route) =>
    route.fulfill({ json: { code: "OK", data: [kb, target], total: 2 } }),
  );
  await page.route("**/api/v1/points?**", (route) =>
    route.fulfill({
      json: {
        code: "OK",
        data: [
          {
            id: "point-one",
            kb_id: kb.id,
            content_id: "content-one",
            title: "摆盘色彩平衡",
            content: "独立解释",
            version: 0,
          },
        ],
        total: 1,
      },
    }),
  );
  await page.route("**/api/v1/organization/kb/kb-two/tree", (route) =>
    route.fulfill({
      json: {
        code: "OK",
        data: {
          version: 2,
          nodes: [
            {
              id: "topic-two",
              kb_id: target.id,
              parent_id: null,
              name: "配色",
            },
          ],
          placements: [],
        },
      },
    }),
  );
  let payload: unknown;
  await page.route(
    "**/api/v1/organization/points/point-one/placement",
    async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({ json: { code: "OK", data: null } });
    },
  );
  await page.reload();
  await page.getByRole("button", { name: "知识脉络", exact: true }).click();
  await page.getByRole("button", { name: "建立跨库关联", exact: true }).click();
  await page
    .getByRole("combobox", { name: "跨库关联知识点" })
    .press("ArrowDown");
  await page.getByTitle("摆盘色彩平衡", { exact: true }).click();
  await page
    .getByRole("combobox", { name: "跨库目标知识库" })
    .press("ArrowDown");
  await page.getByTitle("绘画", { exact: true }).click();
  await page.getByRole("combobox", { name: "跨库目标章节" }).press("ArrowDown");
  await page.getByTitle("配色", { exact: true }).click();
  await page.getByRole("button", { name: "确认建立关联", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(payload).toEqual({
    topic_id: "topic-two",
    expected_version: 0,
    is_primary: false,
    expected_target_version: 2,
  });
});

const kbTwo = {
  ...kb,
  id: "kb-two",
  name: "绘画知识库",
  description: "绘画学习与练习",
};

type MockKb = typeof kb & { folder_id?: string | null };

type MockContent = {
  id: string;
  kb_id: string;
  title: string;
  original_text: string;
  summary?: string | null;
  source_type: string;
  status: string;
  merge_status: string;
  collection_topic_id?: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
};

function makeMockContent(
  kbId: string,
  index: number,
  title: string,
  status = "processed",
  summary: string | null = `${title}的摘要`,
): MockContent {
  return {
    id: `${kbId}-content-${index}`,
    kb_id: kbId,
    title,
    original_text: `${title}的原文内容`,
    summary,
    source_type: "text",
    status,
    merge_status: "active",
    collection_topic_id: null,
    metadata: {},
    created_at: `2026-11-${String(24 - index).padStart(2, "0")}T08:00:00Z`,
    updated_at: `2026-11-${String(24 - index).padStart(2, "0")}T08:00:00Z`,
  };
}

function makeWikiEntry(
  kbId: string,
  id: string,
  question: string,
  answer: string,
  isPublished = true,
) {
  return {
    id,
    kb_id: kbId,
    question,
    answer,
    sources: [],
    ask_count: 1,
    is_published: isPublished,
    published_at: isPublished ? stamp : null,
    created_at: stamp,
    updated_at: stamp,
  };
}

function makeTopicNode(
  kbId: string,
  id: string,
  name: string,
  parentId: string | null = null,
) {
  return {
    id,
    kb_id: kbId,
    parent_id: parentId,
    name,
    description: "",
    position: 0,
    origin: "manual",
    protected: true,
  };
}

async function mockP0Workspace(
  page: Page,
  options: {
    kbs?: MockKb[];
    contentsByKb?: Record<string, MockContent[]>;
    nodesByKb?: Record<string, Array<ReturnType<typeof makeTopicNode>>>;
    knowledgePointsByKb?: Record<string, number>;
    askHandler?: (
      payload: Record<string, unknown>,
      route: Route,
    ) => Promise<void>;
    searchHandler?: (
      payload: Record<string, unknown>,
      route: Route,
    ) => Promise<void>;
    processCalls?: Array<{ id: string; payload: unknown }>;
    collapsed?: boolean;
    wikiByKb?: Record<string, Array<Record<string, unknown>>>;
    folders?: Array<{
      id: string;
      name: string;
      position: number;
      auto_classify: boolean;
      version: number;
    }>;
    intercept?: (context: {
      path: string;
      method: string;
      url: URL;
      payload: Record<string, unknown> | null;
      route: Route;
      respond: (data: unknown, total?: number) => Promise<void>;
      kbId: string | null;
      call: number;
    }) => Promise<"handled" | "continue"> | "handled" | "continue";
  } = {},
) {
  const kbs: MockKb[] = options.kbs ?? [kb, kbTwo];
  const contentsByKb: Record<string, MockContent[]> = Object.fromEntries(
    Object.entries(
      options.contentsByKb ?? {
        [kb.id]: contents.map((item) => ({ ...item })),
        [kbTwo.id]: [],
      },
    ).map(([key, list]) => [key, list.map((item) => ({ ...item }))]),
  );
  const nodesByKb = options.nodesByKb ?? {};
  await page.addInitScript(
    ({ collapsed }) => {
      localStorage.setItem("knowflow-token", "test-session");
      localStorage.setItem("knowflow-onboarding-done", "true");
      if (!localStorage.getItem("knowflow-sidebar-collapsed")) {
        localStorage.setItem("knowflow-sidebar-collapsed", String(collapsed));
      }
    },
    { collapsed: Boolean(options.collapsed) },
  );
  let profile = { ...user };
  const callCounts = new Map<string, number>();
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    const method = route.request().method();
    const payload = route.request().postDataJSON?.() ?? null;
    const respond = async (data: unknown, total?: number) => {
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data,
          total: total ?? (Array.isArray(data) ? data.length : undefined),
          page: 1,
          page_size: 8,
        },
      });
    };
    const callKey = `${method} ${path}`;
    const call = (callCounts.get(callKey) || 0) + 1;
    callCounts.set(callKey, call);
    if (options.intercept) {
      const outcome = await options.intercept({
        path,
        method,
        url,
        payload,
        route,
        respond,
        kbId: url.searchParams.get("kb_id"),
        call,
      });
      if (outcome === "handled") return;
    }
    const allContents = Object.values(contentsByKb).flat();
    if (path === "/kb" && method === "GET") return respond(kbs);
    if (path === "/auth/me") {
      if (method === "PATCH") profile = { ...profile, ...payload };
      return respond(profile);
    }
    const statsMatch = path.match(/^\/kb\/([^/]+)\/stats$/);
    if (statsMatch) {
      const kbId = statsMatch[1];
      return respond({
        kb_id: kbId,
        content_count: (contentsByKb[kbId] || []).filter(
          (item) => item.merge_status === "active",
        ).length,
        knowledge_point_count: options.knowledgePointsByKb?.[kbId] ?? 0,
        daily_growth: [{ date: "2026-11-24", count: 1 }],
      });
    }
    if (path === "/contents" && method === "GET") {
      const kbId = url.searchParams.get("kb_id") || "";
      const statusFilter = url.searchParams.get("status");
      const sourceFilter = url.searchParams.get("source_type");
      const keyword = url.searchParams.get("keyword") || "";
      const topicId = url.searchParams.get("topic_id");
      const unclassified = url.searchParams.get("unclassified") === "true";
      const includeMerged = url.searchParams.get("include_merged") === "true";
      let list = (contentsByKb[kbId] || []).filter(
        (item) =>
          (includeMerged || item.merge_status === "active") &&
          (!statusFilter || item.status === statusFilter) &&
          (!sourceFilter || item.source_type === sourceFilter) &&
          (!keyword ||
            `${item.title} ${item.original_text} ${item.summary || ""}`.includes(
              keyword,
            )) &&
          (!topicId || item.collection_topic_id === topicId) &&
          (!unclassified || !item.collection_topic_id),
      );
      const sortBy = url.searchParams.get("sort_by");
      if (sortBy === "oldest") list = [...list].reverse();
      if (sortBy === "title")
        list = [...list].sort((a, b) => a.title.localeCompare(b.title));
      const pageNumber = Number(url.searchParams.get("page") || 1);
      const pageSize = Number(url.searchParams.get("page_size") || 20);
      const offset = (pageNumber - 1) * pageSize;
      return respond(list.slice(offset, offset + pageSize), list.length);
    }
    const processMatch = path.match(/^\/contents\/([^/]+)\/process$/);
    if (processMatch && method === "POST") {
      const id = processMatch[1];
      options.processCalls?.push({ id, payload });
      const item = allContents.find((entry) => entry.id === id);
      if (item) item.status = "pending";
      await route.fulfill({
        json: { code: "OK", message: "已开始重新整理", data: item || null },
      });
      return;
    }
    const contentMatch = path.match(/^\/contents\/([^/]+)$/);
    if (contentMatch) {
      const item = allContents.find((entry) => entry.id === contentMatch[1]);
      if (method === "PATCH" && item && payload) Object.assign(item, payload);
      return respond(item || null);
    }
    const treeMatch = path.match(/^\/organization\/kb\/([^/]+)\/tree$/);
    if (treeMatch) {
      return respond({
        version: 0,
        nodes: nodesByKb[treeMatch[1]] || [],
        placements: [],
      });
    }
    if (/^\/organization\/kb\/[^/]+\/jobs$/.test(path)) return respond([]);
    if (/^\/organization\/kb\/[^/]+\/review$/.test(path)) return respond([]);
    if (path.startsWith("/organization/")) return respond([]);
    if (path === "/folders") return respond(options.folders ?? []);
    if (path === "/user-models")
      return respond({ configs: [], selected: "none", key_storage_available: true });
    if (path === "/templates") return respond([]);
    if (path === "/llm/config") {
      return respond({
        default_provider: "openai",
        current_provider: "ollama",
        available_providers: [],
        model_fast: "local-fast",
        model_balanced: "local",
        model_quality: "local-quality",
        embedding_model: "local-embedding",
      });
    }
    if (path === "/merge/history/list") return respond([]);
    if (path === "/wiki" && method === "GET") {
      const kbId = url.searchParams.get("kb_id");
      const list = kbId
        ? options.wikiByKb?.[kbId] || []
        : Object.values(options.wikiByKb || {}).flat();
      return respond(list, list.length);
    }
    if (path === "/points" && method === "GET") return respond([], 0);
    if (path === "/points/ask" && method === "POST") {
      if (options.askHandler) return options.askHandler(payload, route);
      return route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: { answer: "默认回答", sources: [], wiki_hit: false, wiki_created: false },
        },
      });
    }
    if (path === "/search" && method === "POST") {
      if (options.searchHandler) return options.searchHandler(payload, route);
      return route.fulfill({
        json: { code: "OK", message: "", data: [], total: 0 },
      });
    }
    await route.fulfill({
      json: { code: "OK", message: "", data: null },
    });
  });
  await page.goto("/");
}

test("overview shows real data and failure hint, and my materials keeps full management", async ({
  page,
}, testInfo) => {
  const processCalls: Array<{ id: string; payload: unknown }> = [];
  await mockP0Workspace(page, {
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "整理方法一"),
        makeMockContent(kb.id, 1, "整理方法二"),
        makeMockContent(kb.id, 2, "整理方法三"),
        makeMockContent(kb.id, 3, "失败资料", "failed", null),
        makeMockContent(kb.id, 4, "已停止资料", "cancelled", null),
        makeMockContent(kb.id, 5, "正在整理资料", "pending", null),
      ],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "绘画构图")],
    },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-one", "学习方法"),
        makeTopicNode(kb.id, "topic-child", "复盘", "topic-one"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 8 },
    processCalls,
  });

  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText("概览");
  await expect(sidebar.locator(".kb-switcher-trigger")).toHaveAttribute(
    "aria-label",
    `切换知识库：${kb.name}`,
  );
  await expect(page.locator(".stat-card").filter({ hasText: "资料" })).toContainText(
    "6",
  );
  await expect(
    page.locator(".stat-card").filter({ hasText: "知识点" }),
  ).toContainText("8");
  await expect(page.getByText("整理方法一", { exact: true })).toBeVisible();
  await expect(page.locator(".overview-alert").filter({ hasText: "整理失败" })).toContainText(
    "1 份资料整理失败",
  );
  await expect(page.locator(".overview-alert").filter({ hasText: "已停止" })).toContainText(
    "1 份资料已停止整理",
  );
  await expect(page.locator(".overview-alert").filter({ hasText: "正在整理" })).toContainText(
    "1 份资料正在整理",
  );
  await expect(page.locator(".overview-panel").filter({ hasText: "结构概况" })).toContainText(
    "已保存 2 个章节",
  );
  await expect(page.locator(".overview-panel").filter({ hasText: "结构概况" })).toContainText(
    "复盘",
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-overview-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });

  await page.getByRole("button", { name: "查看全部" }).click();
  await expect(page.getByRole("heading", { name: "我的资料", exact: true })).toBeVisible();
  await expect(page.locator(".workspace-topbar")).toContainText("我的资料");
  await page.getByRole("button", { name: "概览", exact: true }).first().click();

  await page.getByRole("button", { name: "查看并重试" }).click();
  await expect(page.getByRole("heading", { name: "我的资料", exact: true })).toBeVisible();
  const statusSelect = page.getByRole("combobox", { name: "整理状态" });
  await expect(statusSelect.locator("..").locator("..")).toContainText("整理失败");
  await expect(page.getByText("失败资料", { exact: true })).toBeVisible();
  await expect(page.getByText("整理方法一", { exact: true })).toHaveCount(0);
  await page.getByText("失败资料", { exact: true }).click();
  const drawer = page.locator(".ant-drawer");
  await expect(drawer).toContainText("失败资料");
  await expect(drawer).toContainText("整理失败");
  await drawer.locator(".reprocess-trigger").click();
  await page
    .locator(".ant-popconfirm")
    .getByRole("button", { name: "开始整理", exact: true })
    .click();
  await expect.poll(() => processCalls.length).toBe(1);
  expect(processCalls[0].id).toBe(`${kb.id}-content-3`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-materials-failed-retry.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("switching libraries preserves the applicable page, clears old state and ignores late responses", async ({
  page,
}, testInfo) => {
  let releaseOldAsk!: () => void;
  const oldAskGate = new Promise<void>((resolve) => {
    releaseOldAsk = resolve;
  });
  const askCalls: Array<Record<string, unknown>> = [];
  const searchCalls: Array<Record<string, unknown>> = [];
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") nonGetRequests.push(request.url());
  });
  await mockP0Workspace(page, {
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "测试资料 0"),
        makeMockContent(kb.id, 1, "测试资料 1"),
      ],
      [kbTwo.id]: [
        makeMockContent(kbTwo.id, 0, "绘画资料 0"),
        makeMockContent(kbTwo.id, 1, "绘画资料 1"),
      ],
    },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-test", "测试章节")],
      [kbTwo.id]: [makeTopicNode(kbTwo.id, "topic-paint", "配色章节")],
    },
    knowledgePointsByKb: { [kb.id]: 4, [kbTwo.id]: 2 },
    askHandler: async (payload, route) => {
      askCalls.push(payload);
      if (payload.kb_id === kb.id) {
        await oldAskGate;
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "旧库回答",
              sources: [],
              wiki_hit: false,
              wiki_created: false,
            },
          },
        });
        return;
      }
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "新库回答",
            sources: [],
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
    searchHandler: async (payload, route) => {
      searchCalls.push(payload);
      const sourceKb = [kb, kbTwo].find((item) => item.id === payload.kb_id);
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: [
            {
              point_id: `point-${payload.kb_id}`,
              title: `来自${sourceKb?.name || "未知库"}的知识点`,
              content: "搜索结果内容",
              score: 0.9,
              content_id: `${payload.kb_id}-content-0`,
              kb_id: payload.kb_id,
            },
          ],
          total: 1,
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });

  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByRole("heading", { name: "我的资料", exact: true })).toBeVisible();
  await expect(page.getByText("测试资料 0", { exact: true })).toBeVisible();
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText("我的资料");
  await expect(page.getByRole("heading", { name: "我的资料", exact: true })).toBeVisible();
  await expect(page.getByText("绘画资料 0", { exact: true })).toBeVisible();
  await expect(page.getByText("测试资料 0", { exact: true })).toHaveCount(0);
  await expect(sidebar.locator(".kb-switcher-trigger")).toHaveAttribute(
    "aria-label",
    `切换知识库：${kbTwo.name}`,
  );
  await expect(
    sidebar.getByRole("button", { name: "我的资料", exact: true }),
  ).toHaveAttribute("aria-current", "page");

  await sidebar.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(page.getByRole("heading", { name: "知识脉络", exact: true })).toBeVisible();
  await expect(page.locator(".knowledge-heading")).toContainText(kbTwo.name);
  await expect(page.getByText("配色章节", { exact: true })).toBeVisible();
  await switchLibrary(page, kb.name);
  await expect(page.getByRole("heading", { name: "知识脉络", exact: true })).toBeVisible();
  await expect(page.locator(".knowledge-heading")).toContainText(kb.name);
  await expect(page.getByText("测试章节", { exact: true })).toBeVisible();
  await expect(page.getByText("配色章节", { exact: true })).toHaveCount(0);

  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await expect(page.getByRole("heading", { name: "AI 问答", exact: true })).toBeVisible();
  await expect(page.locator(".knowledge-heading")).toContainText(kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText("AI 问答");
  await page.getByRole("textbox").fill("测试提问");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(1);
  expect(askCalls[0].kb_id).toBe(kb.id);
  await switchLibrary(page, kbTwo.name);
  await expect(page.getByRole("heading", { name: "AI 问答", exact: true })).toBeVisible();
  await expect(page.locator(".knowledge-heading")).toContainText(kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText("AI 问答");
  await expect(page.getByRole("textbox")).toHaveValue("");
  releaseOldAsk();
  await page.waitForTimeout(150);
  await expect(page.getByText("旧库回答", { exact: true })).toHaveCount(0);
  await page.getByRole("textbox").fill("新库提问");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("新库回答", { exact: true })).toBeVisible();
  expect(askCalls.length).toBe(2);
  expect(askCalls[1].kb_id).toBe(kbTwo.id);
  await expect(page.getByText("旧库回答", { exact: true })).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-ask-kb-two.png"),
    fullPage: true,
    animations: "disabled",
  });

  await page
    .locator(".workspace-topbar")
    .getByRole("button", { name: "打开搜索", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "搜索", exact: true })).toBeVisible();
  await expect(page.locator(".search-heading")).toContainText(kbTwo.name);
  await page.getByPlaceholder(/我收藏过哪些/).fill("构图");
  await page.getByPlaceholder(/我收藏过哪些/).press("Enter");
  await expect(page.getByText("来自绘画知识库的知识点", { exact: true })).toBeVisible();
  expect(searchCalls.length).toBe(1);
  expect(searchCalls[0].kb_id).toBe(kbTwo.id);
  await switchLibrary(page, kb.name);
  await expect(page.getByRole("heading", { name: "搜索", exact: true })).toBeVisible();
  await expect(page.locator(".search-heading")).toContainText(kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText("搜索");
  await expect(page.getByText("来自绘画知识库的知识点", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "搜索知识库" })).toBeVisible();
  await expect(page.locator(".search-options")).toContainText(kb.name);

  expect(
    nonGetRequests.filter(
      (url) =>
        url.includes("/organization/") ||
        url.includes("/templates/preview") ||
        url.includes("/llm/test") ||
        url.includes("/contents/") && url.includes("/process"),
    ),
  ).toEqual([]);
});

test("desktop collapsed sidebar and mobile header show library and accurate page name", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockP0Workspace(page, {
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "测试资料 0")],
      [kbTwo.id]: [],
    },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-test", "测试章节")],
      [kbTwo.id]: [],
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  await expect(page.getByRole("button", { name: "展开侧栏", exact: true })).toBeVisible();
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText("概览");
  await sidebar.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.locator(".topbar-page")).toHaveText("知识脉络");
  await expect(page.getByRole("heading", { name: "知识脉络", exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-desktop-collapsed-knowledge.png"),
    fullPage: true,
    animations: "disabled",
  });
  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(page.getByRole("heading", { name: "AI 问答", exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-desktop-collapsed-ask.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.keyboard.press("Control+k");
  await expect(page.locator(".topbar-page")).toHaveText("搜索");
  await expect(page.getByRole("heading", { name: "搜索", exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator(".mobile-header")).toBeVisible();
  await expect(page.locator(".mobile-context small")).toHaveText(kb.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("概览");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-mobile-overview.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "AI 问答", exact: true }).click();
  await expect(page.locator(".mobile-context small")).toHaveText(kb.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("AI 问答");
  await expect(page.getByRole("heading", { name: "AI 问答", exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-mobile-ask.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(page.locator(".mobile-context small")).toHaveText(kb.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("知识脉络");
  await expect(page.getByRole("heading", { name: "知识脉络", exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-mobile-knowledge.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("empty workspace guides creating the first library without fake statistics", async ({
  page,
}) => {
  await mockP0Workspace(page, { kbs: [] });
  await expect(
    page.getByRole("heading", { name: "创建你的第一个知识库", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".stat-card")).toHaveCount(0);
  await expect(page.locator(".workspace-topbar")).toContainText("概览");
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.locator(".kb-switcher-trigger").click();
  const switcher = sidebar.locator("#kb-switcher-panel");
  await expect(switcher).toContainText("还没有知识库");
  await expect(
    switcher.getByRole("button", { name: "创建你的第一个知识库", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page
    .locator(".empty-workspace")
    .getByRole("button", { name: /新建知识库/ })
    .click();
  await expect(page.getByRole("dialog")).toContainText("新建知识库");
});

test("clicking the current library returns to overview from global pages and keeps library state", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "唯一知识库资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await expect(page.locator(".topbar-page")).toHaveText("概览");
  await sidebar.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("设置");
  await switchLibrary(page, kb.name);
  await expect(page.locator(".topbar-page")).toHaveText("概览");
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);

  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await page
    .getByRole("textbox", { name: "在当前知识库中筛选" })
    .fill("唯一");
  await expect(page.getByText("唯一知识库资料", { exact: true })).toBeVisible();
  await switchLibrary(page, kb.name);
  await expect(page.locator(".topbar-page")).toHaveText("我的资料");
  await expect(
    page.getByRole("textbox", { name: "在当前知识库中筛选" }),
  ).toHaveValue("唯一");

  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await page.getByRole("textbox").fill("保留这个问题");
  await switchLibrary(page, kb.name);
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(page.getByRole("textbox")).toHaveValue("保留这个问题");

  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("总结模板");
  await switchLibrary(page, kb.name);
  await expect(page.locator(".topbar-page")).toHaveText("概览");
});

test("overview distinguishes loading, stats failure and real zero, then recovers on refresh", async ({
  page,
}, testInfo) => {
  let statsCalls = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  const zeroStats = {
    kb_id: kb.id,
    content_count: 0,
    knowledge_point_count: 0,
    daily_growth: Array.from({ length: 7 }, (_, index) => ({
      date: `2026-11-${String(18 + index).padStart(2, "0")}`,
      count: 0,
    })),
  };
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    intercept: async ({ path, method, route, respond }) => {
      if (method === "GET" && path === `/kb/${kb.id}/stats`) {
        statsCalls += 1;
        if (statsCalls === 1) {
          await firstGate;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "统计服务暂时不可用" },
          });
          return "handled";
        }
        await respond(zeroStats);
        return "handled";
      }
      return "continue";
    },
  });
  await expect.poll(() => statsCalls).toBe(1);
  const growthCard = page.locator(".growth-card");
  const contentStat = page.locator(".stat-card").filter({ hasText: "资料" });
  const pointStat = page.locator(".stat-card").filter({ hasText: "知识点" });
  await expect(growthCard).toContainText("读取中");
  await expect(growthCard).not.toContainText("+0");
  await expect(contentStat).toContainText("读取中");
  await expect(pointStat).toContainText("读取中");
  releaseFirst();
  await expect(growthCard).toContainText("统计加载失败");
  await expect(growthCard).not.toContainText("+0");
  await expect(contentStat.locator("strong")).toHaveText("—");
  await expect(contentStat).toContainText("统计暂时不可用");
  await expect(pointStat.locator("strong")).toHaveText("—");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-stats-error.png"),
    fullPage: true,
    animations: "disabled",
  });
  await growthCard.getByRole("button", { name: "重试统计", exact: true }).click();
  await expect.poll(() => statsCalls).toBe(2);
  await expect(growthCard).toContainText("+0");
  await expect(growthCard).not.toContainText("统计加载失败");
  await expect(contentStat.locator("strong")).toHaveText("0");
  await expect(pointStat.locator("strong")).toHaveText("0");
  await expect(
    page.getByText("还没有资料，先添加第一份资料吧", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-stats-zero-recovered.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("delayed overview responses do not contaminate after A to B to A switching", async ({
  page,
}) => {
  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  let gateFirstAWave = true;
  let gated = 0;
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  const staleItem = makeMockContent(kb.id, 9, "旧A资料");
  await mockP0Workspace(page, {
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "A新资料一"),
        makeMockContent(kb.id, 1, "A新资料二"),
      ],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a-new", "A新章节")],
      [kbTwo.id]: [makeTopicNode(kbTwo.id, "topic-b", "B章节")],
    },
    knowledgePointsByKb: { [kb.id]: 2, [kbTwo.id]: 1 },
    intercept: async ({ path, method, url, respond, kbId }) => {
      if (gateFirstAWave && method === "GET") {
        const isAStats = path === `/kb/${kb.id}/stats`;
        const isAContents = path === "/contents" && kbId === kb.id;
        const isATree = path === `/organization/kb/${kb.id}/tree`;
        if (isAStats || isAContents || isATree) {
          gated += 1;
          await gateA;
          if (isAStats) {
            await respond({
              kb_id: kb.id,
              content_count: 999,
              knowledge_point_count: 999,
              daily_growth: [{ date: "2026-11-24", count: 999 }],
            });
          } else if (isAContents) {
            const status = url.searchParams.get("status");
            if (status === "failed") {
              await respond([], 1);
            } else if (status) {
              await respond([], 0);
            } else {
              await respond([staleItem], 1);
            }
          } else {
            await respond({
              version: 0,
              nodes: [makeTopicNode(kb.id, "topic-a-old", "旧A章节")],
              placements: [],
            });
          }
          return "handled";
        }
      }
      return "continue";
    },
  });
  await expect.poll(() => gated).toBeGreaterThan(0);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);

  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.getByText("B资料", { exact: true })).toBeVisible();
  await expect(
    page.locator(".stat-card").filter({ hasText: "资料" }).locator("strong"),
  ).toHaveText("1");
  await expect(page.getByText("B章节", { exact: true })).toBeVisible();
  await expect(page.getByText("A新资料一", { exact: true })).toHaveCount(0);

  gateFirstAWave = false;
  await switchLibrary(page, kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.getByText("A新资料一", { exact: true })).toBeVisible();
  await expect(
    page.locator(".stat-card").filter({ hasText: "资料" }).locator("strong"),
  ).toHaveText("2");
  await expect(page.getByText("A新章节", { exact: true })).toBeVisible();
  await expect(page.getByText("旧A资料", { exact: true })).toHaveCount(0);

  releaseA();
  await page.waitForTimeout(200);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.getByText("A新资料一", { exact: true })).toBeVisible();
  await expect(
    page.locator(".stat-card").filter({ hasText: "资料" }).locator("strong"),
  ).toHaveText("2");
  await expect(page.getByText("旧A资料", { exact: true })).toHaveCount(0);
  await expect(page.getByText("旧A章节", { exact: true })).toHaveCount(0);
  await expect(page.getByText("999", { exact: true })).toHaveCount(0);
  await expect(page.locator(".overview-alert")).toHaveCount(0);
  expect(
    nonGetRequests.filter(
      (entry) =>
        entry.includes("/organization/") ||
        entry.includes("/templates/preview") ||
        entry.includes("/llm/test") ||
        entry.includes("/points/ask") ||
        (entry.includes("/contents/") && entry.includes("/process")),
    ),
  ).toEqual([]);
});

test("delayed wiki responses do not contaminate after A to B to A switching", async ({
  page,
}) => {
  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  let gateFirstAWiki = true;
  let gated = 0;
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  await mockP0Workspace(page, {
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "A资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    wikiByKb: {
      [kb.id]: [makeWikiEntry(kb.id, "wiki-a-new", "A新问题", "A新答案")],
      [kbTwo.id]: [makeWikiEntry(kbTwo.id, "wiki-b", "B问题", "B答案")],
    },
    intercept: async ({ path, method, respond, kbId }) => {
      if (
        path === "/wiki" &&
        method === "GET" &&
        gateFirstAWiki &&
        kbId === kb.id
      ) {
        gated += 1;
        await gateA;
        await respond(
          [makeWikiEntry(kb.id, "wiki-a-old", "旧A问题", "旧A答案")],
          1,
        );
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await expect(page.locator(".wiki-view")).toBeVisible();
  await expect.poll(() => gated).toBe(1);

  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.locator(".topbar-page")).toHaveText("精选问答");
  await expect(page.getByText("B问题", { exact: true })).toBeVisible();
  await expect(page.getByText("旧A问题", { exact: true })).toHaveCount(0);

  gateFirstAWiki = false;
  await switchLibrary(page, kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await expect(page.getByText("A新问题", { exact: true })).toBeVisible();
  await expect(page.getByText("旧A问题", { exact: true })).toHaveCount(0);
  releaseA();
  await page.waitForTimeout(200);
  await expect(page.getByText("A新问题", { exact: true })).toBeVisible();
  await expect(page.getByText("旧A问题", { exact: true })).toHaveCount(0);
  await expect(page.getByText("旧A答案", { exact: true })).toHaveCount(0);
  expect(
    nonGetRequests.filter(
      (entry) =>
        entry.includes("/organization/") ||
        entry.includes("/templates/preview") ||
        entry.includes("/llm/test") ||
        entry.includes("/points/ask") ||
        (entry.includes("/contents/") && entry.includes("/process")),
    ),
  ).toEqual([]);
});

test("mobile materials filter resets and data follows library switch without side effects", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  await mockP0Workspace(page, {
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "A失败资料", "failed", null),
        makeMockContent(kb.id, 1, "A正常资料"),
      ],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B正常资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
  });
  await expect(page.locator(".mobile-context small")).toHaveText(kb.name);
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.locator(".mobile-context small")).toHaveText(kb.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("我的资料");
  await expect(page.getByText("A失败资料", { exact: true })).toBeVisible();
  await expect(page.getByText("A正常资料", { exact: true })).toBeVisible();

  await page
    .getByRole("combobox", { name: "整理状态" })
    .press("ArrowDown");
  await page.getByTitle("整理失败", { exact: true }).click();
  await expect(page.getByText("A失败资料", { exact: true })).toBeVisible();
  await expect(page.getByText("A正常资料", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "打开侧栏" }).click();
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".mobile-context small")).toHaveText(kbTwo.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("我的资料");
  await expect(page.getByText("B正常资料", { exact: true })).toBeVisible();
  await expect(page.getByText("A失败资料", { exact: true })).toHaveCount(0);
  await expect(
    page
      .getByRole("combobox", { name: "整理状态" })
      .locator("..")
      .locator(".."),
  ).toContainText("全部状态");
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-mobile-materials-after-switch.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(
    nonGetRequests.filter(
      (entry) =>
        entry.includes("/organization/") ||
        entry.includes("/templates/preview") ||
        entry.includes("/llm/test") ||
        entry.includes("/points/ask") ||
        (entry.includes("/contents/") && entry.includes("/process")),
    ),
  ).toEqual([]);
});

test("sidebar follows the new order and switcher groups folders, searches, manages and restores focus", async ({
  page,
}, testInfo) => {
  const kbs: MockKb[] = [
    kb,
    kbTwo,
    { ...kb, id: "kb-three", name: "研究笔记", folder_id: "folder-a" },
    { ...kb, id: "kb-four", name: "阅读摘录", folder_id: "folder-b" },
  ];
  const folders = [
    {
      id: "folder-a",
      name: "学习资料",
      position: 1,
      auto_classify: false,
      version: 0,
    },
    {
      id: "folder-b",
      name: "兴趣收藏",
      position: 0,
      auto_classify: false,
      version: 0,
    },
  ];
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  await mockP0Workspace(page, {
    kbs,
    folders,
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "概览资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  const trigger = sidebar.locator(".kb-switcher-trigger");
  await expect(trigger).toContainText("当前知识库");
  await expect(trigger).toContainText(kb.name);
  const addButton = sidebar.getByRole("button", {
    name: "添加资料",
    exact: true,
  });
  await expect(addButton).toBeVisible();
  await expect(sidebar.locator(".sidebar-library-nav .sidebar-nav-item")).toHaveText([
    "概览",
    "我的资料",
    "知识脉络",
    "AI 问答",
    "精选问答",
  ]);
  await expect(sidebar.locator(".sidebar-global-nav .sidebar-nav-item")).toHaveText([
    "我的空间",
    "总结模板",
    "数据导出",
  ]);
  await expect(
    sidebar.locator(".sidebar-library-nav").getByRole("button", {
      name: "搜索",
      exact: true,
    }),
  ).toHaveCount(0);
  const topbarSearch = page
    .locator(".workspace-topbar")
    .getByRole("button", { name: "打开搜索", exact: true });
  await expect(topbarSearch).toBeVisible();
  await expect(topbarSearch).toContainText("Ctrl / ⌘ K");

  const triggerBox = await trigger.boundingBox();
  const addBox = await addButton.boundingBox();
  const overviewBox = await sidebar
    .getByRole("button", { name: "概览", exact: true })
    .boundingBox();
  const globalBox = await sidebar
    .getByRole("button", { name: "我的空间", exact: true })
    .boundingBox();
  const settingsBox = await sidebar
    .getByRole("button", { name: "设置", exact: true })
    .boundingBox();
  const accountBox = await sidebar
    .getByRole("button", { name: "账户菜单", exact: true })
    .boundingBox();
  expect(triggerBox).toBeTruthy();
  expect(addBox).toBeTruthy();
  expect(overviewBox).toBeTruthy();
  expect(globalBox).toBeTruthy();
  expect(settingsBox).toBeTruthy();
  expect(accountBox).toBeTruthy();
  expect(triggerBox!.y).toBeLessThan(addBox!.y);
  expect(addBox!.y).toBeLessThan(overviewBox!.y);
  expect(overviewBox!.y).toBeLessThan(globalBox!.y);
  expect(globalBox!.y).toBeLessThan(settingsBox!.y);
  expect(settingsBox!.y).toBeLessThan(accountBox!.y);

  await trigger.focus();
  await page.keyboard.press("Enter");
  const panel = sidebar.locator("#kb-switcher-panel");
  await expect(panel).toBeVisible();
  const search = panel.getByRole("textbox", { name: "按库名搜索知识库" });
  await expect(search).toBeFocused();
  await expect(panel.locator(".kb-switcher-group-title")).toHaveText([
    "兴趣收藏",
    "学习资料",
    "未分组",
  ]);
  await expect(
    panel.locator("section[aria-label='文件夹 兴趣收藏']"),
  ).toContainText("阅读摘录");
  await expect(
    panel.locator("section[aria-label='文件夹 学习资料']"),
  ).toContainText("研究笔记");
  await expect(panel.locator("section[aria-label='未分组']")).toContainText(
    kb.name,
  );
  await expect(panel.locator("section[aria-label='未分组']")).toContainText(
    kbTwo.name,
  );
  await expect(
    panel.getByRole("button", { name: "新建知识库", exact: true }),
  ).toBeVisible();

  await search.fill("绘画");
  await expect(
    panel.getByRole("button", { name: kbTwo.name, exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: kb.name, exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "研究笔记", exact: true }),
  ).toHaveCount(0);
  await search.fill("不存在");
  await expect(panel.getByText("没有匹配的知识库", { exact: true })).toBeVisible();
  await search.fill("");
  await expect(panel.locator(".kb-switcher-group-title")).toHaveText([
    "兴趣收藏",
    "学习资料",
    "未分组",
  ]);
  await page.screenshot({
    path: testInfo.outputPath("p0-sidebar-switcher-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });

  await panel
    .getByRole("button", { name: "管理知识库 绘画知识库", exact: true })
    .click();
  const manageMenu = page.locator(".ant-dropdown-menu").last();
  await expect(manageMenu.getByText("编辑", { exact: true })).toBeVisible();
  await manageMenu.getByText("编辑", { exact: true }).click();
  const editDialog = page
    .locator(".ant-modal")
    .filter({ hasText: "编辑知识库" });
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(editDialog).toBeHidden();
  await expect(panel).toHaveCount(0);

  await trigger.click();
  await expect(panel).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(
    nonGetRequests.filter(
      (entry) =>
        entry.includes("/organization/") ||
        entry.includes("/templates/preview") ||
        entry.includes("/llm/test") ||
        entry.includes("/points/ask") ||
        (entry.includes("/contents/") && entry.includes("/process")),
    ),
  ).toEqual([]);
});

test("library switcher recent visits are per user, deduped, limited and ignore missing libraries", async ({
  page,
}) => {
  const kbs: MockKb[] = [
    kb,
    kbTwo,
    { ...kb, id: "kb-three", name: "研究笔记" },
    { ...kb, id: "kb-four", name: "阅读摘录" },
    { ...kb, id: "kb-five", name: "设计笔记" },
    { ...kb, id: "kb-six", name: "摄影笔记" },
  ];
  await page.addInitScript(() => {
    localStorage.setItem(
      "knowflow-recent-kbs:user-one",
      JSON.stringify([
        "missing-kb",
        "kb-two",
        "kb-two",
        "kb-three",
        "kb-four",
        "kb-five",
        "kb-six",
        "kb-three",
      ]),
    );
    localStorage.setItem(
      "knowflow-recent-kbs:other-user",
      JSON.stringify(["kb-two"]),
    );
  });
  await mockP0Workspace(page, {
    kbs,
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
  });
  const panel = await openLibrarySwitcher(page);
  const recent = panel.locator("section[aria-label='最近访问']");
  await expect(recent.locator(".kb-switcher-item-name")).toHaveText([
    "绘画知识库",
    "研究笔记",
    "阅读摘录",
    "设计笔记",
  ]);
  await expect(panel.getByText("missing-kb", { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("knowflow-recent-kbs:user-one") || "[]"),
    ),
  ).toEqual(["kb-one", "kb-two", "kb-three", "kb-four", "kb-five"]);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("knowflow-recent-kbs:other-user") || "[]"),
    ),
  ).toEqual(["kb-two"]);

  await panel.getByRole("button", { name: "摄影笔记", exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText("摄影笔记");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("knowflow-recent-kbs:user-one") || "[]",
          ).length,
      ),
    )
    .toBe(5);
  const afterVisit = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("knowflow-recent-kbs:user-one") || "[]"),
  );
  expect(afterVisit).toEqual(["kb-six", "kb-one", "kb-two", "kb-three", "kb-four"]);

  const panelAgain = await openLibrarySwitcher(page);
  await expect(
    panelAgain.locator("section[aria-label='最近访问'] .kb-switcher-item-name"),
  ).toHaveText(["测试知识库", "绘画知识库", "研究笔记", "阅读摘录"]);
  await panelAgain
    .getByRole("button", { name: "设计笔记", exact: true })
    .click();
  await expect(page.locator(".workspace-topbar")).toContainText("设计笔记");
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("knowflow-recent-kbs:user-one") || "[]",
          )[0],
      ),
    )
    .toBe("kb-five");
  expect(
    await page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem("knowflow-recent-kbs:user-one") || "[]",
        ).length,
    ),
  ).toBe(5);
  expect(
    await page.evaluate(() =>
      JSON.parse(localStorage.getItem("knowflow-recent-kbs:other-user") || "[]"),
    ),
  ).toEqual(["kb-two"]);
});

test("collapsed desktop switcher expands and switcher list scrolls independently on short viewport", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const longLibraries = Array.from({ length: 14 }, (_, index) => ({
    ...kb,
    id: `kb-many-${index}`,
    name: `超长名称的专题知识库第 ${String(index + 1).padStart(2, "0")} 号用于滚动测试`,
  }));
  await mockP0Workspace(page, {
    kbs: [kb, ...longLibraries],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "短屏资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await page.getByRole("button", { name: "收起侧栏", exact: true }).click();
  const trigger = sidebar.locator(".kb-switcher-trigger");
  await expect(trigger).toHaveAttribute("aria-label", `切换知识库：${kb.name}`);
  await trigger.click();
  await expect(
    page.getByRole("button", { name: "收起侧栏", exact: true }),
  ).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const panel = sidebar.locator("#kb-switcher-panel");
  await expect(panel).toBeVisible();
  const longItemName = panel
    .locator(".kb-switcher-item-name")
    .filter({ hasText: "超长名称的专题知识库" })
    .first();
  await expect(longItemName).toBeVisible();
  expect(
    await longItemName.evaluate(
      (element) =>
        getComputedStyle(element).textOverflow === "ellipsis" &&
        element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);
  const list = panel.locator(".kb-switcher-scroll");
  expect(
    await list.evaluate((element) => element.scrollHeight > element.clientHeight),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p0-sidebar-switcher-short.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.evaluate(() => window.scrollTo(0, 150));
  const pageScroll = await page.evaluate(() => window.scrollY);
  expect(pageScroll).toBeGreaterThan(0);
  const box = await list.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(
    box!.x + box!.width / 2,
    box!.y + Math.min(60, box!.height / 2),
  );
  await page.mouse.wheel(0, 240);
  await expect
    .poll(() => list.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.scrollY)).toBe(pageScroll);

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await sidebar.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(
    sidebar.getByRole("button", { name: "设置", exact: true }),
  ).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
});

test("mobile sidebar switcher searches, switches by touch and fits long names without overflow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 600 });
  const longName =
    "这是一个非常长的知识库名称用于测试移动端省略和布局不发生横向溢出";
  const kbs: MockKb[] = [
    kb,
    kbTwo,
    {
      ...kb,
      id: "kb-long",
      name: longName,
      folder_id: "folder-a",
    },
  ];
  await mockP0Workspace(page, {
    kbs,
    folders: [
      {
        id: "folder-a",
        name: "艺术与设计资料",
        position: 0,
        auto_classify: false,
        version: 0,
      },
    ],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "移动资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "绘画资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.locator(".kb-switcher-trigger").click();
  const panel = sidebar.locator("#kb-switcher-panel");
  await expect(panel).toBeVisible();
  const search = panel.getByRole("textbox", { name: "按库名搜索知识库" });
  await expect(search).toBeFocused();
  await expect(
    panel.locator("section[aria-label='文件夹 艺术与设计资料']"),
  ).toContainText("这是一个非常长的知识库名称");
  const longItemName = panel
    .locator(".kb-switcher-item-name")
    .filter({ hasText: "这是一个非常长的知识库名称" });
  expect(
    await longItemName.evaluate((element) => element.scrollWidth > element.clientWidth),
  ).toBe(true);
  expect(
    await panel.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("p0-mobile-sidebar-switcher.png"),
    fullPage: true,
    animations: "disabled",
  });
  await search.fill("绘画");
  await expect(
    panel.getByRole("button", { name: kbTwo.name, exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: kb.name, exact: true }),
  ).toHaveCount(0);
  await panel.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(sidebar).toBeHidden();
  await expect(page.locator(".mobile-context small")).toHaveText(kbTwo.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("概览");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  await page.getByRole("button", { name: "打开侧栏" }).click();
  await sidebar.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const settings = sidebar.getByRole("button", { name: "设置", exact: true });
  await expect(settings).toBeVisible();
  await expect(
    sidebar.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  await settings.click();
  await expect(page.locator(".mobile-context strong")).toHaveText("设置");
});

test("workbench terminology follows the unified glossary", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "现有资料")],
    },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-one", "测试章节")],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
    askHandler: async (_payload, route) => {
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "已保存问答答案",
            sources: [],
            wiki_hit: true,
            wiki_created: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "整理新增资料", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "移动知识点", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "待确认的历史知识点", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "移动知识点", exact: true }).click();
  const moveDialog = page.locator(".ant-modal").filter({ hasText: "移动知识点" });
  await expect(moveDialog).toBeVisible();
  await moveDialog.locator(".ant-modal-close").click();
  await expect(moveDialog).toBeHidden();

  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "资料标题" });
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("所属章节");
  await expect(drawer).not.toContainText("材料标题");
  await expect(drawer).not.toContainText("默认收藏章节");
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await page
    .getByRole("combobox", { name: "精选问答范围类型" })
    .press("ArrowDown");
  await expect(
    page.getByTitle("当前章节及子章节", { exact: true }),
  ).toBeVisible();
  await expect(page.getByTitle("多个知识库", { exact: true })).toBeVisible();
  await expect(
    page.getByTitle("搜索整个文件夹", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await page.getByRole("textbox").fill("已保存的问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("来自已保存的问答", { exact: true })).toBeVisible();
  await page
    .getByRole("combobox", { name: "查询范围类型" })
    .press("ArrowDown");
  await expect(
    page.getByTitle("搜索整个文件夹", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
});

test("folders endpoint failure degrades independently and retry restores grouping", async ({
  page,
}, testInfo) => {
  let failFolders = true;
  const folders = [
    {
      id: "folder-a",
      name: "学习资料",
      position: 0,
      auto_classify: false,
      version: 0,
    },
  ];
  await mockP0Workspace(page, {
    kbs: [{ ...kb, folder_id: "folder-a" }, kbTwo],
    folders,
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "真实资料")],
      [kbTwo.id]: [],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
    intercept: async ({ path, method, route }) => {
      if (path === "/folders" && method === "GET" && failFolders) {
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "文件夹服务暂时不可用" },
        });
        return "handled";
      }
      return "continue";
    },
  });
  await expect(
    page.getByRole("heading", { name: "创建你的第一个知识库", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await expect(
    sidebar.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  const trigger = sidebar.locator(".kb-switcher-trigger");
  await expect(trigger).toHaveAttribute("aria-label", `切换知识库：${kb.name}`);
  await trigger.click();
  const panel = sidebar.locator("#kb-switcher-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("文件夹分组加载失败");
  await expect(
    panel.locator("section[aria-label='未分组']"),
  ).toContainText(kb.name);
  await expect(
    panel.locator("section[aria-label='未分组']"),
  ).toContainText(kbTwo.name);
  await expect(
    panel.locator("section[aria-label='文件夹 学习资料']"),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("p0-folders-degraded.png"),
    animations: "disabled",
  });
  await panel.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);

  await trigger.click();
  const panelAgain = sidebar.locator("#kb-switcher-panel");
  await expect(panelAgain).toBeVisible();
  failFolders = false;
  await panelAgain
    .getByRole("button", { name: "重试文件夹分组", exact: true })
    .click();
  await expect(panelAgain).not.toContainText("文件夹分组加载失败");
  const groupedFolder = panelAgain.locator(
    "section[aria-label='文件夹 学习资料']",
  );
  await expect(groupedFolder).toContainText(kb.name);
  await groupedFolder
    .getByRole("button", { name: kb.name, exact: true })
    .click();
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
});

test("knowledge base load failure is not shown as first-library onboarding and can retry", async ({
  page,
}, testInfo) => {
  let failKb = true;
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, route }) => {
      if (path === "/kb" && method === "GET" && failKb) {
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "知识库服务暂时不可用" },
        });
        return "handled";
      }
      return "continue";
    },
  });
  await expect(
    page.getByRole("heading", { name: "知识库加载失败", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "创建你的第一个知识库", exact: true }),
  ).toHaveCount(0);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await expect(
    sidebar.getByRole("button", { name: "账户菜单", exact: true }),
  ).toBeVisible();
  const trigger = sidebar.locator(".kb-switcher-trigger");
  await expect(trigger).toHaveAttribute(
    "aria-label",
    "切换知识库：知识库读取失败",
  );
  await trigger.click();
  const panel = sidebar.locator("#kb-switcher-panel");
  await expect(panel).toContainText("知识库读取失败");
  await expect(
    panel.getByRole("button", {
      name: "创建你的第一个知识库",
      exact: true,
    }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("p0-kb-load-error.png"),
    animations: "disabled",
  });
  failKb = false;
  await panel
    .getByRole("button", { name: "重试读取知识库", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "知识库加载失败", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  await expect(
    panel.getByRole("button", { name: kbTwo.name, exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
});

test("folders endpoint 401 still clears the session and returns to login", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    intercept: async ({ path, method, route }) => {
      if (path === "/folders" && method === "GET") {
        await route.fulfill({
          status: 401,
          json: { code: "AUTH_ERROR", message: "登录状态已失效，请重新登录" },
        });
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page).toHaveURL(/\/login$/);
  expect(
    await page.evaluate(() => localStorage.getItem("knowflow-token")),
  ).toBeNull();
});

test("folder rename and sort stay in sync between my space and switcher without stale overwrite", async ({
  page,
}, testInfo) => {
  const staleFolders = [
    {
      id: "folder-a",
      name: "旧组",
      position: 1,
      auto_classify: false,
      version: 0,
    },
    {
      id: "folder-b",
      name: "乙组",
      position: 2,
      auto_classify: false,
      version: 0,
    },
  ];
  await mockP0Workspace(page, {
    kbs: [
      { ...kb, folder_id: "folder-a" },
      { ...kbTwo, folder_id: "folder-b" },
    ],
    folders: staleFolders,
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  let folderGetCalls = 0;
  await page.route("**/api/v1/folders**", async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    if (method === "GET" && path.endsWith("/folders")) {
      folderGetCalls += 1;
      await route.fulfill({
        json: { code: "OK", message: "", data: staleFolders },
      });
      return;
    }
    if (method === "PATCH" && path.endsWith("/folders/folder-a")) {
      const payload = request.postDataJSON() as {
        name: string;
        position: number;
        auto_classify: boolean;
      };
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            id: "folder-a",
            name: payload.name,
            position: payload.position,
            auto_classify: payload.auto_classify,
            version: 1,
          },
        },
      });
      return;
    }
    await route.fulfill({
      status: 404,
      json: { code: "NOT_FOUND", message: "unexpected folder request" },
    });
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "旧组", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "编辑文件夹", exact: true })
    .first()
    .click();
  const dialog = page.locator(".ant-modal").filter({ hasText: "编辑文件夹" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("新组");
  await dialog.getByRole("spinbutton").fill("0");
  await dialog.getByRole("button", { name: "保存文件夹", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("heading", { name: "新组", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("旧组", { exact: true })).toHaveCount(0);

  const panel = await openLibrarySwitcher(page);
  await expect(panel.locator(".kb-switcher-group-title")).toHaveText([
    "新组",
    "乙组",
  ]);
  await expect(
    panel.locator("section[aria-label='文件夹 新组']"),
  ).toContainText(kb.name);
  await expect(
    panel.locator("section[aria-label='文件夹 乙组']"),
  ).toContainText(kbTwo.name);
  await page.waitForTimeout(200);
  await expect(panel.locator(".kb-switcher-group-title")).toHaveText([
    "新组",
    "乙组",
  ]);
  await expect(panel.getByText("旧组", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("p0-folder-rename-synced.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(folderGetCalls).toBe(0);
});

test("fixed add material stays visible while scrolling and account is in viewport at 1100x360", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1100, height: 360 });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  const addButton = sidebar.getByRole("button", {
    name: "添加资料",
    exact: true,
  });
  const settings = sidebar.getByRole("button", { name: "设置", exact: true });
  const account = sidebar.getByRole("button", {
    name: "账户菜单",
    exact: true,
  });
  expect(
    await sidebar.evaluate(
      (element) => element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  await expect(addButton).toBeInViewport();
  await sidebar.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(addButton).toBeInViewport();
  await expect(settings).toBeInViewport();
  await expect(account).toBeInViewport();
  const boxOf = async (locator: typeof addButton) => {
    const box = await locator.boundingBox();
    expect(box).toBeTruthy();
    return box!;
  };
  const addBox = await boxOf(addButton);
  const settingsBox = await boxOf(settings);
  const accountBox = await boxOf(account);
  for (const box of [addBox, settingsBox, accountBox]) {
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(360);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(1100);
  }
  const overlaps = (
    left: { x: number; y: number; width: number; height: number },
    right: { x: number; y: number; width: number; height: number },
  ) =>
    !(
      left.x + left.width <= right.x ||
      right.x + right.width <= left.x ||
      left.y + left.height <= right.y ||
      right.y + right.height <= left.y
    );
  expect(overlaps(addBox, settingsBox)).toBe(false);
  expect(overlaps(addBox, accountBox)).toBe(false);
  for (const locator of [addButton, settings, account]) {
    expect(
      await locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return Boolean(hit && (hit === element || element.contains(hit)));
      }),
    ).toBe(true);
  }
  await page.screenshot({
    path: testInfo.outputPath("p0-short-1100x360-add-account.png"),
    animations: "disabled",
  });
  await addButton.click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "资料标题" });
  await expect(drawer).toBeVisible();
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await sidebar.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await settings.click();
  await expect(page.locator(".topbar-page")).toHaveText("设置");
  await account.click({ position: { x: 160, y: 26 } });
  await expect(
    page
      .locator(".ant-dropdown-menu")
      .last()
      .getByText("退出登录", { exact: true }),
  ).toBeVisible();
});

test.describe("mobile touch interactions", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 600 } });

  test("Escape closes the switcher to the visible trigger and closing the sidebar restores menu button focus", async ({
    page,
  }, testInfo) => {
    await mockP0Workspace(page, {
      kbs: [kb, kbTwo],
      contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
      knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    });
    await page.getByRole("button", { name: "打开侧栏" }).tap();
    const sidebar = page.getByRole("complementary", { name: "工作区导航" });
    await expect(sidebar).toBeVisible();
    const trigger = sidebar.locator(".kb-switcher-trigger");
    await trigger.tap();
    const panel = sidebar.locator("#kb-switcher-panel");
    await expect(panel).toBeVisible();
    const search = panel.getByRole("textbox", { name: "按库名搜索知识库" });
    await expect(search).toBeFocused();
    await search.fill("zz");
    await expect(panel.getByText("没有匹配的知识库", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(sidebar).toBeVisible();
    await expect(trigger).toBeVisible();
    await expect(trigger).toBeFocused();
    await page.screenshot({
      path: testInfo.outputPath("p0-mobile-390x600-switcher-focus.png"),
      animations: "disabled",
    });
    await page.keyboard.press("Escape");
    await expect(sidebar).toBeHidden();
    const menuButton = page.getByRole("button", { name: "打开侧栏" });
    await expect(menuButton).toBeVisible();
    await expect(menuButton).toBeFocused();
  });

  test("touch selects a long-named library, adds material and opens the account menu without overflow", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 360, height: 600 });
    const longName =
      "这是一个用于触屏测试的很长很长很长很长很长很长很长很长的知识库名称";
    const nonGetRequests: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET")
        nonGetRequests.push(`${request.method()} ${request.url()}`);
    });
    await mockP0Workspace(page, {
      kbs: [kb, kbTwo, { ...kb, id: "kb-long", name: longName }],
      contentsByKb: {
        [kb.id]: [makeMockContent(kb.id, 0, "触屏资料")],
        [kbTwo.id]: [],
        ["kb-long"]: [],
      },
      knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 0, ["kb-long"]: 0 },
    });
    await page.getByRole("button", { name: "打开侧栏" }).tap();
    const sidebar = page.getByRole("complementary", { name: "工作区导航" });
    await sidebar.locator(".kb-switcher-trigger").tap();
    const panel = sidebar.locator("#kb-switcher-panel");
    await expect(panel).toBeVisible();
    await panel
      .getByRole("textbox", { name: "按库名搜索知识库" })
      .fill("很长");
    await panel.getByRole("button", { name: longName, exact: true }).tap();
    await expect(sidebar).toBeHidden();
    await expect(page.locator(".mobile-context small")).toHaveText(longName);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);

    await page.getByRole("button", { name: "打开侧栏" }).tap();
    await sidebar.getByRole("button", { name: "添加资料", exact: true }).tap();
    const drawer = page.locator(".ant-drawer-content").filter({ hasText: "资料标题" });
    await expect(drawer).toBeVisible();
    await drawer.locator(".ant-drawer-close").tap();
    await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
    await expect(sidebar).toBeHidden();

    await page.getByRole("button", { name: "打开侧栏" }).tap();
    await sidebar.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const account = sidebar.getByRole("button", {
      name: "账户菜单",
      exact: true,
    });
    await expect(account).toBeInViewport();
    await account.tap({ position: { x: 160, y: 26 } });
    const accountMenu = page.locator(".ant-dropdown-menu").last();
    await expect(
      accountMenu.getByText("切换账号", { exact: true }),
    ).toBeVisible();
    await expect(
      accountMenu.getByText("退出登录", { exact: true }),
    ).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("p0-mobile-touch-long-account.png"),
      animations: "disabled",
    });
    expect(
      nonGetRequests.filter(
        (entry) =>
          entry.includes("/organization/") ||
          entry.includes("/templates/preview") ||
          entry.includes("/llm/test") ||
          entry.includes("/points/ask") ||
          (entry.includes("/contents/") && entry.includes("/process")),
      ),
    ).toEqual([]);
  });
});

test("folder creation after initial folders failure refetches full list and survives a failed refetch", async ({
  page,
}, testInfo) => {
  const folderA = {
    id: "aa",
    name: "旧组",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  const folderB = {
    id: "bb",
    name: "乙组",
    position: 2,
    auto_classify: false,
    version: 0,
  };
  const folderNew = {
    id: "cc",
    name: "新增组",
    position: 5,
    auto_classify: false,
    version: 0,
  };
  let getCalls = 0;
  let postCalls = 0;
  let kbPatchCalls = 0;
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      /\/api\/v1\/kb\//.test(request.url())
    )
      kbPatchCalls += 1;
  });
  await mockP0Workspace(page, {
    kbs: [
      { ...kb, folder_id: "aa" },
      { ...kbTwo, folder_id: "bb" },
    ],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, route, payload, respond }) => {
      if (path !== "/folders") return "continue";
      if (method === "POST") {
        postCalls += 1;
        const body = payload as {
          name: string;
          position: number;
          auto_classify: boolean;
        };
        await respond({
          id: "cc",
          name: body.name,
          position: body.position,
          auto_classify: body.auto_classify,
          version: 0,
        });
        return "handled";
      }
      if (method === "GET") {
        getCalls += 1;
        if (getCalls <= 2) {
          await route.fulfill({
            status: 500,
            json: {
              code: "ERROR",
              message: getCalls === 1 ? "分组异常" : "分组仍异常",
            },
          });
          return "handled";
        }
        await respond([folderA, folderB, folderNew]);
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await expect(
    space.getByRole("button", { name: "新建文件夹", exact: true }),
  ).toBeVisible();
  await space.getByRole("button", { name: "新建文件夹", exact: true }).click();
  const dialog = page.locator(".ant-modal").filter({ hasText: "保存文件夹" });
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("新增组");
  await dialog.getByRole("spinbutton").fill("5");
  await dialog.getByRole("button", { name: "保存文件夹", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => getCalls).toBe(2);
  expect(postCalls).toBe(1);
  await expect(
    page.getByRole("heading", { name: "新增组", exact: true }),
  ).toBeVisible();
  await expect(
    space.getByText("文件夹分组加载失败", { exact: true }),
  ).toBeVisible();
  const retry = space.locator(".ant-alert button");
  await expect(retry).toBeVisible();
  const selectA = space.getByRole("combobox", {
    name: `移动知识库 ${kb.name}`,
  });
  await expect(selectA.locator("..").locator("..")).not.toContainText("aa");
  await expect(selectA.locator("..").locator("..")).not.toContainText("bb");
  expect(await space.innerText()).not.toMatch(/\b(?:aa|bb)\b/);
  const panel = await openLibrarySwitcher(page);
  await expect(panel).toContainText("文件夹分组加载失败");
  await expect(
    panel.locator("section[aria-label='文件夹 新增组']"),
  ).toContainText("暂无知识库");
  await page.screenshot({
    path: testInfo.outputPath("p0-folder-create-refetch-failed.png"),
    animations: "disabled",
  });
  await retry.click();
  await expect.poll(() => getCalls).toBe(3);
  await expect(
    space.getByText("文件夹分组加载失败", { exact: true }),
  ).toHaveCount(0);
  const folderHeadings = await space
    .getByRole("heading", { level: 3 })
    .evaluateAll((elements) =>
      elements
        .map((element) => element.textContent?.trim())
        .filter(
          (text) => text === "旧组" || text === "乙组" || text === "新增组",
        ),
    );
  expect(folderHeadings).toEqual(["旧组", "乙组", "新增组"]);
  const groupSection = (name: string) =>
    page
      .getByRole("heading", { name, exact: true })
      .locator("xpath=ancestor::section[1]");
  await expect(groupSection("旧组")).toContainText(kb.name);
  await expect(groupSection("乙组")).toContainText(kbTwo.name);
  await expect(
    space
      .getByRole("combobox", { name: `移动知识库 ${kb.name}` })
      .locator("..")
      .locator(".."),
  ).toContainText("旧组");
  await expect(
    space
      .getByRole("combobox", { name: `移动知识库 ${kbTwo.name}` })
      .locator("..")
      .locator(".."),
  ).toContainText("乙组");
  const panelAgain = await openLibrarySwitcher(page);
  await expect(panelAgain.locator(".kb-switcher-group-title")).toHaveText([
    "旧组",
    "乙组",
    "新增组",
  ]);
  await expect(
    panelAgain.locator("section[aria-label='文件夹 旧组']"),
  ).toContainText(kb.name);
  await expect(
    panelAgain.locator("section[aria-label='文件夹 乙组']"),
  ).toContainText(kbTwo.name);
  await expect(panelAgain).not.toContainText("文件夹分组加载失败");
  expect(postCalls).toBe(1);
  expect(kbPatchCalls).toBe(0);
  await page.screenshot({
    path: testInfo.outputPath("p0-folder-create-recovered.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("folder creation while retry GET is pending ignores stale list and restores full groups", async ({
  page,
}, testInfo) => {
  const folderA = {
    id: "aa",
    name: "旧组",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  const folderB = {
    id: "bb",
    name: "乙组",
    position: 2,
    auto_classify: false,
    version: 0,
  };
  const folderNew = {
    id: "cc",
    name: "新增组",
    position: 5,
    auto_classify: false,
    version: 0,
  };
  let getCalls = 0;
  let postCalls = 0;
  let kbPatchCalls = 0;
  let releaseRetry!: () => void;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  let releaseRefetch!: () => void;
  const refetchGate = new Promise<void>((resolve) => {
    releaseRefetch = resolve;
  });
  page.on("request", (request) => {
    if (
      request.method() === "PATCH" &&
      /\/api\/v1\/kb\//.test(request.url())
    )
      kbPatchCalls += 1;
  });
  await mockP0Workspace(page, {
    kbs: [
      { ...kb, folder_id: "aa" },
      { ...kbTwo, folder_id: "bb" },
    ],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, route, payload, respond }) => {
      if (path !== "/folders") return "continue";
      if (method === "POST") {
        postCalls += 1;
        const body = payload as {
          name: string;
          position: number;
          auto_classify: boolean;
        };
        await respond({
          id: "cc",
          name: body.name,
          position: body.position,
          auto_classify: body.auto_classify,
          version: 0,
        });
        return "handled";
      }
      if (method === "GET") {
        getCalls += 1;
        if (getCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "分组异常" },
          });
          return "handled";
        }
        if (getCalls === 2) {
          await retryGate;
          await respond([folderA, folderB]);
          return "handled";
        }
        await refetchGate;
        await respond([folderA, folderB, folderNew]);
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await expect(
    space.getByText("文件夹分组加载失败", { exact: true }),
  ).toBeVisible();
  await space.locator(".ant-alert button").click();
  await expect.poll(() => getCalls).toBe(2);
  await expect(
    space.getByRole("button", { name: "新建文件夹", exact: true }),
  ).toBeEnabled();
  await space.getByRole("button", { name: "新建文件夹", exact: true }).click();
  const dialog = page.locator(".ant-modal").filter({ hasText: "保存文件夹" });
  await dialog.getByRole("textbox", { name: "文件夹名称" }).fill("新增组");
  await dialog.getByRole("spinbutton").fill("5");
  await dialog.getByRole("button", { name: "保存文件夹", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => getCalls).toBe(3);
  expect(postCalls).toBe(1);

  releaseRetry();
  await page.waitForTimeout(150);
  await expect(
    page.getByRole("heading", { name: "新增组", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "旧组", exact: true }),
  ).toHaveCount(0);

  releaseRefetch();
  await expect(
    space.getByRole("heading", { name: "旧组", exact: true }),
  ).toBeVisible();
  await expect(
    space.getByRole("heading", { name: "乙组", exact: true }),
  ).toBeVisible();
  await expect(
    space.getByRole("heading", { name: "新增组", exact: true }),
  ).toBeVisible();
  await expect(
    space.getByText("文件夹分组加载失败", { exact: true }),
  ).toHaveCount(0);
  const folderHeadings = await space
    .getByRole("heading", { level: 3 })
    .evaluateAll((elements) =>
      elements
        .map((element) => element.textContent?.trim())
        .filter(
          (text) => text === "旧组" || text === "乙组" || text === "新增组",
        ),
    );
  expect(folderHeadings).toEqual(["旧组", "乙组", "新增组"]);
  const groupSection = (name: string) =>
    page
      .getByRole("heading", { name, exact: true })
      .locator("xpath=ancestor::section[1]");
  await expect(groupSection("旧组")).toContainText(kb.name);
  await expect(groupSection("乙组")).toContainText(kbTwo.name);
  await expect(
    space
      .getByRole("combobox", { name: `移动知识库 ${kb.name}` })
      .locator("..")
      .locator(".."),
  ).toContainText("旧组");
  await expect(
    space
      .getByRole("combobox", { name: `移动知识库 ${kbTwo.name}` })
      .locator("..")
      .locator(".."),
  ).toContainText("乙组");
  const panel = await openLibrarySwitcher(page);
  await expect(panel.locator(".kb-switcher-group-title")).toHaveText([
    "旧组",
    "乙组",
    "新增组",
  ]);
  await expect(
    panel.locator("section[aria-label='文件夹 旧组']"),
  ).toContainText(kb.name);
  await expect(
    panel.locator("section[aria-label='文件夹 乙组']"),
  ).toContainText(kbTwo.name);
  expect(postCalls).toBe(1);
  expect(kbPatchCalls).toBe(0);
  expect(await space.innerText()).not.toMatch(/\b(?:aa|bb)\b/);
  await page.screenshot({
    path: testInfo.outputPath("p0-folder-create-retry-stale.png"),
    fullPage: true,
    animations: "disabled",
  });
});
