import {
  test,
  expect,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";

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
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle(kb.name, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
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
  await page.getByRole("button", { name: "更多", exact: true }).click();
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

type MockKb = Omit<typeof kb, "tags"> & {
  folder_id?: string | null;
  tags: string[];
  version?: number;
};

type MockJob = {
  id: string;
  kb_id: string;
  kind: string;
  input_version: number;
  status: string;
  progress: number;
  error: string | null;
  scope: Record<string, unknown>;
};

function makeOrganizationJob(overrides: Partial<MockJob> = {}): MockJob {
  return {
    id: "job-1",
    kb_id: kb.id,
    kind: "generate",
    input_version: 0,
    status: "succeeded",
    progress: 100,
    error: null,
    scope: {},
    ...overrides,
  };
}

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
    jobsByKb?: Record<string, Array<MockJob>>;
    onboardingDone?: boolean;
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
  const wikiByKb: Record<string, Array<Record<string, unknown>>> =
    Object.fromEntries(
      Object.entries(options.wikiByKb ?? {}).map(([key, list]) => [
        key,
        list.map((entry) => ({ ...entry })),
      ]),
    );
  await page.addInitScript(
    ({ collapsed, onboardingDone }) => {
      localStorage.setItem("knowflow-token", "test-session");
      localStorage.setItem("knowflow-onboarding-done", String(onboardingDone));
      if (!localStorage.getItem("knowflow-sidebar-collapsed")) {
        localStorage.setItem("knowflow-sidebar-collapsed", String(collapsed));
      }
    },
    {
      collapsed: Boolean(options.collapsed),
      onboardingDone: options.onboardingDone ?? true,
    },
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
    const jobsMatch = path.match(/^\/organization\/kb\/([^/]+)\/jobs$/);
    if (jobsMatch && method === "GET") {
      return respond(options.jobsByKb?.[jobsMatch[1]] ?? []);
    }
    const jobMatch = path.match(/^\/organization\/jobs\/([^/]+)$/);
    if (jobMatch && method === "GET") {
      const allJobs = Object.values(options.jobsByKb ?? {}).flat();
      return respond(allJobs.find((job) => job.id === jobMatch[1]) ?? null);
    }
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
        ? wikiByKb[kbId] || []
        : Object.values(wikiByKb).flat();
      return respond(list, list.length);
    }
    const wikiMatch = path.match(/^\/wiki\/([^/]+)$/);
    if (wikiMatch) {
      const entryId = wikiMatch[1];
      for (const list of Object.values(wikiByKb)) {
        const index = list.findIndex((entry) => entry.id === entryId);
        if (index === -1) continue;
        if (method === "DELETE") {
          list.splice(index, 1);
          return respond(null);
        }
        if (method === "PATCH" && payload) {
          const updated = { ...list[index], ...payload };
          list[index] = updated;
          return respond(updated);
        }
        return respond(list[index]);
      }
      return route.fulfill({
        status: 404,
        json: { code: "NOT_FOUND", message: "精选问答条目不存在", data: null },
      });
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
  await expect(page.locator(".active-filter-chips")).toContainText(
    "状态：整理失败",
  );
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
  await page.getByPlaceholder(/用户访谈方法/).fill("构图");
  await page.getByPlaceholder(/用户访谈方法/).press("Enter");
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

  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(page.locator("#materials-filter-panel")).toBeVisible();
  await page
    .getByRole("combobox", { name: "整理状态" })
    .press("ArrowDown");
  await page.getByTitle("整理失败", { exact: true }).click();
  await page.getByRole("button", { name: /完\s*成/ }).click();
  await expect(page.locator(".active-filter-chips")).toContainText(
    "状态：整理失败",
  );
  await expect(page.getByText("A失败资料", { exact: true })).toBeVisible();
  await expect(page.getByText("A正常资料", { exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "打开侧栏" }).click();
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".mobile-context small")).toHaveText(kbTwo.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("我的资料");
  await expect(page.getByText("B正常资料", { exact: true })).toBeVisible();
  await expect(page.getByText("A失败资料", { exact: true })).toHaveCount(0);
  await expect(page.locator(".active-filter-chips")).toHaveCount(0);
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(page.locator("#materials-filter-panel")).toContainText(
    "全部状态",
  );
  await expect(page.locator("#materials-filter-panel")).toContainText(
    "全部来源",
  );
  await page.getByRole("button", { name: /完\s*成/ }).click();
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
  await page.getByRole("button", { name: "更多", exact: true }).click();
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

test("import drawer puts content first, folds defaults, preserves failed input and avoids cross-library chapter leaks", async ({
  page,
}, testInfo) => {
  const textCalls: Array<Record<string, unknown>> = [];
  let failFirstText = true;
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-one", "测试章节")],
      [kbTwo.id]: [makeTopicNode(kbTwo.id, "topic-two", "绘画章节")],
    },
    intercept: async ({ path, method, route, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond([
          {
            id: "tpl-default",
            user_id: "user-one",
            name: "默认学习模板",
            description: "",
            fields: [
              {
                name: "summary",
                label: "摘要",
                required: true,
                max_length: null,
              },
            ],
            default_style: "detailed",
            is_default: true,
            created_at: stamp,
            updated_at: stamp,
          },
        ]);
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        const body = payload as { kb_id: string; title: string };
        textCalls.push(body as Record<string, unknown>);
        if (failFirstText) {
          failFirstText = false;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "保存超时，请重试" },
          });
          return "handled";
        }
        const item = makeMockContent(
          body.kb_id,
          0,
          body.title,
          "pending",
          null,
        );
        await respond({
          ...item,
          id: "imported-new",
          kb_id: body.kb_id,
          status: "pending",
          summary: null,
        });
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  const titleInput = drawer.getByLabel("资料标题");
  const bodyInput = drawer.getByLabel("正文");
  const destination = drawer.locator(".import-destination");
  const advanced = drawer.locator(".import-advanced");
  await expect(titleInput).toBeVisible();
  await expect(bodyInput).toBeVisible();
  await expect(destination).toBeVisible();
  await expect(advanced).toBeVisible();
  const boxes = await Promise.all(
    [titleInput, bodyInput, destination, advanced].map(async (locator) =>
      locator.boundingBox(),
    ),
  );
  expect(boxes.every(Boolean)).toBe(true);
  expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
  expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
  expect(boxes[2]!.y).toBeLessThan(boxes[3]!.y);
  const librarySelect = drawer.getByRole("combobox", {
    name: "保存到知识库",
  });
  await expect(librarySelect.locator("..").locator("..")).toContainText(kb.name);
  await expect(destination).toContainText("知识点");
  await expect(destination).toContainText("多个章节");
  await expect(destination).toContainText("原始资料只保存在当前知识库一份");
  await expect(
    drawer.getByText("更多整理选项（模板与详略）", { exact: true }),
  ).toBeVisible();
  await expect(drawer.getByText("整理详略", { exact: true })).toBeHidden();
  await advanced.locator(".ant-collapse-header").click();
  await expect(drawer.getByText("整理详略", { exact: true })).toBeVisible();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "默认学习模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await advanced.locator(".ant-collapse-header").click();
  await expect(drawer.getByText("整理详略", { exact: true })).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("p1-import-drawer-default.png"),
    animations: "disabled",
  });

  const submitButton = drawer.getByRole("button", {
    name: "保存并整理",
    exact: true,
  });
  await submitButton.click();
  await expect(drawer.getByText("请填写资料标题", { exact: true })).toBeVisible();
  expect(textCalls.length).toBe(0);
  await titleInput.fill("跨库导入资料");
  await submitButton.click();
  await expect(
    drawer.getByText("粘贴或输入一些内容吧", { exact: true }),
  ).toBeVisible();
  expect(textCalls.length).toBe(0);
  await bodyInput.fill("这是一段用于跨库导入的正文。");

  await drawer.getByRole("combobox", { name: "所属章节" }).click();
  await page.getByTitle("测试章节", { exact: true }).click();
  await drawer.locator(".import-destination-field .ant-select").click();
  await page.getByTitle(kbTwo.name, { exact: true }).click();
  await expect(drawer.locator(".import-topic-field")).not.toContainText(
    "测试章节",
  );
  await drawer.getByRole("combobox", { name: "所属章节" }).click();
  await expect(page.getByTitle("测试章节", { exact: true })).toHaveCount(0);
  await page.getByTitle("绘画章节", { exact: true }).click();
  await expect(drawer.locator(".import-topic-field")).toContainText("绘画章节");

  await submitButton.click();
  await expect(drawer.getByText("资料保存失败", { exact: true })).toBeVisible();
  await expect(drawer.getByText("保存超时，请重试", { exact: true })).toBeVisible();
  expect(textCalls.length).toBe(1);
  await expect(titleInput).toHaveValue("跨库导入资料");
  await expect(bodyInput).toHaveValue("这是一段用于跨库导入的正文。");
  await expect(drawer.locator(".import-destination-field")).toContainText(
    kbTwo.name,
  );
  await expect(drawer.locator(".import-topic-field")).toContainText("绘画章节");
  await drawer.evaluate((element) => {
    const body = element.querySelector(".ant-drawer-body");
    if (body) body.scrollTop = 0;
  });
  await page.screenshot({
    path: testInfo.outputPath("p1-import-failed-retained.png"),
    animations: "disabled",
  });

  await submitButton.click();
  await expect.poll(() => textCalls.length).toBe(2);
  expect(textCalls[0]).toEqual({
    kb_id: kbTwo.id,
    title: "跨库导入资料",
    collection_topic_id: "topic-two",
    text: "这是一段用于跨库导入的正文。",
  });
  expect(textCalls[1]).toEqual(textCalls[0]);
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
});

test("import drawer validates url and image entries and preserves browser capture preview", async ({
  page,
}, testInfo) => {
  const urlCalls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/contents/url" && method === "POST") {
        const body = payload as { kb_id: string; title: string };
        urlCalls.push(body as Record<string, unknown>);
        await respond(
          makeMockContent(body.kb_id, 0, body.title, "pending", null),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  let drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await drawer
    .locator(".ant-segmented-item")
    .filter({ hasText: /^网页$/ })
    .click();
  await drawer.getByLabel("资料标题").fill("网页资料");
  await drawer.getByLabel("网页链接").fill("not-a-url");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect(drawer.getByText("请输入完整的网址", { exact: true })).toBeVisible();
  expect(urlCalls.length).toBe(0);
  await drawer.getByLabel("网页链接").fill("https://example.com/article");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => urlCalls.length).toBe(1);
  expect(urlCalls[0]).toEqual({
    title: "网页资料",
    collection_topic_id: null,
    kb_id: kb.id,
    url: "https://example.com/article",
  });
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await drawer
    .locator(".ant-segmented-item")
    .filter({ hasText: /^图片$/ })
    .click();
  await drawer.getByLabel("资料标题").fill("图片资料");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect(
    drawer.getByText("请先选择至少一张图片", { exact: true }),
  ).toBeVisible();
  await drawer.locator('input[type="file"]').setInputFiles({
    name: "bad.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not an image"),
  });
  await expect(
    drawer.getByText("bad.txt 不是支持的图片格式", { exact: true }),
  ).toBeVisible();

  await drawer
    .locator(".ant-segmented-item")
    .filter({ hasText: /^网页采集$/ })
    .click();
  await expect(drawer).toContainText("从已登录的网页采集内容");
  await expect(drawer).toContainText("保存到 KnowFlow");
  await expect(drawer).toContainText("多图与视频的处理范围");
  await expect(drawer).toContainText(
    "打开采集接收页并检查预览后，再选择保存到哪个知识库与章节",
  );
  await expect(
    drawer.getByRole("button", { name: "打开采集接收页", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("p1-import-browser-capture.png"),
    animations: "disabled",
  });
});

test("import drawer ignores duplicate submit while saving", async ({ page }) => {
  let releaseSubmit!: () => void;
  const submitGate = new Promise<void>((resolve) => {
    releaseSubmit = resolve;
  });
  let textCalls = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/contents/text" && method === "POST") {
        textCalls += 1;
        await submitGate;
        const body = payload as { kb_id: string; title: string };
        await respond(
          makeMockContent(body.kb_id, 0, body.title, "pending", null),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "资料标题" });
  await expect(drawer).toBeVisible();
  await drawer.getByLabel("资料标题").fill("只提交一次");
  await drawer.getByLabel("正文").fill("避免重复提交的正文内容。");
  const submitButton = drawer.getByRole("button", {
    name: "保存并整理",
    exact: true,
  });
  await submitButton.evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
  await expect.poll(() => textCalls).toBe(1);
  releaseSubmit();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  expect(textCalls).toBe(1);
});

test("mobile import drawer keeps content input before destination and avoids horizontal overflow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await mockP0Workspace(page, {
    kbs: [
      kb,
      {
        ...kbTwo,
        name: "一个名字非常非常长的绘画知识库用于手机布局测试",
      },
    ],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  const addButton = sidebar.getByRole("button", {
    name: "添加资料",
    exact: true,
  });
  await addButton.focus();
  await page.keyboard.press("Enter");
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "资料标题" });
  await expect(drawer).toBeVisible();
  const titleBox = await drawer.getByLabel("资料标题").boundingBox();
  const bodyBox = await drawer.getByLabel("正文").boundingBox();
  const destinationBox = await drawer.locator(".import-destination").boundingBox();
  const advancedBox = await drawer.locator(".import-advanced").boundingBox();
  expect(titleBox).toBeTruthy();
  expect(bodyBox).toBeTruthy();
  expect(destinationBox).toBeTruthy();
  expect(advancedBox).toBeTruthy();
  expect(titleBox!.y).toBeLessThan(bodyBox!.y);
  expect(bodyBox!.y).toBeLessThan(destinationBox!.y);
  expect(destinationBox!.y).toBeLessThan(advancedBox!.y);
  expect(
    await drawer.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.getByText("整理详略", { exact: true })).toBeVisible();
  expect(
    await drawer.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("p1-mobile-import-drawer.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
});

test("overview guides an empty library to add material and welcome copy distinguishes extraction from structure", async ({
  page,
}, testInfo) => {
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "empty");
  await expect(guide).toContainText("先添加第一份资料");
  await expect(guide).toContainText(
    "知识脉络需要在之后到知识脉络页主动生成",
  );
  await page.screenshot({
    path: testInfo.outputPath("p1-overview-empty-guide.png"),
    animations: "disabled",
  });
  await guide
    .getByRole("button", { name: "添加第一份资料", exact: true })
    .click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "资料标题" });
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  expect(nonGetRequests).toEqual([]);
});

test("welcome modal copy separates material extraction from knowledge structure generation", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    onboardingDone: false,
  });
  const modal = page.locator(".onboarding-modal");
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("保存后 AI 会先提炼摘要与知识点");
  await expect(modal).toContainText(
    "在知识脉络页主动生成结构，预览并确认后再浏览或提问",
  );
  await modal.getByRole("button", { name: "开始探索", exact: true }).click();
  await expect(modal).toBeHidden();
});

test("overview shows real extraction counts and actions to view materials or establish knowledge map", async ({
  page,
}, testInfo) => {
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "资料甲"),
        makeMockContent(kb.id, 1, "资料乙"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 5 },
    jobsByKb: { [kb.id]: [] },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "content-ready");
  await expect(guide).toContainText("资料提炼已完成");
  await expect(guide).toContainText("已完成 2 份资料的提炼");
  await expect(guide).toContainText("5 个知识点");
  await expect(guide).toContainText("2 份资料已完成提炼");
  await expect(
    guide.getByRole("button", { name: "建立知识脉络", exact: true }),
  ).toBeVisible();
  await expect(
    guide.getByRole("button", { name: "查看资料", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("p1-overview-content-ready.png"),
    animations: "disabled",
  });
  await guide
    .getByRole("button", { name: "建立知识脉络", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "概览", exact: true }).click();
  await expect(guide).toHaveAttribute("data-stage", "content-ready");
  await guide.getByRole("button", { name: "查看资料", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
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

test("overview shows extracting state separately from structure generation", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "待提炼资料", "pending", null)],
    },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "extracting");
  await expect(guide).toContainText("正在提炼资料");
  await expect(guide).toContainText("1 份等待完成");
  await expect(guide).not.toContainText("等待你预览确认");
});

test("overview distinguishes failed and stopped material extraction", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "失败资料", "failed", null),
        makeMockContent(kb.id, 1, "停止资料", "cancelled", null),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "content-attention");
  await expect(guide).toContainText("部分资料未能完成提炼");
  await expect(guide).toContainText("1 份整理失败");
  await expect(guide).toContainText("1 份已停止");
  await guide.getByRole("button", { name: "查看并处理", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".active-filter-chips")).toContainText(
    "状态：整理失败",
  );
});

test("overview shows real proposal counts and opens preview confirmation flow", async ({
  page,
}, testInfo) => {
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  const proposalJob = makeOrganizationJob({
    id: "job-proposal",
    kind: "generate",
    input_version: 0,
    status: "succeeded",
    progress: 100,
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [
          { key: "n1", name: "新章节一", parent_key: null },
          { key: "n2", name: "新章节二", parent_key: null },
        ],
        placements: [
          { point_id: "p1", topic_key: "n1", ambiguous: false, reason: "" },
          {
            point_id: "p1",
            topic_key: "topic-existing",
            ambiguous: true,
            reason: "",
          },
          { point_id: "p2", topic_key: "n2", ambiguous: false, reason: "" },
        ],
      },
    },
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "资料一")] },
    knowledgePointsByKb: { [kb.id]: 2 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-existing", "已有章节")],
    },
    jobsByKb: { [kb.id]: [proposalJob] },
  });
  let acceptCalls = 0;
  await page.route(
    "**/api/v1/organization/jobs/job-proposal/accept",
    async (route) => {
      acceptCalls += 1;
      const updatedJob: MockJob = {
        ...proposalJob,
        scope: { ...proposalJob.scope, applied: true },
      };
      await route.fulfill({
        json: { code: "OK", message: "", data: updatedJob },
      });
    },
  );
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "proposal");
  await expect(guide).toContainText("AI 已生成结构建议，等待你预览确认");
  await expect(guide).toContainText("2 个新增章节");
  await expect(guide).toContainText("2 个涉及知识点");
  await expect(guide).not.toContainText("3 个涉及知识点");
  await page.screenshot({
    path: testInfo.outputPath("p1-overview-proposal-guide.png"),
    animations: "disabled",
  });
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
  const modal = page.locator(".ant-modal").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("新章节一");
  await expect(modal).toContainText("新章节二");
  await page.screenshot({
    path: testInfo.outputPath("p1-proposal-preview-modal.png"),
    animations: "disabled",
  });
  await modal.getByRole("button", { name: "接受建议", exact: true }).click();
  await expect.poll(() => acceptCalls).toBe(1);
  await expect(modal).toBeHidden();
  await expect(
    page.getByText("已接受建议，可浏览知识脉络或向资料提问", { exact: true }),
  ).toBeVisible();
  expect(
    nonGetRequests.filter(
      (entry) =>
        !entry.endsWith("/organization/jobs/job-proposal/accept") &&
        (entry.includes("/organization/") ||
          entry.includes("/templates/preview") ||
          entry.includes("/llm/test") ||
          entry.includes("/points/ask") ||
          (entry.includes("/contents/") && entry.includes("/process"))),
    ),
  ).toEqual([]);
});

test("overview shows applied structure state with browse and ask actions", async ({
  page,
}) => {
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  const appliedJob = makeOrganizationJob({
    id: "job-applied",
    status: "succeeded",
    scope: {
      applied: true,
      proposal: { nodes: [], placements: [] },
    },
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "资料一"),
        makeMockContent(kb.id, 1, "资料二"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 5 },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-one", "章节一"),
        makeTopicNode(kb.id, "topic-two", "章节二"),
      ],
    },
    jobsByKb: { [kb.id]: [appliedJob] },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "applied");
  await expect(guide).toContainText("知识结构建议已确认");
  await expect(guide).toContainText("2 个已保存章节");
  await expect(guide).toContainText("5 个知识点");
  await guide.getByRole("button", { name: "去 AI 问答", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "AI 问答", exact: true }),
  ).toBeVisible();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "概览", exact: true }).click();
  await expect(guide).toHaveAttribute("data-stage", "applied");
  await guide
    .getByRole("button", { name: "浏览知识脉络", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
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

for (const scenario of [
  {
    name: "failed structure task",
    job: makeOrganizationJob({
      id: "job-failed",
      status: "failed",
      progress: 40,
      error: "整理未完成：模型配置错误",
      scope: {},
    }),
    stage: "structure-failed",
    expected: ["结构生成失败", "整理未完成：模型配置错误"],
  },
  {
    name: "cancelled structure task",
    job: makeOrganizationJob({
      id: "job-cancelled",
      status: "cancelled",
      progress: 30,
      scope: {},
    }),
    stage: "structure-stopped",
    expected: ["结构生成已停止", "生成知识脉络已停止"],
  },
  {
    name: "rejected structure proposal",
    job: makeOrganizationJob({
      id: "job-rejected",
      status: "succeeded",
      scope: {
        rejected: true,
        proposal: {
          nodes: [{ key: "n1", name: "新章节", parent_key: null }],
          placements: [],
        },
      },
    }),
    stage: "structure-rejected",
    expected: ["结构建议已拒绝", "上次结构建议已被拒绝"],
  },
]) {
  test(`overview distinguishes ${scenario.name}`, async ({ page }) => {
    const nonGetRequests: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET")
        nonGetRequests.push(`${request.method()} ${request.url()}`);
    });
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: {
        [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")],
      },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [scenario.job] },
    });
    const guide = page.locator(".workflow-guide");
    await expect(guide).toHaveAttribute("data-stage", scenario.stage);
    for (const text of scenario.expected) {
      await expect(guide).toContainText(text);
    }
    expect(nonGetRequests).toEqual([]);
  });
}

test("overview polls an active structure job and transitions guidance to preview", async ({
  page,
}) => {
  const runningJob = makeOrganizationJob({
    id: "job-run",
    status: "running",
    progress: 40,
    scope: { applied: false, rejected: false },
  });
  const doneJob = makeOrganizationJob({
    id: "job-run",
    status: "succeeded",
    progress: 100,
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "新章节", parent_key: null }],
        placements: [
          { point_id: "p1", topic_key: "n1", ambiguous: false, reason: "" },
        ],
      },
    },
  });
  let jobCalls = 0;
  let finished = false;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: [] },
    jobsByKb: { [kb.id]: [runningJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/jobs` && method === "GET") {
        if (finished) {
          await respond([doneJob]);
          return "handled";
        }
        return "continue";
      }
      if (path === "/organization/jobs/job-run" && method === "GET") {
        jobCalls += 1;
        finished = true;
        await respond(doneJob);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "structuring");
  await expect(guide).toContainText("AI 正在生成知识脉络");
  await expect(guide).toContainText("40%");
  await expect(guide).toHaveAttribute("data-stage", "proposal", {
    timeout: 5000,
  });
  expect(jobCalls).toBe(1);
  await expect(guide).toContainText("1 个新增章节");
  await expect(guide).toContainText("1 个涉及知识点");
});

test("overview job state is isolated per library and ignores late responses after switching", async ({
  page,
}) => {
  let releaseAJobs!: () => void;
  const aJobsGate = new Promise<void>((resolve) => {
    releaseAJobs = resolve;
  });
  const gateAJobs = true;
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET")
      nonGetRequests.push(`${request.method()} ${request.url()}`);
  });
  const jobA = makeOrganizationJob({
    id: "job-a",
    kb_id: kb.id,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "A新章节", parent_key: null }],
        placements: [],
      },
    },
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "A资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    knowledgePointsByKb: { [kb.id]: 3, [kbTwo.id]: 1 },
    jobsByKb: { [kb.id]: [jobA], [kbTwo.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (
        gateAJobs &&
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        await aJobsGate;
        await respond([jobA]);
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".overview-hero h1")).toContainText(kbTwo.name);
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "content-ready");
  await expect(guide).toContainText("已完成 1 份资料的提炼");
  await expect(guide).toContainText("1 个知识点");
  releaseAJobs();
  await page.waitForTimeout(150);
  await expect(guide).toHaveAttribute("data-stage", "content-ready");
  await expect(guide).not.toContainText("等待你预览确认");
  await expect(page.locator(".overview-hero h1")).toContainText(kbTwo.name);
  expect(nonGetRequests).toEqual([]);
});

async function openImportDrawerForTest(page: Page) {
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  return drawer;
}

const defaultStyleTemplate = {
  id: "tpl-default",
  user_id: "user-one",
  name: "默认学习模板",
  description: "",
  fields: [
    {
      name: "summary",
      label: "摘要",
      required: true,
      max_length: null,
    },
  ],
  default_style: "detailed",
  is_default: true,
  created_at: stamp,
  updated_at: stamp,
};

async function respondWithTreeVersion(
  respond: (data: unknown, total?: number) => Promise<void>,
  version: number,
  nodes: Array<ReturnType<typeof makeTopicNode>>,
) {
  await respond({ version, nodes, placements: [] });
}

test("import drawer quick submit before templates load keeps backend default style", async ({
  page,
}) => {
  let releaseTemplates!: () => void;
  const templatesGate = new Promise<void>((resolve) => {
    releaseTemplates = resolve;
  });
  let templateCalls = 0;
  const textCalls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        templateCalls += 1;
        if (templateCalls === 1) await templatesGate;
        await respond([defaultStyleTemplate]);
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        textCalls.push(structuredClone(payload as Record<string, unknown>));
        const body = payload as { kb_id: string; title: string };
        await respond(
          makeMockContent(body.kb_id, 0, body.title, "pending", null),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  let drawer = await openImportDrawerForTest(page);
  await drawer.getByLabel("资料标题").fill("快速提交资料");
  await drawer.getByLabel("正文").fill("模板还没回来时提交的正文。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(1);
  expect(textCalls[0]).toEqual({
    kb_id: kb.id,
    title: "快速提交资料",
    collection_topic_id: null,
    text: "模板还没回来时提交的正文。",
  });
  expect(textCalls[0]).not.toHaveProperty("summary_style");
  expect(textCalls[0]).not.toHaveProperty("template_id");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  releaseTemplates();
  await expect.poll(() => templateCalls).toBe(1);
  await page.waitForTimeout(100);
  drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "默认学习模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await drawer.getByLabel("资料标题").fill("模板已加载资料");
  await drawer.getByLabel("正文").fill("模板加载后提交的正文。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(2);
  expect(textCalls[1]).not.toHaveProperty("summary_style");
  expect(textCalls[1]).not.toHaveProperty("template_id");
});

test("import drawer preserves explicit style when templates arrive late", async ({
  page,
}) => {
  let releaseTemplates!: () => void;
  const templatesGate = new Promise<void>((resolve) => {
    releaseTemplates = resolve;
  });
  let templateCalls = 0;
  const textCalls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        templateCalls += 1;
        await templatesGate;
        await respond([defaultStyleTemplate]);
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        textCalls.push(structuredClone(payload as Record<string, unknown>));
        const body = payload as { kb_id: string; title: string };
        await respond(
          makeMockContent(body.kb_id, 0, body.title, "pending", null),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await drawer
    .locator(".ant-segmented-item")
    .filter({ hasText: /^简明$/ })
    .click();
  await expect(
    drawer.locator(".ant-segmented-item-selected").filter({ hasText: /^简明$/ }),
  ).toBeVisible();
  releaseTemplates();
  await expect.poll(() => templateCalls).toBe(1);
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "默认学习模板",
  );
  await expect(
    drawer.locator(".ant-segmented-item-selected").filter({ hasText: /^简明$/ }),
  ).toBeVisible();
  await drawer.getByLabel("资料标题").fill("显式详略资料");
  await drawer.getByLabel("正文").fill("显式选择简明后模板才返回。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(1);
  expect(textCalls[0]).toMatchObject({ summary_style: "brief" });
  expect(textCalls[0]).not.toHaveProperty("template_id");
});

test("import drawer retries template loading failure and then uses loaded defaults", async ({
  page,
}) => {
  let shouldFail = true;
  const textCalls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        if (shouldFail) {
          shouldFail = false;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "模板读取失败" },
          });
          return "handled";
        }
        await respond([defaultStyleTemplate]);
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        textCalls.push(structuredClone(payload as Record<string, unknown>));
        const body = payload as { kb_id: string; title: string };
        await respond(
          makeMockContent(body.kb_id, 0, body.title, "pending", null),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  const templateAlert = drawer.locator(".import-template-error");
  await expect(templateAlert).toBeVisible();
  await expect(templateAlert).toContainText("总结模板加载失败");
  await templateAlert
    .getByRole("button", { name: "重试加载模板", exact: true })
    .click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "默认学习模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await drawer.getByLabel("资料标题").fill("模板重试资料");
  await drawer.getByLabel("正文").fill("重试加载模板后再提交。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(1);
  expect(textCalls[0]).not.toHaveProperty("summary_style");
  expect(textCalls[0]).not.toHaveProperty("template_id");
});

test("overview separates current material result from old failed structure task", async ({
  page,
}) => {
  const failedJob = makeOrganizationJob({
    id: "job-old-failed",
    input_version: 1,
    status: "failed",
    error: "旧结构错误",
    scope: {},
  });
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "资料甲"),
        makeMockContent(kb.id, 1, "资料乙"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 5 },
    jobsByKb: { [kb.id]: [failedJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "structure-failed");
  const materials = guide.locator(".workflow-card-materials");
  const structure = guide.locator(".workflow-card-structure");
  await expect(structure).toContainText("旧结构错误");
  await expect(materials).toHaveAttribute("data-stage", "content-ready");
  await expect(materials).toContainText("已完成 2 份资料的提炼");
  await expect(materials).toContainText("5 个知识点");
  await expect(materials).not.toContainText("0 个已保存章节");
  await materials.getByRole("button", { name: "查看资料", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
});

test("overview keeps old applied structure while material extraction progresses to ready", async ({
  page,
}) => {
  let promoted = false;
  const oldItem = makeMockContent(kb.id, 0, "旧资料");
  const pendingItem = makeMockContent(kb.id, 1, "新增资料", "pending", null);
  const appliedJob = makeOrganizationJob({
    id: "job-old-applied",
    input_version: 1,
    status: "succeeded",
    scope: { applied: true, proposal: { nodes: [], placements: [] } },
  });
  const treeNodes = [
    makeTopicNode(kb.id, "topic-one", "章节一"),
    makeTopicNode(kb.id, "topic-two", "章节二"),
  ];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [oldItem, pendingItem],
    },
    knowledgePointsByKb: { [kb.id]: 5 },
    jobsByKb: { [kb.id]: [appliedJob] },
    intercept: async ({ path, method, url, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (path === "/contents" && method === "GET" && promoted) {
        const status = url.searchParams.get("status");
        const all = [oldItem, { ...pendingItem, status: "processed" }];
        const filtered = status
          ? all.filter((item) => item.status === status)
          : all;
        const pageNumber = Number(url.searchParams.get("page") || 1);
        const pageSize = Number(url.searchParams.get("page_size") || 20);
        const offset = (pageNumber - 1) * pageSize;
        await respond(filtered.slice(offset, offset + pageSize), filtered.length);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  const materials = guide.locator(".workflow-card-materials");
  const structure = guide.locator(".workflow-card-structure");
  await expect(guide).toHaveAttribute("data-stage", "extracting");
  await expect(materials).toHaveAttribute("data-stage", "extracting");
  await expect(materials).toContainText("1 份等待完成");
  await expect(structure).toContainText("知识结构建议已确认");
  await expect(structure).toContainText("2 个已保存章节");
  promoted = true;
  await expect(materials).toHaveAttribute("data-stage", "content-ready", {
    timeout: 5000,
  });
  await expect(materials).toContainText("已完成 2 份资料的提炼");
  await expect(
    materials.getByRole("button", { name: "查看资料", exact: true }),
  ).toBeVisible();
  await expect(structure).toContainText("知识结构建议已确认");
  await expect(structure).toContainText("2 个已保存章节");
});

test("overview keeps historical applied structure while showing current material result", async ({
  page,
}) => {
  const appliedJob = makeOrganizationJob({
    id: "job-old-applied",
    input_version: 1,
    status: "succeeded",
    scope: {
      applied: true,
      proposal: { nodes: [], placements: [] },
    },
  });
  const treeNodes = [
    makeTopicNode(kb.id, "topic-one", "章节一"),
    makeTopicNode(kb.id, "topic-two", "章节二"),
  ];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "资料甲"),
        makeMockContent(kb.id, 1, "资料乙"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 5 },
    jobsByKb: { [kb.id]: [appliedJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "applied");
  const materials = guide.locator(".workflow-card-materials");
  const structure = guide.locator(".workflow-card-structure");
  await expect(structure).toContainText("知识结构建议已确认");
  await expect(structure).toContainText("2 个已保存章节");
  await expect(structure).toContainText("5 个知识点");
  await expect(materials).toContainText("已完成 2 份资料的提炼");
  await expect(
    materials.getByRole("button", { name: "查看资料", exact: true }),
  ).toBeVisible();
  await expect(
    structure.getByRole("button", { name: "浏览知识脉络", exact: true }),
  ).toBeVisible();
});

for (const scenario of [
  {
    name: "running automatic classification copy",
    job: makeOrganizationJob({
      id: "job-auto-run",
      kind: "classify",
      input_version: 4,
      status: "running",
      progress: 30,
      scope: { automatic: true, applied: false, rejected: false },
    }),
    stage: "structuring",
    expected: [
      "AI 正在自动归类新增资料",
      "符合自动应用条件时会直接写入",
      "等待你确认",
    ],
    absent: ["完成后会进入预览确认"],
  },
  {
    name: "applied automatic classification",
    job: makeOrganizationJob({
      id: "job-auto-applied",
      kind: "classify",
      input_version: 4,
      status: "succeeded",
      scope: {
        automatic: true,
        applied: true,
        proposal: { nodes: [], placements: [] },
      },
    }),
    stage: "applied",
    expected: ["自动归类已应用"],
    absent: ["等待你确认", "知识结构建议已确认"],
  },
  {
    name: "pending automatic classification",
    job: makeOrganizationJob({
      id: "job-auto-pending",
      kind: "classify",
      input_version: 4,
      status: "succeeded",
      scope: {
        automatic: true,
        applied: false,
        rejected: false,
        proposal: {
          nodes: [{ key: "n1", name: "自动新章节", parent_key: null }],
          placements: [],
        },
      },
    }),
    stage: "proposal",
    expected: ["自动归类建议需要你确认"],
    absent: ["AI 已生成结构建议，等待你预览确认"],
  },
]) {
  test(`overview handles ${scenario.name}`, async ({ page }) => {
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [scenario.job] },
      intercept: async ({ path, method, respond }) => {
        if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
          await respondWithTreeVersion(respond, 4, [
            makeTopicNode(kb.id, "topic-a", "已有章节"),
          ]);
          return "handled";
        }
        return "continue";
      },
    });
    const guide = page.locator(".workflow-guide");
    await expect(guide).toHaveAttribute("data-stage", scenario.stage);
    await expect(guide.locator(".workflow-card-structure")).toContainText(
      scenario.expected[0],
    );
    for (const text of scenario.expected) {
      await expect(guide.locator(".workflow-card-structure")).toContainText(
        text,
      );
    }
    for (const text of scenario.absent) {
      await expect(guide.locator(".workflow-card-structure")).not.toContainText(
        text,
      );
    }
  });
}

test("overview tree loading does not fabricate zero chapters and reveals count after load", async ({
  page,
}) => {
  let releaseTree!: () => void;
  const treeGate = new Promise<void>((resolve) => {
    releaseTree = resolve;
  });
  const appliedJob = makeOrganizationJob({
    id: "job-applied",
    input_version: 0,
    status: "succeeded",
    scope: { applied: true, proposal: { nodes: [], placements: [] } },
  });
  const treeNodes = [
    makeTopicNode(kb.id, "topic-one", "章节一"),
    makeTopicNode(kb.id, "topic-two", "章节二"),
  ];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 5 },
    jobsByKb: { [kb.id]: [appliedJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await treeGate;
        await respondWithTreeVersion(respond, 0, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  const structure = guide.locator(".workflow-card-structure");
  await expect(guide).toHaveAttribute("data-stage", "applied");
  await expect(guide).toHaveAttribute("data-tree-state", "loading");
  await expect(guide).not.toContainText("0 个已保存章节");
  await expect(structure).not.toContainText("个已保存章节");
  await expect(
    structure.getByRole("button", { name: "浏览知识脉络", exact: true }),
  ).toHaveCount(0);
  releaseTree();
  await expect(guide).toHaveAttribute("data-tree-state", "ready");
  await expect(structure).toContainText("2 个已保存章节");
  await expect(
    structure.getByRole("button", { name: "浏览知识脉络", exact: true }),
  ).toBeVisible();
});

test("overview tree failure blocks proposal preview until retry succeeds", async ({
  page,
}) => {
  let failTree = true;
  const proposalJob = makeOrganizationJob({
    id: "job-proposal",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "待确认章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "已有章节")];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (failTree) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节服务不可用" },
          });
          return "handled";
        }
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  const structure = guide.locator(".workflow-card-structure");
  await expect(guide).toHaveAttribute("data-stage", "proposal");
  await expect(guide).toHaveAttribute("data-tree-state", "error");
  await expect(guide).not.toContainText("0 个已保存章节");
  await expect(
    structure.getByRole("button", { name: "预览并确认建议", exact: true }),
  ).toHaveCount(0);
  await expect(structure).toContainText("暂时无法核对");
  const retry = structure.getByRole("button", {
    name: "重试读取章节",
    exact: true,
  });
  await expect(retry).toBeVisible();
  failTree = false;
  await retry.click();
  await expect(guide).toHaveAttribute("data-tree-state", "ready");
  await expect(guide).toContainText("1 个已保存章节");
  await expect(
    structure.getByRole("button", { name: "预览并确认建议", exact: true }),
  ).toBeVisible();
});

test("overview tree failure hides applied chapter count and recovers entry after retry", async ({
  page,
}) => {
  let failTree = true;
  const appliedJob = makeOrganizationJob({
    id: "job-applied",
    input_version: 4,
    status: "succeeded",
    scope: { applied: true, proposal: { nodes: [], placements: [] } },
  });
  const treeNodes = [
    makeTopicNode(kb.id, "topic-one", "章节一"),
    makeTopicNode(kb.id, "topic-two", "章节二"),
  ];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 5 },
    jobsByKb: { [kb.id]: [appliedJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (failTree) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节服务不可用" },
          });
          return "handled";
        }
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  const structure = guide.locator(".workflow-card-structure");
  await expect(guide).toHaveAttribute("data-stage", "applied");
  await expect(guide).toHaveAttribute("data-tree-state", "error");
  await expect(guide).not.toContainText("0 个已保存章节");
  await expect(structure).not.toContainText("个已保存章节");
  await expect(
    structure.getByRole("button", { name: "浏览知识脉络", exact: true }),
  ).toHaveCount(0);
  failTree = false;
  await structure
    .getByRole("button", { name: "重试读取章节", exact: true })
    .click();
  await expect(guide).toHaveAttribute("data-tree-state", "ready");
  await expect(structure).toContainText("2 个已保存章节");
  await expect(
    structure.getByRole("button", { name: "浏览知识脉络", exact: true }),
  ).toBeVisible();
});

test("overview proposal jump opens exact target job despite summary on top", async ({
  page,
}) => {
  const proposalJob = makeOrganizationJob({
    id: "job-target",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "目标建议章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const summaryJob = makeOrganizationJob({
    id: "sum-failed",
    kind: "summary",
    input_version: 4,
    status: "failed",
    error: "综述失败",
    scope: { topic_id: "topic-a" },
  });
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  let acceptUrl = "";
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [summaryJob, proposalJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  await page.route(
    "**/api/v1/organization/jobs/job-target/accept",
    async (route) => {
      acceptUrl = route.request().url();
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: { ...proposalJob, scope: { ...proposalJob.scope, applied: true } },
        },
      });
    },
  );
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "proposal");
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
  const modal = page.locator(".ant-modal").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("目标建议章节");
  await expect(modal).not.toContainText("综述失败");
  await modal.getByRole("button", { name: "接受建议", exact: true }).click();
  await expect.poll(() => Boolean(acceptUrl)).toBe(true);
  expect(acceptUrl).toContain("/organization/jobs/job-target/accept");
  expect(writes.filter((entry) => !entry.includes("/accept"))).toEqual([]);
});

test("overview proposal jump keeps target suggestion when a newer suggestion appears", async ({
  page,
}) => {
  const proposalA = makeOrganizationJob({
    id: "job-a",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "a1", name: "建议A章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const proposalB = makeOrganizationJob({
    id: "job-b",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [
          { key: "b1", name: "建议B第一章", parent_key: null },
          { key: "b2", name: "建议B第二章", parent_key: null },
        ],
        placements: [],
      },
    },
  });
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let returnNewer = false;
  let sawNewerList = false;
  let acceptUrl = "";
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalA] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        if (returnNewer) sawNewerList = true;
        await respond(returnNewer ? [proposalB, proposalA] : [proposalA]);
        return "handled";
      }
      if (path === "/organization/jobs/job-a" && method === "GET") {
        await respond(proposalA);
        return "handled";
      }
      return "continue";
    },
  });
  await page.route(
    "**/api/v1/organization/jobs/job-a/accept",
    async (route) => {
      acceptUrl = route.request().url();
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: { ...proposalA, scope: { ...proposalA.scope, applied: true } },
        },
      });
    },
  );
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "proposal");
  await expect(guide).toContainText("1 个新增章节");
  returnNewer = true;
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  const modal = page.locator(".ant-modal").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("建议A章节");
  await expect(modal).not.toContainText("建议B第一章");
  await expect.poll(() => sawNewerList).toBe(true);
  await modal.getByRole("button", { name: "接受建议", exact: true }).click();
  await expect.poll(() => Boolean(acceptUrl)).toBe(true);
  expect(acceptUrl).toContain("/organization/jobs/job-a/accept");
});

for (const scenario of [
  {
    name: "stale target",
    overrides: { input_version: 3 },
    notice: "基于旧版本",
  },
  {
    name: "applied target",
    overrides: {
      scope: {
        applied: true,
        rejected: false,
        proposal: {
          nodes: [{ key: "n1", name: "目标建议章节", parent_key: null }],
          placements: [],
        },
      },
    },
    notice: "已应用",
  },
  {
    name: "failed target",
    overrides: { status: "failed", error: "目标任务失败" },
    notice: "已失败",
  },
  {
    name: "summary target",
    overrides: { kind: "summary" },
    notice: "不是结构生成或归类建议",
  },
  {
    name: "foreign library target",
    overrides: { kb_id: kbTwo.id },
    notice: "不属于当前知识库",
  },
]) {
  test(`overview proposal jump refuses ${scenario.name} and offers refresh`, async ({
    page,
  }) => {
    const proposalJob = makeOrganizationJob({
      id: "job-target",
      input_version: 4,
      status: "succeeded",
      scope: {
        applied: false,
        rejected: false,
        proposal: {
          nodes: [{ key: "n1", name: "目标建议章节", parent_key: null }],
          placements: [],
        },
      },
    });
    const targetJob = { ...proposalJob, ...scenario.overrides };
    const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
    let treeCalls = 0;
    const writes: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") {
        writes.push(`${request.method()} ${request.url()}`);
      }
    });
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [proposalJob] },
      intercept: async ({ path, method, respond }) => {
        if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
          treeCalls += 1;
          await respondWithTreeVersion(respond, 4, treeNodes);
          return "handled";
        }
        if (path === "/organization/jobs/job-target" && method === "GET") {
          await respond(targetJob);
          return "handled";
        }
        return "continue";
      },
    });
    const guide = page.locator(".workflow-guide");
    await guide
      .getByRole("button", { name: "预览并确认建议", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "知识脉络", exact: true }),
    ).toBeVisible();
    const notice = page.locator(".proposal-target-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("无法打开该结构建议");
    await expect(notice).toContainText(scenario.notice);
    await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
    const beforeRetry = treeCalls;
    await notice
      .getByRole("button", { name: "刷新并重试", exact: true })
      .click();
    await expect.poll(() => treeCalls).toBeGreaterThan(beforeRetry);
    expect(writes).toEqual([]);
  });
}

test("overview proposal jump cancels safely when library changes while target is loading", async ({
  page,
}) => {
  let releaseTarget!: () => void;
  const targetGate = new Promise<void>((resolve) => {
    releaseTarget = resolve;
  });
  let targetRequested = false;
  const proposalJob = makeOrganizationJob({
    id: "job-target",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "旧库建议章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")],
      [kbTwo.id]: [],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 0 },
    jobsByKb: { [kb.id]: [proposalJob], [kbTwo.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, [
          makeTopicNode(kb.id, "topic-a", "旧章节"),
        ]);
        return "handled";
      }
      if (
        path === `/organization/kb/${kbTwo.id}/tree` &&
        method === "GET"
      ) {
        await respondWithTreeVersion(respond, 0, []);
        return "handled";
      }
      if (path === "/organization/jobs/job-target" && method === "GET") {
        targetRequested = true;
        await targetGate;
        await respond(proposalJob);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  await expect.poll(() => targetRequested).toBe(true);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  releaseTarget();
  await page.waitForTimeout(200);
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  await expect(page.locator(".proposal-target-notice")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("knowledge panel retries tree loading before opening the targeted proposal", async ({
  page,
}) => {
  let failTree = false;
  let panelTreeCalls = 0;
  const proposalJob = makeOrganizationJob({
    id: "job-target",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "目标建议章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        panelTreeCalls += 1;
        if (failTree) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节服务不可用" },
          });
          return "handled";
        }
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  const preview = guide.getByRole("button", {
    name: "预览并确认建议",
    exact: true,
  });
  await expect(preview).toBeVisible();
  failTree = true;
  await preview.click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
  const panelAlert = page.locator(".ant-alert").filter({
    hasText: "章节加载失败",
  });
  await expect(panelAlert).toBeVisible();
  expect(panelTreeCalls).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  failTree = false;
  await panelAlert
    .getByRole("button", { name: "重试读取章节", exact: true })
    .click();
  const modal = page.locator(".ant-modal").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("目标建议章节");
  expect(writes).toEqual([]);
});

function makeProposalJob(overrides: Partial<MockJob> = {}) {
  return makeOrganizationJob({
    id: "job-1",
    kb_id: kb.id,
    kind: "generate",
    input_version: 4,
    status: "succeeded",
    progress: 100,
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "预览章节", parent_key: null }],
        placements: [],
      },
    },
    ...overrides,
  });
}

async function expectProposalActionEntryUnavailable(page: Page) {
  await expect
    .poll(async () => {
      const button = page.getByRole("button", {
        name: "预览归类与结构建议",
        exact: true,
      });
      if ((await button.count()) === 0) return true;
      return !(await button.isEnabled());
    })
    .toBe(true);
}

async function openProposalModalFromOverview(page: Page) {
  const guide = page.locator(".workflow-guide");
  await expect(guide).toHaveAttribute("data-stage", "proposal");
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  const modal = page.locator(".ant-modal").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("预览章节");
  return modal;
}

test("proposal reject warns when response reports already applied", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  let serverJob = structuredClone(proposalJob);
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let rejectCalls = 0;
  let jobsGets = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        jobsGets += 1;
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/reject" && method === "POST") {
        rejectCalls += 1;
        serverJob = {
          ...serverJob,
          scope: { ...serverJob.scope, applied: true, rejected: false },
        };
        await respond(serverJob);
        return "handled";
      }
      if (method === "POST") {
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "不应调用其他 POST" },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  const jobsBefore = jobsGets;
  await modal
    .getByRole("button", { name: "拒绝本次建议", exact: true })
    .click();
  await expect.poll(() => rejectCalls).toBe(1);
  await expect(modal).toBeHidden();
  await expect(page.locator(".ant-message")).toContainText(
    "该建议已应用，此次未拒绝",
  );
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("该建议已应用，此次未拒绝");
  await expect(page.getByText("已拒绝本次结构建议")).toHaveCount(0);
  await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
  await expectProposalActionEntryUnavailable(page);
  expect(posts).toEqual(["/api/v1/organization/jobs/job-1/reject"]);
});

test("proposal reject pre-check blocks POST when target already applied", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  let serverJob = structuredClone(proposalJob);
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let rejectCalls = 0;
  let jobsGets = 0;
  let treeGets = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeGets += 1;
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        jobsGets += 1;
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/reject" && method === "POST") {
        rejectCalls += 1;
        await respond({
          ...serverJob,
          scope: { ...serverJob.scope, rejected: true },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  serverJob = {
    ...serverJob,
    scope: { ...serverJob.scope, applied: true, rejected: false },
  };
  const jobsBefore = jobsGets;
  const treesBefore = treeGets;
  await modal
    .getByRole("button", { name: "拒绝本次建议", exact: true })
    .click();
  await expect(modal).toBeHidden();
  await expect(page.locator(".ant-message")).toContainText(
    "该建议已应用，无需重复拒绝",
  );
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toContainText("该建议已应用，无需重复拒绝");
  await expect(page.getByText("已拒绝本次结构建议")).toHaveCount(0);
  expect(rejectCalls).toBe(0);
  expect(posts).toEqual([]);
  await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
  await expect.poll(() => treeGets).toBeGreaterThan(treesBefore);
  await expectProposalActionEntryUnavailable(page);
});

test("proposal accept pre-check blocks POST when target already rejected", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  let serverJob = structuredClone(proposalJob);
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let acceptCalls = 0;
  let jobsGets = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        jobsGets += 1;
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/accept" && method === "POST") {
        acceptCalls += 1;
        await respond({
          ...serverJob,
          scope: { ...serverJob.scope, applied: true },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  serverJob = {
    ...serverJob,
    scope: { ...serverJob.scope, rejected: true, applied: false },
  };
  const jobsBefore = jobsGets;
  await modal
    .getByRole("button", { name: "接受建议", exact: true })
    .click();
  await expect(modal).toBeHidden();
  await expect(page.locator(".ant-message")).toContainText(
    "该建议已被拒绝，无法接受",
  );
  await expect(page.locator(".proposal-target-notice")).toContainText(
    "该建议已被拒绝，无法接受",
  );
  await expect(page.getByText("已接受建议，可浏览知识脉络或向资料提问")).toHaveCount(
    0,
  );
  expect(acceptCalls).toBe(0);
  expect(posts).toEqual([]);
  await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
  await expectProposalActionEntryUnavailable(page);
});

for (const action of ["accept", "reject"] as const) {
  test(`proposal ${action} pre-check blocks POST when tree version changed`, async ({
    page,
  }) => {
    const proposalJob = makeProposalJob();
    const serverJob = structuredClone(proposalJob);
    const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
    let version = 4;
    let postCalls = 0;
    let jobsGets = 0;
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") {
        posts.push(new URL(request.url()).pathname);
      }
    });
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [proposalJob] },
      intercept: async ({ path, method, respond }) => {
        if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
          await respondWithTreeVersion(respond, version, treeNodes);
          return "handled";
        }
        if (
          path === `/organization/kb/${kb.id}/jobs` &&
          method === "GET"
        ) {
          jobsGets += 1;
          await respond([serverJob]);
          return "handled";
        }
        if (path === "/organization/jobs/job-1" && method === "GET") {
          await respond(serverJob);
          return "handled";
        }
        if (method === "POST") {
          postCalls += 1;
          await respond(serverJob);
          return "handled";
        }
        return "continue";
      },
    });
    const modal = await openProposalModalFromOverview(page);
    version = 5;
    const jobsBefore = jobsGets;
    await modal
      .getByRole("button", {
        name: action === "accept" ? "接受建议" : "拒绝本次建议",
        exact: true,
      })
      .click();
    await expect(modal).toBeHidden();
    const notice = page.locator(".proposal-target-notice");
    await expect(notice).toContainText("目标建议基于旧版本");
    await expect(notice).toContainText("未提交操作");
    await expect(
      page.getByText(
        action === "accept"
          ? "已接受建议，可浏览知识脉络或向资料提问"
          : "已拒绝本次结构建议",
      ),
    ).toHaveCount(0);
    expect(postCalls).toBe(0);
    expect(posts).toEqual([]);
    await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
    await expectProposalActionEntryUnavailable(page);
  });
}

test("proposal reject pre-check blocks POST when write re-read fails", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  const serverJob = structuredClone(proposalJob);
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let failNextJobRead = false;
  let rejectCalls = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        if (failNextJobRead) {
          failNextJobRead = false;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "任务读取异常" },
          });
          return "handled";
        }
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/reject" && method === "POST") {
        rejectCalls += 1;
        await respond({
          ...serverJob,
          scope: { ...serverJob.scope, rejected: true },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  failNextJobRead = true;
  await modal
    .getByRole("button", { name: "拒绝本次建议", exact: true })
    .click();
  await expect(modal).toBeHidden();
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toContainText("写入前无法核对最新建议状态");
  expect(rejectCalls).toBe(0);
  expect(posts).toEqual([]);
});

test("proposal target GET 500 retry re-reads job, tree and panel jobs and opens target despite summary first", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  const summaryJob = makeOrganizationJob({
    id: "sum-1",
    kind: "summary",
    input_version: 4,
    status: "failed",
    error: "综述失败",
    scope: { topic_id: "topic-a" },
  });
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let failTarget = true;
  let jobReads = 0;
  let treeGets = 0;
  let jobsGets = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [summaryJob, proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeGets += 1;
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        jobsGets += 1;
        await respond([summaryJob, proposalJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        jobReads += 1;
        if (failTarget) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "网络异常" },
          });
          return "handled";
        }
        await respond(proposalJob);
        return "handled";
      }
      if (method === "POST") {
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "不应自动重放 POST" },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("读取目标结构建议失败");
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  const readsBefore = jobReads;
  const treesBefore = treeGets;
  const jobsBefore = jobsGets;
  failTarget = false;
  await notice
    .getByRole("button", { name: "刷新并重试", exact: true })
    .click();
  await expect.poll(() => jobReads).toBeGreaterThan(readsBefore);
  await expect.poll(() => treeGets).toBeGreaterThan(treesBefore);
  await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
  const modal = page.locator(".ant-modal").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("预览章节");
  await expect(modal).not.toContainText("综述失败");
  expect(posts).toEqual([]);
});

test("proposal 422 clears stale preview entry and retry never replays POST", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  let serverJob = structuredClone(proposalJob);
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let acceptCalls = 0;
  let jobReads = 0;
  let treeGets = 0;
  let jobsGets = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeGets += 1;
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        jobsGets += 1;
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        jobReads += 1;
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/accept" && method === "POST") {
        acceptCalls += 1;
        serverJob = {
          ...serverJob,
          scope: { ...serverJob.scope, rejected: true, applied: false },
        };
        await route.fulfill({
          status: 422,
          json: {
            code: "VALIDATION_ERROR",
            message: "该建议已被拒绝，请重新整理",
          },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  await modal
    .getByRole("button", { name: "接受建议", exact: true })
    .click();
  await expect.poll(() => acceptCalls).toBe(1);
  await expect(modal).toBeHidden();
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("接受未生效");
  await expect(page.getByText("已接受建议，可浏览知识脉络或向资料提问")).toHaveCount(
    0,
  );
  await expectProposalActionEntryUnavailable(page);
  expect(posts).toEqual(["/api/v1/organization/jobs/job-1/accept"]);
  const readsBefore = jobReads;
  const treesBefore = treeGets;
  const jobsBefore = jobsGets;
  await notice
    .getByRole("button", { name: "刷新并重试", exact: true })
    .click();
  await expect.poll(() => jobReads).toBeGreaterThan(readsBefore);
  await expect.poll(() => treeGets).toBeGreaterThan(treesBefore);
  await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
  await page.waitForTimeout(250);
  expect(acceptCalls).toBe(1);
  expect(posts).toEqual(["/api/v1/organization/jobs/job-1/accept"]);
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  await expectProposalActionEntryUnavailable(page);
});

test("proposal 409 clears stale preview entry and retry never replays POST", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  const serverJob = structuredClone(proposalJob);
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let treeVersion = 4;
  let acceptCalls = 0;
  let jobReads = 0;
  let treeGets = 0;
  let jobsGets = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeGets += 1;
        await respondWithTreeVersion(respond, treeVersion, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        jobsGets += 1;
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        jobReads += 1;
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/accept" && method === "POST") {
        acceptCalls += 1;
        treeVersion = 5;
        await route.fulfill({
          status: 409,
          json: {
            code: "VERSION_CONFLICT",
            message: "知识结构已更新，请刷新后重试",
          },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  await modal
    .getByRole("button", { name: "接受建议", exact: true })
    .click();
  await expect.poll(() => acceptCalls).toBe(1);
  await expect(modal).toBeHidden();
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toContainText("接受未生效");
  await expectProposalActionEntryUnavailable(page);
  expect(posts).toEqual(["/api/v1/organization/jobs/job-1/accept"]);
  const readsBefore = jobReads;
  const treesBefore = treeGets;
  const jobsBefore = jobsGets;
  await notice
    .getByRole("button", { name: "刷新并重试", exact: true })
    .click();
  await expect.poll(() => jobReads).toBeGreaterThan(readsBefore);
  await expect.poll(() => treeGets).toBeGreaterThan(treesBefore);
  await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
  await page.waitForTimeout(250);
  expect(acceptCalls).toBe(1);
  expect(posts).toEqual(["/api/v1/organization/jobs/job-1/accept"]);
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  await expect(notice).toContainText("目标建议基于旧版本");
  await expectProposalActionEntryUnavailable(page);
});

test("proposal retry discards late target response after switching library", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let failTarget = true;
  let gateNext = false;
  let retryTargetRequested = false;
  let releaseTarget!: () => void;
  const targetGate = new Promise<void>((resolve) => {
    releaseTarget = resolve;
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")],
      [kbTwo.id]: [],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 0 },
    jobsByKb: { [kb.id]: [proposalJob], [kbTwo.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (path === `/organization/kb/${kbTwo.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 0, []);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        if (failTarget) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "网络异常" },
          });
          return "handled";
        }
        if (gateNext) {
          retryTargetRequested = true;
          await targetGate;
        }
        await respond(proposalJob);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toContainText("读取目标结构建议失败");
  failTarget = false;
  gateNext = true;
  await notice
    .getByRole("button", { name: "刷新并重试", exact: true })
    .click();
  await expect.poll(() => retryTargetRequested).toBe(true);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  releaseTarget();
  await page.waitForTimeout(250);
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  await expect(page.locator(".proposal-target-notice")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("proposal malformed target ID blocks preview and write", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  const malformedJob = { ...proposalJob, id: "job-other" };
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let jobReads = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        await respond([proposalJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        jobReads += 1;
        await respond(malformedJob);
        return "handled";
      }
      if (method === "POST") {
        await respond(malformedJob);
        return "handled";
      }
      return "continue";
    },
  });
  const guide = page.locator(".workflow-guide");
  await guide
    .getByRole("button", { name: "预览并确认建议", exact: true })
    .click();
  const notice = page.locator(".proposal-target-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("与目标建议不一致");
  await expect(page.locator(".ant-modal:visible")).toHaveCount(0);
  await expect.poll(() => jobReads).toBeGreaterThanOrEqual(1);
  expect(posts).toEqual([]);
});

for (const scenario of [
  {
    name: "reject response without rejection or application",
    action: "reject" as const,
    response: makeProposalJob(),
    expected: "无法确认拒绝结果",
  },
  {
    name: "accept response with unrelated job identity",
    action: "accept" as const,
    response: makeProposalJob({
      id: "job-other",
      scope: {
        applied: true,
        rejected: false,
        proposal: {
          nodes: [{ key: "n1", name: "预览章节", parent_key: null }],
          placements: [],
        },
      },
    }),
    expected: "无法确认接受结果",
  },
]) {
  test(`proposal ${scenario.name} never reports success`, async ({ page }) => {
    const proposalJob = makeProposalJob();
    const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
    let postCalls = 0;
    let jobsGets = 0;
    let treeGets = 0;
    const posts: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") {
        posts.push(new URL(request.url()).pathname);
      }
    });
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [proposalJob] },
      intercept: async ({ path, method, respond }) => {
        if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
          treeGets += 1;
          await respondWithTreeVersion(respond, 4, treeNodes);
          return "handled";
        }
        if (
          path === `/organization/kb/${kb.id}/jobs` &&
          method === "GET"
        ) {
          jobsGets += 1;
          await respond([proposalJob]);
          return "handled";
        }
        if (path === "/organization/jobs/job-1" && method === "GET") {
          await respond(proposalJob);
          return "handled";
        }
        if (path === "/organization/jobs/job-1/accept" && method === "POST") {
          postCalls += 1;
          await respond(scenario.response);
          return "handled";
        }
        if (path === "/organization/jobs/job-1/reject" && method === "POST") {
          postCalls += 1;
          await respond(scenario.response);
          return "handled";
        }
        return "continue";
      },
    });
    const modal = await openProposalModalFromOverview(page);
    const jobsBefore = jobsGets;
    const treesBefore = treeGets;
    await modal
      .getByRole("button", {
        name: scenario.action === "accept" ? "接受建议" : "拒绝本次建议",
        exact: true,
      })
      .click();
    await expect.poll(() => postCalls).toBe(1);
    await expect(modal).toBeHidden();
    const notice = page.locator(".proposal-target-notice");
    await expect(notice).toContainText(scenario.expected);
    await expect(page.locator(".ant-message")).toContainText(scenario.expected);
    await expect(page.getByText("已接受建议，可浏览知识脉络或向资料提问")).toHaveCount(
      0,
    );
    await expect(page.getByText("已拒绝本次结构建议")).toHaveCount(0);
    await expect.poll(() => jobsGets).toBeGreaterThan(jobsBefore);
    await expect.poll(() => treeGets).toBeGreaterThan(treesBefore);
    await page.waitForTimeout(200);
    expect(postCalls).toBe(1);
    expect(posts).toEqual([
      `/api/v1/organization/jobs/job-1/${scenario.action}`,
    ]);
  });
}

test("proposal accept response rejected after write re-read warns and refreshes", async ({
  page,
}) => {
  const proposalJob = makeProposalJob();
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "旧章节")];
  let serverJob = structuredClone(proposalJob);
  let acceptCalls = 0;
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      posts.push(new URL(request.url()).pathname);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已提炼资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "GET"
      ) {
        await respond([serverJob]);
        return "handled";
      }
      if (path === "/organization/jobs/job-1" && method === "GET") {
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-1/accept" && method === "POST") {
        acceptCalls += 1;
        serverJob = {
          ...serverJob,
          scope: { ...serverJob.scope, rejected: true, applied: false },
        };
        await respond(serverJob);
        return "handled";
      }
      return "continue";
    },
  });
  const modal = await openProposalModalFromOverview(page);
  await modal
    .getByRole("button", { name: "接受建议", exact: true })
    .click();
  await expect.poll(() => acceptCalls).toBe(1);
  await expect(modal).toBeHidden();
  await expect(page.locator(".ant-message")).toContainText(
    "该建议已被拒绝，接受未生效",
  );
  await expect(page.locator(".proposal-target-notice")).toContainText(
    "该建议已被拒绝，接受未生效",
  );
  await expect(page.getByText("已接受建议，可浏览知识脉络或向资料提问")).toHaveCount(
    0,
  );
  expect(posts).toEqual(["/api/v1/organization/jobs/job-1/accept"]);
  await expectProposalActionEntryUnavailable(page);
});

async function openKnowledgePanel(page: Page, mobile = false) {
  if (mobile) {
    await page.getByRole("button", { name: "打开侧栏" }).click();
  }
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
}

async function resetPageScroll(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
}

function makeTopicDetailFixture(
  title: string,
  options: { pointTitle?: string; summaryBody?: string } = {},
) {
  const pointTitle = options.pointTitle || `${title}知识点`;
  return {
    points: [
      {
        id: `${title}-point`,
        kb_id: kb.id,
        content_id: `${kb.id}-content-0`,
        title: pointTitle,
        content: `${pointTitle}的详细内容，用于验证章节详情。`,
        tags: ["学习"],
        archived: false,
        manual_edited: false,
        extraction_source: "llm",
        created_at: stamp,
        updated_at: stamp,
      },
    ],
    materials: [
      { id: `${kb.id}-content-0`, title: `${title}资料`, direct: true },
      {
        id: `${kb.id}-content-1`,
        title: `${title}关联资料`,
        direct: false,
      },
    ],
    summary: {
      body: options.summaryBody || `${title}的章节综述。`,
      version: 1,
      input_version: 0,
      dirty: false,
      unavailable: false,
      sources: [
        {
          point_id: `${title}-point`,
          title: `${title}资料`,
          content_id: `${kb.id}-content-0`,
          kb_id: kb.id,
        },
      ],
      created_at: stamp,
    },
  };
}

test("knowledge page empty library guides adding material without model calls", async ({
  page,
}, testInfo) => {
  const nonGet: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      nonGet.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    nodesByKb: { [kb.id]: [] },
    jobsByKb: { [kb.id]: [] },
  });
  await openKnowledgePanel(page);
  const state = page.locator(
    ".topic-empty-state[data-state='no-materials']",
  );
  await expect(state).toBeVisible();
  await expect(state).toContainText("先添加资料");
  await expect(state).toContainText("保存后 AI");
  await expect(
    page.getByRole("button", { name: "AI 生成知识脉络" }),
  ).toHaveCount(0);
  await expect(page.getByText("还没有章节，可以手动新建")).toHaveCount(0);
  await state
    .getByRole("button", { name: "添加资料", exact: true })
    .click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("p2-chapters-empty.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(nonGet).toEqual([]);
});

test("knowledge page has materials without structure highlights AI preview and manual create", async ({
  page,
}, testInfo) => {
  const jobPosts: Array<Record<string, unknown>> = [];
  let cancelCalls = 0;
  let serverJob = makeOrganizationJob({
    id: "job-gen",
    kind: "generate",
    status: "running",
    progress: 35,
    scope: {},
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "已有资料")] },
    knowledgePointsByKb: { [kb.id]: 2 },
    nodesByKb: { [kb.id]: [] },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === `/organization/kb/${kb.id}/jobs` && method === "POST") {
        jobPosts.push(structuredClone(payload as Record<string, unknown>));
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-gen/cancel" && method === "POST") {
        cancelCalls += 1;
        serverJob = { ...serverJob, status: "cancelled", progress: 35 };
        await respond(serverJob);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const state = page.locator(
    ".topic-empty-state[data-state='no-structure']",
  );
  await expect(state).toBeVisible();
  await expect(state).toContainText("已有 1 份资料");
  await expect(state).toContainText("生成后可先预览");
  await expect(state).toContainText("不会直接改动已保存章节");
  await expect(page.getByText("还没有章节，可以手动新建")).toBeVisible();
  await expect(
    state.getByRole("button", { name: "AI 生成知识脉络", exact: true }),
  ).toBeVisible();
  await expect(
    state.getByRole("button", { name: "新建章节", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("p2-chapters-no-structure.png"),
    fullPage: true,
    animations: "disabled",
  });
  await state
    .getByRole("button", { name: "AI 生成知识脉络", exact: true })
    .click();
  await expect.poll(() => jobPosts.length).toBe(1);
  expect(jobPosts[0]).toMatchObject({
    kind: "generate",
    expected_version: 0,
    topic_id: null,
  });
  expect(typeof jobPosts[0].request_key).toBe("string");
  await expect(page.locator(".topic-job-panel")).toContainText(
    "整理状态：running",
  );
  await expect(page.locator(".topic-job-panel")).toContainText("35%");
  await page
    .getByRole("button", { name: "停止整理", exact: true })
    .click();
  await expect.poll(() => cancelCalls).toBe(1);
  await expect(page.locator(".topic-job-panel")).toContainText(
    "整理状态：cancelled",
  );
  await expect(
    page.getByRole("button", { name: "停止整理", exact: true }),
  ).toHaveCount(0);
});

test("incremental classify entry retries after failure and previews a reused suggestion", async ({
  page,
}, testInfo) => {
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "已有章节")];
  const failedJob = makeOrganizationJob({
    id: "job-retry-failed",
    kind: "classify",
    input_version: 4,
    status: "failed",
    error: "上次自动归类失败",
    scope: { automatic: true },
  });
  const reusedJob = makeOrganizationJob({
    id: "job-reused-suggestion",
    kind: "classify",
    input_version: 4,
    status: "succeeded",
    progress: 100,
    scope: {
      automatic: true,
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "reused", name: "复用建议章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const jobPosts: Array<Record<string, unknown>> = [];
  let jobReads = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "增量归类资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: treeNodes },
    jobsByKb: { [kb.id]: [failedJob] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (path === `/organization/kb/${kb.id}/jobs` && method === "POST") {
        jobPosts.push(structuredClone(payload as Record<string, unknown>));
        await respond(reusedJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-reused-suggestion" && method === "GET") {
        jobReads += 1;
        await respond(reusedJob);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("整理状态：failed");
  await expect(jobPanel).toContainText("上次自动归类失败");
  const retryButton = page.getByRole("button", {
    name: "整理新增资料",
    exact: true,
  });
  await expect(retryButton).toBeEnabled();
  await retryButton.click();
  await expect.poll(() => jobPosts.length).toBe(1);
  expect(jobPosts[0]).toMatchObject({
    kind: "classify",
    expected_version: 4,
    topic_id: null,
  });
  expect(typeof jobPosts[0].request_key).toBe("string");
  await expect(jobPanel).toContainText("整理建议待确认");
  expect(jobReads).toBe(0);
  await jobPanel
    .getByRole("button", { name: "预览归类与结构建议", exact: true })
    .click();
  await expect.poll(() => jobReads).toBeGreaterThanOrEqual(1);
  const modal = page.locator(".ant-modal:visible").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("复用建议章节");
  await page.screenshot({
    path: testInfo.outputPath("incremental-classify-preview.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("failed classify task offers single-material retry with explicit target, scope and one submit", async ({
  page,
}, testInfo) => {
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "已有章节")];
  const contentA = makeMockContent(kb.id, 0, "A资料");
  const contentB = makeMockContent(kb.id, 1, "B资料");
  const failedJob = makeOrganizationJob({
    id: "job-b-failed",
    kind: "classify",
    input_version: 1,
    status: "failed",
    error: "整理未完成：输入版本已变化",
    scope: { automatic: true, content_id: contentB.id },
  });
  const retryJob = makeOrganizationJob({
    id: "job-b-retry",
    kind: "classify",
    input_version: 2,
    status: "succeeded",
    progress: 100,
    error: null,
    scope: {
      automatic: false,
      content_id: contentB.id,
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "b-only", name: "B资料归类章节", parent_key: null }],
        placements: [],
      },
    },
  });
  const jobPosts: Array<Record<string, unknown>> = [];
  let releasePost!: () => void;
  const postGate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  let postGated = false;
  let jobReads = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [contentA, contentB] },
    knowledgePointsByKb: { [kb.id]: 2 },
    nodesByKb: { [kb.id]: treeNodes },
    jobsByKb: { [kb.id]: [failedJob] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 2, treeNodes);
        return "handled";
      }
      if (path === `/organization/kb/${kb.id}/jobs` && method === "POST") {
        jobPosts.push(structuredClone(payload as Record<string, unknown>));
        if (!postGated) {
          postGated = true;
          await postGate;
        }
        await respond(retryJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-b-retry" && method === "GET") {
        jobReads += 1;
        await respond(retryJob);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("整理状态：failed");
  const retryButton = page.getByRole("button", {
    name: "仅重试这份资料",
    exact: true,
  });
  await expect(retryButton).toBeVisible();
  await expect(jobPanel).toContainText("目标资料：「B资料」");
  await expect(retryButton).toBeEnabled();
  const fullLibraryButton = page.getByRole("button", {
    name: "整理新增资料",
    exact: true,
  });
  await expect(fullLibraryButton).toContainText("全库");

  await retryButton.click();
  await expect.poll(() => jobPosts.length).toBe(1);
  expect(jobPosts[0]).toMatchObject({
    kind: "classify",
    expected_version: 2,
    topic_id: null,
    content_id: contentB.id,
  });
  expect(jobPosts[0]).not.toHaveProperty("automatic");
  expect(typeof jobPosts[0].request_key).toBe("string");
  expect(jobPosts[0].content_id).not.toBe(contentA.id);
  await expect(retryButton).toBeDisabled();
  await retryButton.evaluate((element) =>
    (element as HTMLButtonElement).click(),
  );
  await page.waitForTimeout(80);
  expect(jobPosts).toHaveLength(1);
  releasePost();
  await expect(jobPanel).toContainText("整理建议待确认");
  expect(jobReads).toBe(0);
  await jobPanel
    .getByRole("button", { name: "预览归类与结构建议", exact: true })
    .click();
  await expect.poll(() => jobReads).toBeGreaterThanOrEqual(1);
  const modal = page.locator(".ant-modal:visible").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("B资料归类章节");
  await page.screenshot({
    path: testInfo.outputPath("incremental-single-retry-preview.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("single-material retry stays disabled without a valid target and conflicts are visible without replay", async ({
  page,
}) => {
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "已有章节")];
  const contentA = makeMockContent(kb.id, 0, "A资料");
  const contentB = makeMockContent(kb.id, 1, "B资料");
  const failedMissing = makeOrganizationJob({
    id: "job-target-missing",
    kind: "classify",
    input_version: 1,
    status: "failed",
    scope: { automatic: true, content_id: "deleted-content-id" },
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [contentA] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: treeNodes },
    jobsByKb: { [kb.id]: [failedMissing] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 2, treeNodes);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("目标资料已删除或不存在");
  const missingRetry = page.getByRole("button", {
    name: "仅重试这份资料",
    exact: true,
  });
  await expect(missingRetry).toBeDisabled();
  const fullLibraryButton = page.getByRole("button", {
    name: "整理新增资料",
    exact: true,
  });
  await expect(fullLibraryButton).toContainText("全库");

  let releaseDetail!: () => void;
  const detailGate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  let detailStarted = false;
  const jobPosts: Array<Record<string, unknown>> = [];
  let treeReads = 0;
  let treeVersion = 2;
  const failedValid = makeOrganizationJob({
    id: "job-conflict",
    kind: "classify",
    input_version: 1,
    status: "failed",
    scope: { automatic: true, content_id: contentB.id },
  });
  const acceptedRetry = makeOrganizationJob({
    id: "job-conflict-retry",
    kind: "classify",
    input_version: 3,
    status: "succeeded",
    scope: {
      automatic: false,
      content_id: contentB.id,
      applied: false,
      rejected: false,
      proposal: { nodes: [], placements: [] },
    },
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [contentA, contentB] },
    knowledgePointsByKb: { [kb.id]: 2 },
    nodesByKb: { [kb.id]: treeNodes },
    jobsByKb: { [kb.id]: [failedValid] },
    intercept: async ({ path, method, payload, respond, route }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeReads += 1;
        await respondWithTreeVersion(respond, treeVersion, treeNodes);
        return "handled";
      }
      if (
        path === `/organization/contents/${contentB.id}` ||
        path === `/contents/${contentB.id}`
      ) {
        return "continue";
      }
      if (path === `/organization/kb/${kb.id}/jobs` && method === "POST") {
        jobPosts.push(structuredClone(payload as Record<string, unknown>));
        if (jobPosts.length === 1) {
          treeVersion = 3;
          await route.fulfill({
            status: 409,
            json: {
              code: "VERSION_CONFLICT",
              message: "知识结构已更新，请刷新后重试",
              data: null,
            },
          });
        } else {
          await respond(acceptedRetry);
        }
        return "handled";
      }
      if (path === "/organization/jobs/job-conflict-retry" && method === "GET") {
        await respond(acceptedRetry);
        return "handled";
      }
      if (path === `/contents/${contentB.id}` && method === "GET") {
        detailStarted = true;
        await detailGate;
        await respond(contentB);
        return "handled";
      }
      return "continue";
    },
  });
  // Keep the detail mock deterministic for the existing mock content route.
  await page.route(`**/api/v1/contents/${contentB.id}`, async (route) => {
    if (!detailStarted) {
      detailStarted = true;
      await detailGate;
    }
    await route.fulfill({
      json: { code: "OK", message: "success", data: contentB },
    });
  });
  await openKnowledgePanel(page);
  const retryButton = page.getByRole("button", {
    name: "仅重试这份资料",
    exact: true,
  });
  await expect.poll(() => detailStarted).toBe(true);
  releaseDetail();
  await expect(jobPanel).toContainText("目标资料：「B资料」");
  await expect(retryButton).toBeEnabled();
  const readsBefore = treeReads;
  await retryButton.click();
  await expect.poll(() => jobPosts.length).toBe(1);
  expect(jobPosts[0]).toMatchObject({
    kind: "classify",
    expected_version: 2,
    content_id: contentB.id,
    topic_id: null,
  });
  const conflict = page.locator(".topic-single-retry-error");
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText("版本冲突");
  await expect(conflict).toContainText("未自动重试");
  await expect.poll(() => treeReads).toBeGreaterThan(readsBefore);
  await page.waitForTimeout(120);
  expect(jobPosts).toHaveLength(1);
  await expect(retryButton).toBeEnabled();
  await retryButton.click();
  await expect.poll(() => jobPosts.length).toBe(2);
  expect(jobPosts[1]).toMatchObject({
    kind: "classify",
    expected_version: 3,
    content_id: contentB.id,
    topic_id: null,
  });
  await expect(jobPanel).toContainText("整理建议待确认");
});

test("single-material retry ignores late detail and POST responses after switching library", async ({
  page,
}) => {
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "已有章节")];
  const contentB = makeMockContent(kb.id, 1, "B资料");
  const contentOther = makeMockContent(kbTwo.id, 0, "B库资料");
  const failedJob = makeOrganizationJob({
    id: "job-late-switch",
    kind: "classify",
    input_version: 1,
    status: "failed",
    scope: { automatic: true, content_id: contentB.id },
  });
  const reusedJob = makeOrganizationJob({
    id: "job-late-switch-result",
    kind: "classify",
    input_version: 2,
    status: "succeeded",
    scope: {
      automatic: false,
      content_id: contentB.id,
      applied: false,
      rejected: false,
      proposal: { nodes: [], placements: [] },
    },
  });
  let releaseDetail!: () => void;
  const detailGate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  let detailReleased = false;
  let detailCalls = 0;
  let releasePost!: () => void;
  const postGate = new Promise<void>((resolve) => {
    releasePost = resolve;
  });
  const jobPosts: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [contentB],
      [kbTwo.id]: [contentOther],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
    nodesByKb: { [kb.id]: treeNodes, [kbTwo.id]: [] },
    jobsByKb: { [kb.id]: [failedJob], [kbTwo.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 2, treeNodes);
        return "handled";
      }
      if (path === `/organization/kb/${kbTwo.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 0, []);
        return "handled";
      }
      if (path === `/organization/kb/${kb.id}/jobs` && method === "POST") {
        jobPosts.push(structuredClone(payload as Record<string, unknown>));
        await postGate;
        await respond(reusedJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-late-switch-result" && method === "GET") {
        await respond(reusedJob);
        return "handled";
      }
      return "continue";
    },
  });
  await page.route(`**/api/v1/contents/${contentB.id}`, async (route) => {
    detailCalls += 1;
    if (!detailReleased) await detailGate;
    await route.fulfill({
      json: { code: "OK", message: "success", data: contentB },
    });
  });
  await openKnowledgePanel(page);
  await expect.poll(() => detailCalls).toBe(1);
  await switchLibrary(page, kbTwo.name);
  detailReleased = true;
  releaseDetail();
  await page.waitForTimeout(150);
  await expect(page.locator(".topic-single-retry")).toHaveCount(0);
  await expect(page.locator(".topic-job-panel")).toHaveCount(0);

  await switchLibrary(page, kb.name);
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("目标资料：「B资料」");
  const retryButton = page.getByRole("button", {
    name: "仅重试这份资料",
    exact: true,
  });
  await expect(retryButton).toBeEnabled();
  await retryButton.click();
  await expect.poll(() => jobPosts.length).toBe(1);
  await switchLibrary(page, kbTwo.name);
  releasePost();
  await page.waitForTimeout(200);
  await expect(page.locator(".topic-job-panel")).toHaveCount(0);
  await expect(page.locator(".topic-single-retry")).toHaveCount(0);
  expect(jobPosts).toHaveLength(1);
  expect(jobPosts[0]).toMatchObject({
    kind: "classify",
    expected_version: 2,
    content_id: contentB.id,
    topic_id: null,
  });
});

test("knowledge page loading states do not look like an empty library", async ({
  page,
}) => {
  let releaseTree!: () => void;
  let releaseContents!: () => void;
  let treeStarted = false;
  let contentsStarted = false;
  const treeGate = new Promise<void>((resolve) => {
    releaseTree = resolve;
  });
  const contentsGate = new Promise<void>((resolve) => {
    releaseContents = resolve;
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    nodesByKb: { [kb.id]: [] },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeStarted = true;
        await treeGate;
        await respondWithTreeVersion(respond, 0, []);
        return "handled";
      }
      if (path === "/contents" && method === "GET") {
        contentsStarted = true;
        await contentsGate;
        await respond([], 0);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await expect.poll(() => treeStarted).toBe(true);
  await expect(page.getByText(/正在读取章节目录/)).toBeVisible();
  await expect(page.getByText("先添加资料，建立知识脉络")).toHaveCount(0);
  releaseTree();
  await expect.poll(() => contentsStarted).toBe(true);
  await expect(page.getByText(/正在读取资料与章节目录/)).toBeVisible();
  await expect(page.getByText("先添加资料，建立知识脉络")).toHaveCount(0);
  releaseContents();
  await expect(
    page.locator(".topic-empty-state[data-state='no-materials']"),
  ).toBeVisible();
});

test("knowledge page tree and material errors retry independently without fake empty state", async ({
  page,
}) => {
  let failTree = true;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    nodesByKb: { [kb.id]: [] },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (failTree) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节服务不可用" },
          });
          return "handled";
        }
        await respondWithTreeVersion(respond, 0, []);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const treeAlert = page.locator(".topic-state-alert");
  await expect(treeAlert).toContainText("章节加载失败");
  await expect(treeAlert).toContainText("章节服务不可用");
  await expect(page.getByText("先添加资料，建立知识脉络")).toHaveCount(0);
  failTree = false;
  await treeAlert
    .getByRole("button", { name: "重试读取章节", exact: true })
    .click();
  await expect(
    page.locator(".topic-empty-state[data-state='no-materials']"),
  ).toBeVisible();

  let failMaterials = true;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    nodesByKb: { [kb.id]: [] },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/contents" && method === "GET") {
        if (failMaterials) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "资料服务不可用" },
          });
          return "handled";
        }
        await respond([], 0);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const materialAlert = page.locator(
    ".topic-state-card[aria-label='资料状态异常']",
  );
  await expect(materialAlert).toContainText("资料数量读取失败");
  await expect(materialAlert).toContainText("资料服务不可用");
  await expect(page.getByText("先添加资料，建立知识脉络")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "AI 生成知识脉络" }),
  ).toHaveCount(0);
  failMaterials = false;
  await materialAlert
    .getByRole("button", { name: "重试读取资料", exact: true })
    .click();
  await expect(
    page.locator(".topic-empty-state[data-state='no-materials']"),
  ).toBeVisible();
});

test("knowledge page existing structure keeps directory and chapter detail while folding extra actions", async ({
  page,
}, testInfo) => {
  const nonGet: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      nonGet.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "学习方法"),
    makeTopicNode(kb.id, "topic-child", "复盘", "topic-one"),
    makeTopicNode(kb.id, "topic-two", "第二章节"),
  ];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "学习方法资料")] },
    knowledgePointsByKb: { [kb.id]: 2 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (
        path.startsWith("/organization/topics/topic-") &&
        method === "GET"
      ) {
        await respond(
          makeTopicDetailFixture("学习方法", {
            pointTitle: "间隔复习",
            summaryBody: "本章节记录学习方法与复盘要点。",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await expect(
    page.getByRole("button", { name: "整理新增资料", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "更多", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "新建章节", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".topic-outline")).toContainText("章节目录");
  await expect(
    page.locator(".topic-outline").getByText("学习方法", { exact: true }),
  ).toBeVisible();
  for (const label of [
    "移动知识点",
    "待确认的历史知识点",
    "刷新结构",
    "编辑章节",
    "移动章节",
    "合并章节",
    "删除章节",
  ]) {
    await expect(
      page.getByRole("button", { name: label, exact: true }),
    ).toHaveCount(0);
  }
  await expect(page.getByText(/结构版本/)).toBeHidden();

  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "学习方法" })
    .click();
  await expect(
    page.getByRole("heading", { name: "学习方法", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".topic-detail")).toContainText("人工保护");
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "本章节记录学习方法与复盘要点。",
  );
  await expect(
    page.getByRole("button", { name: "生成 / 更新综述", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "查看综述历史", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".chapter-points-section")).toContainText(
    "间隔复习",
  );
  await expect(page.locator(".chapter-points-section")).toContainText(
    "来源库：测试知识库",
  );
  await expect(page.locator(".chapter-points-section")).toContainText("学习");
  await expect(
    page
      .locator(".chapter-points-section")
      .getByRole("button", { name: "查看来源资料", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".chapter-materials-section")).toContainText(
    "学习方法资料",
  );
  await expect(page.locator(".chapter-materials-section")).toContainText(
    "本章节",
  );
  await expect(page.locator(".chapter-materials-section")).toContainText(
    "关联 / 子章节",
  );

  await page.getByRole("button", { name: "更多", exact: true }).click();
  await expect(page.getByText("结构版本 0")).toBeVisible();
  for (const label of [
    "移动知识点",
    "待确认的历史知识点",
    "刷新结构",
    "建立跨库关联",
    "标签与同义别名",
  ]) {
    await expect(
      page.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  }
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  for (const label of ["编辑章节", "移动章节", "合并章节", "删除章节"]) {
    await expect(
      page.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  }
  await page.getByRole("button", { name: "章节菜单", exact: true }).click();
  await resetPageScroll(page);
  await page.screenshot({
    path: testInfo.outputPath("p2-chapters-structure-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(nonGet).toEqual([]);
});

test("knowledge page chapter create and edit preserve selected target and protection", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "章节A"),
    makeTopicNode(kb.id, "topic-two", "章节B"),
  ];
  const createPayloads: Array<Record<string, unknown>> = [];
  const patchPayloads: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === `/organization/kb/${kb.id}/topics` && method === "POST") {
        createPayloads.push(structuredClone(payload as Record<string, unknown>));
        const body = payload as { name: string; description: string };
        const created = makeTopicNode(kb.id, "topic-new", body.name);
        created.description = body.description;
        nodes.push(created);
        await respond(created);
        return "handled";
      }
      if (path === "/organization/topics/topic-one" && method === "PATCH") {
        patchPayloads.push(structuredClone(payload as Record<string, unknown>));
        const body = payload as {
          name?: string;
          description?: string;
          protected?: boolean;
        };
        const node = nodes.find((item) => item.id === "topic-one");
        if (node) {
          if (body.name !== undefined) node.name = body.name;
          if (body.description !== undefined) node.description = body.description;
          if (body.protected !== undefined) node.protected = body.protected;
        }
        await respond(node);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .getByRole("button", { name: "新建章节", exact: true })
    .first()
    .click();
  let modal = page.locator(".ant-modal:visible").filter({ hasText: "新建章节" });
  await expect(modal).toBeVisible();
  await modal.getByLabel("章节名称").fill("新章节C");
  await modal.getByLabel("章节说明").fill("新章节说明");
  await modal.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect.poll(() => createPayloads.length).toBe(1);
  expect(createPayloads[0]).toMatchObject({
    name: "新章节C",
    description: "新章节说明",
    parent_id: null,
    expected_version: 0,
  });
  await expect(
    page.locator(".topic-outline").getByText("新章节C", { exact: true }),
  ).toBeVisible();

  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节A", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "编辑章节", exact: true }).click();
  modal = page.locator(".ant-modal:visible").filter({ hasText: "编辑章节" });
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel("章节名称")).toHaveValue("章节A");
  await modal.getByLabel("章节名称").fill("章节A改");
  await modal.getByLabel("章节说明").fill("修改后的说明");
  await modal.getByLabel("保护此章节，AI 不自动改名或移动").uncheck();
  await modal.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect.poll(() => patchPayloads.length).toBe(1);
  expect(patchPayloads[0]).toEqual({
    name: "章节A改",
    description: "修改后的说明",
    protected: false,
    expected_version: 0,
  });
  await expect(
    page.locator(".topic-outline").getByText("章节A改", { exact: true }),
  ).toBeVisible();
});

test("knowledge page move chapter targets selected node and updates parent only", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "章节A"),
    makeTopicNode(kb.id, "topic-two", "章节B"),
    makeTopicNode(kb.id, "topic-child", "章节A子章", "topic-one"),
  ];
  const patchPayloads: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/organization/topics/topic-one" && method === "PATCH") {
        patchPayloads.push(structuredClone(payload as Record<string, unknown>));
        const node = nodes.find((item) => item.id === "topic-one");
        if (node && (payload as { parent_id?: string }).parent_id) {
          node.parent_id = (payload as { parent_id: string }).parent_id;
        }
        await respond(node);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: "章节A", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "移动章节", exact: true }).click();
  const modal = page.locator(".ant-modal:visible").filter({ hasText: "移动章节" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("将「章节A」移动");
  await modal.getByRole("combobox", { name: "父章节" }).click();
  const moveOptions = page.locator(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-tree-title",
  );
  await expect(
    moveOptions.filter({ hasText: "章节A子章" }),
  ).toHaveCount(0);
  await expect(moveOptions.filter({ hasText: "章节A" })).toHaveCount(0);
  await moveOptions.filter({ hasText: "章节B" }).click();
  await modal.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect.poll(() => patchPayloads.length).toBe(1);
  expect(patchPayloads[0]).toEqual({
    parent_id: "topic-two",
    expected_version: 0,
  });
});

test("knowledge page merge chapter targets selected source and selects destination", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "章节A"),
    makeTopicNode(kb.id, "topic-two", "章节B"),
  ];
  const mergePayloads: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (
        path === "/organization/topics/topic-one/merge" &&
        method === "POST"
      ) {
        mergePayloads.push(structuredClone(payload as Record<string, unknown>));
        const index = nodes.findIndex((item) => item.id === "topic-one");
        if (index >= 0) nodes.splice(index, 1);
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节B"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节A", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "合并章节", exact: true }).click();
  const modal = page
    .locator(".ant-modal:visible")
    .filter({ hasText: "合并到其他章节" });
  await expect(modal).toContainText("将「章节A」合并");
  await modal.getByRole("combobox", { name: "合并目标章节" }).click();
  await page
    .locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")
    .locator(".ant-select-item-option")
    .filter({ hasText: "章节B" })
    .click();
  await modal.locator(".ant-modal-footer .ant-btn-primary").click();
  await expect.poll(() => mergePayloads.length).toBe(1);
  expect(mergePayloads[0]).toEqual({
    target_id: "topic-two",
    expected_version: 0,
  });
  await expect(
    page.getByRole("heading", { name: "章节B", exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".topic-outline").getByText("章节A", { exact: true }),
  ).toHaveCount(0);
});

test("knowledge page delete chapter supports cancel and danger confirmation", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "章节A"),
    makeTopicNode(kb.id, "topic-two", "章节B"),
  ];
  const deleteUrls: string[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (
        path === "/organization/topics/topic-one/impact" &&
        method === "GET"
      ) {
        await respond({
          children: ["topic-child"],
          point_ids: ["p1", "p2"],
          content_ids: ["c1"],
        });
        return "handled";
      }
      if (path === "/organization/topics/topic-one" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        const index = nodes.findIndex((item) => item.id === "topic-one");
        if (index >= 0) nodes.splice(index, 1);
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节A", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  let confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("将删除「章节A」");
  await expect(confirm).toContainText("1 个子章节");
  await expect(confirm).toContainText("2 个知识点关联");
  await expect(confirm).toContainText("1 份资料");
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  await expect(
    page.locator(".topic-outline").getByText("章节A", { exact: true }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  confirm = page.locator(".ant-modal-confirm");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(1);
  expect(deleteUrls[0]).toContain(
    "/api/v1/organization/topics/topic-one?expected_version=0",
  );
  await expect(
    page.locator(".topic-outline").getByText("章节A", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("选择左侧章节查看概述、知识点和来源资料"),
  ).toBeVisible();
});

test("knowledge page detail failure recovers through retry and stale proposal preview is locked", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-one", "章节A")];
  let failDetail = true;
  let treeVersion = 0;
  let job = makeOrganizationJob({
    id: "job-stale",
    input_version: 0,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "旧建议章节", parent_key: null }],
        placements: [],
      },
    },
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [job] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, treeVersion, nodes);
        return "handled";
      }
      if (path === "/organization/topics/topic-one" && method === "GET") {
        if (failDetail) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节详情不可用" },
          });
          return "handled";
        }
        await respond(
          makeTopicDetailFixture("章节A", { pointTitle: "恢复后的知识点" }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  treeVersion = 1;
  job = { ...job, input_version: 0 };
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  const detailAlert = page.locator(".ant-alert").filter({
    hasText: "章节内容读取失败",
  });
  await expect(detailAlert).toBeVisible();
  await expect(detailAlert).toContainText("章节详情不可用");
  failDetail = false;
  await detailAlert
    .getByRole("button", { name: "重试读取章节内容", exact: true })
    .click();
  await expect(
    page.getByText("恢复后的知识点", { exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("button", { name: "刷新结构", exact: true }).click();
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("来源或结构已变化，请重新整理");
  const preview = jobPanel.getByRole("button", {
    name: "预览归类与结构建议",
    exact: true,
  });
  await expect(preview).toBeDisabled();
});

test("knowledge page shows summary history on demand and chapter menu is keyboard operable", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-one", "章节A")];
  let historyCalls = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === "/organization/topics/topic-one" && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      if (
        path === "/organization/topics/topic-one/summaries" &&
        method === "GET"
      ) {
        historyCalls += 1;
        await respond({
          versions: [
            {
              body: "历史综述正文",
              version: 1,
              input_version: 0,
              dirty: false,
              unavailable: false,
              sources: [],
              created_at: stamp,
            },
          ],
          total: 1,
          page: 1,
        });
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节A", exact: true }),
  ).toBeVisible();
  expect(historyCalls).toBe(0);
  const menuButton = page.getByRole("button", {
    name: "章节菜单",
    exact: true,
  });
  await menuButton.focus();
  await page.keyboard.press("Enter");
  const editItem = page.getByRole("button", {
    name: "编辑章节",
    exact: true,
  });
  await expect(editItem).toBeVisible();
  await editItem.focus();
  await page.keyboard.press("Enter");
  const editModal = page
    .locator(".ant-modal:visible")
    .filter({ hasText: "编辑章节" });
  await expect(editModal).toBeVisible();
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
  await expect(editModal).toBeHidden();
  await page
    .getByRole("button", { name: "查看综述历史", exact: true })
    .click();
  await expect.poll(() => historyCalls).toBe(1);
  const historyModal = page
    .locator(".ant-modal:visible")
    .filter({ hasText: "章节综述历史" });
  await expect(historyModal).toBeVisible();
  await historyModal.locator(".ant-collapse-header").click();
  await expect(historyModal).toContainText("历史综述正文");
});

test("mobile chapter directory enters detail and returns to original scroll and focus without overflow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const longName = "一个用于手机窄屏导航测试的非常非常长的章节名称";
  const nodes = Array.from({ length: 24 }, (_, index) =>
    makeTopicNode(
      kb.id,
      `topic-${String(index).padStart(2, "0")}`,
      `第${index + 1}章 ${longName}`,
    ),
  );
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("手机章节", {
            pointTitle: "手机端知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  await expect(page.locator(".topic-outline")).toBeVisible();
  const scroll = page.locator(".topic-tree-scroll");
  await expect
    .poll(async () =>
      scroll.evaluate(
        (element) => element.scrollHeight > element.clientHeight + 2,
      ),
    )
    .toBe(true);
  const targetId = "topic-18";
  const targetTitle = page.locator(`[data-topic-id="${targetId}"]`);
  await targetTitle.scrollIntoViewIfNeeded();
  const savedScroll = await scroll.evaluate((element) => element.scrollTop);
  await targetTitle.click();
  await expect(page.locator(".topic-layout")).toHaveClass(/is-mobile-detail/);
  await expect(page.locator(".topic-outline")).toBeHidden();
  await expect(page.locator(".topic-detail")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "返回目录", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /第19章/, exact: false }),
  ).toBeVisible();
  await expect(page.locator(".chapter-points-section")).toContainText(
    "手机端知识点",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await expect
    .poll(async () =>
      page
        .locator(".topic-detail")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    )
    .toBe(true);
  await resetPageScroll(page);
  await page.screenshot({
    path: testInfo.outputPath("p2-chapters-mobile-detail.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "返回目录", exact: true })
    .click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await expect(page.locator(".topic-detail")).toBeHidden();
  await expect
    .poll(async () =>
      scroll.evaluate(
        (element, expected) => Math.abs(element.scrollTop - expected) <= 2,
        savedScroll,
      ),
    )
    .toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(
        (id) => document.activeElement?.getAttribute("data-topic-id") === id,
        targetId,
      ),
    )
    .toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator(".topic-layout")).toHaveClass(/is-mobile-detail/);
  await expect(
    page.getByRole("heading", { name: /第19章/, exact: false }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "返回目录", exact: true })
    .click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(
        (id) => document.activeElement?.getAttribute("data-topic-id") === id,
        targetId,
      ),
    )
    .toBe(true);
  await resetPageScroll(page);
  await page.screenshot({
    path: testInfo.outputPath("p2-chapters-mobile-directory.png"),
    fullPage: true,
    animations: "disabled",
  });
});

test("knowledge page generates summary for selected chapter with task progress", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "章节A"),
    makeTopicNode(kb.id, "topic-two", "章节B"),
  ];
  const jobPosts: Array<Record<string, unknown>> = [];
  const serverJob = makeOrganizationJob({
    id: "job-sum",
    kind: "summary",
    input_version: 0,
    status: "running",
    progress: 25,
    scope: { topic_id: "topic-one" },
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === `/organization/kb/${kb.id}/jobs` && method === "POST") {
        jobPosts.push(structuredClone(payload as Record<string, unknown>));
        await respond(serverJob);
        return "handled";
      }
      if (path === "/organization/jobs/job-sum" && method === "GET") {
        await respond(serverJob);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节A", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "生成 / 更新综述", exact: true })
    .click();
  await expect.poll(() => jobPosts.length).toBe(1);
  expect(jobPosts[0]).toMatchObject({
    kind: "summary",
    expected_version: 0,
    topic_id: "topic-one",
  });
  expect(typeof jobPosts[0].request_key).toBe("string");
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("整理状态：running");
  await expect(jobPanel).toContainText("25%");
  await expect(
    jobPanel.getByRole("button", { name: "停止整理", exact: true }),
  ).toBeVisible();
});

test("overview counts only latest stale summaries and locates the chapter without model calls", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-root", "根章节"),
    makeTopicNode(kb.id, "topic-child", "子章节", "topic-root"),
    makeTopicNode(kb.id, "topic-unrelated", "无关章节"),
  ];
  let jobPosts = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 2 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respond({
          version: 3,
          nodes,
          placements: [],
          summary_states: {
            "topic-root": {
              version: 1,
              input_version: 1,
              dirty: false,
              unavailable: false,
              needs_update: false,
            },
            "topic-child": {
              version: 2,
              input_version: 3,
              dirty: true,
              unavailable: false,
              needs_update: true,
            },
          },
        });
        return "handled";
      }
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "POST"
      ) {
        jobPosts += 1;
        await respond(
          makeOrganizationJob({
            id: "job-unexpected",
            kind: "summary",
            status: "running",
            scope: { topic_id: "topic-child" },
          }),
        );
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        const title = path.includes("topic-child")
          ? "子章节"
          : path.includes("topic-root")
            ? "根章节"
            : "无关章节";
        const detail = makeTopicDetailFixture(title, {
          summaryBody: `${title}的旧综述正文。`,
        });
        if (path.includes("topic-child")) {
          detail.summary = { ...detail.summary, dirty: true };
        }
        await respond(detail);
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-view")).toBeVisible();
  const stale = page.locator(".overview-summary-stale");
  await expect(stale).toBeVisible();
  await expect(stale).toContainText("1");
  await expect(stale).toContainText("章最新综述待更新");
  await expect(stale).toContainText("子章节");
  await expect(stale).not.toContainText("根章节");
  await expect(stale).not.toContainText("无关章节");
  await stale.getByRole("button", { name: "定位待更新综述" }).click();
  await expect(
    page.getByRole("heading", { name: "知识脉络", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator(".chapter-detail-heading")
      .getByRole("heading", { name: "子章节", exact: true }),
  ).toBeVisible();
  const marker = page
    .locator(".topic-outline")
    .getByRole("button", { name: "定位待更新综述：子章节" });
  await expect(marker).toBeVisible();
  await expect(page.locator(".topic-outline .topic-summary-stale")).toHaveCount(
    1,
  );
  await expect(page.locator(".topic-detail")).toContainText(
    "来源已变化，综述待更新",
  );
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "无关章节" })
    .click();
  await expect(
    page
      .locator(".chapter-detail-heading")
      .getByRole("heading", { name: "无关章节", exact: true }),
  ).toBeVisible();
  await marker.focus();
  await page.keyboard.press("Enter");
  await expect(
    page
      .locator(".chapter-detail-heading")
      .getByRole("heading", { name: "子章节", exact: true }),
  ).toBeVisible();
  expect(jobPosts).toBe(0);
});

test("summary failure keeps the old summary and retries only after explicit click", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-one", "章节A")];
  const posts: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "POST"
      ) {
        posts.push(structuredClone(payload as Record<string, unknown>));
        await respond(
          makeOrganizationJob({
            id: `job-summary-failed-${posts.length}`,
            kind: "summary",
            input_version: 0,
            status: "failed",
            progress: 100,
            error: "整理未完成：知识已更新，旧整理结果未写入。旧结构和综述已保留。",
            scope: { topic_id: "topic-one" },
          }),
        );
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "失败后保留的旧综述正文。",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "失败后保留的旧综述正文。",
  );
  const generate = page.getByRole("button", {
    name: "生成 / 更新综述",
    exact: true,
  });
  await generate.click();
  await expect.poll(() => posts.length).toBe(1);
  await expect(page.locator(".topic-job-panel")).toContainText(
    "整理状态：failed",
  );
  await expect(page.locator(".topic-job-panel")).toContainText(
    "旧整理结果未写入",
  );
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "失败后保留的旧综述正文。",
  );
  await expect(generate).toBeEnabled();
  await page.waitForTimeout(350);
  expect(posts.length).toBe(1);
  await generate.click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[0]).toMatchObject({
    kind: "summary",
    topic_id: "topic-one",
    expected_version: 0,
  });
  expect(posts[1]).toMatchObject({
    kind: "summary",
    topic_id: "topic-one",
    expected_version: 0,
  });
  expect(posts[0]).not.toHaveProperty("content_id");
  expect(posts[1]).not.toHaveProperty("content_id");
  expect(posts[1].request_key).not.toBe(posts[0].request_key);
});

test("rapid repeated summary clicks dispatch only one in-flight request", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-one", "章节A")];
  const posts: Array<Record<string, unknown>> = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (
        path === `/organization/kb/${kb.id}/jobs` &&
        method === "POST"
      ) {
        posts.push(structuredClone(payload as Record<string, unknown>));
        await gate;
        await respond(
          makeOrganizationJob({
            id: "job-summary-running",
            kind: "summary",
            input_version: 0,
            status: "running",
            progress: 25,
            scope: { topic_id: "topic-one" },
          }),
        );
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      if (path === "/organization/jobs/job-summary-running" && method === "GET") {
        await respond(
          makeOrganizationJob({
            id: "job-summary-running",
            kind: "summary",
            input_version: 0,
            status: "running",
            progress: 25,
            scope: { topic_id: "topic-one" },
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  const generate = page.getByRole("button", {
    name: "生成 / 更新综述",
    exact: true,
  });
  await generate.evaluate((element) => {
    const button = element as HTMLButtonElement;
    button.click();
    button.click();
  });
  await expect.poll(() => posts.length).toBe(1);
  release();
  await expect(page.locator(".topic-job-panel")).toContainText(
    "整理状态：running",
  );
  expect(posts.length).toBe(1);
  expect(posts[0]).toMatchObject({
    kind: "summary",
    topic_id: "topic-one",
    expected_version: 0,
  });
  expect(posts[0]).not.toHaveProperty("content_id");
});

test("knowledge page pending proposal preview from task panel opens exact target job", async ({
  page,
}) => {
  const treeNodes = [makeTopicNode(kb.id, "topic-a", "已有章节")];
  const proposalJob = makeOrganizationJob({
    id: "job-panel",
    input_version: 4,
    status: "succeeded",
    scope: {
      applied: false,
      rejected: false,
      proposal: {
        nodes: [{ key: "n1", name: "面板目标章节", parent_key: null }],
        placements: [],
      },
    },
  });
  let jobReads = 0;
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: treeNodes },
    jobsByKb: { [kb.id]: [proposalJob] },
    intercept: async ({ path, method, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 4, treeNodes);
        return "handled";
      }
      if (path === "/organization/jobs/job-panel" && method === "GET") {
        jobReads += 1;
        await respond(proposalJob);
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  const jobPanel = page.locator(".topic-job-panel");
  await expect(jobPanel).toContainText("整理建议待确认");
  await jobPanel
    .getByRole("button", { name: "预览归类与结构建议", exact: true })
    .click();
  await expect.poll(() => jobReads).toBeGreaterThanOrEqual(1);
  const modal = page.locator(".ant-modal:visible").filter({ hasText: "检查整理建议" });
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("面板目标章节");
  expect(writes).toEqual([]);
});

test("knowledge page discards late chapter detail after switching library", async ({
  page,
}) => {
  let releaseDetail!: () => void;
  let detailRequested = false;
  const detailGate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "A资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "A章节")],
      [kbTwo.id]: [makeTopicNode(kbTwo.id, "topic-b", "B章节")],
    },
    jobsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === "/organization/topics/topic-a" && method === "GET") {
        detailRequested = true;
        await detailGate;
        await respond(
          makeTopicDetailFixture("A章节", {
            pointTitle: "A延迟知识点",
          }),
        );
        return "handled";
      }
      if (path === "/organization/topics/topic-b" && method === "GET") {
        await respond(
          makeTopicDetailFixture("B章节", {
            pointTitle: "B章节知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "A章节" })
    .click();
  await expect.poll(() => detailRequested).toBe(true);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(
    page.locator(".topic-outline").getByText("B章节", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".topic-outline").getByText("A章节", { exact: true }),
  ).toHaveCount(0);
  releaseDetail();
  await page.waitForTimeout(250);
  await expect(
    page.locator(".topic-outline").getByText("B章节", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("A延迟知识点")).toHaveCount(0);
  await expect(
    page.locator(".topic-outline").getByText("A章节", { exact: true }),
  ).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("knowledge page discards delayed delete impact after switching chapter", async ({
  page,
}) => {
  let releaseImpact!: () => void;
  let impactStarted = false;
  const impactGate = new Promise<void>((resolve) => {
    releaseImpact = resolve;
  });
  const deleteUrls: string[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-a", "章节A"),
        makeTopicNode(kb.id, "topic-b", "章节B"),
      ],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactStarted = true;
        await impactGate;
        await respond({
          children: [],
          point_ids: [],
          content_ids: [],
        });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactStarted).toBe(true);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节B" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节B", exact: true }),
  ).toBeVisible();
  releaseImpact();
  await page.waitForTimeout(300);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
});

test("knowledge page discards delayed delete impact across A to B to A library switch", async ({
  page,
}) => {
  let releaseImpact!: () => void;
  let impactStarted = false;
  const impactGate = new Promise<void>((resolve) => {
    releaseImpact = resolve;
  });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "A资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "A章节")],
      [kbTwo.id]: [makeTopicNode(kbTwo.id, "topic-b", "B章节")],
    },
    jobsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactStarted = true;
        await impactGate;
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "A章节" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactStarted).toBe(true);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(
    page.locator(".topic-outline").getByText("B章节", { exact: true }),
  ).toBeVisible();
  await switchLibrary(page, kb.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "A章节" })
    .click();
  await expect(
    page.getByRole("heading", { name: "A章节", exact: true }),
  ).toBeVisible();
  releaseImpact();
  await page.waitForTimeout(300);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("knowledge page newer delete request supersedes pending impact and old confirm", async ({
  page,
}) => {
  let releaseFirstImpact!: () => void;
  let impactCalls = 0;
  const firstImpactGate = new Promise<void>((resolve) => {
    releaseFirstImpact = resolve;
  });
  const deleteUrls: string[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")] },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) await firstImpactGate;
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactCalls).toBe(1);
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactCalls).toBe(2);
  const confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toHaveCount(1);
  releaseFirstImpact();
  await page.waitForTimeout(250);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(1);
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(1);
  expect(deleteUrls[0]).toContain("expected_version=0");
});

test("knowledge page delete 409 shows visible error refreshes and manual retry uses version 9", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-a", "章节A"),
    makeTopicNode(kb.id, "topic-b", "章节B"),
  ];
  let treeVersion = 8;
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const treeVersionsSeen: number[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, url, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        treeVersionsSeen.push(treeVersion);
        await respondWithTreeVersion(respond, treeVersion, nodes);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        const expected = Number(url.searchParams.get("expected_version"));
        if (expected === 8) {
          treeVersion = 9;
          await route.fulfill({
            status: 409,
            json: {
              code: "VERSION_CONFLICT",
              message: "知识结构已更新，请刷新后重试",
            },
          });
          return "handled";
        }
        if (expected === 9) {
          const index = nodes.findIndex((item) => item.id === "topic-a");
          if (index >= 0) nodes.splice(index, 1);
          await respond(null);
          return "handled";
        }
        await route.fulfill({
          status: 409,
          json: { code: "VERSION_CONFLICT", message: "版本不符" },
        });
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  let confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(1);
  expect(deleteUrls[0]).toContain("expected_version=8");
  await expect(confirm).toBeHidden();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toBeVisible();
  await expect(errorAlert).toContainText("知识结构已更新");
  await expect(page.locator(".ant-message")).toContainText(
    "知识结构已更新，请刷新后重试",
  );
  expect(pageErrors).toEqual([]);
  await expect
    .poll(async () => treeVersionsSeen.includes(9))
    .toBe(true);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await expect(page.getByText("结构版本 9")).toBeVisible();
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => impactCalls).toBeGreaterThan(1);
  confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("将删除「章节A」");
  expect(deleteUrls.length).toBe(1);
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(2);
  expect(deleteUrls[1]).toContain("expected_version=9");
  await expect(confirm).toBeHidden();
  await expect(
    page.locator(".topic-outline").getByText("章节A", { exact: true }),
  ).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("knowledge page re-verifies tree version before delete and never submits stale version", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-a", "章节A")];
  let treeVersion = 8;
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, url, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, treeVersion, nodes);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        const expected = Number(url.searchParams.get("expected_version"));
        if (expected === treeVersion) {
          await respond(null);
          return "handled";
        }
        await route.fulfill({
          status: 409,
          json: { code: "VERSION_CONFLICT", message: "版本已变化" },
        });
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  let confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  treeVersion = 9;
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  await expect.poll(() => page.locator(".delete-error-alert").isVisible()).toBe(
    true,
  );
  await expect(page.locator(".delete-error-alert")).toContainText(
    "知识结构已更新",
  );
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
  await page
    .locator(".delete-error-alert")
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => impactCalls).toBeGreaterThan(1);
  confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  expect(deleteUrls).toEqual([]);
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(1);
  expect(deleteUrls[0]).toContain("expected_version=9");
  expect(pageErrors).toEqual([]);
});

test("knowledge page delete impact failure is visible and retry rechecks impact", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-a", "章节A")];
  let failImpact = true;
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (failImpact) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "影响读取失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toBeVisible();
  await expect(errorAlert).toContainText("影响读取失败");
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
  failImpact = false;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => impactCalls).toBe(2);
  const confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("将删除「章节A」");
  expect(deleteUrls).toEqual([]);
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("knowledge page delete failure is visible and manual retry rechecks impact", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-a", "章节A")];
  let impactCalls = 0;
  let deleteCalls = 0;
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteCalls += 1;
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "删除服务异常" },
        });
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  const confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteCalls).toBe(1);
  await expect(confirm).toBeHidden();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toBeVisible();
  await expect(errorAlert).toContainText("删除服务异常");
  expect(pageErrors).toEqual([]);
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => impactCalls).toBeGreaterThan(1);
  await expect(page.locator(".ant-modal-confirm:visible")).toBeVisible();
  expect(deleteCalls).toBe(1);
  await page
    .locator(".ant-modal-confirm:visible")
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  expect(deleteCalls).toBe(1);
  expect(pageErrors).toEqual([]);
});

test("mobile directory reopens same selected chapter with single tap after returning", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const longName = "一个用于手机重开测试的非常非常长的章节名称";
  const nodes = Array.from({ length: 14 }, (_, index) =>
    makeTopicNode(
      kb.id,
      `topic-${String(index).padStart(2, "0")}`,
      `第${index + 1}章 ${longName}`,
    ),
  );
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("移动章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const scroll = page.locator(".topic-tree-scroll");
  const targetId = "topic-08";
  const targetTitle = page.locator(`[data-topic-id="${targetId}"]`);
  await targetTitle.scrollIntoViewIfNeeded();
  const savedScroll = await scroll.evaluate((element) => element.scrollTop);
  await targetTitle.click();
  await expect(page.locator(".topic-layout")).toHaveClass(/is-mobile-detail/);
  const back = page.getByRole("button", { name: "返回目录", exact: true });
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(
        (id) => document.activeElement?.getAttribute("data-topic-id") === id,
        targetId,
      ),
    )
    .toBe(true);
  await targetTitle.click();
  await expect(page.locator(".topic-layout")).toHaveClass(/is-mobile-detail/);
  await expect(
    page.getByRole("heading", { name: /第9章/, exact: false }),
  ).toBeVisible();
  await expect(page.locator(".topic-outline")).toBeHidden();
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await expect
    .poll(async () =>
      scroll.evaluate(
        (element, expected) => Math.abs(element.scrollTop - expected) <= 2,
        savedScroll,
      ),
    )
    .toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(
        (id) => document.activeElement?.getAttribute("data-topic-id") === id,
        targetId,
      ),
    )
    .toBe(true);
});

test("mobile reopening same chapter shows real detail content and no stale skeleton", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  const longName = "一个用于手机重开正文测试的非常非常长的章节名称";
  const nodes = Array.from({ length: 14 }, (_, index) =>
    makeTopicNode(
      kb.id,
      `topic-${String(index).padStart(2, "0")}`,
      `第${index + 1}章 ${longName}`,
    ),
  );
  let detailCalls = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path.startsWith("/organization/topics/") && method === "GET") {
        detailCalls += 1;
        await respond(
          makeTopicDetailFixture("手机章节", {
            summaryBody: "重开后的真实综述正文",
            pointTitle: "重开后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetId = "topic-08";
  const targetTitle = page.locator(`[data-topic-id="${targetId}"]`);
  await targetTitle.scrollIntoViewIfNeeded();
  const scroll = page.locator(".topic-tree-scroll");
  const savedScroll = await scroll.evaluate((element) => element.scrollTop);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "重开后的真实综述正文",
  );
  await expect(page.locator(".chapter-points-section")).toContainText(
    "重开后的真实知识点",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  const back = page.getByRole("button", { name: "返回目录", exact: true });
  await back.click();
  await expect(page.locator(".topic-detail")).toBeHidden();
  await targetTitle.click();
  await expect(page.locator(".topic-detail")).toBeVisible();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "重开后的真实综述正文",
  );
  await expect(page.locator(".chapter-points-section")).toContainText(
    "重开后的真实知识点",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  await expect(page.locator(".topic-outline")).toBeHidden();
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await expect
    .poll(async () =>
      scroll.evaluate(
        (element, expected) => Math.abs(element.scrollTop - expected) <= 2,
        savedScroll,
      ),
    )
    .toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(
        (id) => document.activeElement?.getAttribute("data-topic-id") === id,
        targetId,
      ),
    )
    .toBe(true);
  await page.keyboard.press("Enter");
  await expect(page.locator(".topic-detail")).toBeVisible();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "重开后的真实综述正文",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  expect(detailCalls).toBeGreaterThanOrEqual(1);
});

test("mobile returning while detail loads and reopening shows the completed detail", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let releaseDetail!: () => void;
  let detailStarted = false;
  let detailCalls = 0;
  const detailGate = new Promise<void>((resolve) => {
    releaseDetail = resolve;
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path.startsWith("/organization/topics/") && method === "GET") {
        detailCalls += 1;
        detailStarted = true;
        await detailGate;
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "请求中返回后的真实综述",
            pointTitle: "请求中返回后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect.poll(() => detailStarted).toBe(true);
  const back = page.getByRole("button", { name: "返回目录", exact: true });
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  releaseDetail();
  await page.waitForTimeout(150);
  await expect
    .poll(async () =>
      page.evaluate(
        () => document.activeElement?.getAttribute("data-topic-id") === "topic-a",
      ),
    )
    .toBe(true);
  await targetTitle.click();
  await expect(page.locator(".topic-detail")).toBeVisible();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "请求中返回后的真实综述",
  );
  await expect(page.locator(".chapter-points-section")).toContainText(
    "请求中返回后的真实知识点",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  expect(detailCalls).toBe(1);
});

test("mobile reopening after detail failure triggers retry and shows real content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let failDetail = true;
  let detailCalls = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path.startsWith("/organization/topics/") && method === "GET") {
        detailCalls += 1;
        if (failDetail) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "详情暂时不可用" },
          });
          return "handled";
        }
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "重试后的真实综述",
            pointTitle: "重试后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  const detailAlert = page.locator(".ant-alert").filter({
    hasText: "章节内容读取失败",
  });
  await expect(detailAlert).toBeVisible();
  expect(detailCalls).toBe(1);
  const back = page.getByRole("button", { name: "返回目录", exact: true });
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  failDetail = false;
  await targetTitle.click();
  await expect.poll(() => detailCalls).toBe(2);
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "重试后的真实综述",
  );
  await expect(page.locator(".chapter-points-section")).toContainText(
    "重试后的真实知识点",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  await expect(
    page.locator(".ant-alert").filter({ hasText: "章节内容读取失败" }),
  ).toHaveCount(0);
});

test("mobile returning to directory invalidates pending delete impact and later delete works", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let releaseImpact!: () => void;
  let impactStarted = false;
  let impactCalls = 0;
  const impactGate = new Promise<void>((resolve) => {
    releaseImpact = resolve;
  });
  const deleteUrls: string[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-a", "章节A"),
        makeTopicNode(kb.id, "topic-b", "章节B"),
      ],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          impactStarted = true;
          await impactGate;
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "删除返修后的真实综述",
            pointTitle: "删除返修后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "删除返修后的真实综述",
  );
  const back = page.getByRole("button", { name: "返回目录", exact: true });
  const openDeleteMenu = async () => {
    await page
      .getByRole("button", { name: "章节菜单", exact: true })
      .click();
    await page
      .getByRole("button", { name: "删除章节", exact: true })
      .click();
  };
  await openDeleteMenu();
  await expect.poll(() => impactStarted).toBe(true);
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  releaseImpact();
  await page.waitForTimeout(300);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "删除返修后的真实综述",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  await page.waitForTimeout(200);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  await openDeleteMenu();
  await expect.poll(() => impactCalls).toBe(2);
  let confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  await openDeleteMenu();
  await expect.poll(() => impactCalls).toBe(3);
  confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(1);
  expect(deleteUrls[0]).toContain(
    "/api/v1/organization/topics/topic-a?expected_version=0",
  );
});

test("mobile returning to directory discards late impact failure and old delete request", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let releaseImpact!: () => void;
  let impactStarted = false;
  let impactCalls = 0;
  const impactGate = new Promise<void>((resolve) => {
    releaseImpact = resolve;
  });
  const deleteUrls: string[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          impactStarted = true;
          await impactGate;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "旧影响读取失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "失败丢弃后的真实综述",
            pointTitle: "失败丢弃后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "失败丢弃后的真实综述",
  );
  const back = page.getByRole("button", { name: "返回目录", exact: true });
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactStarted).toBe(true);
  await back.click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  releaseImpact();
  await page.waitForTimeout(300);
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  await expect(page.getByText("旧影响读取失败")).toHaveCount(0);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  await targetTitle.click();
  await expect(page.locator(".chapter-points-section")).toContainText(
    "失败丢弃后的真实知识点",
  );
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactCalls).toBe(2);
  const confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
});

test("mobile returning to directory during pre-delete re-read discards stale confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let gateTreeRead = false;
  let treeReadStarted = false;
  let releaseTree!: () => void;
  const treeGate = new Promise<void>((resolve) => {
    releaseTree = resolve;
  });
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateTreeRead) {
          treeReadStarted = true;
          await treeGate;
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "写前重读丢弃后的真实综述",
            pointTitle: "写前重读丢弃后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "写前重读丢弃后的真实综述",
  );
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  let confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toBeVisible();
  gateTreeRead = true;
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => treeReadStarted).toBe(true);
  await page.locator(".topic-mobile-back").evaluate((element) => {
    (element as HTMLElement).click();
  });
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await expect(page.locator(".topic-outline")).toBeVisible();
  releaseTree();
  await page.waitForTimeout(300);
  expect(deleteUrls).toEqual([]);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "写前重读丢弃后的真实综述",
  );
  await expect(page.locator(".topic-detail .ant-skeleton")).toHaveCount(0);
  await page.waitForTimeout(200);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  gateTreeRead = false;
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("mobile retry delete tree success is discarded after returning and reopening same chapter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let gateRetryTree = false;
  let retryTreeStarted = false;
  let releaseRetryTree!: () => void;
  const retryTreeGate = new Promise<void>((resolve) => {
    releaseRetryTree = resolve;
  });
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-a", "章节A"),
        makeTopicNode(kb.id, "topic-b", "章节B"),
      ],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateRetryTree) {
          retryTreeStarted = true;
          await retryTreeGate;
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
          makeTopicNode(kb.id, "topic-b", "章节B"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "首次影响失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "重试返修后的真实综述",
            pointTitle: "重试返修后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "重试返修后的真实综述",
  );
  const openDeleteMenu = async () => {
    await page
      .getByRole("button", { name: "章节菜单", exact: true })
      .click();
    await page
      .getByRole("button", { name: "删除章节", exact: true })
      .click();
  };
  await openDeleteMenu();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toContainText("首次影响失败");
  expect(impactCalls).toBe(1);
  gateRetryTree = true;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => retryTreeStarted).toBe(true);
  await page
    .getByRole("button", { name: "返回目录", exact: true })
    .click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "重试返修后的真实综述",
  );
  releaseRetryTree();
  await page.waitForTimeout(300);
  expect(impactCalls).toBe(1);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
  await openDeleteMenu();
  await expect.poll(() => impactCalls).toBe(2);
  let confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  await openDeleteMenu();
  await expect.poll(() => impactCalls).toBe(3);
  confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  await confirm
    .getByRole("button", { name: "删除章节", exact: true })
    .click();
  await expect.poll(() => deleteUrls.length).toBe(1);
  expect(deleteUrls[0]).toContain(
    "/api/v1/organization/topics/topic-a?expected_version=0",
  );
  expect(pageErrors).toEqual([]);
});

test("mobile retry delete tree failure is discarded after returning and reopening same chapter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let gateRetryTree = false;
  let retryTreeStarted = false;
  let releaseRetryTree!: () => void;
  const retryTreeGate = new Promise<void>((resolve) => {
    releaseRetryTree = resolve;
  });
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateRetryTree) {
          retryTreeStarted = true;
          await retryTreeGate;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "重试树读取失败" },
          });
          return "handled";
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "首次影响失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(
          makeTopicDetailFixture("章节A", {
            summaryBody: "失败重试树丢弃后的真实综述",
            pointTitle: "失败重试树丢弃后的真实知识点",
          }),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "失败重试树丢弃后的真实综述",
  );
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toContainText("首次影响失败");
  gateRetryTree = true;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => retryTreeStarted).toBe(true);
  await page
    .getByRole("button", { name: "返回目录", exact: true })
    .click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await targetTitle.click();
  await expect(page.locator(".chapter-points-section")).toContainText(
    "失败重试树丢弃后的真实知识点",
  );
  releaseRetryTree();
  await page.waitForTimeout(300);
  expect(impactCalls).toBe(1);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  await expect(page.getByText("重试树读取失败")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("old retry delete request cannot clobber a newer delete operation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  let gateRetryTree = false;
  let retryTreeStarted = false;
  let releaseRetryTree!: () => void;
  const retryTreeGate = new Promise<void>((resolve) => {
    releaseRetryTree = resolve;
  });
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateRetryTree) {
          retryTreeStarted = true;
          await retryTreeGate;
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "首次影响失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page, true);
  const targetTitle = page.locator(`[data-topic-id="topic-a"]`);
  await targetTitle.click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "章节A的章节综述",
  );
  const openDeleteMenu = async () => {
    await page
      .getByRole("button", { name: "章节菜单", exact: true })
      .click();
    await page
      .getByRole("button", { name: "删除章节", exact: true })
      .click();
  };
  await openDeleteMenu();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toContainText("首次影响失败");
  gateRetryTree = true;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => retryTreeStarted).toBe(true);
  await openDeleteMenu();
  await expect.poll(() => impactCalls).toBe(2);
  let confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节A」");
  releaseRetryTree();
  await page.waitForTimeout(300);
  expect(impactCalls).toBe(2);
  confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toHaveCount(1);
  await expect(confirm).toContainText("将删除「章节A」");
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("retry delete tree response is discarded after switching library", async ({
  page,
}) => {
  let gateRetryTree = false;
  let retryTreeStarted = false;
  let releaseRetryTree!: () => void;
  const retryTreeGate = new Promise<void>((resolve) => {
    releaseRetryTree = resolve;
  });
  let impactCalls = 0;
  const writes: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "A资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
      [kbTwo.id]: [makeTopicNode(kbTwo.id, "topic-b", "章节B")],
    },
    jobsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateRetryTree) {
          retryTreeStarted = true;
          await retryTreeGate;
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
        ]);
        return "handled";
      }
      if (path === `/organization/kb/${kbTwo.id}/tree` && method === "GET") {
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kbTwo.id, "topic-b", "章节B"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "首次影响失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "章节的章节综述",
  );
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toContainText("首次影响失败");
  gateRetryTree = true;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => retryTreeStarted).toBe(true);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(
    page.locator(".topic-outline").getByText("章节B", { exact: true }),
  ).toBeVisible();
  releaseRetryTree();
  await page.waitForTimeout(300);
  expect(impactCalls).toBe(1);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("retry delete tree response is discarded after switching chapter", async ({
  page,
}) => {
  let gateRetryTree = false;
  let retryTreeStarted = false;
  let releaseRetryTree!: () => void;
  const retryTreeGate = new Promise<void>((resolve) => {
    releaseRetryTree = resolve;
  });
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-a", "章节A"),
        makeTopicNode(kb.id, "topic-b", "章节B"),
      ],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateRetryTree) {
          retryTreeStarted = true;
          await retryTreeGate;
          await respondWithTreeVersion(respond, 9, [
            makeTopicNode(kb.id, "topic-a", "章节A"),
            makeTopicNode(kb.id, "topic-b", "章节B"),
          ]);
          return "handled";
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
          makeTopicNode(kb.id, "topic-b", "章节B"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "首次影响失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-b/impact" && method === "GET") {
        impactCalls += 1;
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "章节的章节综述",
  );
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toContainText("首次影响失败");
  gateRetryTree = true;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => retryTreeStarted).toBe(true);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节B" })
    .click();
  await expect(
    page.getByRole("heading", { name: "章节B", exact: true }),
  ).toBeVisible();
  releaseRetryTree();
  await page.waitForTimeout(300);
  expect(impactCalls).toBe(1);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await expect(page.getByText("结构版本 0")).toBeVisible();
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  await expect.poll(() => impactCalls).toBe(2);
  const confirm = page.locator(".ant-modal-confirm:visible");
  await expect(confirm).toContainText("将删除「章节B」");
  await confirm
    .getByRole("button", { name: "保留章节", exact: true })
    .click();
  await expect(confirm).toBeHidden();
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("retry delete tree response is discarded after leaving knowledge page", async ({
  page,
}) => {
  let gateRetryTree = false;
  let retryTreeStarted = false;
  let releaseRetryTree!: () => void;
  const retryTreeGate = new Promise<void>((resolve) => {
    releaseRetryTree = resolve;
  });
  let impactCalls = 0;
  const deleteUrls: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-a", "章节A")],
    },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, route, respond }) => {
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (gateRetryTree) {
          retryTreeStarted = true;
          await retryTreeGate;
        }
        await respondWithTreeVersion(respond, 0, [
          makeTopicNode(kb.id, "topic-a", "章节A"),
        ]);
        return "handled";
      }
      if (path === "/organization/topics/topic-a/impact" && method === "GET") {
        impactCalls += 1;
        if (impactCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "首次影响失败" },
          });
          return "handled";
        }
        await respond({ children: [], point_ids: [], content_ids: [] });
        return "handled";
      }
      if (path === "/organization/topics/topic-a" && method === "DELETE") {
        deleteUrls.push(route.request().url());
        await respond(null);
        return "handled";
      }
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("章节A"));
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page
    .locator(".topic-outline .topic-tree-title")
    .filter({ hasText: "章节A" })
    .click();
  await expect(page.locator(".chapter-summary-body")).toContainText(
    "章节A的章节综述",
  );
  await page
    .getByRole("button", { name: "章节菜单", exact: true })
    .click();
  await page.getByRole("button", { name: "删除章节", exact: true }).click();
  const errorAlert = page.locator(".delete-error-alert");
  await expect(errorAlert).toContainText("首次影响失败");
  gateRetryTree = true;
  await errorAlert
    .getByRole("button", { name: "重试删除", exact: true })
    .click();
  await expect.poll(() => retryTreeStarted).toBe(true);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
  releaseRetryTree();
  await page.waitForTimeout(300);
  expect(impactCalls).toBe(1);
  await expect(page.locator(".ant-modal-confirm:visible")).toHaveCount(0);
  await expect(page.locator(".delete-error-alert")).toHaveCount(0);
  expect(deleteUrls).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("search focuses existing materials and isolates condition changes, failures and late results", async ({
  page,
}, testInfo) => {
  const searchCalls: Array<Record<string, unknown>> = [];
  let releaseOldSearch!: () => void;
  const oldSearchGate = new Promise<void>((resolve) => {
    releaseOldSearch = resolve;
  });
  let call = 0;
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "访谈方法")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "复盘方法")],
    },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-parent", "访谈研究"),
        makeTopicNode(kb.id, "topic-child", "追问技巧", "topic-parent"),
      ],
    },
    folders: [
      {
        id: "folder-one",
        name: "研究资料",
        position: 0,
        auto_classify: false,
        version: 0,
      },
    ],
    searchHandler: async (payload, route) => {
      searchCalls.push(payload);
      call += 1;
      if (call === 1) {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: [
              {
                point_id: "p-a",
                title: "访谈追问",
                content: "先问真实经历",
                score: 0.9,
                content_id: "kb-one-content-0",
                kb_id: kb.id,
                content_title: "访谈方法",
                retrieval_backend: "local",
              },
            ],
            total: 1,
          },
        });
        return;
      }
      if (call === 2) {
        await oldSearchGate;
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: [
              {
                point_id: "late",
                title: "迟到旧结果",
                content: "旧结果",
                score: 0.8,
                content_id: "late-content",
                kb_id: kb.id,
              },
            ],
            total: 1,
          },
        });
        return;
      }
      if (call === 3) {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: [
              {
                point_id: "p-b",
                title: "多库结果",
                content: "来自绘画库",
                score: 0.7,
                content_id: "kb-two-content-0",
                kb_id: kbTwo.id,
                content_title: "复盘方法",
              },
            ],
            total: 1,
          },
        });
        return;
      }
      if (call === 4) {
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "检索服务暂不可用", data: null },
        });
        return;
      }
      await route.fulfill({
        json: { code: "OK", message: "", data: [], total: 0 },
      });
    },
  });
  await page
    .locator(".workspace-topbar")
    .getByRole("button", { name: "打开搜索", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "搜索", exact: true })).toBeVisible();
  await expect(page.getByText("检索已有资料和知识点", { exact: true })).toBeVisible();
  await expect(page.getByText("带着来源去提问", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "用户访谈方法", exact: true }).click();
  await expect(page.getByPlaceholder(/用户访谈方法/)).toHaveValue("用户访谈方法");
  expect(searchCalls.length).toBe(0);
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("访谈追问", { exact: true })).toBeVisible();
  await expect(page.locator(".result-card")).toContainText(
    "来源库：测试知识库 · 来源资料：访谈方法",
  );
  await page.screenshot({
    path: testInfo.outputPath("p1-search-results.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(searchCalls[0]).toEqual({
    query: "用户访谈方法",
    kb_id: kb.id,
    mode: "hybrid",
    top_k: 20,
  });

  await page.getByRole("combobox", { name: "搜索方式" }).press("ArrowDown");
  await page.getByTitle("精确关键词", { exact: true }).click();
  await expect(page.getByText("访谈追问", { exact: true })).toHaveCount(0);
  await expect(page.locator(".search-suggestions")).toBeVisible();

  await page.getByPlaceholder(/用户访谈方法/).fill("访谈");
  await page.getByPlaceholder(/用户访谈方法/).press("Enter");
  await expect.poll(() => searchCalls.length).toBe(2);
  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("多个知识库", { exact: true }).click();
  await page.getByRole("combobox", { name: "选择多个知识库" }).click();
  await page.getByTitle(kbTwo.name, { exact: true }).click();
  await page.keyboard.press("Escape");
  releaseOldSearch();
  await page.waitForTimeout(150);
  await expect(page.getByText("迟到旧结果", { exact: true })).toHaveCount(0);
  await expect(page.locator(".search-suggestions")).toBeVisible();
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByText("多库结果", { exact: true })).toBeVisible();
  expect(searchCalls[2]).toEqual({
    query: "访谈",
    kb_ids: [kbTwo.id],
    mode: "keyword",
    top_k: 20,
  });

  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("搜索整个文件夹", { exact: true }).click();
  await expect(page.getByText("多库结果", { exact: true })).toHaveCount(0);
  expect(searchCalls.length).toBe(3);
  await page.getByRole("combobox", { name: "选择文件夹" }).click();
  await page.getByTitle("研究资料", { exact: true }).click();
  await page.getByPlaceholder(/用户访谈方法/).fill("失败检索");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  const resultAlert = page.locator(".search-results .ant-alert");
  await expect(resultAlert).toContainText("检索服务暂不可用");
  await expect(page.locator(".search-results")).not.toContainText("找到 0 个");
  expect(searchCalls[3]).toEqual({
    query: "失败检索",
    folder_id: "folder-one",
    mode: "keyword",
    top_k: 20,
  });
  await resultAlert
    .getByRole("button", { name: "重试搜索", exact: true })
    .click();
  await expect(page.locator(".content-empty")).toContainText(
    "暂时没有找到匹配的资料或知识点",
  );
  expect(searchCalls[4]).toEqual(searchCalls[3]);

  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("当前章节及子章节", { exact: true }).click();
  await page.getByRole("combobox", { name: "选择章节" }).click();
  await page
    .getByTitle("访谈研究 → 追问技巧（含子章节）", { exact: true })
    .click();
  await page.getByPlaceholder(/用户访谈方法/).fill("章节搜索");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.locator(".content-empty")).toBeVisible();
  expect(searchCalls[5]).toEqual({
    query: "章节搜索",
    kb_id: kb.id,
    topic_id: "topic-child",
    mode: "keyword",
    top_k: 20,
  });
});

test("search results carry explicit material scope into ask without auto submission", async ({
  page,
}, testInfo) => {
  const askCalls: Array<Record<string, unknown>> = [];
  let releaseScopedAsk!: () => void;
  const scopedAskGate = new Promise<void>((resolve) => {
    releaseScopedAsk = resolve;
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "配色资料一")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "配色资料二")],
    },
    searchHandler: async (_payload, route) => {
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: [
            {
              point_id: "p1",
              title: "配色原则一",
              content: "主色与辅助色保持层次",
              score: 0.95,
              content_id: "kb-one-content-0",
              kb_id: kb.id,
              content_title: "配色资料一",
            },
            {
              point_id: "p2",
              title: "配色原则二",
              content: "对比色用于强调",
              score: 0.85,
              content_id: "kb-two-content-0",
              kb_id: kbTwo.id,
              content_title: "配色资料二",
            },
          ],
          total: 2,
        },
      });
    },
    askHandler: async (payload, route) => {
      askCalls.push(payload);
      if (payload.question === "范围问题" && payload.kb_id === kb.id) {
        await scopedAskGate;
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "旧范围回答",
              sources: [],
              wiki_hit: false,
              wiki_created: false,
            },
          },
        });
        return;
      }
      if (payload.question === "范围问题") {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "新范围回答",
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
            answer: "配色资料强调主次与对比。",
            sources: [
              {
                point_id: "p1",
                title: "配色原则一",
                content: "主色与辅助色保持层次",
                score: 0.9,
                content_id: "kb-one-content-0",
                kb_id: kb.id,
                content_title: "配色资料一",
              },
              {
                point_id: "p2",
                title: "配色原则二",
                content: "对比色用于强调",
                score: 0.8,
                content_id: "kb-two-content-0",
                kb_id: kbTwo.id,
                content_title: "配色资料二",
              },
            ],
            answer_source: "rag",
            wiki_hit: false,
            ask_count: 1,
            wiki_entry_id: "wiki-new",
            wiki_created: false,
          },
        },
      });
    },
  });
  await page
    .locator(".workspace-topbar")
    .getByRole("button", { name: "打开搜索", exact: true })
    .click();
  await page.getByPlaceholder(/用户访谈方法/).fill("配色");
  await page.getByPlaceholder(/用户访谈方法/).press("Enter");
  await expect(page.getByText("配色原则一", { exact: true })).toBeVisible();
  const askButton = page.getByRole("button", {
    name: "根据这些资料提问",
    exact: true,
  });
  await expect(askButton).toBeDisabled();
  await page.getByRole("checkbox", { name: "选择资料：配色资料一" }).check();
  await page.getByRole("checkbox", { name: "选择资料：配色资料二" }).check();
  await expect(page.locator(".search-selection-bar")).toContainText(
    "已选 2 份资料",
  );
  await page.screenshot({
    path: testInfo.outputPath("p1-search-selection.png"),
    fullPage: true,
    animations: "disabled",
  });
  await askButton.click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(page.locator(".ask-source-scope")).toContainText("所选资料范围");
  await expect(page.locator(".ask-source-chips")).toContainText(
    "配色资料一 · 测试知识库",
  );
  await expect(page.locator(".ask-source-chips")).toContainText(
    "配色资料二 · 绘画知识库",
  );
  expect(askCalls.length).toBe(0);
  const questionBox = page.getByRole("textbox", {
    name: "向知识库提问的问题",
  });
  await questionBox.fill("这些资料怎么说？");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("配色资料强调主次与对比。", { exact: true })).toBeVisible();
  expect(askCalls[0]).toEqual({
    question: "这些资料怎么说？",
    content_ids: ["kb-one-content-0", "kb-two-content-0"],
    top_k: 8,
  });
  await expect(page.getByText("根据资料生成", { exact: true })).toBeVisible();
  await expect(page.getByText("已保存为候选", { exact: true })).toBeVisible();
  await expect(page.locator(".answer-sources")).toContainText("来源库：测试知识库");
  await expect(page.locator(".answer-sources")).toContainText("来源库：绘画知识库");
  await page.screenshot({
    path: testInfo.outputPath("p1-ask-sources.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "查看引用原文：配色原则一", exact: true })
    .click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "配色资料一" });
  await expect(drawer).toBeVisible();
  await drawer.getByText("展开原始内容", { exact: true }).click();
  await expect(drawer).toContainText("配色资料一的原文内容");
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  while (await page.locator(".ask-source-chips .ant-tag-close-icon").count()) {
    await page.locator(".ask-source-chips .ant-tag-close-icon").first().click();
  }
  await expect(page.locator(".ask-source-scope .scope-error")).toContainText(
    "所选资料范围为空",
  );
  const callsBeforeEmpty = askCalls.length;
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.locator(".ask-panel .ant-alert")).toContainText(
    "请至少保留一份所选资料，或改用知识库范围",
  );
  expect(askCalls.length).toBe(callsBeforeEmpty);

  await page.getByRole("button", { name: "改用知识库范围", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "查询范围类型" })).toBeVisible();
  await questionBox.fill("范围问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(2);
  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("多个知识库", { exact: true }).click();
  await page.getByRole("combobox", { name: "选择多个知识库" }).click();
  await page.getByTitle(kbTwo.name, { exact: true }).click();
  await page.keyboard.press("Escape");
  releaseScopedAsk();
  await page.waitForTimeout(150);
  await expect(page.getByText("旧范围回答", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("新范围回答", { exact: true })).toBeVisible();
  expect(askCalls[2]).toEqual({
    question: "范围问题",
    kb_ids: [kbTwo.id],
    top_k: 8,
  });
  await expect(page.getByText("旧范围回答", { exact: true })).toHaveCount(0);
});

test("ask keeps scoped requests, source library names, failure retry and key isolation", async ({
  page,
}) => {
  const askCalls: Array<Record<string, unknown>> = [];
  let failureAttempts = 0;
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "访谈资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "绘画资料")],
    },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-parent", "学习"),
        makeTopicNode(kb.id, "topic-child", "复盘", "topic-parent"),
      ],
    },
    askHandler: async (payload, route) => {
      askCalls.push(payload);
      if (payload.question === "章节问题") {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "章节回答",
              sources: [
                {
                  point_id: "p-cross",
                  title: "跨库章节知识点",
                  content: "来源内容",
                  score: 0.8,
                  content_id: "kb-two-content-0",
                  kb_id: kbTwo.id,
                  content_title: "绘画资料",
                },
              ],
              answer_source: "rag",
              wiki_hit: false,
              wiki_created: false,
            },
          },
        });
        return;
      }
      if (payload.question === "多库问题") {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "多库回答",
              sources: [],
              wiki_hit: false,
              wiki_created: false,
            },
          },
        });
        return;
      }
      if (payload.question === "失败问题" && failureAttempts === 0) {
        failureAttempts += 1;
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "模型服务不可用", data: null },
        });
        return;
      }
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "重试成功",
            sources: [],
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await expect(page.getByRole("heading", { name: "AI 问答", exact: true })).toBeVisible();
  expect(askCalls.length).toBe(0);
  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("当前章节及子章节", { exact: true }).click();
  await page.getByRole("combobox", { name: "选择章节" }).click();
  await page.getByTitle("学习 → 复盘（含子章节）", { exact: true }).click();
  await page.getByRole("textbox").fill("章节问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("章节回答", { exact: true })).toBeVisible();
  expect(askCalls[0]).toEqual({
    question: "章节问题",
    kb_id: kb.id,
    topic_id: "topic-child",
    top_k: 8,
  });
  await expect(page.locator(".answer-sources")).toContainText("来源库：绘画知识库");

  await page.getByRole("combobox", { name: "查询范围类型" }).press("ArrowDown");
  await page.getByTitle("多个知识库", { exact: true }).click();
  await page.getByRole("combobox", { name: "选择多个知识库" }).click();
  await page
    .locator(".ant-select-item-option")
    .filter({ hasText: kb.name })
    .click();
  await page
    .locator(".ant-select-item-option")
    .filter({ hasText: kbTwo.name })
    .click();
  await page.keyboard.press("Escape");
  await page.getByRole("textbox").fill("多库问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("多库回答", { exact: true })).toBeVisible();
  expect(askCalls[1].question).toBe("多库问题");
  expect(
    [...((askCalls[1].kb_ids as string[]) || [])].sort(),
  ).toEqual([kb.id, kbTwo.id].sort());
  expect(askCalls[1].top_k).toBe(8);

  await page.getByRole("textbox").fill("失败问题");
  const callsBeforeFailure = askCalls.length;
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  const askAlert = page.locator(".ask-panel .ant-alert");
  await expect(askAlert).toContainText("回答生成失败");
  await expect(askAlert).toContainText("模型服务不可用");
  expect(askCalls.length).toBe(callsBeforeFailure + 1);
  await expect(page.getByText("多库回答", { exact: true })).toHaveCount(0);
  await askAlert.getByRole("button", { name: "重试提问", exact: true }).click();
  await expect(page.getByText("重试成功", { exact: true })).toBeVisible();
  expect(askCalls.length).toBe(callsBeforeFailure + 2);
});

test("wiki shows real scope and source details, supports filters, publish toggle and scoped reuse", async ({
  page,
}, testInfo) => {
  const askCalls: Array<Record<string, unknown>> = [];
  const wikiPatches: Array<Record<string, unknown>> = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/wiki/") &&
      request.method() === "PATCH" &&
      request.postData()
    ) {
      try {
        wikiPatches.push(request.postDataJSON());
      } catch {
        // ignore malformed test capture
      }
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "配色资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "绘画资料")],
    },
    wikiByKb: {
      [kb.id]: [
        {
          ...makeWikiEntry(kb.id, "wiki-cand", "候选问题", "候选答案", false),
          ask_count: 2,
          query_scope: {
            kb_ids: [kb.id],
            content_ids: ["kb-one-content-0"],
          },
          sources: [
            {
              point_id: "p1",
              title: "配色知识点",
              content: "配色知识内容",
              score: 0.8,
              content_id: "kb-one-content-0",
              kb_id: kb.id,
              content_title: "配色资料",
            },
          ],
        },
        {
          ...makeWikiEntry(kb.id, "wiki-pub", "已发布问题", "已发布答案", true),
          ask_count: 5,
          query_scope: { kb_ids: [kb.id, kbTwo.id] },
          sources: [
            {
              point_id: "p2",
              title: "绘画知识点",
              content: "绘画知识内容",
              score: 0.9,
              content_id: "kb-two-content-0",
              kb_id: kbTwo.id,
              content_title: "绘画资料",
            },
          ],
        },
      ],
    },
    askHandler: async (payload, route) => {
      askCalls.push(payload);
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "已发布答案",
            sources: [
              {
                point_id: "p2",
                title: "绘画知识点",
                content: "绘画知识内容",
                score: 0.9,
                content_id: "kb-two-content-0",
                kb_id: kbTwo.id,
                content_title: "绘画资料",
              },
            ],
            answer_source: "wiki",
            wiki_hit: true,
            ask_count: 6,
            wiki_entry_id: "wiki-pub",
            wiki_created: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await expect(page.locator(".wiki-view")).toContainText("不保存逐轮对话历史");
  await expect(page.locator(".wiki-filter-row")).toContainText(
    "共 2 条：候选 1 · 已发布 1",
  );
  const candidate = page.locator(".wiki-entry").filter({ hasText: "候选问题" });
  const published = page.locator(".wiki-entry").filter({ hasText: "已发布问题" });
  await expect(candidate).toContainText("候选");
  await expect(candidate).toContainText("所选资料范围（1 份资料）");
  await expect(candidate).toContainText("来源库：测试知识库");
  await expect(candidate).toContainText("资料：配色资料");
  await expect(published).toContainText("已发布");
  await expect(published).toContainText("多个知识库：测试知识库、绘画知识库");
  await expect(published).toContainText("来源库：绘画知识库");
  await expect(published).toContainText("资料：绘画资料");
  await page.screenshot({
    path: testInfo.outputPath("p1-wiki-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });

  await page
    .getByRole("button", { name: "查看引用原文：配色知识点", exact: true })
    .click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "配色资料" });
  await expect(drawer).toBeVisible();
  await drawer.getByText("展开原始内容", { exact: true }).click();
  await expect(drawer).toContainText("配色资料的原文内容");
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  const scopeSelect = page.getByRole("combobox", { name: "精选问答范围类型" });
  await scopeSelect.press("ArrowDown");
  await page.getByTitle("所选资料范围", { exact: true }).click();
  await expect(candidate).toBeVisible();
  await expect(published).toHaveCount(0);
  await scopeSelect.press("ArrowDown");
  await page.getByTitle("单个知识库", { exact: true }).click();
  await expect(page.getByText("当前范围筛选下没有精选问答条目")).toBeVisible();
  await expect(page.getByText("还没有精选问答条目", { exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "查看全部范围类型", exact: true }).click();
  await expect(candidate).toBeVisible();
  await expect(published).toBeVisible();

  await candidate.getByRole("button", { name: "发布", exact: true }).click();
  await expect(candidate).toContainText("已发布");
  expect(wikiPatches[0]).toEqual({ is_published: true });
  await candidate.getByRole("button", { name: "取消发布", exact: true }).click();
  await expect(candidate).toContainText("候选");
  expect(wikiPatches[1]).toEqual({ is_published: false });

  await candidate.getByRole("button", { name: "再次提问", exact: true }).click();
  await expect(page.locator(".ask-source-scope")).toContainText("配色资料");
  await expect(
    page.getByRole("textbox", { name: "向知识库提问的问题" }),
  ).toHaveValue("候选问题");
  expect(askCalls.length).toBe(0);
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await expect(page.locator(".wiki-view")).toBeVisible();

  await published.getByRole("button", { name: "复用提问", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  const questionBox = page.getByRole("textbox", { name: "向知识库提问的问题" });
  await expect(questionBox).toHaveValue("已发布问题");
  await expect(page.locator(".ask-panel")).toContainText("测试知识库");
  await expect(page.locator(".ask-panel")).toContainText("绘画知识库");
  expect(askCalls.length).toBe(0);
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(page.getByText("来自已保存的问答", { exact: true })).toBeVisible();
  await expect(page.getByText("已复用已发布答案", { exact: true })).toBeVisible();
  await expect(page.locator(".answer-sources")).toContainText("来源库：绘画知识库");
  expect(askCalls[0].question).toBe("已发布问题");
  expect(
    [...((askCalls[0].kb_ids as string[]) || [])].sort(),
  ).toEqual([kb.id, kbTwo.id].sort());
  expect(askCalls[0].top_k).toBe(8);
});

test("wiki load failure recovers and delete requires confirmation with visible failure", async ({
  page,
}) => {
  let wikiGets = 0;
  let deleteAttempts = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "待删资料")] },
    wikiByKb: {
      [kb.id]: [makeWikiEntry(kb.id, "wiki-del", "待删除问题", "待删除答案", false)],
    },
    intercept: async ({ path, method, route }) => {
      if (path === "/wiki" && method === "GET") {
        wikiGets += 1;
        if (wikiGets === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "精选服务暂不可用", data: null },
          });
          return "handled";
        }
      }
      return "continue";
    },
  });
  await page.route("**/api/v1/wiki/wiki-del", async (route) => {
    if (route.request().method() !== "DELETE") {
      await route.fallback();
      return;
    }
    deleteAttempts += 1;
    if (deleteAttempts === 1) {
      await route.fulfill({
        status: 500,
        json: { code: "ERROR", message: "删除服务暂不可用", data: null },
      });
      return;
    }
    await route.fallback();
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  const loadAlert = page.locator(".wiki-view .ant-alert");
  await expect(loadAlert).toContainText("精选问答加载失败");
  await expect(loadAlert).toContainText("精选服务暂不可用");
  await expect(page.getByText("还没有精选问答条目", { exact: false })).toHaveCount(0);
  await loadAlert.getByRole("button", { name: "重试读取", exact: true }).click();
  const entry = page.locator(".wiki-entry").filter({ hasText: "待删除问题" });
  await expect(entry).toBeVisible();

  await entry.getByRole("button", { name: "删除", exact: true }).click();
  const popconfirm = page.locator(".ant-popconfirm");
  await expect(popconfirm).toContainText("删除这个精选问答条目？");
  await popconfirm.getByRole("button", { name: /取\s*消/ }).click();
  await expect(entry).toBeVisible();
  expect(deleteAttempts).toBe(0);

  await entry.getByRole("button", { name: "删除", exact: true }).click();
  await page
    .locator(".ant-popconfirm")
    .getByRole("button", { name: /删\s*除/ })
    .click();
  await expect.poll(() => deleteAttempts).toBe(1);
  await expect(entry).toBeVisible();
  await expect(page.locator(".ant-message")).toContainText("删除服务暂不可用");

  await entry.getByRole("button", { name: "删除", exact: true }).click();
  await page
    .locator(".ant-popconfirm")
    .getByRole("button", { name: /删\s*除/ })
    .click();
  await expect.poll(() => deleteAttempts).toBe(2);
  await expect(
    page.getByText("还没有精选问答条目，先在 AI 问答中提出一个问题"),
  ).toBeVisible();
});

test("mobile keyboard search selection asks on submit without overflow or auto calls", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const askCalls: Array<Record<string, unknown>> = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "便携资料")] },
    searchHandler: async (_payload, route) => {
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: [
            {
              point_id: "p-mobile",
              title: "移动端知识点",
              content: "移动端检索内容",
              score: 0.88,
              content_id: "kb-one-content-0",
              kb_id: kb.id,
              content_title: "便携资料",
            },
          ],
          total: 1,
        },
      });
    },
    askHandler: async (payload, route) => {
      askCalls.push(payload);
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "移动端回答",
            sources: [
              {
                point_id: "p-mobile",
                title: "移动端知识点",
                content: "移动端检索内容",
                score: 0.88,
                content_id: "kb-one-content-0",
                kb_id: kb.id,
                content_title: "便携资料",
              },
            ],
            answer_hit: false,
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  await page
    .locator(".mobile-header")
    .getByRole("button", { name: "打开搜索", exact: true })
    .click();
  await expect(page.getByRole("heading", { name: "搜索", exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  const input = page.getByPlaceholder(/用户访谈方法/);
  await input.fill("移动检索");
  await input.press("Enter");
  const checkbox = page.getByRole("checkbox", { name: "选择资料：便携资料" });
  await expect(checkbox).toBeVisible();
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  const askButton = page.getByRole("button", {
    name: "根据这些资料提问",
    exact: true,
  });
  await askButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".mobile-context strong")).toHaveText("AI 问答");
  await expect(page.locator(".ask-source-scope")).toContainText("便携资料");
  await expect(page.locator(".ask-save-hint")).toContainText("不保存逐轮对话历史");
  await page.screenshot({
    path: testInfo.outputPath("p1-mobile-ask-scope.png"),
    fullPage: true,
    animations: "disabled",
  });
  expect(askCalls.length).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  const questionBox = page.getByRole("textbox", {
    name: "向知识库提问的问题",
  });
  await questionBox.fill("第一行");
  await questionBox.press("Shift+Enter");
  await page.keyboard.type("第二行");
  expect(askCalls.length).toBe(0);
  await questionBox.press("Enter");
  await expect(page.getByText("移动端回答", { exact: true })).toBeVisible();
  expect(askCalls.length).toBe(1);
  expect(askCalls[0].question).toBe("第一行\n第二行");
  expect(askCalls[0].content_ids).toEqual(["kb-one-content-0"]);
  await page.screenshot({
    path: testInfo.outputPath("p1-mobile-ask-answer.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page
    .getByRole("button", { name: "查看引用原文：移动端知识点", exact: true })
    .click();
  const drawer = page.locator(".ant-drawer-content").filter({ hasText: "便携资料" });
  await expect(drawer).toBeVisible();
  await drawer.getByText("展开原始内容", { exact: true }).click();
  await expect(drawer).toContainText("便携资料的原文内容");
  expect(pageErrors).toEqual([]);
});

test("legacy global wiki reuse stays explicitly global and malformed scopes cannot widen", async ({
  page,
}) => {
  const calls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    wikiByKb: {
      global: [
        {
          ...makeWikiEntry(
            kb.id,
            "legacy-global",
            "Legacy global question",
            "Legacy global answer",
          ),
          kb_id: null,
          query_scope: {},
          sources: [
            {
              point_id: "p-global",
              title: "Legacy reference",
              content: "color",
              score: 0.9,
              content_id: "kb-two-content-0",
              kb_id: kbTwo.id,
            },
          ],
        },
        {
          ...makeWikiEntry(
            kb.id,
            "bad-scope",
            "Malformed scope question",
            "Malformed scope answer",
          ),
          kb_id: null,
          query_scope: { kb_ids: [] },
          sources: [],
        },
      ],
    },
    askHandler: async (payload, route) => {
      calls.push(payload);
      await route.fulfill({
        json: {
          data: {
            answer: "answer",
            sources: [],
            wiki_hit: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await page
    .locator(".wiki-view .ant-segmented")
    .getByText("全部知识库", { exact: true })
    .click();
  const globalCard = page
    .locator(".wiki-entry")
    .filter({ hasText: "Legacy global question" });
  await expect(globalCard).toContainText("全部知识库");
  const malformedCard = page
    .locator(".wiki-entry")
    .filter({ hasText: "Malformed scope question" });
  await expect(malformedCard).not.toContainText("全部知识库");
  await expect(malformedCard).toContainText("范围信息不完整");
  await expect(
    malformedCard.getByRole("button", { name: "复用提问", exact: true }),
  ).toBeDisabled();

  await globalCard
    .getByRole("button", { name: "复用提问", exact: true })
    .click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(
    page.getByRole("textbox", { name: "向知识库提问的问题" }),
  ).toHaveValue("Legacy global question");
  await expect(page.locator(".ask-panel")).toContainText("全部知识库");
  expect(calls).toHaveLength(0);
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toEqual({ question: "Legacy global question", top_k: 8 });
});

test("ask labels degraded local excerpt as non-model, blocks candidate tags and retries manually", async ({
  page,
}) => {
  let attempts = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "资料")] },
    askHandler: async (_payload, route) => {
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer:
                "模型不可用，以下为本地检索摘录（未由模型综合）：资料原文摘录",
              sources: [
                {
                  point_id: "p-degraded",
                  title: "资料知识点",
                  content: "资料原文摘录",
                  score: 0.8,
                  content_id: "kb-one-content-0",
                  kb_id: kb.id,
                },
              ],
              answer_source: "rag",
              wiki_hit: false,
              wiki_created: false,
              ask_count: 0,
              wiki_entry_id: "wiki-existing",
              answer_degraded: true,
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
            answer: "模型恢复后的回答",
            sources: [
              {
                point_id: "p-degraded",
                title: "资料知识点",
                content: "资料原文摘录",
                score: 0.8,
                content_id: "kb-one-content-0",
                kb_id: kb.id,
              },
            ],
            answer_source: "rag",
            wiki_hit: false,
            wiki_created: true,
            ask_count: 1,
            wiki_entry_id: "wiki-new",
            answer_degraded: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await page.getByRole("textbox").fill("模型失败问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect(
    page.getByText("非模型回答（本地检索摘录）", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".answer-card")).toContainText("未由模型综合");
  await expect(page.locator(".answer-card")).not.toContainText("根据资料生成");
  await expect(page.locator(".answer-card")).not.toContainText("已保存为候选");
  await expect(page.locator(".answer-card")).not.toContainText("已发布到精选问答");
  const degradedAlert = page.locator(".answer-degraded-alert");
  await expect(degradedAlert).toContainText("模型调用失败");
  await expect(degradedAlert).toContainText("未创建、覆盖或发布精选问答");
  expect(attempts).toBe(1);

  await degradedAlert
    .getByRole("button", { name: "重试提问", exact: true })
    .click();
  await expect(page.getByText("模型恢复后的回答", { exact: true })).toBeVisible();
  await expect(page.getByText("根据资料生成", { exact: true })).toBeVisible();
  await expect(page.getByText("已发布到精选问答", { exact: true })).toBeVisible();
  await expect(page.getByText("已保存为候选", { exact: true })).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("conflicting wiki scope selectors disable reuse and ask again without navigation or requests", async ({
  page,
}) => {
  let askCalls = 0;
  const conflictScope = {
    topic_id: "one-chapter",
    folder_id: "folder-existing",
    kb_ids: [kb.id],
  };
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    folders: [
      {
        id: "folder-existing",
        name: "研究资料",
        position: 0,
        auto_classify: false,
        version: 0,
      },
    ],
    wikiByKb: {
      [kb.id]: [
        {
          ...makeWikiEntry(
            kb.id,
            "conflict-published",
            "Contradictory selector question",
            "Conflict answer",
            true,
          ),
          query_scope: conflictScope,
        },
        {
          ...makeWikiEntry(
            kb.id,
            "conflict-candidate",
            "Contradictory candidate question",
            "Conflict candidate answer",
            false,
          ),
          query_scope: conflictScope,
        },
      ],
    },
    askHandler: async (_payload, route) => {
      askCalls += 1;
      await route.fulfill({
        json: { data: { answer: "unexpected", sources: [], wiki_hit: false } },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  const publishedConflict = page
    .locator(".wiki-entry")
    .filter({ hasText: "Contradictory selector question" });
  const candidateConflict = page
    .locator(".wiki-entry")
    .filter({ hasText: "Contradictory candidate question" });
  await expect(publishedConflict).toContainText("范围信息不完整");
  await expect(candidateConflict).toContainText("范围信息不完整");
  await expect(
    publishedConflict.getByRole("button", { name: "复用提问", exact: true }),
  ).toBeDisabled();
  await expect(
    candidateConflict.getByRole("button", { name: "再次提问", exact: true }),
  ).toBeDisabled();
  await expect(page.locator(".topbar-page")).toHaveText("精选问答");
  expect(askCalls).toBe(0);
});

test("legal wiki scope snapshots restore and submit exact original selectors", async ({
  page,
}) => {
  const calls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    folders: [
      {
        id: "folder-existing",
        name: "研究资料",
        position: 0,
        auto_classify: false,
        version: 0,
      },
    ],
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-parent", "学习"),
        makeTopicNode(kb.id, "topic-child", "复盘", "topic-parent"),
      ],
    },
    wikiByKb: {
      [kb.id]: [
        {
          ...makeWikiEntry(
            kb.id,
            "folder-snapshot",
            "Folder snapshot question",
            "Folder answer",
            true,
          ),
          query_scope: {
            folder_id: "folder-existing",
            kb_ids: [kb.id, kbTwo.id],
            topic_id: null,
            include_descendants: false,
          },
        },
        {
          ...makeWikiEntry(
            kb.id,
            "topic-snapshot",
            "Topic snapshot question",
            "Topic answer",
            true,
          ),
          query_scope: {
            topic_id: "topic-child",
            kb_ids: [kb.id],
            include_descendants: true,
          },
        },
        {
          ...makeWikiEntry(
            kb.id,
            "selected-snapshot",
            "Selected snapshot question",
            "Selected answer",
            true,
          ),
          query_scope: {
            content_ids: ["kb-one-content-0"],
            kb_ids: [kb.id],
            folder_id: null,
            topic_id: null,
            include_descendants: false,
          },
          sources: [
            {
              point_id: "p-selected",
              title: "配色知识点",
              content: "配色知识内容",
              score: 0.9,
              content_id: "kb-one-content-0",
              kb_id: kb.id,
              content_title: "配色资料",
            },
          ],
        },
      ],
      [kbTwo.id]: [
        {
          ...makeWikiEntry(
            kbTwo.id,
            "single-library",
            "Single library question",
            "Single answer",
            true,
          ),
          query_scope: {},
        },
      ],
    },
    askHandler: async (payload, route) => {
      calls.push(payload);
      await route.fulfill({
        json: { data: { answer: "answer", sources: [], wiki_hit: false } },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  const folderCard = page
    .locator(".wiki-entry")
    .filter({ hasText: "Folder snapshot question" });
  await expect(folderCard).toContainText("搜索整个文件夹：研究资料");
  const topicCard = page
    .locator(".wiki-entry")
    .filter({ hasText: "Topic snapshot question" });
  await expect(topicCard).toContainText("当前章节及子章节");
  const selectedCard = page
    .locator(".wiki-entry")
    .filter({ hasText: "Selected snapshot question" });
  await expect(selectedCard).toContainText("所选资料范围（1 份资料）");

  const submitReuse = async (cardText: string) => {
    const before = calls.length;
    await page
      .locator(".wiki-entry")
      .filter({ hasText: cardText })
      .getByRole("button", { name: "复用提问", exact: true })
      .click();
    await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
    await expect(
      page.getByRole("textbox", { name: "向知识库提问的问题" }),
    ).toHaveValue(cardText);
    expect(calls.length).toBe(before);
    await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
    await expect.poll(() => calls.length).toBe(before + 1);
    expect(calls[before]).toBeTruthy();
    await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
    await expect(page.locator(".wiki-view")).toBeVisible();
  };

  await submitReuse("Folder snapshot question");
  expect(calls[0]).toEqual({
    question: "Folder snapshot question",
    folder_id: "folder-existing",
    top_k: 8,
  });

  await submitReuse("Topic snapshot question");
  expect(calls[1]).toEqual({
    question: "Topic snapshot question",
    kb_id: kb.id,
    topic_id: "topic-child",
    top_k: 8,
  });

  await submitReuse("Selected snapshot question");
  expect(calls[2]).toEqual({
    question: "Selected snapshot question",
    content_ids: ["kb-one-content-0"],
    top_k: 8,
  });

  await page
    .locator(".wiki-view .ant-segmented")
    .getByText("全部知识库", { exact: true })
    .click();
  const singleCard = page
    .locator(".wiki-entry")
    .filter({ hasText: "Single library question" });
  await expect(singleCard).toContainText("来源库：绘画知识库");
  await singleCard
    .getByRole("button", { name: "复用提问", exact: true })
    .click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(
    page.getByRole("textbox", { name: "向知识库提问的问题" }),
  ).toHaveValue("Single library question");
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  expect(calls.length).toBe(3);
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => calls.length).toBe(4);
  expect(calls[3]).toEqual({
    question: "Single library question",
    kb_id: kbTwo.id,
    top_k: 8,
  });
});

test("invalidated wiki entries are counted, clearly marked and only re-ask after explicit submit", async ({
  page,
}, testInfo) => {
  const askCalls: Array<Record<string, unknown>> = [];
  const candidateSource = {
    point_id: "p-cand",
    title: "候选知识点",
    content: "候选知识内容",
    score: 0.8,
    content_id: "kb-one-content-0",
    kb_id: kb.id,
    content_title: "失效资料",
  };
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    folders: [
      {
        id: "folder-existing",
        name: "研究资料",
        position: 0,
        auto_classify: false,
        version: 0,
      },
    ],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "失效资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-one", "配色章节")],
    },
    jobsByKb: {},
    wikiByKb: {
      [kb.id]: [
        {
          ...makeWikiEntry(kb.id, "wiki-invalid", "失效问题", "", false),
          answer: null,
          ask_count: 5,
          query_scope: {
            kb_ids: [kb.id],
            topic_id: "topic-one",
            include_descendants: true,
          },
          sources: [],
        },
        {
          ...makeWikiEntry(kb.id, "wiki-cand", "候选问题", "候选答案", false),
          ask_count: 2,
          query_scope: {
            kb_ids: [kb.id],
            content_ids: ["kb-one-content-0"],
            topic_id: null,
            folder_id: null,
            include_descendants: false,
          },
          sources: [candidateSource],
        },
        {
          ...makeWikiEntry(kb.id, "wiki-pub", "已发布问题", "已发布答案", true),
          ask_count: 6,
          query_scope: {
            kb_ids: [kb.id, kbTwo.id],
            folder_id: "folder-existing",
            topic_id: null,
            include_descendants: false,
          },
          sources: [
            {
              ...candidateSource,
              point_id: "p-pub",
              title: "已发布知识点",
              kb_id: kbTwo.id,
              content_id: "kb-two-content-0",
              content_title: "绘画资料",
            },
          ],
        },
      ],
    },
    askHandler: async (payload, route) => {
      askCalls.push(structuredClone(payload as Record<string, unknown>));
      if (payload.question === "失效问题") {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "重新生成的回答",
              sources: [candidateSource],
              answer_source: "rag",
              wiki_hit: false,
              wiki_created: true,
              ask_count: 6,
              wiki_entry_id: "wiki-invalid",
              answer_degraded: false,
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
            answer: "新的候选回答",
            sources: [candidateSource],
            answer_source: "rag",
            wiki_hit: false,
            wiki_created: false,
            ask_count: 3,
            wiki_entry_id: "wiki-cand",
            answer_degraded: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  const filterRow = page.locator(".wiki-filter-row");
  await expect(filterRow).toContainText("共 3 条：候选 1 · 已发布 1 · 已失效 1");
  const invalidCard = page.locator(".wiki-entry").filter({ hasText: "失效问题" });
  const candidateCard = page.locator(".wiki-entry").filter({ hasText: "候选问题" });
  const publishedCard = page.locator(".wiki-entry").filter({ hasText: "已发布问题" });
  await expect(invalidCard.getByText("已失效", { exact: true })).toBeVisible();
  await expect(invalidCard).toContainText("提问 5 次");
  await expect(invalidCard).toContainText("当前章节及子章节");
  await expect(invalidCard.locator(".wiki-invalidated-alert")).toContainText(
    "旧答案已失效",
  );
  await expect(invalidCard.locator(".wiki-invalidated-alert")).toContainText(
    "不再被复用或导出",
  );
  await expect(invalidCard).toContainText("旧答案已失效，需重新提问生成。");
  await expect(
    invalidCard.getByRole("button", {
      name: "旧答案已失效，重新回答前不能发布",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    invalidCard.getByRole("button", { name: "编辑", exact: true }),
  ).toBeDisabled();
  await expect(
    invalidCard.getByRole("button", { name: "再次提问", exact: true }),
  ).toBeEnabled();
  await expect(
    candidateCard.getByRole("button", { name: "发布", exact: true }),
  ).toBeEnabled();
  await expect(
    publishedCard.getByRole("button", { name: "取消发布", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath("wiki-invalidated-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });

  const scopeSelect = page.getByRole("combobox", { name: "精选问答范围类型" });
  await scopeSelect.press("ArrowDown");
  await page.getByTitle("当前章节及子章节", { exact: true }).click();
  await expect(filterRow).toContainText("共 1 条：候选 0 · 已发布 0 · 已失效 1");
  await expect(invalidCard).toBeVisible();
  await expect(candidateCard).toHaveCount(0);
  await expect(publishedCard).toHaveCount(0);

  await invalidCard
    .getByRole("button", { name: "再次提问", exact: true })
    .click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  const questionBox = page.getByRole("textbox", {
    name: "向知识库提问的问题",
  });
  await expect(questionBox).toHaveValue("失效问题");
  await expect(page.locator(".query-scope-picker")).toContainText(
    "当前章节及子章节",
  );
  await expect(page.locator(".query-scope-picker")).toContainText("配色章节");
  expect(askCalls).toHaveLength(0);
  await page
    .getByRole("button", { name: "向知识库提问", exact: true })
    .click();
  await expect.poll(() => askCalls.length).toBe(1);
  expect(askCalls[0]).toEqual({
    question: "失效问题",
    kb_id: kb.id,
    topic_id: "topic-one",
    top_k: 8,
  });
  const answerCard = page.locator(".answer-card");
  await expect(answerCard).toContainText("重新生成的回答");
  await expect(answerCard.getByText("本次回答", { exact: true })).toBeVisible();
  await expect(
    answerCard.getByText("已发布到精选问答", { exact: true }),
  ).toBeVisible();
  await expect(answerCard).not.toContainText("已复用已发布答案");

  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await expect(filterRow).toContainText("共 3 条：候选 1 · 已发布 1 · 已失效 1");
  await candidateCard
    .getByRole("button", { name: "再次提问", exact: true })
    .click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(questionBox).toHaveValue("候选问题");
  await expect(page.locator(".ask-source-scope")).toContainText("失效资料");
  expect(askCalls).toHaveLength(1);
  await page
    .getByRole("button", { name: "向知识库提问", exact: true })
    .click();
  await expect.poll(() => askCalls.length).toBe(2);
  expect(askCalls[1]).toEqual({
    question: "候选问题",
    content_ids: ["kb-one-content-0"],
    top_k: 8,
  });
  await expect(answerCard).toContainText("新的候选回答");
  await expect(answerCard.getByText("本次回答", { exact: true })).toBeVisible();
  await expect(answerCard.getByText("已保存为候选", { exact: true })).toBeVisible();
});

test("re-asking invalidated wiki entries with missing targets never widens until explicit choice", async ({
  page,
}) => {
  const askCalls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    folders: [],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "现有一份资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-existing", "现存章节")],
    },
    jobsByKb: {},
    wikiByKb: {
      [kb.id]: [
        {
          ...makeWikiEntry(kb.id, "wiki-missing-topic", "失效章节问题", "", false),
          answer: null,
          ask_count: 5,
          query_scope: {
            kb_ids: [kb.id],
            topic_id: "topic-removed",
            include_descendants: true,
          },
          sources: [],
        },
        {
          ...makeWikiEntry(kb.id, "wiki-missing-folder", "失效文件夹问题", "", false),
          answer: null,
          ask_count: 4,
          query_scope: {
            kb_ids: [kb.id],
            folder_id: "folder-removed",
            topic_id: null,
            include_descendants: false,
          },
          sources: [],
        },
      ],
    },
    askHandler: async (payload, route) => {
      askCalls.push(structuredClone(payload as Record<string, unknown>));
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "重新生成的回答",
            sources: [],
            answer_source: "rag",
            wiki_hit: false,
            wiki_created: true,
            ask_count: 6,
            answer_degraded: false,
          },
        },
      });
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  const filterRow = page.locator(".wiki-filter-row");
  await expect(filterRow).toContainText("共 2 条：候选 0 · 已发布 0 · 已失效 2");
  const topicCard = page.locator(".wiki-entry").filter({ hasText: "失效章节问题" });
  const folderCard = page.locator(".wiki-entry").filter({ hasText: "失效文件夹问题" });

  await topicCard.getByRole("button", { name: "再次提问", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  const questionBox = page.getByRole("textbox", {
    name: "向知识库提问的问题",
  });
  await expect(questionBox).toHaveValue("失效章节问题");
  const topicNotice = page.locator(".ask-topic-notice").filter({ hasText: "目标章节已失效" });
  await expect(topicNotice).toBeVisible();
  await expect(topicNotice).toContainText("不会自动扩大范围");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  expect(askCalls).toHaveLength(0);
  await expect(topicNotice).toBeVisible();
  await expect(page.locator(".query-scope-picker")).toContainText("当前章节及子章节");
  await topicNotice
    .getByRole("button", { name: "改用当前知识库范围", exact: true })
    .click();
  await expect(page.locator(".query-scope-picker")).toContainText("当前知识库");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(1);
  expect(askCalls[0]).toEqual({
    question: "失效章节问题",
    kb_id: kb.id,
    top_k: 8,
  });

  await sidebar.getByRole("button", { name: "精选问答", exact: true }).click();
  await expect(filterRow).toContainText("共 2 条：候选 0 · 已发布 0 · 已失效 2");
  await folderCard.getByRole("button", { name: "再次提问", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(questionBox).toHaveValue("失效文件夹问题");
  const folderNotice = page.locator(".ask-scope-notice").filter({ hasText: "目标文件夹已失效" });
  await expect(folderNotice).toBeVisible();
  await expect(folderNotice).toContainText("不会自动改用当前知识库或其他范围");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  expect(askCalls).toHaveLength(1);
  await expect(page.locator(".query-scope-picker")).toContainText("搜索整个文件夹");
  await folderNotice
    .getByRole("button", { name: "改用当前知识库范围", exact: true })
    .click();
  await expect(page.locator(".query-scope-picker")).toContainText("当前知识库");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(2);
  expect(askCalls[1]).toEqual({
    question: "失效文件夹问题",
    kb_id: kb.id,
    top_k: 8,
  });
});

test("overview and materials compact the first screen on short desktop without overflow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1100, height: 600 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, "短屏资料一"),
        makeMockContent(kb.id, 1, "短屏资料二"),
      ],
    },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-one", "学习方法"),
        makeTopicNode(kb.id, "topic-child", "复盘", "topic-one"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 4 },
    jobsByKb: { [kb.id]: [] },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  await expect(page.locator(".workflow-guide")).not.toHaveClass(/is-loading/);
  const heroBox = await page.locator(".overview-hero").boundingBox();
  expect(heroBox?.height || 0).toBeLessThanOrEqual(120);
  const heroActionsBox = await page
    .locator(".overview-hero-actions")
    .boundingBox();
  expect((heroActionsBox?.y || 0) + (heroActionsBox?.height || 0)).toBeLessThanOrEqual(
    600,
  );
  const statBox = await page.locator(".stat-card").first().boundingBox();
  expect(statBox?.height || 0).toBeLessThanOrEqual(100);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p2-overview-short.png"),
    fullPage: false,
    animations: "disabled",
  });

  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText("共 2 份资料", { exact: false })).toBeVisible();
  for (const locator of [
    page.getByRole("textbox", { name: "在当前知识库中筛选" }),
    page.getByRole("combobox", { name: "章节筛选" }),
    page.getByRole("button", { name: "筛选", exact: true }),
    page.getByRole("combobox", { name: "内容排序" }),
    page.getByRole("button", { name: "列表视图", exact: true }),
    page.getByRole("button", { name: "卡片视图", exact: true }),
  ]) {
    await expect(locator).toBeVisible();
  }
  await expect(page.getByRole("combobox", { name: "整理状态" })).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "内容来源" })).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p2-materials-short.png"),
    fullPage: false,
    animations: "disabled",
  });
});

test("materials list shows metadata and filter panel chips are removable", async ({
  page,
}, testInfo) => {
  const longTitle =
    "这是一个用于检查长标题省略与高密度列表展示的超长资料标题示例";
  const contentRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      request.url().includes("/api/v1/contents?") &&
      request.url().includes("page_size=8")
    ) {
      contentRequests.push(request.url());
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        {
          ...makeMockContent(kb.id, 0, longTitle),
          collection_topic_id: "topic-one",
        },
        {
          ...makeMockContent(kb.id, 1, "图片失败资料", "failed", null),
          source_type: "image",
          collection_topic_id: "topic-child",
        },
        {
          ...makeMockContent(kb.id, 2, "链接整理中资料", "pending", null),
          source_type: "url",
          collection_topic_id: null,
        },
        {
          ...makeMockContent(kb.id, 3, "已合并文本资料"),
          collection_topic_id: "topic-one",
          merge_status: "merged",
        },
      ],
    },
    nodesByKb: {
      [kb.id]: [
        makeTopicNode(kb.id, "topic-one", "学习方法"),
        makeTopicNode(kb.id, "topic-child", "复盘", "topic-one"),
      ],
    },
    knowledgePointsByKb: { [kb.id]: 4 },
    jobsByKb: { [kb.id]: [] },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText("共 3 份资料", { exact: false })).toBeVisible();
  await expect(page.locator(".materials-list")).toBeVisible();
  await expect(page.locator(".content-card")).toHaveCount(0);
  const head = page.locator(".materials-list-head");
  for (const label of ["名称", "所属章节", "来源", "状态", "时间"]) {
    await expect(head).toContainText(label);
  }
  const longRow = page.locator(".material-row").filter({ hasText: longTitle });
  await expect(longRow).toContainText("学习方法");
  await expect(longRow).toContainText("文本");
  await expect(longRow).toContainText("已整理");
  await expect(longRow.locator(".material-date")).not.toHaveText("");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("p2-materials-list.png"),
    fullPage: false,
    animations: "disabled",
  });

  await page.getByRole("button", { name: "筛选", exact: true }).click();
  const panel = page.locator("#materials-filter-panel");
  await expect(panel).toBeVisible();
  await page.getByRole("combobox", { name: "内容来源" }).press("ArrowDown");
  await page.getByTitle("图片", { exact: true }).click();
  await page.getByRole("combobox", { name: "整理状态" }).press("ArrowDown");
  await page.getByTitle("整理失败", { exact: true }).click();
  await page.getByText("显示已合并内容", { exact: true }).click();
  await page.getByRole("button", { name: /完\s*成/ }).click();
  const chips = page.locator(".active-filter-chips");
  await expect(chips).toContainText("来源：图片");
  await expect(chips).toContainText("状态：整理失败");
  await expect(chips).toContainText("显示已合并内容");
  await expect(page.getByText("图片失败资料", { exact: true })).toBeVisible();
  await expect(page.getByText(longTitle, { exact: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "筛选", exact: true }),
  ).toContainText("3");
  expect(
    contentRequests.some(
      (url) =>
        url.includes("source_type=image") &&
        url.includes("status=failed") &&
        url.includes("include_merged=true"),
    ),
  ).toBe(true);

  await page
    .getByRole("button", { name: "移除筛选：显示已合并内容", exact: true })
    .click();
  await expect(chips).not.toContainText("显示已合并内容");
  await page
    .getByRole("button", { name: "移除筛选：来源：图片", exact: true })
    .click();
  await expect(chips).not.toContainText("来源：图片");
  await expect(chips).toContainText("状态：整理失败");
  await page
    .getByRole("button", { name: "移除筛选：状态：整理失败", exact: true })
    .click();
  await expect(page.locator(".active-filter-chips")).toHaveCount(0);
  await expect(page.getByText(longTitle, { exact: true })).toBeVisible();
  expect(
    contentRequests.some((url) => url.includes("source_type=all")),
  ).toBe(false);
});

test("materials card view keeps query state and handles trusted images, fallback and long titles", async ({
  page,
}, testInfo) => {
  const localSvg =
    "<svg xmlns='http://www.w3.org/2000/svg' width='120' height='80'><rect width='120' height='80' fill='#b3c9b8'/></svg>";
  const longTitle =
    "检索资料 11 用于检查卡片长标题换行和摘要显示的特别特别长的资料名称示例";
  const items = Array.from({ length: 12 }, (_, index) => {
    const item = {
      ...makeMockContent(
        kb.id,
        index,
        index === 11
          ? longTitle
          : `检索资料 ${String(index).padStart(2, "0")}`,
        "processed",
        `第 ${index + 1} 份资料的摘要内容。`,
      ),
      collection_topic_id: "topic-one",
    };
    if (index === 8) item.metadata = { thumbnail_url: "/local-cover.svg" };
    if (index === 9) {
      item.metadata = {
        thumbnail_url: "https://p2-preview.invalid/broken",
        image_url: "//p2-preview.invalid/protocol-relative.png",
        cover_url: "not a valid url",
      };
    }
    if (index === 10) item.metadata = { thumbnail_url: "/missing-cover.png" };
    return item;
  });
  const contentRequests: string[] = [];
  const externalRequests: string[] = [];
  const imageRequests: string[] = [];
  let localCoverRequests = 0;
  let missingCoverRequests = 0;
  page.on("request", (request) => {
    if (
      request.method() === "GET" &&
      request.url().includes("/api/v1/contents?") &&
      request.url().includes("page_size=8")
    ) {
      contentRequests.push(request.url());
    }
    if (request.resourceType() === "image") imageRequests.push(request.url());
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: items },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-one", "学习方法")],
    },
    knowledgePointsByKb: { [kb.id]: 12 },
    jobsByKb: { [kb.id]: [] },
  });
  await page.route(
    /^https?:\/\/(?!127\.0\.0\.1(?::\d+)?\/|localhost(?::\d+)?\/)/,
    async (route) => {
      externalRequests.push(route.request().url());
      await route.fulfill({ status: 404, body: "" });
    },
  );
  await page.route("**/local-cover.svg", async (route) => {
    localCoverRequests += 1;
    await route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: localSvg,
    });
  });
  await page.route("**/missing-cover.png", async (route) => {
    missingCoverRequests += 1;
    await route.fulfill({ status: 404, body: "" });
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText("共 12 份资料", { exact: false })).toBeVisible();
  const search = page.getByRole("textbox", { name: "在当前知识库中筛选" });
  await search.fill("检索资料");
  await page.getByRole("combobox", { name: "章节筛选" }).press("ArrowDown");
  await page.getByTitle("学习方法（含子章节）", { exact: true }).click();
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await page.getByRole("combobox", { name: "内容来源" }).press("ArrowDown");
  await page.getByTitle("文本", { exact: true }).click();
  await page.getByRole("combobox", { name: "整理状态" }).press("ArrowDown");
  await page.getByTitle("已整理", { exact: true }).click();
  await page.getByRole("button", { name: /完\s*成/ }).click();
  await page.getByRole("combobox", { name: "内容排序" }).press("ArrowDown");
  await page.getByTitle("按标题排序", { exact: true }).click();
  await expect(page.locator(".active-filter-chips")).toContainText("关键词：检索资料");
  await expect(page.locator(".active-filter-chips")).toContainText("章节：学习方法");
  await page.locator(".ant-pagination-item-2").click();
  await expect(page.getByText("检索资料 08", { exact: true })).toBeVisible();
  await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
  const requestsBeforeToggle = contentRequests.length;
  const lastUrlBeforeToggle = contentRequests[contentRequests.length - 1];

  await page.getByRole("button", { name: "卡片视图", exact: true }).click();
  await expect(page.locator(".content-grid")).toBeVisible();
  await expect(page.locator(".content-card")).toHaveCount(4);
  await expect(search).toHaveValue("检索资料");
  await expect(page.locator(".active-filter-chips")).toContainText("来源：文本");
  await expect(page.locator(".active-filter-chips")).toContainText("状态：已整理");
  await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
  expect(contentRequests.length).toBe(requestsBeforeToggle);
  expect(contentRequests[contentRequests.length - 1]).toBe(lastUrlBeforeToggle);
  await expect
    .poll(() => page.locator(".content-card-image img").count())
    .toBe(1);
  expect(localCoverRequests).toBe(1);
  await expect.poll(() => missingCoverRequests).toBe(1);
  const pageOrigin = new URL(page.url()).origin;
  expect(externalRequests).toEqual([]);
  expect(imageRequests.length).toBeGreaterThan(0);
  expect(
    imageRequests.every((url) => new URL(url).origin === pageOrigin),
  ).toBe(true);
  expect(
    await page
      .locator(".content-card-image img")
      .evaluate((element) => (element as HTMLImageElement).complete),
  ).toBe(true);
  const safeCard = page
    .locator(".content-card")
    .filter({ hasText: "检索资料 08" });
  await expect(safeCard.locator(".content-card-image img")).toHaveCount(1);
  const externalCard = page
    .locator(".content-card")
    .filter({ hasText: "检索资料 09" });
  await expect(externalCard.locator("img")).toHaveCount(0);
  await expect(externalCard.locator(".content-source-icon")).toBeVisible();
  const brokenCard = page
    .locator(".content-card")
    .filter({ hasText: "检索资料 10" });
  await expect(brokenCard.locator("img")).toHaveCount(0);
  await expect(brokenCard.locator(".content-source-icon")).toBeVisible();
  await expect(
    page.locator(".content-card").filter({ hasText: longTitle }),
  ).toContainText("第 12 份资料的摘要内容。");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("p2-materials-card-view.png"),
    fullPage: false,
    animations: "disabled",
  });

  await page.getByRole("button", { name: "列表视图", exact: true }).click();
  await expect(page.locator(".materials-list")).toBeVisible();
  await expect(search).toHaveValue("检索资料");
  await expect(page.locator(".active-filter-chips")).toContainText("章节：学习方法");
  await expect(page.locator(".ant-pagination-item-active")).toHaveText("2");
  expect(contentRequests.length).toBe(requestsBeforeToggle);
});

test("materials delayed cross-library responses and failure retry are isolated", async ({
  page,
}) => {
  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  let gateStarted = false;
  let failNextB = false;
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") nonGetRequests.push(request.url());
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "A资料")],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 1 },
    jobsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    intercept: async ({ path, method, url, route, respond, kbId }) => {
      if (
        path !== "/contents" ||
        method !== "GET" ||
        url.searchParams.get("page_size") !== "8"
      ) {
        return "continue";
      }
      if (kbId === kb.id && !gateStarted) {
        gateStarted = true;
        await gateA;
        await respond([makeMockContent(kb.id, 9, "迟到A资料")], 1);
        return "handled";
      }
      if (kbId === kbTwo.id && failNextB) {
        failNextB = false;
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "资料服务暂不可用", data: null },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect.poll(() => gateStarted).toBe(true);
  await switchLibrary(page, kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.getByText("B资料", { exact: true })).toBeVisible();
  releaseA();
  await page.waitForTimeout(150);
  await expect(page.getByText("迟到A资料", { exact: true })).toHaveCount(0);
  await expect(page.getByText("B资料", { exact: true })).toBeVisible();

  failNextB = true;
  await page
    .getByRole("textbox", { name: "在当前知识库中筛选" })
    .fill("B");
  const alert = page.locator(".materials-view .ant-alert");
  await expect(alert).toContainText("资料服务暂不可用");
  await alert.getByRole("button", { name: /重\s*试/ }).click();
  await expect(page.getByText("B资料", { exact: true })).toBeVisible();
  await expect(page.locator(".materials-view .ant-alert")).toHaveCount(0);
  expect(
    nonGetRequests.filter(
      (url) =>
        url.includes("/organization/") ||
        url.includes("/templates/preview") ||
        url.includes("/llm/test") ||
        url.includes("/points/ask") ||
        (url.includes("/contents/") && url.includes("/process")),
    ),
  ).toEqual([]);
});

test("materials mobile keyboard filters, view toggle, empty search and add action avoid overflow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const longTitle =
    "手机窄屏下也需要完整换行展示的超长资料标题名称示例";
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") nonGetRequests.push(request.url());
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(kb.id, 0, longTitle),
        makeMockContent(kb.id, 1, "手机失败资料", "failed", null),
      ],
    },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-one", "学习方法")],
    },
    knowledgePointsByKb: { [kb.id]: 2 },
    jobsByKb: { [kb.id]: [] },
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText(longTitle, { exact: true })).toBeVisible();
  await expect(page.getByText("手机失败资料", { exact: true })).toBeVisible();
  const filterButton = page.getByRole("button", { name: "筛选", exact: true });
  await filterButton.focus();
  await page.keyboard.press("Enter");
  await expect(filterButton).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#materials-filter-panel")).toBeVisible();
  await page.getByRole("combobox", { name: "整理状态" }).press("ArrowDown");
  await page.getByTitle("整理失败", { exact: true }).click();
  const doneButton = page.getByRole("button", { name: /完\s*成/ });
  await doneButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#materials-filter-panel")).toHaveCount(0);
  await expect(page.locator(".active-filter-chips")).toContainText("状态：整理失败");
  await expect(page.getByText("手机失败资料", { exact: true })).toBeVisible();
  await expect(page.getByText(longTitle, { exact: true })).toHaveCount(0);
  const removeChip = page.getByRole("button", {
    name: "移除筛选：状态：整理失败",
    exact: true,
  });
  await removeChip.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".active-filter-chips")).toHaveCount(0);
  await expect(page.getByText(longTitle, { exact: true })).toBeVisible();

  const cardButton = page.getByRole("button", { name: "卡片视图", exact: true });
  await cardButton.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".content-grid")).toBeVisible();
  await expect(cardButton).toHaveAttribute("aria-pressed", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  const listButton = page.getByRole("button", { name: "列表视图", exact: true });
  await listButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".materials-list")).toBeVisible();

  const search = page.getByRole("textbox", { name: "在当前知识库中筛选" });
  await search.fill("不存在的检索词");
  await expect(page.getByText("没有符合筛选的资料")).toBeVisible();
  await page
    .locator(".content-empty")
    .getByRole("button", { name: "清除筛选", exact: true })
    .click();
  await expect(search).toHaveValue("");
  await expect(page.getByText(longTitle, { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: testInfo.outputPath("p2-materials-mobile.png"),
    fullPage: false,
    animations: "disabled",
  });
  expect(
    nonGetRequests.filter(
      (url) =>
        url.includes("/organization/") ||
        url.includes("/templates/preview") ||
        url.includes("/llm/test") ||
        url.includes("/points/ask") ||
        (url.includes("/contents/") && url.includes("/process")),
    ),
  ).toEqual([]);
});

test("materials empty library keeps add action and first-layer controls without overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText("共 0 份资料", { exact: false })).toBeVisible();
  await expect(page.getByText("这里还空着，收进第一份资料吧")).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "在当前知识库中筛选" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "筛选", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "卡片视图", exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page
    .locator(".content-empty")
    .getByRole("button", { name: "添加资料", exact: true })
    .click();
  await expect(page.locator(".ant-drawer-content")).toContainText("资料标题");
});

test("materials filter keyboard focus returns to trigger and adjacent chips at 320px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(request.url());
  });
  await mockP0Workspace(page, {
    kbs: [kb, kbTwo],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(
          kb.id,
          0,
          "较长标题用来检查三百二十像素显示完整内容",
        ),
        makeMockContent(kb.id, 1, "只有这条失败", "failed", null),
      ],
      [kbTwo.id]: [],
    },
    knowledgePointsByKb: { [kb.id]: 2, [kbTwo.id]: 0 },
    jobsByKb: { [kb.id]: [], [kbTwo.id]: [] },
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "我的资料", exact: true }).click();
  await expect(page.getByText("只有这条失败", { exact: true })).toBeVisible();
  const filter = page.getByRole("button", { name: "筛选", exact: true });
  const panel = page.locator("#materials-filter-panel");
  await filter.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  const status = page.getByRole("combobox", { name: "整理状态" });
  await status.focus();
  await page.keyboard.press("ArrowDown");
  for (let index = 0; index < 4; index += 1) {
    await page.keyboard.press("ArrowDown");
  }
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", {
      name: "移除筛选：状态：整理失败",
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("combobox", { name: "内容来源" }).press("ArrowDown");
  await page.getByTitle("文本", { exact: true }).click();
  await expect(panel).toBeVisible();
  const done = page.getByRole("button", { name: /完\s*成/ });
  await done.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toHaveCount(0);
  await expect(filter).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "内容排序" })).toBeFocused();

  await filter.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await page.getByRole("combobox", { name: "整理状态" }).focus();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(filter).toBeFocused();

  const removeSource = page.getByRole("button", {
    name: "移除筛选：来源：文本",
    exact: true,
  });
  const removeStatus = page.getByRole("button", {
    name: "移除筛选：状态：整理失败",
    exact: true,
  });
  await expect(removeSource).toBeVisible();
  await expect(removeStatus).toBeVisible();
  await removeSource.focus();
  await page.keyboard.press("Enter");
  await expect(removeSource).toHaveCount(0);
  await expect(removeStatus).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "清除全部", exact: true }),
  ).toBeFocused();
  await removeStatus.focus();
  await page.keyboard.press("Enter");
  await expect(removeStatus).toHaveCount(0);
  await expect(filter).toBeFocused();

  await filter.press("Enter");
  await page.getByRole("combobox", { name: "整理状态" }).press("ArrowDown");
  await page.getByTitle("整理失败", { exact: true }).click();
  await page.getByRole("button", { name: /完\s*成/ }).click();
  await expect(filter).toBeFocused();
  const clearAll = page.getByRole("button", { name: "清除全部", exact: true });
  await clearAll.focus();
  await page.keyboard.press("Enter");
  await expect(clearAll).toHaveCount(0);
  await expect(filter).toBeFocused();

  const search = page.getByRole("textbox", { name: "在当前知识库中筛选" });
  await search.fill("没有的筛选词");
  await expect(page.getByText("没有符合筛选的资料")).toBeVisible();
  const clearEmpty = page
    .locator(".content-empty")
    .getByRole("button", { name: "清除筛选", exact: true });
  await clearEmpty.focus();
  await page.keyboard.press("Enter");
  await expect(search).toHaveValue("");
  await expect(filter).toBeFocused();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(321);

  await page.getByRole("button", { name: "打开侧栏" }).click();
  await switchLibrary(page, kbTwo.name);
  await expect(page.getByText("这里还空着，收进第一份资料吧")).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(321);
  expect(writes).toEqual([]);
});

test("template presets and custom fields generate stable unique field names", async ({
  page,
}, testInfo) => {
  const templates: Array<Record<string, unknown>> = [];
  const createPayloads: Array<Record<string, unknown>> = [];
  const updatePayloads: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        const saved = {
          id: `tpl-created-${templates.length + 1}`,
          user_id: "user-one",
          ...body,
          created_at: stamp,
          updated_at: stamp,
        };
        templates.unshift(saved);
        await respond(saved);
        return "handled";
      }
      const templateId = path.match(/^\/templates\/([^/]+)$/)?.[1];
      if (templateId && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        updatePayloads.push(body);
        const index = templates.findIndex((item) => item.id === templateId);
        templates[index] = { ...templates[index], ...body, updated_at: stamp };
        await respond(templates[index]);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toBeVisible();
  await expect(dialog.locator("#template-advanced-fields")).toHaveCount(0);
  await expect(dialog.locator(".template-field-row")).toHaveCount(2);
  const presetGroup = dialog.getByRole("group", { name: "论文阅读常用提取项" });
  for (const label of ["研究背景", "研究方法", "实验结果", "创新点", "局限"]) {
    await expect(
      presetGroup.getByRole("checkbox", { name: label, exact: true }),
    ).toBeVisible();
  }
  const backgroundPreset = presetGroup.getByRole("checkbox", {
    name: "研究背景",
    exact: true,
  });
  await backgroundPreset.focus();
  await page.keyboard.press("Space");
  await expect(backgroundPreset).toBeChecked();
  await expect(dialog.locator(".template-field-row")).toHaveCount(3);
  await expect(
    dialog.locator(".template-field-row").nth(2).locator("input"),
  ).toHaveValue("研究背景");
  await backgroundPreset.focus();
  await page.keyboard.press("Space");
  await expect(backgroundPreset).not.toBeChecked();
  await expect(dialog.locator(".template-field-row")).toHaveCount(2);
  await backgroundPreset.focus();
  await page.keyboard.press("Space");
  await expect(dialog.locator(".template-field-row")).toHaveCount(3);

  await dialog.locator("#name").fill("论文阅读模板");
  const addButton = dialog.getByRole("button", {
    name: "添加字段",
    exact: true,
  });
  await addButton.click();
  await addButton.click();
  await expect(dialog.locator(".template-field-row")).toHaveCount(5);
  await dialog.locator("#fields_3_label").fill("研究背景");
  await dialog.locator("#fields_4_label").fill("核心知识点");
  await dialog.locator("#fields_0_label").fill("内容摘要（改）");
  const moveUpButton = dialog.getByRole("button", {
    name: "上移字段 5",
    exact: true,
  });
  await moveUpButton.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.locator(".template-preview")).toContainText("研究背景");
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => createPayloads.length).toBe(1);
  await expect(dialog).toHaveCount(0);
  const createdFields = createPayloads[0].fields as Array<{
    name: string;
    label: string;
    required: boolean;
    max_length: number | null;
  }>;
  expect(createdFields.map((field) => field.label)).toEqual([
    "内容摘要（改）",
    "核心知识点",
    "研究背景",
    "核心知识点",
    "研究背景",
  ]);
  expect(createdFields.map((field) => field.name)).toEqual([
    "summary",
    "points",
    "research_background",
    "field_2",
    "field_1",
  ]);
  expect(new Set(createdFields.map((field) => field.name)).size).toBe(5);
  expect(
    createdFields.every((field) =>
      /^[a-zA-Z][a-zA-Z0-9_]*$/.test(field.name),
    ),
  ).toBe(true);

  const card = page.locator(".template-card").filter({ hasText: "论文阅读模板" });
  await card
    .getByRole("button", { name: "编辑模板：论文阅读模板", exact: true })
    .click();
  const reopened = page.getByRole("dialog");
  await expect(reopened.locator(".template-field-row")).toHaveCount(5);
  await reopened
    .getByRole("button", { name: /高级编辑/ })
    .focus();
  await page.keyboard.press("Enter");
  const advancedPanel = reopened.locator("#template-advanced-fields");
  await expect(advancedPanel).toBeVisible();
  await expect(reopened.locator("#fields_0_name")).toHaveValue("summary");
  await expect(reopened.locator("#fields_2_name")).toHaveValue(
    "research_background",
  );
  await expect(reopened.locator("#fields_3_name")).toHaveValue("field_2");
  await expect(reopened.locator("#fields_4_name")).toHaveValue("field_1");
  await expect(reopened.locator("#fields_4_name")).toHaveAttribute(
    "readonly",
    "",
  );
  await reopened
    .locator("#fields_4_label")
    .fill("研究背景与问题");
  await reopened
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => updatePayloads.length).toBe(1);
  const updatedFields = updatePayloads[0].fields as Array<{
    name: string;
    label: string;
  }>;
  expect(updatedFields.map((field) => field.name)).toEqual([
    "summary",
    "points",
    "research_background",
    "field_2",
    "field_1",
  ]);
  expect(updatedFields[4].label).toBe("研究背景与问题");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("p2-template-reopened.png"),
    fullPage: false,
    animations: "disabled",
  });
});

test("old template editing preserves keys, advanced options and retries save failure", async ({
  page,
}, testInfo) => {
  const legacyTemplate = {
    id: "tpl-legacy",
    user_id: "user-one",
    name: "旧版摘录模板",
    description: "旧说明",
    fields: [
      {
        name: "summary",
        label: "内容摘要",
        required: true,
        max_length: 300,
      },
      {
        name: "custom_note",
        label: "自定义批注",
        required: false,
        max_length: null,
      },
    ],
    default_style: "medium",
    is_default: false,
    created_at: stamp,
    updated_at: stamp,
  };
  let failOnce = true;
  const patchPayloads: Array<Record<string, unknown>> = [];
  const templates: Array<Record<string, unknown>> = [legacyTemplate];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, route, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/templates/tpl-legacy" && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        patchPayloads.push(body);
        if (failOnce) {
          failOnce = false;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "保存超时，请重试" },
          });
          return "handled";
        }
        templates[0] = { ...templates[0], ...body, updated_at: stamp };
        await respond(templates[0]);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  const card = page.locator(".template-card").filter({ hasText: "旧版摘录模板" });
  await card
    .getByRole("button", { name: "编辑模板：旧版摘录模板", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("旧版摘录模板");
  await expect(dialog.locator("#template-advanced-fields")).toHaveCount(0);
  const advancedToggle = dialog.getByRole("button", { name: /高级编辑/ });
  await advancedToggle.focus();
  await page.keyboard.press("Enter");
  const advancedPanel = dialog.locator("#template-advanced-fields");
  await expect(advancedPanel).toBeVisible();
  await expect(dialog.locator("#fields_0_name")).toHaveValue("summary");
  await expect(dialog.locator("#fields_1_name")).toHaveValue("custom_note");
  await expect(dialog.locator("#fields_0_name")).toHaveAttribute(
    "readonly",
    "",
  );
  await expect(dialog.locator("#fields_0_max_length")).toHaveValue("300");
  await expect(dialog.locator("#fields_0_required")).toBeChecked();
  await expect(dialog.locator("#fields_1_required")).not.toBeChecked();
  const presetGroup = dialog.getByRole("group", { name: "论文阅读常用提取项" });
  const limitationPreset = presetGroup.getByRole("checkbox", {
    name: "局限",
    exact: true,
  });
  await limitationPreset.focus();
  await page.keyboard.press("Space");
  await expect(dialog.locator(".template-field-row")).toHaveCount(3);
  const addButton = dialog.getByRole("button", {
    name: "添加字段",
    exact: true,
  });
  await addButton.click();
  await expect(dialog.locator(".template-field-row")).toHaveCount(4);
  await dialog.locator("#fields_3_label").fill("自定义批注");
  await dialog.locator("#fields_3_max_length").fill("420");
  await dialog.locator("#fields_0_label").fill("摘要（改）");
  await expect(advancedPanel).toBeVisible();
  await expect(dialog.locator("#fields_2_name")).toHaveValue("limitations");
  await expect(dialog.locator("#fields_3_name")).toHaveValue("field_1");

  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  const saveError = dialog.locator(".template-save-error");
  await expect(saveError).toContainText("模板保存失败");
  await expect(saveError).toContainText("保存超时，请重试");
  expect(patchPayloads.length).toBe(1);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("#name")).toHaveValue("旧版摘录模板");
  await expect(dialog.locator("#fields_0_label")).toHaveValue("摘要（改）");
  await expect(dialog.locator("#fields_2_name")).toHaveValue("limitations");
  await expect(dialog.locator("#fields_3_label")).toHaveValue("自定义批注");
  await expect(dialog.locator("#fields_3_max_length")).toHaveValue("420");

  await saveError
    .getByRole("button", { name: "重试保存", exact: true })
    .click();
  await expect.poll(() => patchPayloads.length).toBe(2);
  await expect(saveError).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  const payload = patchPayloads[1];
  expect(payload.description).toBe("旧说明");
  expect(payload.default_style).toBe("medium");
  expect(payload.is_default).toBe(false);
  const fields = payload.fields as Array<{
    name: string;
    label: string;
    required: boolean;
    max_length: number | null;
  }>;
  expect(fields.map((field) => field.name)).toEqual([
    "summary",
    "custom_note",
    "limitations",
    "field_1",
  ]);
  expect(new Set(fields.map((field) => field.name)).size).toBe(4);
  expect(fields[0]).toEqual({
    name: "summary",
    label: "摘要（改）",
    required: true,
    max_length: 300,
  });
  expect(fields[1]).toEqual({
    name: "custom_note",
    label: "自定义批注",
    required: false,
    max_length: null,
  });
  expect(fields[2]).toMatchObject({
    name: "limitations",
    label: "局限",
  });
  expect(fields[3]).toEqual({
    name: "field_1",
    label: "自定义批注",
    required: true,
    max_length: 420,
  });
  await expect(card).toContainText("摘要（改）");
  await expect(card).toContainText("局限");
  await page.screenshot({
    path: testInfo.outputPath("p2-template-editor-updated.png"),
    fullPage: false,
    animations: "disabled",
  });
});

test("saved template fields and defaults stay consistent with preview and import", async ({
  page,
}) => {
  const templates: Array<Record<string, unknown>> = [];
  const previewPayloads: Array<Record<string, unknown>> = [];
  const createPayloads: Array<Record<string, unknown>> = [];
  const textImports: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "论文资料")] },
    knowledgePointsByKb: { [kb.id]: 2 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        const saved = {
          id: "tpl-saved",
          user_id: "user-one",
          ...body,
          created_at: stamp,
          updated_at: stamp,
        };
        templates.splice(0, templates.length, saved);
        await respond(saved);
        return "handled";
      }
      if (path === "/templates/preview" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        previewPayloads.push(body);
        const fields = body.fields as Array<{ name: string; label: string }>;
        await respond({
          result: Object.fromEntries(
            fields.map((field) => [field.name, `生成-${field.label}`]),
          ),
          content_title: "论文资料",
          configuration_label: "测试模型 / 论文阅读",
          saved_to_material: false,
        });
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        textImports.push(body);
        await respond(
          makeMockContent(kb.id, 0, String(body.title || "导入资料"), "pending", null),
        );
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog.locator("#name").fill("论文阅读模板");
  const presetGroup = dialog.getByRole("group", { name: "论文阅读常用提取项" });
  await presetGroup
    .getByRole("checkbox", { name: "研究背景", exact: true })
    .click();
  await presetGroup
    .getByRole("checkbox", { name: "局限", exact: true })
    .click();
  await dialog
    .getByRole("combobox", { name: "默认详略" })
    .press("ArrowDown");
  await page.getByTitle("详细", { exact: true }).click();
  await dialog
    .locator("textarea")
    .fill("论文阅读时优先提取背景、方法和局限。");
  await dialog.getByText("设为默认模板", { exact: true }).click();
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => createPayloads.length).toBe(1);
  expect(createPayloads[0]).toMatchObject({
    name: "论文阅读模板",
    description: "论文阅读时优先提取背景、方法和局限。",
    default_style: "detailed",
    is_default: true,
  });
  const savedFields = createPayloads[0].fields as Array<{
    name: string;
    label: string;
    required: boolean;
    max_length: number | null;
  }>;
  expect(savedFields.map((field) => field.name)).toEqual([
    "summary",
    "points",
    "research_background",
    "limitations",
  ]);

  const card = page.locator(".template-card").filter({ hasText: "论文阅读模板" });
  await expect(card).toContainText("默认");
  await card
    .getByRole("button", { name: "编辑模板：论文阅读模板", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  expect(previewPayloads.length).toBe(0);
  await dialog.getByRole("combobox", { name: "试用资料" }).click();
  await page.getByTitle("论文资料", { exact: true }).click();
  await dialog
    .getByRole("button", { name: "使用真实资料试生成", exact: true })
    .click();
  await expect.poll(() => previewPayloads.length).toBe(1);
  expect(previewPayloads[0]).toMatchObject({
    name: "论文阅读模板",
    default_style: "detailed",
    fields: savedFields,
    content_id: "kb-one-content-0",
  });
  await expect(dialog.locator(".template-preview")).toContainText(
    "生成-研究背景",
  );
  await expect(dialog.locator(".template-preview")).toContainText(
    "生成-局限",
  );
  await dialog.getByRole("button", { name: /取\s*消/, exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(previewPayloads.length).toBe(1);

  await sidebar.getByRole("button", { name: "添加资料", exact: true }).click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "论文阅读模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await drawer.getByLabel("资料标题").fill("论文阅读资料");
  await drawer.getByLabel("正文").fill("保存后按默认模板提炼。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textImports.length).toBe(1);
  expect(textImports[0]).toMatchObject({
    kb_id: kb.id,
    title: "论文阅读资料",
  });
  expect(textImports[0]).not.toHaveProperty("template_id");
  expect(textImports[0]).not.toHaveProperty("summary_style");
  expect(previewPayloads.length).toBe(1);
});

test("template editor stays usable with keyboard and narrow screen", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond([]);
        return "handled";
      }
      return "continue";
    },
  });
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "总结模板", exact: true }).click();
  const newButton = page.getByRole("button", { name: "新建模板", exact: true });
  await newButton.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toBeVisible();
  await expect(
    dialog.getByRole("group", { name: "论文阅读常用提取项" }),
  ).toBeVisible();
  const backgroundPreset = dialog
    .getByRole("group", { name: "论文阅读常用提取项" })
    .getByRole("checkbox", { name: "研究背景", exact: true });
  await backgroundPreset.focus();
  await page.keyboard.press("Space");
  await expect(backgroundPreset).toBeChecked();
  await expect(dialog.locator(".template-field-row")).toHaveCount(3);
  const advancedToggle = dialog.getByRole("button", { name: /高级编辑/ });
  await advancedToggle.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.locator("#template-advanced-fields")).toBeVisible();
  await expect(dialog.locator("#fields_0_name")).toHaveValue("summary");
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  const formBox = await dialog.locator("form").boundingBox();
  const previewBox = await dialog.locator(".template-preview").boundingBox();
  expect(formBox).toBeTruthy();
  expect(previewBox).toBeTruthy();
  expect(previewBox!.y).toBeGreaterThan(formBox!.y + formBox!.height - 1);
  await page.screenshot({
    path: testInfo.outputPath("p2-template-editor-narrow.png"),
    fullPage: false,
    animations: "disabled",
  });
});

test("template max length rejects fractional values on blur, save and preview without sending", async ({
  page,
}) => {
  const templates: Array<Record<string, unknown>> = [];
  const createPayloads: Array<Record<string, unknown>> = [];
  const previewPayloads: Array<Record<string, unknown>> = [];
  const existing = makeMockContent(kb.id, 0, "论文资料");
  const maxLengthError = "字数上限必须为 20 至 5000 的整数，或留空";
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [existing] },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        const saved = {
          id: "tpl-max-length",
          user_id: "user-one",
          ...body,
          created_at: stamp,
          updated_at: stamp,
        };
        templates.unshift(saved);
        await respond(saved);
        return "handled";
      }
      if (path === "/templates/preview" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        previewPayloads.push(body);
        const fields = body.fields as Array<{ name: string; label: string }>;
        await respond({
          result: Object.fromEntries(
            fields.map((field) => [field.name, `生成-${field.label}`]),
          ),
          content_title: existing.title,
          saved_to_material: false,
        });
        return "handled";
      }
      return "continue";
    },
  });

  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#name").fill("字数上限校验模板");
  await dialog.getByRole("button", { name: /高级编辑/ }).click();
  const maxLength = dialog.getByRole("spinbutton", {
    name: "字数上限 1",
    exact: true,
  });
  const error = dialog.locator("#fields_0_max_length_help");
  const expectInvalidFraction = async () => {
    await expect(maxLength).toHaveValue("57.5");
    await expect(maxLength).toHaveAttribute("aria-invalid", "true");
    await expect(maxLength).toHaveAttribute(
      "aria-describedby",
      /fields_0_max_length_help/,
    );
    await expect(error).toBeVisible();
    await expect(error).toContainText(maxLengthError);
  };

  await maxLength.fill("57.5");
  await maxLength.press("Tab");
  await expectInvalidFraction();
  expect(createPayloads.length).toBe(0);
  expect(previewPayloads.length).toBe(0);

  await dialog.getByRole("button", { name: /高级编辑/ }).click();
  await expect(dialog.locator("#template-advanced-fields")).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect(dialog.locator("#template-advanced-fields")).toBeVisible();
  await expect(maxLength).toBeFocused();
  await expectInvalidFraction();
  await expect(dialog.locator("#name")).toHaveValue("字数上限校验模板");
  expect(createPayloads.length).toBe(0);

  await dialog.getByRole("button", { name: /高级编辑/ }).click();
  await expect(dialog.locator("#template-advanced-fields")).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "试用资料" }).click();
  await page.getByTitle(existing.title, { exact: true }).click();
  await dialog
    .getByRole("button", { name: "使用真实资料试生成", exact: true })
    .click();
  await expect(dialog.locator("#template-advanced-fields")).toBeVisible();
  await expect(maxLength).toBeFocused();
  await expectInvalidFraction();
  expect(previewPayloads.length).toBe(0);

  await maxLength.fill("57");
  await maxLength.press("Tab");
  await expect(maxLength).toHaveValue("57");
  await expect(maxLength).not.toHaveAttribute("aria-invalid", "true");
  await expect(error).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "使用真实资料试生成", exact: true })
    .click();
  await expect.poll(() => previewPayloads.length).toBe(1);
  expect(previewPayloads[0]).toMatchObject({
    name: "字数上限校验模板",
    content_id: existing.id,
  });
  expect(previewPayloads[0].fields).toEqual([
    {
      name: "summary",
      label: "内容摘要",
      required: true,
      max_length: 57,
    },
    {
      name: "points",
      label: "核心知识点",
      required: true,
      max_length: 800,
    },
  ]);
  await expect(dialog.locator(".template-preview")).toContainText(
    "生成-内容摘要",
  );
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => createPayloads.length).toBe(1);
  expect(createPayloads[0].fields).toEqual(previewPayloads[0].fields);
  await expect(dialog).toHaveCount(0);
});

test("template max length accepts integer bounds and blank", async ({
  page,
}) => {
  const templates: Array<Record<string, unknown>> = [];
  const createPayloads: Array<Record<string, unknown>> = [];
  const updatePayloads: Array<Record<string, unknown>> = [];
  const maxLengthError = "字数上限必须为 20 至 5000 的整数，或留空";
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        const saved = {
          id: "tpl-bounds",
          user_id: "user-one",
          ...body,
          created_at: stamp,
          updated_at: stamp,
        };
        templates.unshift(saved);
        await respond(saved);
        return "handled";
      }
      const templateId = path.match(/^\/templates\/([^/]+)$/)?.[1];
      if (templateId && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        updatePayloads.push(body);
        const index = templates.findIndex((item) => item.id === templateId);
        templates[index] = {
          ...templates[index],
          ...body,
          updated_at: stamp,
        };
        await respond(templates[index]);
        return "handled";
      }
      return "continue";
    },
  });

  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#name").fill("字数边界模板");
  await dialog.getByRole("button", { name: /高级编辑/ }).click();
  const maxLength = dialog.getByRole("spinbutton", {
    name: "字数上限 1",
    exact: true,
  });
  const error = dialog.locator("#fields_0_max_length_help");

  await maxLength.fill("19");
  await maxLength.press("Tab");
  await expect(maxLength).toHaveValue("19");
  await expect(maxLength).toHaveAttribute("aria-invalid", "true");
  await expect(error).toContainText(maxLengthError);
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect(error).toBeVisible();
  expect(createPayloads.length).toBe(0);

  await maxLength.fill("5001");
  await maxLength.press("Tab");
  await expect(maxLength).toHaveValue("5001");
  await expect(maxLength).toHaveAttribute("aria-invalid", "true");
  await expect(error).toContainText(maxLengthError);
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect(error).toBeVisible();
  expect(createPayloads.length).toBe(0);

  await maxLength.fill("20");
  await maxLength.press("Tab");
  await expect(maxLength).toHaveValue("20");
  await expect(maxLength).not.toHaveAttribute("aria-invalid", "true");
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => createPayloads.length).toBe(1);
  expect(
    (createPayloads[0].fields as Array<{ max_length: number | null }>)[0]
      .max_length,
  ).toBe(20);
  await expect(dialog).toHaveCount(0);

  const card = page
    .locator(".template-card")
    .filter({ hasText: "字数边界模板" });
  await card
    .getByRole("button", { name: "编辑模板：字数边界模板", exact: true })
    .click();
  const reopened = page.getByRole("dialog");
  await reopened.getByRole("button", { name: /高级编辑/ }).click();
  const reopenedMaxLength = reopened.getByRole("spinbutton", {
    name: "字数上限 1",
    exact: true,
  });
  await expect(reopenedMaxLength).toHaveValue("20");
  await reopenedMaxLength.fill("5000");
  await reopenedMaxLength.press("Tab");
  await expect(reopenedMaxLength).toHaveValue("5000");
  await expect(reopened.locator("#fields_0_max_length_help")).toHaveCount(0);
  await reopened
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => updatePayloads.length).toBe(1);
  expect(
    (updatePayloads[0].fields as Array<{ max_length: number | null }>)[0]
      .max_length,
  ).toBe(5000);
  await expect(reopened).toHaveCount(0);

  await card
    .getByRole("button", { name: "编辑模板：字数边界模板", exact: true })
    .click();
  const reopenedBlank = page.getByRole("dialog");
  await reopenedBlank.getByRole("button", { name: /高级编辑/ }).click();
  const blankMaxLength = reopenedBlank.getByRole("spinbutton", {
    name: "字数上限 1",
    exact: true,
  });
  await expect(blankMaxLength).toHaveValue("5000");
  await blankMaxLength.fill("");
  await blankMaxLength.press("Tab");
  await expect(blankMaxLength).toHaveValue("");
  await expect(
    reopenedBlank.locator("#fields_0_max_length_help"),
  ).toHaveCount(0);
  await reopenedBlank
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  await expect.poll(() => updatePayloads.length).toBe(2);
  expect(
    (updatePayloads[1].fields as Array<{ max_length: number | null }>)[0]
      .max_length,
  ).toBeNull();
  await expect(reopenedBlank).toHaveCount(0);
});

test("template save keeps a stable accessible name while saving and after quick reopen", async ({
  page,
}) => {
  const templates: Array<Record<string, unknown>> = [];
  const createPayloads: Array<Record<string, unknown>> = [];
  const updatePayloads: Array<Record<string, unknown>> = [];
  let releaseCreate = () => {};
  const createGate = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  let createStarted = false;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        createStarted = true;
        await createGate;
        const saved = {
          id: "tpl-stable-name",
          user_id: "user-one",
          ...body,
          created_at: stamp,
          updated_at: stamp,
        };
        templates.unshift(saved);
        await respond(saved);
        return "handled";
      }
      const templateId = path.match(/^\/templates\/([^/]+)$/)?.[1];
      if (templateId && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        updatePayloads.push(body);
        const index = templates.findIndex((item) => item.id === templateId);
        templates[index] = {
          ...templates[index],
          ...body,
          updated_at: stamp,
        };
        await respond(templates[index]);
        return "handled";
      }
      return "continue";
    },
  });

  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await page.getByRole("button", { name: "新建模板", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("#name").fill("稳定名称模板");
  await dialog
    .getByRole("button", { name: "保存模板", exact: true })
    .click();
  try {
    await expect.poll(() => createStarted).toBe(true);
    const busySave = dialog.getByRole("button", {
      name: "保存模板",
      exact: true,
    });
    await expect(busySave).toBeVisible();
    await expect(busySave).toHaveAttribute("aria-busy", "true");
    await expect(busySave).toHaveAccessibleName("保存模板");
    expect(createPayloads.length).toBe(1);
  } finally {
    releaseCreate();
  }
  await expect.poll(() => createPayloads.length).toBe(1);
  await expect(dialog).toHaveCount(0);

  const card = page
    .locator(".template-card")
    .filter({ hasText: "稳定名称模板" });
  await card
    .getByRole("button", { name: "编辑模板：稳定名称模板", exact: true })
    .click();
  const reopened = page.getByRole("dialog");
  const reopenedSave = reopened.getByRole("button", {
    name: "保存模板",
    exact: true,
  });
  await expect(reopenedSave).toBeVisible();
  await expect(reopenedSave).not.toHaveAttribute("aria-busy", "true");
  await reopened.locator("#name").fill("稳定名称模板（改）");
  await reopenedSave.focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => updatePayloads.length).toBe(1);
  expect(updatePayloads[0].name).toBe("稳定名称模板（改）");
  await expect(reopened).toHaveCount(0);

  const editAgain = card.getByRole("button", {
    name: "编辑模板：稳定名称模板（改）",
    exact: true,
  });
  await expect(editAgain).toBeVisible();
  await editAgain.focus();
  await page.keyboard.press("Enter");
  const reopenedAgain = page.getByRole("dialog");
  await expect(
    reopenedAgain.getByRole("button", { name: "保存模板", exact: true }),
  ).toBeVisible();
  await reopenedAgain
    .getByRole("button", { name: /取\s*消/, exact: true })
    .click();
  await expect(reopenedAgain).toHaveCount(0);
});

test("mobile bottom nav navigates, unifies quick actions and keeps library context without model calls", async ({
  page,
}) => {
  const longName = "认知科学与学习方法长期研究知识库";
  const nonGetRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      nonGetRequests.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await mockP0Workspace(page, {
    kbs: [{ ...kb, name: longName }, kbTwo],
    contentsByKb: {
      [kb.id]: [
        makeMockContent(
          kb.id,
          0,
          "一份标题很长的关于认知科学与主动回忆训练方法的论文资料",
        ),
        makeMockContent(kb.id, 1, "学习方法读书笔记"),
      ],
      [kbTwo.id]: [makeMockContent(kbTwo.id, 0, "B库资料")],
    },
    knowledgePointsByKb: { [kb.id]: 2, [kbTwo.id]: 1 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-mobile", "主动回忆与间隔重复")],
      [kbTwo.id]: [],
    },
    jobsByKb: { [kb.id]: [], [kbTwo.id]: [] },
  });
  const nav = page.locator(".mobile-bottom-nav");
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await expect(page.locator(".mobile-header")).toBeVisible();
  await expect(page.locator(".mobile-context small")).toHaveText(longName);
  await expect(page.locator(".mobile-context strong")).toHaveText("概览");
  await expect(nav).toBeVisible();
  for (const label of ["概览", "资料", "添加", "问答", "更多"]) {
    await expect(
      nav.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  }
  await expect(
    nav.getByRole("button", { name: "概览", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".mobile-header-add")).toBeHidden();
  await expect(page.locator(".overview-hero-actions")).toBeHidden();
  await expect(page.locator(".overview-quick-panel")).toBeHidden();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  await nav.getByRole("button", { name: "资料", exact: true }).click();
  await expect(page.locator(".mobile-context small")).toHaveText(longName);
  await expect(page.locator(".mobile-context strong")).toHaveText("我的资料");
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
  await expect(
    nav.getByRole("button", { name: "资料", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".materials-add-button")).toBeHidden();
  await expect(
    page
      .locator(".materials-heading-actions")
      .getByRole("button", { name: "刷新", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "一份标题很长的关于认知科学与主动回忆训练方法的论文资料",
      { exact: true },
    ),
  ).toBeVisible();

  await page.getByRole("button", { name: "打开侧栏" }).click();
  await sidebar.locator(".kb-switcher-trigger").click();
  const panel = sidebar.locator("#kb-switcher-panel");
  await panel.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(sidebar).toBeHidden();
  await expect(page.locator(".mobile-context small")).toHaveText(kbTwo.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("我的资料");
  await expect(
    nav.getByRole("button", { name: "资料", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("B库资料", { exact: true })).toBeVisible();

  await nav.getByRole("button", { name: "添加", exact: true }).click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "保存并整理", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await expect(nav).toBeVisible();

  await nav.getByRole("button", { name: "问答", exact: true }).click();
  await expect(page.locator(".mobile-context strong")).toHaveText("AI 问答");
  await expect(
    page.getByRole("heading", { name: "AI 问答", exact: true }),
  ).toBeVisible();
  await expect(
    nav.getByRole("button", { name: "问答", exact: true }),
  ).toHaveAttribute("aria-current", "page");

  const more = nav.getByRole("button", { name: "更多", exact: true });
  await more.click();
  await expect(sidebar).toBeVisible();
  await expect(nav).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(sidebar).toBeHidden();
  await expect(more).toBeFocused();
  await expect(nav).toBeVisible();

  await more.click();
  await sidebar.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(sidebar).toBeHidden();
  await expect(page.locator(".mobile-context strong")).toHaveText("知识脉络");
  await expect(
    nav.getByRole("button", { name: "更多", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await expect(nav).toBeVisible();

  await more.click();
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await expect(sidebar).toBeHidden();
  await expect(page.locator(".mobile-context small")).toHaveText(kbTwo.name);
  await expect(page.locator(".mobile-context strong")).toHaveText("总结模板");
  await expect(
    nav.getByRole("button", { name: "更多", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  expect(nonGetRequests).toEqual([]);
});

test("mobile bottom nav stays clear of content and yields for short or keyboard-shrunk viewports", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: Array.from({ length: 12 }, (_, index) =>
        makeMockContent(kb.id, index, `移动资料 ${index}`),
      ),
    },
    knowledgePointsByKb: { [kb.id]: 12 },
    nodesByKb: {
      [kb.id]: [makeTopicNode(kb.id, "topic-one", "学习方法")],
    },
    jobsByKb: { [kb.id]: [] },
  });
  const nav = page.locator(".mobile-bottom-nav");
  await expect(nav).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  const clearance = await page.evaluate(() => {
    const panels = document.querySelectorAll(
      ".overview-lower-grid .overview-panel",
    );
    const last = panels[panels.length - 1] as HTMLElement;
    const bottomNav = document.querySelector(
      ".mobile-bottom-nav",
    ) as HTMLElement;
    const lastRect = last.getBoundingClientRect();
    const navRect = bottomNav.getBoundingClientRect();
    return {
      lastBottom: lastRect.bottom,
      navTop: navRect.top,
      scrollY: window.scrollY,
    };
  });
  expect(clearance.scrollY).toBeGreaterThan(0);
  expect(clearance.lastBottom).toBeLessThanOrEqual(clearance.navTop + 1);

  await nav.getByRole("button", { name: "资料", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "我的资料", exact: true }),
  ).toBeVisible();
  const search = page.getByRole("textbox", { name: "在当前知识库中筛选" });
  await search.focus();
  await search.fill("移动资料 11");
  await expect(page.getByText("移动资料 11", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 390 });
  await expect(nav).toBeHidden();
  await expect(search).toBeFocused();
  const shrunkBox = await search.boundingBox();
  expect(shrunkBox).toBeTruthy();
  expect(shrunkBox!.y).toBeGreaterThanOrEqual(0);
  expect(shrunkBox!.y + shrunkBox!.height).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(nav).toBeVisible();
  const metrics = await nav.evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }));
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
  const navButtons = nav.locator(".mobile-bottom-nav-item");
  await expect(navButtons).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    const box = await navButtons.nth(index).boundingBox();
    expect(box).toBeTruthy();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(321);
    expect(box!.height).toBeGreaterThanOrEqual(48);
  }
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  const rowClearance = await page.evaluate(() => {
    const rows = document.querySelectorAll(".material-row");
    const last = rows[rows.length - 1] as HTMLElement;
    const bottomNav = document.querySelector(
      ".mobile-bottom-nav",
    ) as HTMLElement;
    return {
      rowBottom: last.getBoundingClientRect().bottom,
      navTop: bottomNav.getBoundingClientRect().top,
    };
  });
  expect(rowClearance.rowBottom).toBeLessThanOrEqual(rowClearance.navTop + 1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);

  await page.setViewportSize({ width: 320, height: 480 });
  await expect(nav).toBeHidden();
  await expect(page.locator(".mobile-header-add")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(nav).toBeVisible();
});

test("mobile bottom nav add handles empty library without overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mockP0Workspace(page, { kbs: [] });
  const nav = page.locator(".mobile-bottom-nav");
  await expect(nav).toBeVisible();
  await expect(page.locator(".mobile-context small")).toHaveText(
    "未选择知识库",
  );
  await expect(page.locator(".mobile-context strong")).toHaveText("概览");
  const addButton = nav.getByRole("button", { name: "添加", exact: true });
  await expect(addButton).toBeEnabled();
  await addButton.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("新建知识库");
  await expect(
    dialog.getByRole("button", { name: /取\s*消/, exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: /取\s*消/, exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
});

test.describe("mobile bottom nav touch interactions", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 600 } });

  test("bottom nav tap navigation, add drawer and more focus return", async ({
    page,
  }) => {
    await mockP0Workspace(page, {
      kbs: [kb, kbTwo],
      contentsByKb: {
        [kb.id]: [makeMockContent(kb.id, 0, "触屏资料")],
        [kbTwo.id]: [],
      },
      knowledgePointsByKb: { [kb.id]: 1, [kbTwo.id]: 0 },
    });
    const nav = page.locator(".mobile-bottom-nav");
    await expect(nav).toBeVisible();
    await nav.getByRole("button", { name: "资料", exact: true }).tap();
    await expect(page.locator(".mobile-context strong")).toHaveText("我的资料");
    await expect(
      nav.getByRole("button", { name: "资料", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await nav.getByRole("button", { name: "添加", exact: true }).tap();
    const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByRole("button", { name: "保存并整理", exact: true }),
    ).toBeVisible();
    await drawer.locator(".ant-drawer-close").tap();
    await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
    const more = nav.getByRole("button", { name: "更多", exact: true });
    await more.tap();
    const sidebar = page.getByRole("complementary", { name: "工作区导航" });
    await expect(sidebar).toBeVisible();
    await sidebar
      .getByRole("button", { name: "关闭侧栏", exact: true })
      .tap();
    await expect(sidebar).toBeHidden();
    await expect(more).toBeFocused();
    await expect(nav).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    ).toBe(true);
  });
});

test.describe("mobile visual-viewport keyboard handling", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("visual-only keyboard reveals ask input, keeps submit reachable and restores", async ({
    page,
  }) => {
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() !== "GET" &&
        request.url().includes("/api/v1/")
      ) {
        writes.push(`${request.method()} ${request.url()}`);
      }
    });
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: {
        [kb.id]: [makeMockContent(kb.id, 0, "键盘几何测试资料")],
      },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [] },
    });
    const nav = page.locator(".mobile-bottom-nav");
    const add = page.locator(".mobile-header-add");
    await expect(nav).toBeVisible();
    await nav.getByRole("button", { name: "问答", exact: true }).tap();
    const ask = page.getByRole("textbox", {
      name: "向知识库提问的问题",
      exact: true,
    });
    await expect(ask).toBeVisible();
    await ask.tap();
    await expect(ask).toBeFocused();
    const baseline = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      paddingBottom: getComputedStyle(
        document.querySelector(".workspace-scroll") as HTMLElement,
      ).paddingBottom,
    }));
    const setVisual = (
      height: number,
      offsetTop = 0,
    ) =>
      page.evaluate(
        ({ height, offsetTop }) => {
          Object.defineProperty(window.visualViewport!, "height", {
            configurable: true,
            value: height,
          });
          Object.defineProperty(window.visualViewport!, "offsetTop", {
            configurable: true,
            value: offsetTop,
          });
          window.visualViewport!.dispatchEvent(new Event("resize"));
        },
        { height, offsetTop },
      );
    const nextFrame = () =>
      page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    const measureAsk = () =>
      ask.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const viewport = window.visualViewport!;
        return {
          top: rect.top,
          bottom: rect.bottom,
          offsetTop: viewport.offsetTop,
          height: viewport.height,
          focused: document.activeElement === element,
        };
      });
    const paddingBottom = () =>
      page
        .locator(".workspace-scroll")
        .evaluate((element) => getComputedStyle(element).paddingBottom);
    const isTopmostAtCenter = (locator: Locator) =>
      locator.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const target = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return Boolean(target && element.contains(target));
      });

    await setVisual(380, 0);
    await expect(nav).toBeHidden();
    await expect(add).toBeVisible();
    await expect(ask).toBeFocused();
    await expect
      .poll(async () => {
        const box = await measureAsk();
        return box.top >= 0 && box.bottom <= 380;
      })
      .toBe(true);
    const visibleAtZero = await measureAsk();
    const paddingAtZero = await paddingBottom();
    expect(visibleAtZero.focused).toBe(true);

    await setVisual(380, 0);
    await nextFrame();
    const visibleAfterDuplicate = await measureAsk();
    expect(Math.abs(visibleAfterDuplicate.top - visibleAtZero.top)).toBeLessThan(1);
    expect(
      Math.abs(visibleAfterDuplicate.bottom - visibleAtZero.bottom),
    ).toBeLessThan(1);
    expect(await paddingBottom()).toBe(paddingAtZero);

    await ask.fill("键盘打开后保留输入");
    await expect(ask).toHaveValue("键盘打开后保留输入");
    const submit = page.getByRole("button", {
      name: "向知识库提问",
      exact: true,
    });
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect
      .poll(async () => {
        const askBox = await measureAsk();
        const box = await submit.boundingBox();
        return Boolean(
          askBox.top >= 0 &&
            askBox.bottom <= 380 &&
            box &&
            box.y >= 0 &&
            box.y + box.height <= 380,
        );
      })
      .toBe(true);
    await expect(ask).toBeFocused();
    expect(await isTopmostAtCenter(ask)).toBe(true);
    expect(await isTopmostAtCenter(submit)).toBe(true);

    await page.evaluate(() => window.scrollTo(0, 0));
    await setVisual(380, 120);
    await expect(nav).toBeHidden();
    await expect(add).toBeVisible();
    await expect(ask).toBeFocused();
    await expect
      .poll(async () => {
        const box = await measureAsk();
        return box.top >= 120 && box.bottom <= 500;
      })
      .toBe(true);
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect
      .poll(async () => {
        const askBox = await measureAsk();
        const box = await submit.boundingBox();
        return Boolean(
          askBox.top >= 120 &&
            askBox.bottom <= 500 &&
            box &&
            box.y >= 120 &&
            box.y + box.height <= 500,
        );
      })
      .toBe(true);
    await expect(ask).toBeFocused();
    expect(await isTopmostAtCenter(ask)).toBe(true);
    expect(await isTopmostAtCenter(submit)).toBe(true);
    await expect(ask).toHaveValue("键盘打开后保留输入");

    await page.evaluate(() => {
      for (const key of ["height", "offsetTop"] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(
          VisualViewport.prototype,
          key,
        );
        if (descriptor) {
          Object.defineProperty(window.visualViewport!, key, descriptor);
        } else {
          Reflect.deleteProperty(window.visualViewport!, key);
        }
      }
      window.visualViewport!.dispatchEvent(new Event("resize"));
    });
    await expect(nav).toBeVisible();
    await expect(add).toBeHidden();
    await expect(page.locator("main.workspace")).not.toHaveClass(
      /mobile-keyboard-open/,
    );
    await expect(ask).toBeFocused();
    await expect(ask).toHaveValue("键盘打开后保留输入");
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollHeight))
      .toBe(baseline.scrollHeight);
    await expect.poll(paddingBottom).toBe(baseline.paddingBottom);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const style = getComputedStyle(
            document.querySelector("main.workspace")!,
          );
          return {
            inset: style.getPropertyValue("--mobile-keyboard-inset").trim(),
            offsetTop: style
              .getPropertyValue("--mobile-keyboard-offset-top")
              .trim(),
          };
        }),
      )
      .toEqual({ inset: "", offsetTop: "" });
    expect(writes).toEqual([]);
  });
});

test("mobile top add fallback covers global pages at short heights without duplicates", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.setViewportSize({ width: 390, height: 520 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "全局页添加测试资料")],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: { [kb.id]: [] },
  });
  const nav = page.locator(".mobile-bottom-nav");
  const add = page.locator(".mobile-header-add");
  await expect(nav).toBeHidden();
  await page
    .locator(".mobile-header")
    .getByRole("button", { name: "打开侧栏" })
    .click();
  await page
    .getByRole("complementary", { name: "工作区导航" })
    .getByRole("button", { name: "总结模板", exact: true })
    .click();
  await expect(page.locator(".mobile-context strong")).toHaveText("总结模板");
  await expect(nav).toBeHidden();
  await expect(add).toBeVisible();
  await expect(add).toHaveAccessibleName("添加资料");
  await expect(
    page.getByRole("button", { name: "添加资料", exact: true }),
  ).toHaveCount(1);
  await add.click();
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await expect(
    drawer.getByRole("button", { name: "保存并整理", exact: true }),
  ).toBeVisible();
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 521 });
  await expect(nav).toBeVisible();
  await expect(add).toBeHidden();
  await expect(
    page.getByRole("button", { name: "添加资料", exact: true }),
  ).toHaveCount(0);

  await page.setViewportSize({ width: 320, height: 520 });
  await expect(nav).toBeHidden();
  await expect(add).toBeVisible();
  await add.click();
  await expect(
    page.locator(".ant-drawer-open .ant-drawer-content"),
  ).toBeVisible();
  await page.locator(".ant-drawer-open .ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  expect(writes).toEqual([]);
});

test("mobile top add fallback creates first library on empty workspace", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  await page.setViewportSize({ width: 320, height: 520 });
  await mockP0Workspace(page, { kbs: [] });
  const add = page.locator(".mobile-header-add");
  await expect(page.locator(".mobile-bottom-nav")).toBeHidden();
  await expect(add).toBeVisible();
  await expect(add).toHaveAccessibleName("创建知识库");
  await expect(add).toBeEnabled();
  await add.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("新建知识库");
  await dialog
    .getByRole("button", { name: /取\s*消/, exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  expect(writes).toEqual([]);
});

test("mobile top add fallback retries failed library read instead of creating", async ({
  page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/v1/")) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  let failed = true;
  let kbAttempts = 0;
  await page.setViewportSize({ width: 320, height: 520 });
  await mockP0Workspace(page, {
    kbs: [kb],
    intercept: async ({ path, route }) => {
      if (path === "/kb") {
        kbAttempts += 1;
        if (failed) {
          failed = false;
          await route.fulfill({
            status: 500,
            json: { message: "audit unavailable" },
          });
          return "handled";
        }
      }
      return "continue";
    },
  });
  const add = page.locator(".mobile-header-add");
  await expect(page.locator(".mobile-context small")).toHaveText(
    "知识库读取失败",
  );
  await expect(add).toBeVisible();
  await expect(add).toHaveAccessibleName("重试读取知识库");
  await expect(add).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await add.click();
  await expect.poll(() => kbAttempts).toBe(2);
  await expect(page.locator(".mobile-context small")).toHaveText(kb.name);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test.describe("mobile visual-viewport touch submit", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  const setVisualViewport = (
    page: Page,
    height: number,
    offsetTop: number,
    eventName: "resize" | "scroll" = "resize",
  ) =>
    page.evaluate(
      ({ height, offsetTop, eventName }) => {
        Object.defineProperty(window.visualViewport!, "height", {
          configurable: true,
          value: height,
        });
        Object.defineProperty(window.visualViewport!, "offsetTop", {
          configurable: true,
          value: offsetTop,
        });
        window.visualViewport!.dispatchEvent(new Event(eventName));
      },
      { height, offsetTop, eventName },
    );

  const restoreVisualViewport = (page: Page) =>
    page.evaluate(() => {
      for (const key of ["height", "offsetTop"] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(
          VisualViewport.prototype,
          key,
        );
        if (descriptor) {
          Object.defineProperty(window.visualViewport!, key, descriptor);
        } else {
          Reflect.deleteProperty(window.visualViewport!, key);
        }
      }
      window.visualViewport!.dispatchEvent(new Event("resize"));
    });

  const getLayoutState = (page: Page) =>
    page.evaluate(() => ({
      padding: getComputedStyle(
        document.querySelector(".workspace-scroll") as HTMLElement,
      ).paddingBottom,
      scrollHeight: document.documentElement.scrollHeight,
      inset: document.documentElement.style
        .getPropertyValue("--mobile-keyboard-inset")
        .trim(),
      mainClass: document.querySelector("main.workspace")?.className ?? "",
    }));

  const openAskForTouch = async (
    page: Page,
    askCalls: Array<Record<string, unknown>>,
    question: string,
  ) => {
    await mockP0Workspace(page, {
      kbs: [kb],
      contentsByKb: {
        [kb.id]: [makeMockContent(kb.id, 0, "触摸问答资料")],
      },
      knowledgePointsByKb: { [kb.id]: 1 },
      jobsByKb: { [kb.id]: [] },
      askHandler: async (payload, route) => {
        askCalls.push(payload as Record<string, unknown>);
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "触摸提交回答",
              sources: [],
              answer_hit: false,
              wiki_hit: false,
              wiki_created: false,
            },
          },
        });
      },
    });
    const nav = page.locator(".mobile-bottom-nav");
    await expect(nav).toBeVisible();
    await nav.getByRole("button", { name: "问答", exact: true }).tap();
    const ask = page.getByRole("textbox", {
      name: "向知识库提问的问题",
      exact: true,
    });
    await expect(ask).toBeVisible();
    await ask.tap();
    await ask.fill(question);
    await expect(ask).toHaveValue(question);
    const submit = page.getByRole("button", {
      name: "向知识库提问",
      exact: true,
    });
    return { nav, ask, submit };
  };

  for (const offset of [0, 120]) {
    test(`first touch on visible ask submit sends one request at offsetTop ${offset}`, async ({
      page,
    }) => {
      const askCalls: Array<Record<string, unknown>> = [];
      const writes: string[] = [];
      page.on("request", (request) => {
        if (
          request.method() !== "GET" &&
          request.url().includes("/api/v1/")
        ) {
          writes.push(`${request.method()} ${request.url()}`);
        }
      });
      const question = `触摸提交问题 ${offset}`;
      const { nav, ask, submit } = await openAskForTouch(
        page,
        askCalls,
        question,
      );
      const baseline = await getLayoutState(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      await setVisualViewport(page, 380, offset, offset === 120 ? "scroll" : "resize");
      await expect(nav).toBeHidden();
      await expect(page.locator(".mobile-header-add")).toBeVisible();
      await expect(ask).toBeFocused();
      await expect
        .poll(async () => {
          const askBox = await ask.boundingBox();
          const submitBox = await submit.boundingBox();
          if (!askBox || !submitBox) return false;
          const hit = await submit.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const target = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            );
            return Boolean(target && element.contains(target));
          });
          return (
            askBox.y >= offset &&
            askBox.y + askBox.height <= offset + 380 &&
            submitBox.y >= offset &&
            submitBox.y + submitBox.height <= offset + 380 &&
            hit
          );
        })
        .toBe(true);
      const center = await submit.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
      });
      await page.touchscreen.tap(center.x, center.y);
      await expect.poll(() => askCalls.length).toBe(1);
      expect(askCalls).toEqual([
        { question, kb_id: kb.id, top_k: 8 },
      ]);
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain("/points/ask");
      await expect(
        page.getByText("触摸提交回答", { exact: true }),
      ).toBeVisible();
      await expect(ask).toHaveValue(question);
      await expect(submit).toBeEnabled();
      await restoreVisualViewport(page);
      await expect(nav).toBeVisible();
      await expect(page.locator(".mobile-header-add")).toBeHidden();
      await expect
        .poll(async () => {
          const state = await getLayoutState(page);
          return {
            padding: state.padding,
            inset: state.inset,
            keyboardClass: state.mainClass.includes("mobile-keyboard-open"),
          };
        })
        .toEqual({
          padding: baseline.padding,
          inset: "",
          keyboardClass: false,
        });
    });
  }

  test("cancelled gesture and blank tap send no request and keyboard close restores focus and input", async ({
    page,
  }) => {
    const askCalls: Array<Record<string, unknown>> = [];
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() !== "GET" &&
        request.url().includes("/api/v1/")
      ) {
        writes.push(`${request.method()} ${request.url()}`);
      }
    });
    const question = "取消触摸不应提交";
    const { nav, ask, submit } = await openAskForTouch(
      page,
      askCalls,
      question,
    );
    const baseline = await getLayoutState(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await setVisualViewport(page, 380, 0);
    await expect(nav).toBeHidden();
    await expect(ask).toBeFocused();
    await expect
      .poll(async () => {
        const box = await submit.boundingBox();
        return Boolean(box && box.y >= 0 && box.y + box.height <= 380);
      })
      .toBe(true);
    const center = await submit.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: center.x, y: center.y, id: 1, force: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchCancel",
      touchPoints: [],
    });
    await cdp.detach();
    await expect.poll(() => askCalls.length).toBe(0);
    expect(writes).toEqual([]);
    await expect(ask).toBeFocused();
    await expect(ask).toHaveValue(question);
    const blankPoint = await page.evaluate(() => {
      const points = [
        [10, 120],
        [380, 120],
        [10, 360],
        [380, 360],
        [195, 120],
      ];
      for (const [x, y] of points) {
        const element = document.elementFromPoint(x, y);
        if (
          element &&
          !element.closest(
            "button, a, input, textarea, select, label, [role='button'], [role='link']",
          )
        ) {
          return { x, y };
        }
      }
      return null;
    });
    expect(blankPoint).toBeTruthy();
    await page.touchscreen.tap(blankPoint!.x, blankPoint!.y);
    await expect.poll(() => askCalls.length).toBe(0);
    expect(writes).toEqual([]);
    await expect(ask).toHaveValue(question);
    await ask.focus();
    await expect(ask).toBeFocused();
    await restoreVisualViewport(page);
    await expect(nav).toBeVisible();
    await expect(page.locator(".mobile-header-add")).toBeHidden();
    await expect(ask).toBeFocused();
    await expect(ask).toHaveValue(question);
    await expect.poll(() => getLayoutState(page)).toEqual(baseline);
  });

  test("slide-away gesture cancels without submit and restores focus and input", async ({
    page,
  }) => {
    const askCalls: Array<Record<string, unknown>> = [];
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() !== "GET" &&
        request.url().includes("/api/v1/")
      ) {
        writes.push(`${request.method()} ${request.url()}`);
      }
    });
    const question = "滑离取消不应提交";
    const { nav, ask, submit } = await openAskForTouch(
      page,
      askCalls,
      question,
    );
    const baseline = await getLayoutState(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await setVisualViewport(page, 380, 0);
    await expect(nav).toBeHidden();
    await expect(ask).toBeFocused();
    await expect
      .poll(async () => {
        const box = await submit.boundingBox();
        return Boolean(box && box.y >= 0 && box.y + box.height <= 380);
      })
      .toBe(true);
    const center = await submit.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      };
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: center.x, y: center.y, id: 1, force: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: center.x - 120, y: center.y - 160, id: 1, force: 1 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(askCalls).toEqual([]);
    expect(writes).toEqual([]);
    await expect(ask).toHaveValue(question);
    await ask.focus();
    await expect(ask).toBeFocused();
    await restoreVisualViewport(page);
    await expect(nav).toBeVisible();
    await expect(page.locator(".mobile-header-add")).toBeHidden();
    await expect(ask).toBeFocused();
    await expect(ask).toHaveValue(question);
    await expect.poll(() => getLayoutState(page)).toEqual(baseline);
  });
});

test("my space shows distinct collapsible folder sections with counts and saved cross-library state", async ({
  page,
}) => {
  const folderEmpty = {
    id: "folder-empty",
    name: "空白专题",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  const folderResearch = {
    id: "folder-research",
    name: "论文研究",
    position: 2,
    auto_classify: true,
    version: 1,
  };
  let savedFolderPayload: Record<string, unknown> | null = null;
  await mockP0Workspace(page, {
    kbs: [
      { ...kb, folder_id: folderResearch.id, version: 2 },
      { ...kbTwo, folder_id: null, version: 1 },
    ],
    folders: [folderResearch, folderEmpty],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, payload, respond }) => {
      if (method === "PATCH" && path === `/folders/${folderResearch.id}`) {
        const body = payload as {
          name: string;
          position: number;
          auto_classify: boolean;
        };
        savedFolderPayload = body;
        await respond({
          id: folderResearch.id,
          name: body.name,
          position: body.position,
          auto_classify: body.auto_classify,
          version: 2,
        });
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await expect(
    space.locator(".space-folder-title h3"),
  ).toHaveText(["空白专题", "论文研究", "未分组"]);

  const emptySection = space.locator(
    "section[aria-label='文件夹 空白专题']",
  );
  const researchSection = space.locator(
    "section[aria-label='文件夹 论文研究']",
  );
  const ungroupedSection = space.locator("section[aria-label='未分组']");
  await expect(emptySection.locator(".space-count-tag")).toHaveText(
    "0 个知识库",
  );
  await expect(emptySection.locator(".space-auto-classify-tag")).toHaveText(
    "自动跨库归类关闭",
  );
  await expect(emptySection.locator(".space-folder-empty")).toContainText(
    "还没有知识库",
  );
  await expect(
    emptySection.getByRole("button", {
      name: "在文件夹「空白专题」新建知识库",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(researchSection.locator(".space-count-tag")).toHaveText(
    "1 个知识库",
  );
  await expect(researchSection.locator(".space-auto-classify-tag")).toHaveText(
    "允许自动跨库归类",
  );
  await expect(
    researchSection.getByRole("heading", { name: kb.name, exact: true }),
  ).toBeVisible();
  await expect(ungroupedSection).toHaveClass(/is-ungrouped/);
  await expect(ungroupedSection.locator(".space-count-tag")).toHaveText(
    "1 个知识库",
  );
  await expect(
    ungroupedSection.getByRole("heading", { name: kbTwo.name, exact: true }),
  ).toBeVisible();

  const collapseButton = researchSection.getByRole("button", {
    name: "折叠文件夹 论文研究",
    exact: true,
  });
  await expect(collapseButton).toHaveAttribute("aria-expanded", "true");
  await collapseButton.focus();
  await page.keyboard.press("Enter");
  const expandButton = researchSection.getByRole("button", {
    name: "展开文件夹 论文研究",
    exact: true,
  });
  await expect(expandButton).toHaveAttribute("aria-expanded", "false");
  await expect(
    researchSection.getByRole("heading", { name: kb.name, exact: true }),
  ).toBeHidden();
  await expect(researchSection.locator(".space-count-tag")).toBeVisible();
  await expandButton.focus();
  await page.keyboard.press("Space");
  await expect(collapseButton).toHaveAttribute("aria-expanded", "true");
  await expect(
    researchSection.getByRole("heading", { name: kb.name, exact: true }),
  ).toBeVisible();

  await researchSection
    .getByRole("button", { name: "编辑文件夹", exact: true })
    .click();
  const editDialog = page
    .locator(".ant-modal")
    .filter({ hasText: "编辑文件夹" });
  const autoClassify = editDialog.getByRole("checkbox", {
    name: "允许自动跨库归类（默认关闭）",
  });
  await expect(autoClassify).toBeChecked();
  await editDialog
    .getByRole("button", { name: "保存文件夹", exact: true })
    .click();
  await expect(editDialog).toBeHidden();
  expect(savedFolderPayload).toMatchObject({
    name: "论文研究",
    position: 2,
    auto_classify: true,
  });
  await expect(researchSection.locator(".space-auto-classify-tag")).toHaveText(
    "允许自动跨库归类",
  );
});

test("empty folder create defaults target and resets after cancel, syncing space and switcher", async ({
  page,
}) => {
  const folderResearch = {
    id: "folder-research",
    name: "论文研究",
    position: 1,
    auto_classify: true,
    version: 1,
  };
  const folderEmpty = {
    id: "folder-empty",
    name: "空白专题",
    position: 2,
    auto_classify: false,
    version: 0,
  };
  const createPayloads: Array<Record<string, unknown>> = [];
  const serverKbs: MockKb[] = [
    { ...kb, folder_id: folderResearch.id, version: 1 },
    { ...kbTwo, folder_id: null, version: 0 },
  ];
  await mockP0Workspace(page, {
    kbs: serverKbs,
    folders: [folderResearch, folderEmpty],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/kb" && method === "GET") {
        await respond(serverKbs);
        return "handled";
      }
      if (path === "/kb" && method === "POST") {
        const body = payload as Record<string, unknown>;
        createPayloads.push(body);
        const created = {
          ...kb,
          id: "kb-created-empty",
          name: body.name as string,
          description: (body.description as string) || "",
          tags: (body.tags as string[]) || [],
          folder_id: (body.folder_id as string | null) ?? null,
          version: 0,
        };
        serverKbs.push(created);
        await respond(created);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  const emptySection = space.locator(
    "section[aria-label='文件夹 空白专题']",
  );
  const folderField = () =>
    page
      .getByRole("dialog")
      .locator(".ant-form-item")
      .filter({ hasText: "保存到文件夹" });

  await emptySection
    .getByRole("button", {
      name: "在文件夹「空白专题」新建知识库",
      exact: true,
    })
    .click();
  let dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(folderField().locator(".ant-select-selection-item")).toHaveText(
    "空白专题",
  );
  await dialog
    .getByRole("textbox", { name: "知识库名称" })
    .fill("空白专题首个库");
  await dialog.getByRole("button", { name: /取\s*消/, exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await space
    .getByRole("button", { name: "新建知识库", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(folderField().locator(".ant-select-selection-item")).toHaveText(
    "未分组",
  );
  await dialog.getByRole("button", { name: /取\s*消/, exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await emptySection
    .getByRole("button", {
      name: "在文件夹「空白专题」新建知识库",
      exact: true,
    })
    .click();
  dialog = page.getByRole("dialog");
  await expect(folderField().locator(".ant-select-selection-item")).toHaveText(
    "空白专题",
  );
  await dialog
    .getByRole("textbox", { name: "知识库名称" })
    .fill("空白专题首个库");
  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(createPayloads).toHaveLength(1);
  expect(createPayloads[0]).toMatchObject({
    name: "空白专题首个库",
    folder_id: folderEmpty.id,
  });
  await expect(page.locator(".overview-hero h1")).toContainText(
    "空白专题首个库",
  );

  const sidebarWithPanel = await openLibrarySwitcher(page);
  const panel = sidebarWithPanel.locator("#kb-switcher-panel");
  await expect(
    panel.locator("section[aria-label='文件夹 空白专题']"),
  ).toContainText("空白专题首个库");
  await expect(
    panel.locator("section[aria-label='文件夹 论文研究']"),
  ).toContainText(kb.name);
  await expect(panel.locator("section[aria-label='未分组']")).toContainText(
    kbTwo.name,
  );
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await sidebarWithPanel
    .getByRole("button", { name: "我的空间", exact: true })
    .click();
  const createdSection = page.locator(
    "section[aria-label='文件夹 空白专题']",
  );
  await expect(createdSection.locator(".space-count-tag")).toHaveText(
    "1 个知识库",
  );
  await expect(
    createdSection.getByRole("heading", {
      name: "空白专题首个库",
      exact: true,
    }),
  ).toBeVisible();
  await expect(createdSection.locator(".space-folder-empty")).toHaveCount(0);
});

test("global create can explicitly choose a folder", async ({ page }) => {
  const folderResearch = {
    id: "folder-research",
    name: "论文研究",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  const createPayloads: Array<Record<string, unknown>> = [];
  const serverKbs: MockKb[] = [{ ...kb, folder_id: null, version: 0 }];
  await mockP0Workspace(page, {
    kbs: serverKbs,
    folders: [folderResearch],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/kb" && method === "POST") {
        const body = payload as Record<string, unknown>;
        createPayloads.push(body);
        const created = {
          ...kb,
          id: "kb-global-folder",
          name: body.name as string,
          folder_id: (body.folder_id as string | null) ?? null,
          version: 0,
        };
        serverKbs.push(created);
        await respond(created);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await space
    .getByRole("button", { name: "新建知识库", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const folderSelect = dialog
    .locator(".ant-form-item")
    .filter({ hasText: "保存到文件夹" })
    .locator(".ant-select");
  await expect(folderSelect.locator(".ant-select-selection-item")).toHaveText(
    "未分组",
  );
  await folderSelect.click();
  await page
    .locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")
    .locator(".ant-select-item-option")
    .filter({ hasText: "论文研究" })
    .click();
  await expect(folderSelect.locator(".ant-select-selection-item")).toHaveText(
    "论文研究",
  );
  await dialog
    .getByRole("textbox", { name: "知识库名称" })
    .fill("全局指定文件夹库");
  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(createPayloads).toHaveLength(1);
  expect(createPayloads[0].folder_id).toBe(folderResearch.id);
  await expect(page.locator(".overview-hero h1")).toContainText(
    "全局指定文件夹库",
  );
  const sidebarWithPanel = await openLibrarySwitcher(page);
  await expect(
    sidebarWithPanel
      .locator("#kb-switcher-panel")
      .locator("section[aria-label='文件夹 论文研究']"),
  ).toContainText("全局指定文件夹库");
});

test("create target failure fails closed and requires explicit ungrouped retry", async ({
  page,
}) => {
  const folderGone = {
    id: "folder-gone",
    name: "会消失的文件夹",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  let folderList = [folderGone];
  let failFolderRead = false;
  let folderGetCalls = 0;
  const createPayloads: Array<Record<string, unknown>> = [];
  const serverKbs: MockKb[] = [
    { ...kb, folder_id: null, version: 0 },
  ];
  await mockP0Workspace(page, {
    kbs: serverKbs,
    folders: [folderGone],
    intercept: async ({ path, method, payload, route, respond }) => {
      if (path === "/folders" && method === "GET") {
        folderGetCalls += 1;
        if (failFolderRead) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "分组暂时不可用" },
          });
          return "handled";
        }
        await respond(folderList);
        return "handled";
      }
      if (path === "/kb" && method === "GET") {
        await respond(serverKbs);
        return "handled";
      }
      if (path === "/kb" && method === "POST") {
        const body = payload as Record<string, unknown>;
        createPayloads.push(body);
        if (body.folder_id === folderGone.id) {
          folderList = [];
          failFolderRead = true;
          await route.fulfill({
            status: 404,
            json: { code: "NOT_FOUND", message: "文件夹不存在", data: null },
          });
          return "handled";
        }
        if (body.folder_id === null) {
          const created = {
            ...kb,
            id: "kb-recovered",
            name: body.name as string,
            folder_id: null,
            version: 0,
          };
          serverKbs.push(created);
          await respond(created);
          return "handled";
        }
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "unexpected folder payload" },
        });
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await space
    .getByRole("button", {
      name: "在文件夹「会消失的文件夹」新建知识库",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog");
  const folderSelect = dialog
    .locator(".ant-form-item")
    .filter({ hasText: "保存到文件夹" })
    .locator(".ant-select");
  await expect(folderSelect.locator(".ant-select-selection-item")).toHaveText(
    "会消失的文件夹",
  );
  await dialog
    .getByRole("textbox", { name: "知识库名称" })
    .fill("放错位置测试库");
  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect.poll(() => createPayloads.length).toBe(1);
  await expect(dialog.locator(".kb-modal-error")).toContainText(
    "文件夹不存在",
  );
  await expect(dialog.locator(".kb-modal-folder-alert")).toContainText(
    "文件夹分组加载失败",
  );
  await expect(dialog.locator(".kb-modal-folder-alert")).toContainText(
    "不会自动改存到未分组或其他文件夹",
  );
  await expect(folderSelect.locator(".ant-select-selection-item")).toHaveText(
    "会消失的文件夹",
  );

  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect(dialog).toContainText(
    "文件夹分组尚未完整加载，请重试读取后再选择文件夹",
  );
  expect(createPayloads).toHaveLength(1);

  failFolderRead = false;
  await dialog
    .getByRole("button", { name: "重试读取", exact: true })
    .click();
  await expect.poll(() => folderGetCalls).toBe(3);
  await expect(dialog.locator(".kb-modal-folder-alert")).toContainText(
    "目标文件夹已不存在",
  );
  await expect(dialog.locator(".kb-modal-folder-alert")).toContainText(
    "不会自动改存到未分组或其他文件夹",
  );
  await expect(folderSelect).not.toContainText("会消失的文件夹");
  await expect(folderSelect.locator(".ant-select-selection-placeholder")).toHaveText(
    "选择保存位置",
  );

  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect(dialog).toContainText("目标文件夹已不存在，请重新选择保存位置");
  expect(createPayloads).toHaveLength(1);

  await folderSelect.click();
  await page
    .locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")
    .locator(".ant-select-item-option")
    .filter({ hasText: "未分组" })
    .click();
  await expect(folderSelect.locator(".ant-select-selection-item")).toHaveText(
    "未分组",
  );
  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(createPayloads).toHaveLength(2);
  expect(createPayloads[0].folder_id).toBe(folderGone.id);
  expect(createPayloads[1].folder_id).toBeNull();
  await expect(page.locator(".overview-hero h1")).toContainText(
    "放错位置测试库",
  );
});

test("folder create ignores duplicate submits while the first request is pending", async ({
  page,
}) => {
  const folderTarget = {
    id: "folder-target",
    name: "目标文件夹",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  let createCalls = 0;
  let releaseCreate: () => void = () => {};
  const createGate = new Promise<void>((resolve) => {
    releaseCreate = resolve;
  });
  await mockP0Workspace(page, {
    kbs: [{ ...kb, folder_id: null, version: 0 }],
    folders: [folderTarget],
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/kb" && method === "POST") {
        createCalls += 1;
        const body = payload as Record<string, unknown>;
        await createGate;
        await respond({
          ...kb,
          id: "kb-once",
          name: body.name as string,
          folder_id: (body.folder_id as string | null) ?? null,
          version: 0,
        });
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await space
    .getByRole("button", {
      name: "在文件夹「目标文件夹」新建知识库",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "知识库名称" })
    .fill("只创建一次");
  const submit = dialog.getByRole("button", {
    name: /创建知识库/,
  });
  await submit.evaluate((element) => {
    const button = element as HTMLButtonElement;
    button.click();
    button.click();
  });
  await expect.poll(() => createCalls).toBe(1);
  await page.waitForTimeout(120);
  expect(createCalls).toBe(1);
  await expect(submit).toHaveClass(/ant-btn-loading/);
  releaseCreate();
  await expect(dialog).toHaveCount(0);
  expect(createCalls).toBe(1);
  await expect(page.locator(".overview-hero h1")).toContainText("只创建一次");
});

test("moving a library updates space and switcher immediately and survives reload", async ({
  page,
}) => {
  const folderResearch = {
    id: "folder-research",
    name: "论文研究",
    position: 1,
    auto_classify: false,
    version: 0,
  };
  const folderEmpty = {
    id: "folder-empty",
    name: "待整理",
    position: 2,
    auto_classify: false,
    version: 0,
  };
  let serverKbs: MockKb[] = [
    { ...kb, folder_id: folderResearch.id, version: 2 },
    { ...kbTwo, folder_id: null, version: 1 },
  ];
  let holdNextKbList = false;
  let kbListStarted = 0;
  let kbListCompleted = 0;
  let releaseList: () => void = () => {};
  const listGate = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  let patchCalls = 0;
  await mockP0Workspace(page, {
    kbs: serverKbs,
    folders: [folderResearch, folderEmpty],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/kb" && method === "GET") {
        if (holdNextKbList) {
          holdNextKbList = false;
          kbListStarted += 1;
          await listGate;
        }
        await respond(serverKbs);
        if (kbListStarted > 0 && !holdNextKbList) kbListCompleted += 1;
        return "handled";
      }
      if (path === `/kb/${kbTwo.id}` && method === "PATCH") {
        patchCalls += 1;
        const body = payload as { folder_id?: string | null };
        serverKbs = serverKbs.map((item) =>
          item.id === kbTwo.id
            ? {
                ...item,
                folder_id: body.folder_id ?? null,
                version: (item.version ?? 0) + 1,
              }
            : item,
        );
        const updated = serverKbs.find((item) => item.id === kbTwo.id);
        holdNextKbList = true;
        await respond(updated);
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const ungrouped = page.locator("section[aria-label='未分组']");
  const moveSelect = ungrouped.getByRole("combobox", {
    name: `移动知识库 ${kbTwo.name}`,
  });
  await moveSelect.click();
  await page
    .locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")
    .locator(".ant-select-item-option")
    .filter({ hasText: "论文研究" })
    .click();
  await expect.poll(() => patchCalls).toBe(1);
  await expect.poll(() => kbListStarted).toBe(1);
  const researchSection = page.locator(
    "section[aria-label='文件夹 论文研究']",
  );
  await expect(
    researchSection.getByRole("heading", { name: kbTwo.name, exact: true }),
  ).toBeVisible();
  await expect(researchSection.locator(".space-count-tag")).toHaveText(
    "2 个知识库",
  );
  await expect(
    page.locator("section[aria-label='未分组'] .space-count-tag"),
  ).toHaveText("0 个知识库");

  const sidebarWithPanel = await openLibrarySwitcher(page);
  const panel = sidebarWithPanel.locator("#kb-switcher-panel");
  await expect(
    panel.locator("section[aria-label='文件夹 论文研究']"),
  ).toContainText(kbTwo.name);
  await expect(panel.locator("section[aria-label='未分组']")).toHaveCount(0);

  releaseList();
  await expect.poll(() => kbListCompleted).toBeGreaterThan(0);
  await page.reload();
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);
  const sidebarAfterReload = await openLibrarySwitcher(page);
  const panelAfterReload = sidebarAfterReload.locator("#kb-switcher-panel");
  await expect(
    panelAfterReload.locator("section[aria-label='文件夹 论文研究']"),
  ).toContainText(kbTwo.name);
  await expect(
    panelAfterReload.locator("section[aria-label='未分组']"),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panelAfterReload).toHaveCount(0);
  await sidebarAfterReload
    .getByRole("button", { name: "我的空间", exact: true })
    .click();
  const researchAfterReload = page.locator(
    "section[aria-label='文件夹 论文研究']",
  );
  await expect(researchAfterReload.locator(".space-count-tag")).toHaveText(
    "2 个知识库",
  );
  await expect(
    researchAfterReload.getByRole("heading", {
      name: kbTwo.name,
      exact: true,
    }),
  ).toBeVisible();
});

test("global create stays explicit when folder list fails to load", async ({
  page,
}) => {
  const createPayloads: Array<Record<string, unknown>> = [];
  const serverKbs: MockKb[] = [{ ...kb, folder_id: null, version: 0 }];
  let folderGetCalls = 0;
  await mockP0Workspace(page, {
    kbs: serverKbs,
    intercept: async ({ path, method, payload, route, respond }) => {
      if (path === "/folders" && method === "GET") {
        folderGetCalls += 1;
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "分组服务不可用" },
        });
        return "handled";
      }
      if (path === "/kb" && method === "POST") {
        const body = payload as Record<string, unknown>;
        createPayloads.push(body);
        const created = {
          ...kb,
          id: "kb-ungrouped-on-error",
          name: body.name as string,
          folder_id: (body.folder_id as string | null) ?? null,
          version: 0,
        };
        serverKbs.push(created);
        await respond(created);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  const space = page.locator(".templates-view");
  await expect(space.locator(".space-folder-alert")).toContainText(
    "文件夹分组加载失败",
  );
  await expect(
    space.locator("section[aria-label='文件夹 论文研究']"),
  ).toHaveCount(0);
  expect(folderGetCalls).toBe(1);
  await space
    .getByRole("button", { name: "新建知识库", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const folderSelect = dialog
    .locator(".ant-form-item")
    .filter({ hasText: "保存到文件夹" })
    .locator(".ant-select");
  await expect(dialog.locator(".kb-modal-folder-alert")).toContainText(
    "文件夹分组加载失败",
  );
  await expect(dialog.locator(".kb-modal-folder-alert")).toContainText(
    "分组服务不可用",
  );
  await expect(folderSelect.locator(".ant-select-selection-item")).toHaveText(
    "未分组",
  );
  await folderSelect.click();
  const options = page
    .locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden)")
    .locator(".ant-select-item-option");
  await expect(options).toHaveText(["未分组"]);
  await page.keyboard.press("Escape");
  await dialog
    .getByRole("textbox", { name: "知识库名称" })
    .fill("分组失败时仍可建库");
  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(createPayloads).toHaveLength(1);
  expect(createPayloads[0].folder_id).toBeNull();
  await expect(page.locator(".overview-hero h1")).toContainText(
    "分组失败时仍可建库",
  );
});

test("my space folders remain keyboard operable without overflow at 320px", async ({
  page,
}, testInfo) => {
  const folders = [
    {
      id: "folder-long",
      name: "阅读摘录与长期专题收藏夹（超长名称）",
      position: 0,
      auto_classify: false,
      version: 0,
    },
    {
      id: "folder-empty",
      name: "待整理专题",
      position: 1,
      auto_classify: false,
      version: 0,
    },
  ];
  await mockP0Workspace(page, {
    kbs: [
      {
        ...kb,
        name: "绘画知识与构图练习的长期整理空间",
        folder_id: "folder-long",
        version: 1,
      },
    ],
    folders,
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "打开侧栏", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "我的空间", exact: true }).click();
  await expect(sidebar).toBeHidden();
  const space = page.locator(".templates-view");
  const noHorizontalOverflow = async () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
  await expect.poll(noHorizontalOverflow).toBe(true);

  const longSection = space.locator(
    "section[aria-label='文件夹 阅读摘录与长期专题收藏夹（超长名称）']",
  );
  const sectionBox = await longSection.boundingBox();
  expect(sectionBox).not.toBeNull();
  expect(sectionBox!.x).toBeGreaterThanOrEqual(0);
  expect(sectionBox!.x + sectionBox!.width).toBeLessThanOrEqual(321);

  const collapse = longSection.getByRole("button", {
    name: "折叠文件夹 阅读摘录与长期专题收藏夹（超长名称）",
    exact: true,
  });
  await collapse.focus();
  await page.keyboard.press("Enter");
  const expand = longSection.getByRole("button", {
    name: "展开文件夹 阅读摘录与长期专题收藏夹（超长名称）",
    exact: true,
  });
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(longSection.locator(".space-count-tag")).toBeVisible();
  await expect(
    longSection.getByRole("heading", {
      name: "绘画知识与构图练习的长期整理空间",
      exact: true,
    }),
  ).toBeHidden();

  const emptySection = space.locator("section[aria-label='文件夹 待整理专题']");
  const mobileCreate = emptySection.getByRole("button", {
    name: "在文件夹「待整理专题」新建知识库",
    exact: true,
  });
  await mobileCreate.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(
    dialog
      .locator(".ant-form-item")
      .filter({ hasText: "保存到文件夹" })
      .locator(".ant-select-selection-item"),
  ).toHaveText("待整理专题");
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(321);
  await expect.poll(noHorizontalOverflow).toBe(true);
  await dialog
    .getByRole("button", { name: "创建知识库", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    dialog.getByRole("button", { name: "创建知识库", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("my-space-mobile-320.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(mobileCreate).toBeFocused();
});

test("export modes describe content and preserve legacy default payload", async ({
  page,
}) => {
  const exportPayloads: Array<Record<string, unknown>> = [];
  const treePaths: string[] = [];
  const forbiddenModelRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (
      request.method() === "POST" &&
      /\/api\/v1\/(?:points\/ask|organization\/kb\/.*\/jobs|templates\/preview|llm\/test)/.test(
        url,
      )
    ) {
      forbiddenModelRequests.push(url);
    }
  });
  await mockP0Workspace(page, {
    kbs: [
      { ...kb, folder_id: null, version: 0 },
      { ...kbTwo, folder_id: null, version: 0 },
    ],
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0, [kbTwo.id]: 0 },
    intercept: async ({ path, method, payload, route }) => {
      if (
        method === "GET" &&
        /^\/organization\/kb\/[^/]+\/tree$/.test(path)
      ) {
        treePaths.push(path);
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              version: 1,
              nodes: [makeTopicNode(kb.id, "topic-root", "根章节")],
              placements: [],
            },
          },
        });
        return "handled";
      }
      if (path === "/exports" && method === "POST") {
        exportPayloads.push(payload as Record<string, unknown>);
        await route.fulfill({
          contentType: "application/zip",
          headers: {
            "Content-Disposition": 'attachment; filename="knowflow-export.zip"',
          },
          body: Buffer.from("PK-test-export"),
        });
        return "handled";
      }
      return "continue";
    },
  });
  await page.getByRole("button", { name: "数据导出", exact: true }).click();
  const librarySelect = page.getByRole("combobox", {
    name: "选择导出知识库",
  });
  await librarySelect.click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle(kb.name, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await page.keyboard.press("Escape");

  const modeInfo = page.locator(".export-mode-info");
  const downloadButton = page.getByRole("button", { name: "下载所选知识库" });
  await expect(modeInfo).toContainText("结构化 JSON");
  await expect(modeInfo).toContainText("兼容旧版导出");
  await expect(
    page.getByRole("checkbox", { name: "包含原文", exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", {
      name: "包含归档知识、合并记录及综述历史",
      exact: true,
    }),
  ).not.toBeChecked();
  const treeCallsBeforeNoteModes = treePaths.length;

  let download = page.waitForEvent("download");
  await downloadButton.click();
  expect((await download).suggestedFilename()).toBe("knowflow-export.zip");
  expect(exportPayloads[0]).toEqual({
    kb_ids: [kb.id],
    format: "json",
    include_original: false,
    include_history: false,
  });

  const modeSelect = page.locator(".export-mode-select");
  await modeSelect.click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("纯净 Markdown 笔记", { exact: true })
    .click();
  await expect(modeInfo).toContainText("纯净 Markdown 笔记");
  await expect(modeInfo).toContainText("不包含系统 ID、技术字段、标签、摘要、来源、原文");
  await expect(page.locator(".export-scope")).toBeVisible();
  await expect.poll(() => treePaths.length).toBe(treeCallsBeforeNoteModes + 1);
  await expect(page.locator(".export-scope-heading")).toContainText(
    "选中父章节会自动包含其全部子章节",
  );
  await expect(page.locator(".export-scope-heading")).toContainText(
    "未选章节和未归类知识点不会导出",
  );
  await expect(page.locator(".export-scope-heading")).toContainText(
    "空选择不会回退为整库",
  );
  expect(
    await page.getByRole("checkbox").count(),
  ).toBe(0);
  await expect(downloadButton).toBeEnabled();
  download = page.waitForEvent("download");
  await downloadButton.click();
  await download;
  expect(exportPayloads[1]).toEqual({
    kb_ids: [kb.id],
    format: "clean_markdown",
    include_original: false,
    include_history: false,
  });

  await modeSelect.click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("完整学习笔记", { exact: true })
    .click();
  await expect(modeInfo).toContainText("完整学习笔记");
  await expect(modeInfo).toContainText("默认不导出");
  await expect(modeInfo).toContainText("无法按章节可靠拆分");
  await expect(modeInfo).toContainText("整篇省略其原文");
  const summaryCheckbox = page.getByRole("checkbox", {
    name: "包含已有摘要与引用",
  });
  const wikiCheckbox = page.getByRole("checkbox", {
    name: "包含精选问答（仅已发布）",
  });
  const sourcesCheckbox = page.getByRole("checkbox", {
    name: "包含来源资料（标题、链接与资料摘要）",
  });
  const tagsCheckbox = page.getByRole("checkbox", { name: "包含标签" });
  const originalCheckbox = page.getByRole("checkbox", {
    name: "包含原文",
    exact: true,
  });
  await expect(summaryCheckbox).toBeChecked();
  await expect(wikiCheckbox).not.toBeChecked();
  await expect(sourcesCheckbox).not.toBeChecked();
  await expect(tagsCheckbox).not.toBeChecked();
  await expect(originalCheckbox).not.toBeChecked();
  await expect(page.locator(".export-privacy-note")).toContainText(
    "不会默认导出",
  );
  await expect(page.locator(".export-privacy-note")).toContainText(
    "无法按章节可靠拆分",
  );
  await expect(page.locator(".export-privacy-note")).toContainText(
    "省略整篇原文及共享的来源链接/资料摘要",
  );
  await expect(downloadButton).toBeEnabled();
  download = page.waitForEvent("download");
  await downloadButton.click();
  await download;
  expect(exportPayloads[2]).toEqual({
    kb_ids: [kb.id],
    format: "full_notes",
    include_original: false,
    include_history: false,
    include_summaries: true,
    include_wiki: false,
    include_sources: false,
    include_tags: false,
  });

  await wikiCheckbox.check();
  await sourcesCheckbox.check();
  await tagsCheckbox.check();
  await originalCheckbox.check();
  await summaryCheckbox.uncheck();
  download = page.waitForEvent("download");
  await downloadButton.click();
  await download;
  expect(exportPayloads[3]).toEqual({
    kb_ids: [kb.id],
    format: "full_notes",
    include_original: true,
    include_history: false,
    include_summaries: false,
    include_wiki: true,
    include_sources: true,
    include_tags: true,
  });

  await modeSelect.click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("结构化 JSON（兼容）", { exact: true })
    .click();
  await expect(
    page.getByRole("checkbox", { name: "包含原文", exact: true }),
  ).not.toBeChecked();
  await expect(
    page.getByRole("checkbox", {
      name: "包含归档知识、合并记录及综述历史",
      exact: true,
    }),
  ).not.toBeChecked();
  expect(forbiddenModelRequests).toEqual([]);
  expect(treePaths.length).toBe(treeCallsBeforeNoteModes + 1);
  expect(treePaths.at(-1)).toBe(`/organization/kb/${kb.id}/tree`);
});

test("export note chapter scope explains descendants and blocks empty fallback", async ({
  page,
}) => {
  const exportPayloads: Array<Record<string, unknown>> = [];
  const firstKb = { ...kb, name: "章节笔记库", folder_id: null, version: 0 };
  const secondKb = { ...kbTwo, name: "无章节库", folder_id: null, version: 0 };
  const root = {
    ...makeTopicNode(firstKb.id, "topic-root", "根章节"),
    position: 0,
  };
  const child = {
    ...makeTopicNode(firstKb.id, "topic-child", "子章节", "topic-root"),
    position: 0,
  };
  const sibling = {
    ...makeTopicNode(firstKb.id, "topic-sibling", "另一章节"),
    position: 1,
  };
  await mockP0Workspace(page, {
    kbs: [firstKb, secondKb],
    folders: [],
    contentsByKb: { [firstKb.id]: [], [secondKb.id]: [] },
    knowledgePointsByKb: { [firstKb.id]: 0, [secondKb.id]: 0 },
    intercept: async ({ path, method, payload, route }) => {
      if (
        method === "GET" &&
        path === `/organization/kb/${firstKb.id}/tree`
      ) {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: { version: 3, nodes: [root, child, sibling], placements: [] },
          },
        });
        return "handled";
      }
      if (
        method === "GET" &&
        path === `/organization/kb/${secondKb.id}/tree`
      ) {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: { version: 0, nodes: [], placements: [] },
          },
        });
        return "handled";
      }
      if (path === "/exports" && method === "POST") {
        exportPayloads.push(payload as Record<string, unknown>);
        await route.fulfill({
          contentType: "application/zip",
          headers: {
            "Content-Disposition": 'attachment; filename="knowflow-export.zip"',
          },
          body: Buffer.from("PK-test-export"),
        });
        return "handled";
      }
      return "continue";
    },
  });
  await page.getByRole("button", { name: "数据导出", exact: true }).click();
  const librarySelect = page.getByRole("combobox", {
    name: "选择导出知识库",
  });
  await librarySelect.click();
  const dropdown = page.locator(".ant-select-dropdown:visible");
  await dropdown
    .getByTitle(firstKb.name, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await dropdown
    .getByTitle(secondKb.name, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await page.keyboard.press("Escape");
  await page.locator(".export-mode-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("纯净 Markdown 笔记", { exact: true })
    .click();
  const firstScope = page.locator(
    "section[aria-label='章节范围 章节笔记库']",
  );
  const secondScope = page.locator("section[aria-label='章节范围 无章节库']");
  await expect(firstScope).toContainText("3 个章节");
  await expect(secondScope).toContainText("暂无章节");
  await expect(
    secondScope.getByRole("radio", { name: "指定章节" }),
  ).toBeDisabled();
  await expect(secondScope).toContainText(
    "整库导出会把全部知识点放在末尾“未归类”",
  );
  const wholeRadio = firstScope.getByRole("radio", { name: "整库（全部章节）" });
  await expect(wholeRadio).toBeChecked();

  const downloadButton = page.getByRole("button", { name: "下载所选知识库" });
  await firstScope.getByRole("radio", { name: "指定章节" }).check();
  await expect(firstScope.locator(".export-scope-error")).toContainText(
    "请至少选择一个章节；空选择不会回退为整库导出。",
  );
  await expect(downloadButton).toBeDisabled();
  expect(exportPayloads).toEqual([]);

  const chapterSelect = firstScope.getByRole("combobox", {
    name: "选择章节 章节笔记库",
  });
  await chapterSelect.click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("根章节", { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await expect(
    page.locator(".ant-select-dropdown:visible").getByTitle("根章节 / 子章节", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(firstScope).toContainText("已选章节：根章节。父章节包含全部子章节");
  await expect(downloadButton).toBeEnabled();
  const download = page.waitForEvent("download");
  await downloadButton.click();
  await download;
  expect(exportPayloads).toEqual([
    {
      kb_ids: [firstKb.id, secondKb.id],
      format: "clean_markdown",
      include_original: false,
      include_history: false,
      topic_ids: { [firstKb.id]: ["topic-root"] },
    },
  ]);

  await firstScope
    .locator(".export-scope-select .ant-select-selection-item-remove")
    .first()
    .click();
  await expect(firstScope.locator(".export-scope-error")).toContainText(
    "请至少选择一个章节；空选择不会回退为整库导出。",
  );
  await expect(downloadButton).toBeDisabled();
  expect(exportPayloads).toHaveLength(1);
});

test("export retries chapter loading and download failures manually", async ({
  page,
}) => {
  let treeCalls = 0;
  let failNextExportTree = false;
  let exportCalls = 0;
  const exportPayloads: Array<Record<string, unknown>> = [];
  const scopedKb = { ...kb, folder_id: null, version: 0 };
  await mockP0Workspace(page, {
    kbs: [scopedKb],
    folders: [],
    contentsByKb: { [scopedKb.id]: [] },
    knowledgePointsByKb: { [scopedKb.id]: 0 },
    intercept: async ({ path, method, payload, route }) => {
      if (method === "GET" && path === `/organization/kb/${scopedKb.id}/tree`) {
        treeCalls += 1;
        if (failNextExportTree) {
          failNextExportTree = false;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节服务异常" },
          });
          return "handled";
        }
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              version: 1,
              nodes: [makeTopicNode(scopedKb.id, "topic-root", "根章节")],
              placements: [],
            },
          },
        });
        return "handled";
      }
      if (path === "/exports" && method === "POST") {
        exportCalls += 1;
        exportPayloads.push(payload as Record<string, unknown>);
        if (exportCalls === 1) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "导出服务异常" },
          });
          return "handled";
        }
        await route.fulfill({
          contentType: "application/zip",
          headers: {
            "Content-Disposition": 'attachment; filename="knowflow-export.zip"',
          },
          body: Buffer.from("PK-test-export"),
        });
        return "handled";
      }
      return "continue";
    },
  });
  await page.getByRole("button", { name: "数据导出", exact: true }).click();
  await page.getByRole("combobox", { name: "选择导出知识库" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle(scopedKb.name, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await page.keyboard.press("Escape");
  failNextExportTree = true;
  await page.locator(".export-mode-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("纯净 Markdown 笔记", { exact: true })
    .click();
  const scopeCard = page.locator("section[aria-label='章节范围 测试知识库']");
  const downloadButton = page.getByRole("button", { name: "下载所选知识库" });
  await expect(scopeCard.locator(".ant-alert-error")).toContainText(
    "章节读取失败",
  );
  await expect(scopeCard.locator(".ant-alert-error")).toContainText(
    "章节服务异常",
  );
  await expect(downloadButton).toBeDisabled();
  const callsBeforeRetry = treeCalls;
  await scopeCard.getByRole("button", { name: "重试读取章节" }).click();
  await expect.poll(() => treeCalls).toBe(callsBeforeRetry + 1);
  await expect(scopeCard.getByRole("radio", { name: "整库（全部章节）" })).toBeVisible();
  await expect(downloadButton).toBeEnabled();

  await downloadButton.click();
  await expect(page.locator(".export-error")).toContainText("导出失败");
  await expect(page.locator(".export-error")).toContainText("导出服务异常");
  expect(exportCalls).toBe(1);
  expect(exportPayloads).toHaveLength(1);
  const retryDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "重试下载" }).click();
  expect((await retryDownload).suggestedFilename()).toBe("knowflow-export.zip");
  expect(exportCalls).toBe(2);
  expect(exportPayloads[1]).toEqual(exportPayloads[0]);
  await expect(page.locator(".export-error")).toHaveCount(0);
});

test("export note view stays keyboard operable without overflow at 320px", async ({
  page,
}, testInfo) => {
  const mobileKb = { ...kb, name: "移动端笔记知识库", folder_id: null, version: 0 };
  const node = makeTopicNode(mobileKb.id, "topic-root", "色彩基础章节");
  await mockP0Workspace(page, {
    kbs: [mobileKb],
    folders: [],
    contentsByKb: { [mobileKb.id]: [] },
    knowledgePointsByKb: { [mobileKb.id]: 0 },
    intercept: async ({ path, method, route }) => {
      if (method === "GET" && path === `/organization/kb/${mobileKb.id}/tree`) {
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: { version: 1, nodes: [node], placements: [] },
          },
        });
        return "handled";
      }
      if (path === "/exports" && method === "POST") {
        await route.fulfill({
          contentType: "application/zip",
          headers: {
            "Content-Disposition": 'attachment; filename="knowflow-export.zip"',
          },
          body: Buffer.from("PK-test-export"),
        });
        return "handled";
      }
      return "continue";
    },
  });
  await page.setViewportSize({ width: 320, height: 568 });
  await page.getByRole("button", { name: "打开侧栏", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "数据导出", exact: true }).click();
  await expect(sidebar).toBeHidden();
  const noHorizontalOverflow = async () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
  await expect.poll(noHorizontalOverflow).toBe(true);

  await page.getByRole("combobox", { name: "选择导出知识库" }).click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle(mobileKb.name, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await page.keyboard.press("Escape");
  await page.locator(".export-mode-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("完整学习笔记", { exact: true })
    .click();
  const scopeCard = page.locator("section[aria-label='章节范围 移动端笔记知识库']");
  await expect(scopeCard.getByRole("radio", { name: "整库（全部章节）" })).toBeVisible();
  await scopeCard.getByRole("radio", { name: "指定章节" }).focus();
  await page.keyboard.press("Space");
  await expect(scopeCard.getByRole("radio", { name: "指定章节" })).toBeChecked();
  await expect(scopeCard.locator(".export-scope-error")).toContainText(
    "请至少选择一个章节",
  );
  const chapterSelect = scopeCard.getByRole("combobox", {
    name: "选择章节 移动端笔记知识库",
  });
  await chapterSelect.click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("色彩基础章节", { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await page.keyboard.press("Escape");
  const tagsCheckbox = page.getByRole("checkbox", { name: "包含标签" });
  await tagsCheckbox.focus();
  await page.keyboard.press("Space");
  await expect(tagsCheckbox).toBeChecked();
  await expect.poll(noHorizontalOverflow).toBe(true);
  const panelBox = await page.locator(".export-panel").boundingBox();
  expect(panelBox).not.toBeNull();
  expect(panelBox!.x).toBeGreaterThanOrEqual(0);
  expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(321);
  const downloadButton = page.getByRole("button", { name: "下载所选知识库" });
  await downloadButton.scrollIntoViewIfNeeded();
  await expect(downloadButton).toBeVisible();
  await expect(downloadButton).toBeEnabled();
  await page.screenshot({
    path: testInfo.outputPath("note-export-mobile-320.png"),
    animations: "disabled",
  });
});

test("settings sections, profile retry and export shortcut reuse data export", async ({
  page,
}) => {
  await mockWorkspace(page);
  let profile = { ...user };
  let failProfile = true;
  await page.route("**/api/v1/auth/me", async (route) => {
    const method = route.request().method();
    if (method === "PATCH") {
      if (failProfile) {
        failProfile = false;
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "资料保存失败" },
        });
        return;
      }
      profile = { ...profile, ...route.request().postDataJSON() };
    }
    await route.fulfill({
      json: { code: "OK", message: "", data: profile },
    });
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  for (const heading of ["个人信息", "AI 模型", "账户安全", "数据导出"]) {
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
  }
  for (const link of ["个人信息", "AI 模型", "账户安全", "数据导出"]) {
    await expect(page.getByRole("link", { name: link, exact: true })).toBeVisible();
  }
  await expect(page.getByText("私有存储", { exact: true })).toHaveCount(0);
  await expect(page.getByText("密钥隔离", { exact: true })).toHaveCount(0);
  const boundary = page.locator(".model-boundary-alert");
  await expect(boundary).toContainText("共享向量索引的 embedding");
  await expect(boundary).toContainText("不代表完全本地");
  await expect(boundary).toContainText("密钥只发送到所选供应商接口");
  await expect(page.locator(".security-summary")).toContainText(
    "修改密码或管理员重置后旧令牌立即失效",
  );

  const nickname = page.getByRole("textbox", { name: "昵称" });
  await nickname.fill("失败后保留的昵称");
  await page.getByRole("button", { name: "保存资料", exact: true }).click();
  await expect(page.locator(".settings-inline-error")).toContainText(
    "资料保存失败",
  );
  await expect(nickname).toHaveValue("失败后保留的昵称");
  await page.getByRole("button", { name: "保存资料", exact: true }).click();
  await expect(page.locator(".profile-copy strong")).toHaveText(
    "失败后保留的昵称",
  );
  await expect(page.locator(".settings-inline-error")).toHaveCount(0);

  await page
    .getByRole("button", { name: "前往数据导出", exact: true })
    .click();
  await expect(page.locator(".topbar-page")).toHaveText("数据导出");
  await expect(
    page.getByRole("heading", { name: "数据导出", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "选择导出知识库" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "下载所选知识库" }),
  ).toBeDisabled();
});

test("AI model quick setup separates draft test and saved state and never reuses old keys", async ({
  page,
}) => {
  await mockWorkspace(page);
  type MockConfig = {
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
  const configs: MockConfig[] = [];
  let selected = "none";
  const draftCalls: Array<Record<string, unknown>> = [];
  const saveCalls: Array<Record<string, unknown>> = [];
  let failNextDraft = true;
  let failNextSave = true;
  let savedTestCalls = 0;
  await page.route("**/api/v1/user-models**", async (route) => {
    const method = route.request().method();
    const path = new URL(route.request().url()).pathname;
    if (method === "GET" && path.endsWith("/user-models")) {
      await route.fulfill({
        json: {
          code: "OK",
          data: { configs, selected, key_storage_available: true },
        },
      });
      return;
    }
    if (method === "POST" && path.endsWith("/user-models/test")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      draftCalls.push(body);
      if (failNextDraft) {
        failNextDraft = false;
        await route.fulfill({
          status: 502,
          json: { code: "LLM_ERROR", message: "模型连接测试失败，请检查输入" },
        });
        return;
      }
      await route.fulfill({
        json: {
          code: "OK",
          data: {
            provider: body.provider,
            model: body.model,
            connected: true,
            used_saved_key: Boolean(body.config_id),
          },
        },
      });
      return;
    }
    if (method === "POST" && path.endsWith("/user-models")) {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      saveCalls.push(body);
      if (failNextSave) {
        failNextSave = false;
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "模型配置保存失败" },
        });
        return;
      }
      const config: MockConfig = {
        id: "model-one",
        name: String(body.name),
        provider: String(body.provider),
        model: String(body.model),
        base_url:
          String(body.base_url || "") || "https://api.deepseek.com/v1",
        enabled: Boolean(body.enabled),
        version: 0,
        has_key: true,
        key_hint: "••••-123",
      };
      configs.push(config);
      if (body.set_default) selected = config.id;
      await route.fulfill({
        json: { code: "OK", message: "", data: config },
      });
      return;
    }
    if (method === "POST" && /\/user-models\/[^/]+\/test$/.test(path)) {
      savedTestCalls += 1;
      const config = configs.find(
        (item) => item.id === path.split("/").at(-2),
      );
      await route.fulfill({
        json: {
          code: "OK",
          data: {
            provider: config?.provider,
            model: config?.model || "deepseek-chat",
            connected: true,
            used_saved_key: true,
          },
        },
      });
      return;
    }
    if (method === "POST" && path.endsWith("/selection")) {
      selected = route.request().postDataJSON().config_id;
      await route.fulfill({ json: { code: "OK", data: null } });
      return;
    }
    await route.fulfill({
      json: {
        code: "OK",
        data: { configs, selected, key_storage_available: true },
      },
    });
  });
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/api\/v1\/(?:user-models\/(?:test|[^/]+\/test)|llm\/test|points\/ask)/.test(
        request.url(),
      )
    ) {
      modelRequests.push(request.url());
    }
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "AI 模型", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("还没有个人模型配置")).toBeVisible();
  expect(draftCalls).toEqual([]);
  expect(saveCalls).toEqual([]);
  expect(modelRequests).toEqual([]);

  await page.getByRole("button", { name: "新增个人模型", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const secret = "sk-draft-secret-123";
  const advanced = dialog.getByRole("button", {
    name: "高级地址设置",
    exact: true,
  });
  await expect(advanced).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.getByLabel("服务地址", { exact: true })).toHaveCount(0);
  await dialog.locator(".model-provider-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("DeepSeek", { exact: true })
    .click();
  await dialog.locator(".model-preset-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("deepseek-chat", { exact: true })
    .click();
  const modelInput = dialog.getByRole("textbox", { name: "模型名称" });
  await expect(modelInput).toHaveValue("deepseek-chat");
  await dialog
    .getByRole("textbox", { name: "配置名称" })
    .fill("我的 DeepSeek 工作模型");
  const apiKeyInput = dialog.getByLabel("API Key", { exact: true });
  await apiKeyInput.fill(secret);

  await dialog
    .getByRole("button", { name: "测试当前输入", exact: true })
    .click();
  await expect(dialog.locator(".model-draft-test-state")).toContainText(
    "测试失败（输入已保留）",
  );
  await expect(dialog.locator(".model-draft-test-state")).toContainText(
    "模型连接测试失败",
  );
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("textbox", { name: "配置名称" }),
  ).toHaveValue("我的 DeepSeek 工作模型");
  await expect(modelInput).toHaveValue("deepseek-chat");
  await expect(apiKeyInput).toHaveValue(secret);
  await expect(page.locator("body")).not.toContainText(secret);
  expect(draftCalls).toHaveLength(1);
  expect(draftCalls[0]).toEqual({
    provider: "deepseek",
    model: "deepseek-chat",
    base_url: "",
    api_key: secret,
  });

  await dialog
    .getByRole("button", { name: "测试当前输入", exact: true })
    .click();
  await expect(dialog.locator(".model-draft-test-state")).toContainText(
    "测试通过（尚未保存）",
  );
  await expect(dialog.locator(".model-draft-test-state")).toContainText(
    "deepseek / deepseek-chat",
  );
  expect(draftCalls).toHaveLength(2);
  expect(saveCalls).toEqual([]);
  expect(configs).toEqual([]);

  await dialog.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(dialog.locator(".model-form-error")).toContainText(
    "模型配置保存失败",
  );
  await expect(dialog).toBeVisible();
  await expect(apiKeyInput).toHaveValue(secret);
  expect(saveCalls).toHaveLength(1);
  expect(configs).toEqual([]);
  await dialog.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(saveCalls).toHaveLength(2);
  expect(saveCalls[1]).toMatchObject({
    name: "我的 DeepSeek 工作模型",
    provider: "deepseek",
    model: "deepseek-chat",
    base_url: "",
    api_key: secret,
  });
  expect(configs).toHaveLength(1);
  const savedCard = page.locator(".model-config-card");
  await expect(savedCard).toContainText("我的 DeepSeek 工作模型");
  await expect(savedCard.getByText("••••-123", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(secret);

  await savedCard
    .getByRole("button", { name: "测试已保存连接", exact: true })
    .click();
  await expect(savedCard.locator(".model-row-test-state")).toContainText(
    "已保存配置：连接通过",
  );
  expect(savedTestCalls).toBe(1);

  await savedCard.getByRole("button", { name: "编辑配置", exact: true }).click();
  const editDialog = page.getByRole("dialog");
  await expect(editDialog.getByLabel("API Key", { exact: true })).toHaveValue(
    "",
  );
  await expect(
    editDialog.getByLabel("服务地址", { exact: true }),
  ).toHaveCount(0);
  await editDialog
    .getByRole("button", { name: "测试当前输入", exact: true })
    .click();
  await expect(editDialog.locator(".model-draft-test-state")).toContainText(
    "复用该配置已保存的密钥",
  );
  expect(draftCalls.at(-1)).toEqual({
    provider: "deepseek",
    model: "deepseek-chat",
    base_url: "https://api.deepseek.com/v1",
    api_key: "",
    config_id: "model-one",
  });

  await editDialog.locator(".model-provider-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("OpenAI", { exact: true })
    .click();
  const editModelInput = editDialog.getByRole("textbox", {
    name: "模型名称",
  });
  await expect(editModelInput).toHaveValue("");
  await editModelInput.fill("gpt-4o-mini");
  const callsBeforeChangedProvider = draftCalls.length;
  await editDialog
    .getByRole("button", { name: "测试当前输入", exact: true })
    .click();
  await expect(editDialog.locator(".model-form-error")).toContainText(
    "更换供应商或服务地址后",
  );
  await expect(editDialog.locator(".model-form-error")).toContainText(
    "重新填写 API Key",
  );
  expect(draftCalls).toHaveLength(callsBeforeChangedProvider);
  await expect(editModelInput).toHaveValue("gpt-4o-mini");

  await editDialog.locator(".model-provider-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("DeepSeek", { exact: true })
    .click();
  await editDialog.locator(".model-preset-select").click();
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("deepseek-chat", { exact: true })
    .click();
  const advancedEdit = editDialog.getByRole("button", {
    name: "高级地址设置",
    exact: true,
  });
  await advancedEdit.click();
  await expect(advancedEdit).toHaveAttribute("aria-expanded", "true");
  const addressInput = editDialog.getByLabel("服务地址", { exact: true });
  await addressInput.fill("https://proxy.example/v1");
  const callsBeforeChangedAddress = draftCalls.length;
  await editDialog
    .getByRole("button", { name: "测试当前输入", exact: true })
    .click();
  await expect(editDialog.locator(".model-form-error")).toContainText(
    "重新填写 API Key",
  );
  expect(draftCalls).toHaveLength(callsBeforeChangedAddress);
  await expect(addressInput).toHaveValue("https://proxy.example/v1");
  await editDialog
    .getByLabel("API Key", { exact: true })
    .fill("sk-new-address-key");
  await editDialog
    .getByRole("button", { name: "测试当前输入", exact: true })
    .click();
  await expect(editDialog.locator(".model-draft-test-state")).toContainText(
    "测试通过（尚未保存）",
  );
  expect(draftCalls.at(-1)).toEqual({
    provider: "deepseek",
    model: "deepseek-chat",
    base_url: "https://proxy.example/v1",
    api_key: "sk-new-address-key",
  });
  expect(JSON.stringify(draftCalls.at(-1))).not.toContain(secret);
  await editDialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(modelRequests.length).toBeGreaterThanOrEqual(4);
});

test("settings model list load and password failures preserve input and can retry", async ({
  page,
}) => {
  await mockWorkspace(page);
  let modelGetCalls = 0;
  let allowModelSuccess = false;
  await page.route("**/api/v1/user-models**", async (route) => {
    if (route.request().method() === "GET") {
      modelGetCalls += 1;
      if (!allowModelSuccess) {
        await route.fulfill({
          status: 500,
          json: { code: "ERROR", message: "模型配置列表异常" },
        });
        return;
      }
      await route.fulfill({
        json: {
          code: "OK",
          data: { configs: [], selected: "none", key_storage_available: true },
        },
      });
      return;
    }
    await route.fulfill({ json: { code: "OK", data: null } });
  });
  const passwordPayloads: Array<Record<string, unknown>> = [];
  let failPassword = true;
  await page.route("**/api/v1/auth/password", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    passwordPayloads.push(body);
    if (failPassword) {
      failPassword = false;
      await route.fulfill({
        status: 422,
        json: { code: "VALIDATION_ERROR", message: "当前密码不正确" },
      });
      return;
    }
    await route.fulfill({
      json: { code: "OK", message: "密码已修改，请重新登录", data: null },
    });
  });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".model-load-error")).toContainText(
    "模型配置列表异常",
  );
  const callsBeforeRetry = modelGetCalls;
  allowModelSuccess = true;
  await page.getByRole("button", { name: "重新加载配置", exact: true }).click();
  await expect.poll(() => modelGetCalls).toBeGreaterThan(callsBeforeRetry);
  await expect(page.locator(".model-load-error")).toHaveCount(0);
  await expect(page.getByText("还没有个人模型配置")).toBeVisible();

  await page.locator("#current_password").fill("wrong-current-123");
  await page.locator("#new_password").fill("new-secret123");
  await page.locator("#confirm_password").fill("new-secret123");
  await page.getByRole("button", { name: "修改密码", exact: true }).click();
  await expect(page.locator(".settings-inline-error")).toContainText(
    "当前密码不正确",
  );
  await expect(page.locator("#current_password")).toHaveValue(
    "wrong-current-123",
  );
  await expect(page.locator("#new_password")).toHaveValue("new-secret123");
  await expect(page.locator("#confirm_password")).toHaveValue("new-secret123");
  expect(page.url()).not.toMatch(/\/login$/);
  expect(passwordPayloads).toHaveLength(1);
  expect(passwordPayloads[0]).toEqual({
    current_password: "wrong-current-123",
    new_password: "new-secret123",
  });

  await page.locator("#current_password").fill("secret123");
  await page.getByRole("button", { name: "修改密码", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(passwordPayloads).toHaveLength(2);
  expect(
    await page.evaluate(() => localStorage.getItem("knowflow-token")),
  ).toBeNull();
});

test("settings page stays keyboard operable without overflow at 320px", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mockWorkspace(page);
  await page.getByRole("button", { name: "打开侧栏", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "设置", exact: true }).click();
  await expect(sidebar).toBeHidden();
  const noHorizontalOverflow = async () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
  await expect.poll(noHorizontalOverflow).toBe(true);
  for (const heading of ["个人信息", "AI 模型", "账户安全", "数据导出"]) {
    await expect(
      page.getByRole("heading", { name: heading, exact: true }),
    ).toBeVisible();
  }
  const addButton = page.getByRole("button", {
    name: "新增个人模型",
    exact: true,
  });
  await addButton.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const advanced = dialog.getByRole("button", {
    name: "高级地址设置",
    exact: true,
  });
  await advanced.focus();
  await page.keyboard.press("Enter");
  await expect(advanced).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByLabel("服务地址", { exact: true })).toBeVisible();
  await expect.poll(noHorizontalOverflow).toBe(true);
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(321);
  const testButton = dialog.getByRole("button", {
    name: "测试当前输入",
    exact: true,
  });
  await testButton.scrollIntoViewIfNeeded();
  await expect(testButton).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "保存配置", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("settings-mobile-320.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

async function openAntSelect(page: Page, label: string) {
  const combobox = page.getByRole("combobox", { name: label, exact: true });
  await combobox
    .locator("xpath=ancestor::div[contains(@class,'ant-select-selector')][1]")
    .click();
  return combobox;
}

async function chooseAntOption(
  page: Page,
  label: string,
  optionTitle: string,
) {
  await openAntSelect(page, label);
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle(optionTitle, { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
}

const templateFixtureBase = {
  user_id: "user-one",
  description: "",
  created_at: stamp,
  updated_at: stamp,
};

test("template scenario library shows six examples, preserves field keys, avoids duplicate creation and reopens customized templates", async ({
  page,
}) => {
  const legacyDefault = {
    ...templateFixtureBase,
    id: "tpl-legacy-default",
    name: "旧版默认模板",
    fields: [
      { name: "old_field", label: "旧字段", required: true, max_length: null },
    ],
    default_style: "detailed",
    is_default: true,
  };
  const storedTemplates: Array<Record<string, unknown>> = [legacyDefault];
  const createPayloads: Array<Record<string, unknown>> = [];
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (
      url.includes("/templates/preview") ||
      url.includes("/llm/test") ||
      url.includes("/points/ask") ||
      (request.method() !== "GET" &&
        (url.includes("/organization/") || url.includes("/contents/") && !url.includes("/contents/text")))
    ) {
      modelRequests.push(`${request.method()} ${url}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(storedTemplates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        const saved = {
          ...templateFixtureBase,
          id: "tpl-scenario-created",
          ...body,
        };
        storedTemplates.push(saved);
        await respond(saved);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await expect(page.locator(".scenario-grid")).toBeVisible();
  await expect(page.locator(".scenario-card")).toHaveCount(6);
  for (const name of [
    "学习笔记",
    "艺术设计笔记",
    "编程技术笔记",
    "工作项目记录",
    "阅读研究笔记",
    "生活实用记录",
  ]) {
    await expect(
      page
        .locator(".scenario-card")
        .filter({ has: page.locator("h3", { hasText: name }) }),
    ).toBeVisible();
  }
  const learningCard = page
    .locator(".scenario-card")
    .filter({ has: page.locator("h3", { hasText: "学习笔记" }) });
  await expect(learningCard).toContainText("输入示例");
  await expect(learningCard).toContainText("输出示例");
  await expect(learningCard).toContainText("光合作用");
  await expect(learningCard).toContainText("复习问题");
  await expect(
    page.locator(".template-card").filter({ hasText: "旧版默认模板" }),
  ).toBeVisible();
  expect(modelRequests).toEqual([]);

  await page
    .getByRole("button", { name: "使用场景创建模板：学习笔记", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("学习笔记");
  await expect(dialog.locator(".template-scenario-banner")).toContainText(
    "基于「学习笔记」场景创建",
  );
  await expect(
    dialog.getByRole("checkbox", { name: "设为默认模板", exact: true }),
  ).not.toBeChecked();
  await expect(dialog.locator(".template-field-row")).toHaveCount(4);
  const advancedToggle = dialog.getByRole("button", { name: /高级编辑/ });
  await advancedToggle.focus();
  await page.keyboard.press("Enter");
  const advancedPanel = dialog.locator("#template-advanced-fields");
  await expect(advancedPanel).toBeVisible();
  const identifiers = await advancedPanel
    .locator(".template-advanced-name input")
    .evaluateAll((inputs) =>
      inputs.map((input) => (input as HTMLInputElement).value),
    );
  expect(identifiers).toEqual([
    "summary",
    "key_concepts",
    "examples",
    "review_questions",
  ]);
  await dialog.locator("#name").fill("我的学习笔记");
  await dialog
    .locator(".template-field-row")
    .first()
    .locator("input")
    .fill("一句话摘要");
  await dialog.getByRole("button", { name: "保存模板", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(createPayloads).toHaveLength(1);
  expect(createPayloads[0]).toMatchObject({
    name: "我的学习笔记",
    is_default: false,
    default_style: "medium",
  });
  const savedFields = createPayloads[0].fields as Array<
    Record<string, unknown>
  >;
  expect(savedFields.map((field) => field.name)).toEqual([
    "summary",
    "key_concepts",
    "examples",
    "review_questions",
  ]);
  expect(savedFields[0].label).toBe("一句话摘要");
  await expect(
    page.locator(".template-card").filter({ hasText: "我的学习笔记" }),
  ).toBeVisible();
  await expect(
    page.locator(".template-card").filter({ hasText: "旧版默认模板" }),
  ).toContainText("默认");
  await expect(learningCard).toContainText("已创建");
  await page
    .getByRole("button", { name: "编辑已创建模板：学习笔记", exact: true })
    .click();
  await expect(dialog.locator("#name")).toHaveValue("我的学习笔记");
  await expect(dialog.locator(".template-scenario-banner")).toContainText(
    "正在编辑已创建的「学习笔记」模板",
  );
  await expect(
    dialog.locator(".template-field-row").first().locator("input"),
  ).toHaveValue("一句话摘要");
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
  expect(createPayloads).toHaveLength(1);
  expect(modelRequests).toEqual([]);

  await page.reload();
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  await page
    .getByRole("complementary", { name: "工作区导航" })
    .getByRole("button", { name: "总结模板", exact: true })
    .click();
  await expect(page.locator(".scenario-grid")).toBeVisible();
  const reopenedScenarioCard = page
    .locator(".scenario-card")
    .filter({ has: page.locator("h3", { hasText: "学习笔记" }) });
  await expect(reopenedScenarioCard).toContainText("已创建");
  await page
    .getByRole("button", { name: "编辑已创建模板：学习笔记", exact: true })
    .click();
  await expect(dialog.locator("#name")).toHaveValue("我的学习笔记");
  await expect(
    dialog.locator(".template-field-row").first().locator("input"),
  ).toHaveValue("一句话摘要");
  expect(createPayloads).toHaveLength(1);
  expect(modelRequests).toEqual([]);
});

test("library template preference selects, clears, switches, retries and flags invalid templates", async ({
  page,
}) => {
  const preferenceTemplates = [
    {
      ...templateFixtureBase,
      id: "tpl-default",
      name: "旧版默认模板",
      fields: [
        { name: "summary", label: "摘要", required: true, max_length: 300 },
      ],
      default_style: "detailed",
      is_default: true,
    },
    {
      ...templateFixtureBase,
      id: "tpl-research",
      name: "研究模板",
      fields: [
        { name: "question", label: "研究问题", required: true, max_length: 300 },
      ],
      default_style: "detailed",
      is_default: false,
    },
    {
      ...templateFixtureBase,
      id: "tpl-library",
      name: "库偏好模板",
      fields: [
        { name: "lesson", label: "库偏好字段", required: true, max_length: 300 },
      ],
      default_style: "brief",
      is_default: false,
    },
  ];
  const libraries: MockKb[] = [
    { ...kb, settings: { keep: "yes" } },
    {
      ...kbTwo,
      settings: { summary_template_id: "tpl-research", keep: "two" },
    },
    {
      ...kb,
      id: "kb-invalid",
      name: "失效偏好库",
      settings: { summary_template_id: "tpl-deleted", keep: "three" },
    },
  ];
  const patchCalls: Array<{ kbId: string; body: Record<string, unknown> }> =
    [];
  let failNext = false;
  await mockP0Workspace(page, {
    kbs: libraries,
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [], "kb-invalid": [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: {},
    intercept: async ({ path, method, payload, respond, route }) => {
      if (path === "/templates" && method === "GET") {
        await respond(preferenceTemplates);
        return "handled";
      }
      const kbMatch = path.match(/^\/kb\/([^/]+)$/);
      if (kbMatch && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        patchCalls.push({ kbId: kbMatch[1], body });
        if (failNext) {
          failNext = false;
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "偏好保存超时，请重试" },
          });
          return "handled";
        }
        const index = libraries.findIndex((item) => item.id === kbMatch[1]);
        const settings: Record<string, unknown> = {
          ...((libraries[index].settings || {}) as Record<string, unknown>),
        };
        if ("summary_template_id" in body) {
          if (body.summary_template_id === null)
            delete settings.summary_template_id;
          else settings.summary_template_id = body.summary_template_id;
        }
        libraries[index] = { ...libraries[index], settings };
        await respond(libraries[index]);
        return "handled";
      }
      return "continue";
    },
  });
  await page
    .getByRole("complementary", { name: "工作区导航" })
    .getByRole("button", { name: "总结模板", exact: true })
    .click();
  const preference = page.locator(".template-preference-card");
  await expect(preference).toBeVisible();
  await expect(preference).toContainText(
    "手动选择模板 → 当前知识库偏好 → 个人默认模板",
  );
  await expect(preference.locator(".template-preference-status")).toContainText(
    "个人默认「旧版默认模板」",
  );

  await chooseAntOption(page, "选择要设置模板偏好的知识库", kbTwo.name);
  await expect(preference.locator(".template-preference-status")).toContainText(
    "知识库偏好「研究模板」",
  );
  await expect(
    preference.getByRole("button", { name: "保存库偏好", exact: true }),
  ).toBeDisabled();
  await preference
    .getByRole("button", { name: "清除偏好", exact: true })
    .click();
  await expect.poll(() => patchCalls.length).toBe(1);
  expect(patchCalls[0]).toEqual({
    kbId: kbTwo.id,
    body: { summary_template_id: null },
  });
  await expect(preference.locator(".template-preference-status")).toContainText(
    "个人默认「旧版默认模板」",
  );

  await chooseAntOption(page, "选择要设置模板偏好的知识库", kb.name);
  await chooseAntOption(page, "知识库偏好模板", "库偏好模板");
  failNext = true;
  await preference
    .getByRole("button", { name: "保存库偏好", exact: true })
    .click();
  await expect(preference.locator(".template-preference-error")).toContainText(
    "偏好保存超时，请重试",
  );
  await expect(
    preference.locator(".template-preference-field").nth(1),
  ).toContainText("库偏好模板");
  await preference
    .getByRole("button", { name: "重试保存偏好", exact: true })
    .click();
  await expect.poll(() => patchCalls.length).toBe(3);
  expect(patchCalls[1]).toEqual({
    kbId: kb.id,
    body: { summary_template_id: "tpl-library" },
  });
  expect(patchCalls[2]).toEqual({
    kbId: kb.id,
    body: { summary_template_id: "tpl-library" },
  });
  await expect(preference.locator(".template-preference-status")).toContainText(
    "知识库偏好「库偏好模板」",
  );
  expect(
    (libraries.find((item) => item.id === kb.id)?.settings as Record<
      string,
      unknown
    >).keep,
  ).toBe("yes");

  await chooseAntOption(page, "选择要设置模板偏好的知识库", "失效偏好库");
  await expect(preference.locator(".template-preference-invalid")).toContainText(
    "当前知识库的偏好模板已失效",
  );
  await expect(preference.locator(".template-preference-invalid")).toContainText(
    "不会静默改用个人默认",
  );
  await preference
    .getByRole("button", { name: "清除失效偏好", exact: true })
    .click();
  await expect.poll(() => patchCalls.length).toBe(4);
  expect(patchCalls[3]).toEqual({
    kbId: "kb-invalid",
    body: { summary_template_id: null },
  });
  await expect(preference.locator(".template-preference-status")).toContainText(
    "个人默认「旧版默认模板」",
  );
  await expect(preference.locator(".template-preference-invalid")).toHaveCount(
    0,
  );

  await chooseAntOption(page, "选择要设置模板偏好的知识库", kb.name);
  await expect(preference.locator(".template-preference-status")).toContainText(
    "知识库偏好「库偏好模板」",
  );
});

test("import drawer applies library preference, switches libraries, flags stale preference and recovers with manual selection", async ({
  page,
}) => {
  const importTemplates = [
    {
      ...templateFixtureBase,
      id: "tpl-default",
      name: "旧版默认模板",
      fields: [
        { name: "summary", label: "摘要", required: true, max_length: 300 },
      ],
      default_style: "detailed",
      is_default: true,
    },
    {
      ...templateFixtureBase,
      id: "tpl-library",
      name: "库偏好模板",
      fields: [
        { name: "lesson", label: "库偏好字段", required: true, max_length: 300 },
      ],
      default_style: "brief",
      is_default: false,
    },
  ];
  const libraries: MockKb[] = [
    { ...kb, settings: { summary_template_id: "tpl-library" } },
    { ...kbTwo, settings: {} },
    {
      ...kb,
      id: "kb-invalid",
      name: "失效偏好库",
      settings: { summary_template_id: "tpl-deleted" },
    },
  ];
  const textCalls: Array<Record<string, unknown>> = [];
  const preferencePatches: Array<{
    kbId: string;
    body: Record<string, unknown>;
  }> = [];
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (
      url.includes("/templates/preview") ||
      url.includes("/llm/test") ||
      url.includes("/points/ask") ||
      (request.method() !== "GET" && url.includes("/organization/"))
    ) {
      modelRequests.push(`${request.method()} ${url}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: libraries,
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "已有资料")],
      [kbTwo.id]: [],
      "kb-invalid": [],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
    jobsByKb: {},
    intercept: async ({ path, method, payload, respond, route }) => {
      if (path === "/templates" && method === "GET") {
        await respond(importTemplates);
        return "handled";
      }
      const kbMatch = path.match(/^\/kb\/([^/]+)$/);
      if (kbMatch && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        preferencePatches.push({ kbId: kbMatch[1], body });
        const index = libraries.findIndex((item) => item.id === kbMatch[1]);
        const settings: Record<string, unknown> = {
          ...((libraries[index].settings || {}) as Record<string, unknown>),
        };
        if ("summary_template_id" in body) {
          if (body.summary_template_id === null)
            delete settings.summary_template_id;
          else settings.summary_template_id = body.summary_template_id;
        }
        libraries[index] = { ...libraries[index], settings };
        await respond(libraries[index]);
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        textCalls.push(body);
        const invalidKb = libraries.find(
          (item) => item.id === body.kb_id && item.id === "kb-invalid",
        );
        const stillInvalidPreference = Boolean(
          (
            (invalidKb?.settings || {}) as Record<string, unknown>
          ).summary_template_id,
        );
        if (body.kb_id === "kb-invalid" && !body.template_id && stillInvalidPreference) {
          await route.fulfill({
            status: 422,
            json: {
              code: "VALIDATION_ERROR",
              message:
                "该知识库的偏好总结模板已失效，请在总结模板页重新选择或清除偏好",
            },
          });
          return "handled";
        }
        await respond(
          makeMockContent(
            String(body.kb_id),
            textCalls.length,
            String(body.title),
            "pending",
            null,
          ),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  let drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库偏好模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("简明");
  await expect(
    drawer
      .locator(".ant-segmented-item-selected")
      .filter({ hasText: /^简明$/ }),
  ).toBeVisible();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "自动带入：当前知识库偏好「库偏好模板」",
  );
  await drawer.getByLabel("资料标题").fill("库偏好资料");
  await drawer.getByLabel("正文").fill("使用知识库偏好模板的正文。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(1);
  expect(textCalls[0]).toEqual({
    kb_id: kb.id,
    title: "库偏好资料",
    collection_topic_id: null,
    text: "使用知识库偏好模板的正文。",
  });
  expect(textCalls[0]).not.toHaveProperty("template_id");
  expect(textCalls[0]).not.toHaveProperty("summary_style");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库偏好模板",
  );
  await chooseAntOption(page, "保存到知识库", kbTwo.name);
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "旧版默认模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "自动带入：个人默认模板「旧版默认模板」",
  );
  await drawer.getByLabel("资料标题").fill("切换库后资料");
  await drawer.getByLabel("正文").fill("切换知识库后沿用新库的默认模板。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(2);
  expect(textCalls[1]).toEqual({
    kb_id: kbTwo.id,
    title: "切换库后资料",
    collection_topic_id: null,
    text: "切换知识库后沿用新库的默认模板。",
  });
  expect(textCalls[1]).not.toHaveProperty("template_id");
  expect(textCalls[1]).not.toHaveProperty("summary_style");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  drawer = await openImportDrawerForTest(page);
  await chooseAntOption(page, "保存到知识库", "失效偏好库");
  const staleWarning = drawer.locator(".import-template-preference-warning");
  await expect(staleWarning).toContainText("偏好模板已失效");
  await expect(staleWarning).toContainText("不会静默改用个人默认");
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "偏好模板已失效",
  );
  await drawer.getByLabel("资料标题").fill("失效偏好资料");
  await drawer.getByLabel("正文").fill("模板失效时保留输入并明确报错。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect(drawer.locator(".import-feedback")).toContainText(
    "当前知识库的偏好模板已失效",
  );
  await expect(drawer.locator(".import-feedback")).toContainText(
    "未保存资料，也未调用模型",
  );
  // 未手选有效模板时在提交前拦截，不产生任何资料或模型请求。
  expect(textCalls).toHaveLength(2);
  await expect(drawer.getByLabel("资料标题")).toHaveValue("失效偏好资料");
  await expect(drawer.getByLabel("正文")).toHaveValue(
    "模板失效时保留输入并明确报错。",
  );
  await expect(page.locator(".ant-drawer-open")).toHaveCount(1);

  await openAntSelect(page, "总结模板");
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("库偏好模板", { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "手动选择：库偏好模板",
  );
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(3);
  expect(textCalls[2]).toMatchObject({
    kb_id: "kb-invalid",
    template_id: "tpl-library",
    summary_style: "brief",
  });
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  drawer = await openImportDrawerForTest(page);
  await chooseAntOption(page, "保存到知识库", "失效偏好库");
  await expect(
    drawer.locator(".import-template-preference-warning"),
  ).toContainText("偏好模板已失效");
  await drawer
    .getByRole("button", { name: "前往总结模板", exact: true })
    .click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "总结模板", exact: true }).first(),
  ).toBeVisible();

  drawer = await openImportDrawerForTest(page);
  await chooseAntOption(page, "保存到知识库", "失效偏好库");
  await drawer
    .getByRole("button", { name: "清除失效偏好", exact: true })
    .click();
  await expect.poll(() => preferencePatches.length).toBe(1);
  expect(preferencePatches[0]).toEqual({
    kbId: "kb-invalid",
    body: { summary_template_id: null },
  });
  await expect(
    drawer.locator(".import-template-preference-warning"),
  ).toHaveCount(0);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "旧版默认模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "自动带入：个人默认模板「旧版默认模板」",
  );
  await drawer.getByLabel("资料标题").fill("清除偏好后资料");
  await drawer.getByLabel("正文").fill("修复失效偏好后按个人默认提交。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(4);
  expect(textCalls[3]).toEqual({
    kb_id: "kb-invalid",
    title: "清除偏好后资料",
    collection_topic_id: null,
    text: "修复失效偏好后按个人默认提交。",
  });
  expect(textCalls[3]).not.toHaveProperty("template_id");
  expect(textCalls[3]).not.toHaveProperty("summary_style");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  expect(modelRequests).toEqual([]);
});

test("import drawer recomputes auto template and style on library switch while preserving explicit choices", async ({
  page,
}) => {
  const switchTemplates = [
    {
      ...templateFixtureBase,
      id: "tpl-default",
      name: "旧版默认模板",
      fields: [
        { name: "summary", label: "摘要", required: true, max_length: 300 },
      ],
      default_style: "detailed",
      is_default: true,
    },
    {
      ...templateFixtureBase,
      id: "tpl-library-a",
      name: "库 A 偏好",
      fields: [
        { name: "a_field", label: "库 A 字段", required: true, max_length: 300 },
      ],
      default_style: "brief",
      is_default: false,
    },
    {
      ...templateFixtureBase,
      id: "tpl-library-b",
      name: "库 B 偏好",
      fields: [
        { name: "b_field", label: "库 B 字段", required: true, max_length: 300 },
      ],
      default_style: "detailed",
      is_default: false,
    },
  ];
  const libraries: MockKb[] = [
    { ...kb, settings: { summary_template_id: "tpl-library-a" } },
    { ...kbTwo, settings: { summary_template_id: "tpl-library-b" } },
  ];
  const textCalls: Array<Record<string, unknown>> = [];
  await mockP0Workspace(page, {
    kbs: libraries,
    contentsByKb: { [kb.id]: [], [kbTwo.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: {},
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(switchTemplates);
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        textCalls.push(body);
        await respond(
          makeMockContent(
            String(body.kb_id),
            textCalls.length,
            String(body.title),
            "pending",
            null,
          ),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);
  // 自动带入库 A 偏好与详略；切到库 B 后自动模板与详略都重算，请求不带旧库自动值。
  let drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "自动带入：当前知识库偏好「库 A 偏好」",
  );
  await expect(
    drawer
      .locator(".ant-segmented-item-selected")
      .filter({ hasText: /^简明$/ }),
  ).toBeVisible();
  await chooseAntOption(page, "保存到知识库", kbTwo.name);
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "自动带入：当前知识库偏好「库 B 偏好」",
  );
  await expect(
    drawer
      .locator(".ant-segmented-item-selected")
      .filter({ hasText: /^详细$/ }),
  ).toBeVisible();
  await drawer.getByLabel("资料标题").fill("切库自动资料");
  await drawer.getByLabel("正文").fill("切库后提交的自动模板资料。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(1);
  expect(textCalls[0]).toEqual({
    kb_id: kbTwo.id,
    title: "切库自动资料",
    collection_topic_id: null,
    text: "切库后提交的自动模板资料。",
  });
  expect(textCalls[0]).not.toHaveProperty("template_id");
  expect(textCalls[0]).not.toHaveProperty("summary_style");

  // 手动详略保留；自动模板随库切换重算，提交只带显式详略。
  drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库 A 偏好",
  );
  await drawer
    .locator(".ant-segmented-item")
    .filter({ hasText: /^中等$/ })
    .click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "手动选择：显式整理详略优先于模板默认",
  );
  await chooseAntOption(page, "保存到知识库", kbTwo.name);
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库 B 偏好",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "手动选择：显式整理详略优先于模板默认",
  );
  await expect(
    drawer
      .locator(".ant-segmented-item-selected")
      .filter({ hasText: /^中等$/ }),
  ).toBeVisible();
  await drawer.getByLabel("资料标题").fill("切库保留手动详略");
  await drawer.getByLabel("正文").fill("手动详略在切库后仍然有效。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(2);
  expect(textCalls[1]).toMatchObject({
    kb_id: kbTwo.id,
    summary_style: "medium",
  });
  expect(textCalls[1]).not.toHaveProperty("template_id");

  // 手动模板与随其带入的详略在切库后保留，并作为显式参数提交。
  drawer = await openImportDrawerForTest(page);
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await openAntSelect(page, "总结模板");
  await page
    .locator(".ant-select-dropdown:visible")
    .getByTitle("旧版默认模板", { exact: true })
    .and(page.locator(".ant-select-item-option:visible"))
    .click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "手动选择：旧版默认模板",
  );
  await chooseAntOption(page, "保存到知识库", kbTwo.name);
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "手动选择：旧版默认模板",
  );
  await expect(
    drawer
      .locator(".ant-segmented-item-selected")
      .filter({ hasText: /^详细$/ }),
  ).toBeVisible();
  await drawer.getByLabel("资料标题").fill("切库保留手动模板");
  await drawer.getByLabel("正文").fill("手动模板在切库后仍然优先。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(3);
  expect(textCalls[2]).toMatchObject({
    kb_id: kbTwo.id,
    template_id: "tpl-default",
    summary_style: "detailed",
  });
});

test("welcome onboarding can skip or optionally mark template scenarios without calling models", async ({
  page,
}) => {
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (
      request.method() !== "GET" &&
      (url.includes("/organization/") ||
        url.includes("/contents/") ||
        url.includes("/llm/"))
    ) {
      modelRequests.push(`${request.method()} ${url}`);
    }
    if (url.includes("/templates/preview") || url.includes("/llm/test")) {
      modelRequests.push(`${request.method()} ${url}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    onboardingDone: false,
  });
  const modal = page.locator(".onboarding-modal");
  await expect(modal).toBeVisible();
  await expect(modal).toContainText("可选");
  await expect(modal).toContainText("不会强制填写画像，也不会自动调用模型");
  const artOption = modal.getByRole("button", {
    name: "艺术设计笔记",
    exact: true,
  });
  const learningOption = modal.getByRole("button", {
    name: "学习笔记",
    exact: true,
  });
  await artOption.click();
  await learningOption.click();
  await expect(artOption).toHaveAttribute("aria-pressed", "true");
  await expect(learningOption).toHaveAttribute("aria-pressed", "true");
  await modal.getByRole("button", { name: "开始探索", exact: true }).click();
  await expect(modal).toBeHidden();
  expect(modelRequests).toEqual([]);

  await page
    .getByRole("complementary", { name: "工作区导航" })
    .getByRole("button", { name: "总结模板", exact: true })
    .click();
  await expect(
    page
      .locator(".scenario-card")
      .filter({ has: page.locator("h3", { hasText: "学习笔记" }) }),
  ).toContainText("与你相关");
  await expect(
    page
      .locator(".scenario-card")
      .filter({ has: page.locator("h3", { hasText: "艺术设计笔记" }) }),
  ).toContainText("与你相关");
  await expect(
    page
      .locator(".scenario-card")
      .filter({ has: page.locator("h3", { hasText: "编程技术笔记" }) }),
  ).not.toContainText("与你相关");
  expect(modelRequests).toEqual([]);
});

test("welcome onboarding skip closes without creating a library or forcing profile selection", async ({
  page,
}) => {
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    onboardingDone: false,
  });
  const modal = page.locator(".onboarding-modal");
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: "跳过引导", exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(page.locator(".ant-modal-wrap:visible")).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      window.localStorage.getItem("knowflow-onboarding-done:user-one"),
    ),
  ).toBe("true");
});

test("template scenario editor and library preference stay usable at 320px with keyboard", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond([
          {
            ...templateFixtureBase,
            id: "tpl-default",
            name: "旧版默认模板",
            fields: [
              {
                name: "summary",
                label: "摘要",
                required: true,
                max_length: 300,
              },
            ],
            default_style: "detailed",
            is_default: true,
          },
        ]);
        return "handled";
      }
      return "continue";
    },
  });
  const noHorizontalOverflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
  await expect.poll(noHorizontalOverflow).toBe(true);
  await page.getByRole("button", { name: "打开侧栏" }).click();
  await page.getByRole("button", { name: "总结模板", exact: true }).click();
  await expect(page.locator(".scenario-grid")).toBeVisible();
  await expect.poll(noHorizontalOverflow).toBe(true);
  const scenarioCard = page
    .locator(".scenario-card")
    .filter({ has: page.locator("h3", { hasText: "编程技术笔记" }) });
  expect(
    await scenarioCard.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  const useScenario = page.getByRole("button", {
    name: "使用场景创建模板：编程技术笔记",
    exact: true,
  });
  await useScenario.scrollIntoViewIfNeeded();
  await useScenario.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("编程技术笔记");
  const advancedToggle = dialog.getByRole("button", { name: /高级编辑/ });
  await advancedToggle.focus();
  await page.keyboard.press("Enter");
  const advancedPanel = dialog.locator("#template-advanced-fields");
  await expect(advancedPanel).toBeVisible();
  const identifiers = await advancedPanel
    .locator(".template-advanced-name input")
    .evaluateAll((inputs) =>
      inputs.map((input) => (input as HTMLInputElement).value),
    );
  expect(identifiers).toEqual([
    "summary",
    "principle",
    "usage",
    "pitfalls",
    "practice",
  ]);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    ),
  ).toBe(true);
  await expect.poll(noHorizontalOverflow).toBe(true);
  const saveButton = dialog.getByRole("button", {
    name: "保存模板",
    exact: true,
  });
  await saveButton.scrollIntoViewIfNeeded();
  await expect(saveButton).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("template-library-320.png"),
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const preferenceSection = page.locator(".template-preference-section");
  await preferenceSection.scrollIntoViewIfNeeded();
  await expect(preferenceSection).toBeVisible();
  await expect.poll(noHorizontalOverflow).toBe(true);
  const librarySelect = preferenceSection.getByRole("combobox", {
    name: "选择要设置模板偏好的知识库",
    exact: true,
  });
  await librarySelect.scrollIntoViewIfNeeded();
  await librarySelect.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.locator(".ant-select-dropdown:visible"),
  ).toContainText(kb.name);
  await page.keyboard.press("Escape");
});

test("template scenario prompts for similar templates and waits for explicit edit or save-new choice", async ({
  page,
}) => {
  const sameNameHetero = {
    ...templateFixtureBase,
    id: "tpl-same-name",
    name: "学习笔记",
    description: "已有同名模板",
    fields: [
      { name: "summary", label: "旧摘要", required: true, max_length: 300 },
    ],
    default_style: "medium",
    is_default: true,
  };
  const fieldContained = {
    ...templateFixtureBase,
    id: "tpl-contained",
    name: "自定义学习摘录",
    description: "字段包含场景字段但名称不同",
    fields: [
      { name: "summary", label: "旧摘要", required: true, max_length: 300 },
      { name: "key_concepts", label: "旧概念", required: true, max_length: 500 },
      { name: "examples", label: "旧例子", required: true, max_length: 400 },
      {
        name: "review_questions",
        label: "旧问题",
        required: true,
        max_length: 300,
      },
    ],
    default_style: "brief",
    is_default: false,
  };
  const storedTemplates: Array<Record<string, unknown>> = [
    sameNameHetero,
    fieldContained,
  ];
  const createPayloads: Array<Record<string, unknown>> = [];
  const patchPayloads: Array<{
    id: string;
    body: Record<string, unknown>;
  }> = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [] },
    knowledgePointsByKb: { [kb.id]: 0 },
    jobsByKb: { [kb.id]: [] },
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(storedTemplates);
        return "handled";
      }
      if (path === "/templates" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        createPayloads.push(body);
        await respond({
          ...templateFixtureBase,
          id: "tpl-created-similar",
          ...body,
        });
        return "handled";
      }
      const templateMatch = path.match(/^\/templates\/([^/]+)$/);
      if (templateMatch && method === "PATCH") {
        const body = structuredClone(payload as Record<string, unknown>);
        patchPayloads.push({ id: templateMatch[1], body });
        const index = storedTemplates.findIndex(
          (item) => item.id === templateMatch[1],
        );
        storedTemplates[index] = {
          ...storedTemplates[index],
          ...body,
          updated_at: stamp,
        };
        await respond(storedTemplates[index]);
        return "handled";
      }
      return "continue";
    },
  });
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  const learningCard = page
    .locator(".scenario-card")
    .filter({ has: page.locator("h3", { hasText: "学习笔记" }) });
  await expect(learningCard).toContainText("已有相似模板");
  await expect(learningCard).not.toContainText("已创建");
  const scenarioButton = page.getByRole("button", {
    name: "使用场景创建模板：学习笔记",
    exact: true,
  });
  await scenarioButton.click();
  let dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("已有相似模板");
  await expect(dialog).toContainText("无法确认它来自该预设");
  await expect(
    dialog.getByRole("button", {
      name: "编辑已有模板：学习笔记",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", {
      name: "编辑已有模板：自定义学习摘录",
      exact: true,
    }),
  ).toBeVisible();
  expect(createPayloads).toHaveLength(0);
  expect(patchPayloads).toHaveLength(0);
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(page.locator(".template-similar-modal")).toHaveCount(0);
  expect(createPayloads).toHaveLength(0);
  expect(patchPayloads).toHaveLength(0);

  await scenarioButton.click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "另存新模板", exact: true }).click();
  await expect(page.locator(".template-similar-modal")).toHaveCount(0);
  dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("学习笔记");
  await expect(dialog.locator(".template-field-row")).toHaveCount(4);
  await expect(dialog.locator(".template-scenario-banner")).toContainText(
    "基于「学习笔记」场景创建",
  );
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
  expect(createPayloads).toHaveLength(0);
  expect(patchPayloads).toHaveLength(0);

  await scenarioButton.click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", {
      name: "编辑已有模板：自定义学习摘录",
      exact: true,
    })
    .click();
  await expect(page.locator(".template-similar-modal")).toHaveCount(0);
  dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("自定义学习摘录");
  await expect(dialog.locator(".template-field-row")).toHaveCount(4);
  await expect(dialog.locator(".template-scenario-banner")).toContainText(
    "正在编辑与「学习笔记」场景相似的已有模板",
  );
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
  expect(patchPayloads).toHaveLength(0);

  await scenarioButton.click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", {
      name: "编辑已有模板：学习笔记",
      exact: true,
    })
    .click();
  await expect(page.locator(".template-similar-modal")).toHaveCount(0);
  dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("学习笔记");
  await expect(dialog.locator(".template-field-row")).toHaveCount(1);
  await expect(
    dialog.locator(".template-field-row").first().locator("input"),
  ).toHaveValue("旧摘要");
  await dialog.getByRole("button", { name: "保存模板", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(createPayloads).toHaveLength(0);
  expect(patchPayloads).toHaveLength(1);
  expect(patchPayloads[0].id).toBe("tpl-same-name");
  expect(
    (patchPayloads[0].body.fields as Array<Record<string, unknown>>).map(
      (field) => field.label,
    ),
  ).toEqual(["旧摘要"]);
  await expect(learningCard).toContainText("已创建");
  await expect(learningCard).not.toContainText("已有相似模板");
  await page
    .getByRole("button", { name: "编辑已创建模板：学习笔记", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog.locator("#name")).toHaveValue("学习笔记");
  await expect(dialog.locator(".template-field-row")).toHaveCount(1);
  await expect(
    dialog.locator(".template-field-row").first().locator("input"),
  ).toHaveValue("旧摘要");
  await dialog.getByRole("button", { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
});

test("chapter add preselects library and chapter, keeps template preference, clears on cancel/global reopen and library switch, and posts chapter id", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "配色章节"),
    makeTopicNode(kb.id, "topic-child", "配色子章节", "topic-one"),
  ];
  const prefKb = {
    ...kb,
    settings: { summary_template_id: "tpl-pref" },
  };
  const templates = [
    {
      id: "tpl-default",
      user_id: "user-one",
      name: "旧版默认模板",
      description: "",
      fields: [
        { name: "summary", label: "摘要", required: true, max_length: 300 },
      ],
      default_style: "detailed",
      is_default: true,
      created_at: stamp,
      updated_at: stamp,
    },
    {
      id: "tpl-pref",
      user_id: "user-one",
      name: "库偏好模板",
      description: "",
      fields: [
        { name: "lesson", label: "库偏好字段", required: true, max_length: 300 },
      ],
      default_style: "brief",
      is_default: false,
      created_at: stamp,
      updated_at: stamp,
    },
  ];
  const textCalls: Array<Record<string, unknown>> = [];
  const modelRequests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (
      request.method() !== "GET" &&
      (url.includes("/points/ask") ||
        url.includes("/organization/") ||
        url.includes("/templates/preview") ||
        url.includes("/llm/test"))
    ) {
      modelRequests.push(`${request.method()} ${url}`);
    }
  });
  await mockP0Workspace(page, {
    kbs: [prefKb, kbTwo],
    contentsByKb: {
      [kb.id]: [makeMockContent(kb.id, 0, "已有资料")],
      [kbTwo.id]: [],
    },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: {},
    intercept: async ({ path, method, payload, respond }) => {
      if (path === "/templates" && method === "GET") {
        await respond(templates);
        return "handled";
      }
      if (path === "/organization/topics/topic-one" && method === "GET") {
        await respond(makeTopicDetailFixture("配色章节"));
        return "handled";
      }
      if (path === "/contents/text" && method === "POST") {
        const body = structuredClone(payload as Record<string, unknown>);
        textCalls.push(body);
        await respond(
          makeMockContent(
            String(body.kb_id),
            textCalls.length,
            String(body.title),
            "pending",
            null,
          ),
        );
        return "handled";
      }
      return "continue";
    },
  });
  await openKnowledgePanel(page);
  await page.locator('[data-topic-id="topic-one"]').click();
  const addButton = page.getByRole("button", {
    name: "在本章添加资料",
    exact: true,
  });
  await expect(addButton).toBeVisible();

  // 1) 从章节打开：预选当前库/章节，解释收藏位置与知识点区别，并保留库模板偏好。
  await addButton.click();
  let drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".import-chapter-context")).toContainText(
    "从章节「配色章节」添加资料",
  );
  await expect(drawer.locator(".import-chapter-context")).toContainText(
    "默认收藏位置",
  );
  await expect(drawer.locator(".import-chapter-context")).toContainText(
    "可以关联多个章节",
  );
  await expect(drawer.locator(".import-destination-field")).toContainText(
    prefKb.name,
  );
  await expect(drawer.locator(".import-topic-field")).toContainText("配色章节");
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库偏好模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("简明");

  // 2) 取消后从全局入口打开：不得残留章节、上下文说明或旧选择。
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  drawer = await openImportDrawerForTest(page);
  await expect(drawer.locator(".import-chapter-context")).toHaveCount(0);
  await expect(drawer.locator(".import-topic-field")).not.toContainText(
    "配色章节",
  );
  await expect(drawer.locator(".import-destination-field")).toContainText(
    prefKb.name,
  );
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库偏好模板",
  );
  await drawer.getByLabel("资料标题").fill("全局添加资料");
  await drawer.getByLabel("正文").fill("全局打开不应带旧章节。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(1);
  expect(textCalls[0]).toMatchObject({
    kb_id: kb.id,
    title: "全局添加资料",
    collection_topic_id: null,
  });
  expect(textCalls[0]).not.toHaveProperty("template_id");
  expect(textCalls[0]).not.toHaveProperty("summary_style");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  // 3) 再次从章节打开后切换目标库：清空旧章节与说明，模板偏好按新库重算。
  await addButton.click();
  drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer.locator(".import-chapter-context")).toBeVisible();
  await expect(drawer.locator(".import-topic-field")).toContainText("配色章节");
  await drawer.locator(".import-advanced .ant-collapse-header").click();
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "库偏好模板",
  );
  await chooseAntOption(page, "保存到知识库", kbTwo.name);
  await expect(drawer.locator(".import-topic-field")).not.toContainText(
    "配色章节",
  );
  await expect(drawer.locator(".import-chapter-context")).toHaveCount(0);
  await expect(drawer.locator(".import-advanced-grid")).toContainText(
    "旧版默认模板",
  );
  await expect(drawer.locator(".import-advanced-grid")).toContainText("详细");
  await drawer.locator(".ant-drawer-close").click();
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  // 4) 从章节提交：实际请求携带当前库与当前章节。
  await addButton.click();
  drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer.locator(".import-chapter-context")).toBeVisible();
  await expect(drawer.locator(".import-topic-field")).toContainText("配色章节");
  await drawer.getByLabel("资料标题").fill("本章添加资料");
  await drawer.getByLabel("正文").fill("从章节入口添加。");
  await drawer.getByRole("button", { name: "保存并整理", exact: true }).click();
  await expect.poll(() => textCalls.length).toBe(2);
  expect(textCalls[1]).toMatchObject({
    kb_id: kb.id,
    title: "本章添加资料",
    collection_topic_id: "topic-one",
  });
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);
  expect(modelRequests).toEqual([]);
});

test("chapter ask preselects chapter-and-descendants scope and only submits after explicit action", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "配色章节"),
    makeTopicNode(kb.id, "topic-child", "配色子章节", "topic-one"),
  ];
  const askCalls: Array<Record<string, unknown>> = [];
  const nonGetBeforeSubmit: string[] = [];
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "配色资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: {},
    intercept: async ({ path, method, respond }) => {
      if (path === "/organization/topics/topic-one" && method === "GET") {
        await respond(makeTopicDetailFixture("配色章节"));
        return "handled";
      }
      return "continue";
    },
    askHandler: async (payload, route) => {
      askCalls.push(structuredClone(payload as Record<string, unknown>));
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "章节范围回答",
            sources: [],
            answer_source: "rag",
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      nonGetBeforeSubmit.push(
        `${request.method()} ${new URL(request.url()).pathname}`,
      );
    }
  });
  await openKnowledgePanel(page);
  await page.locator('[data-topic-id="topic-one"]').click();
  await page
    .getByRole("button", { name: "向本章提问", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "AI 问答", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "当前范围为本章及子章节：「配色章节（含子章节）」",
  );
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "只检索所选章节及全部子章节",
  );
  await expect(page.locator(".ask-panel")).toContainText("当前范围为本章及子章节");
  await expect(page.locator(".query-scope-picker")).toContainText(
    "当前章节及子章节",
  );
  await expect(page.locator(".query-scope-picker")).toContainText(
    "配色章节（含子章节）",
  );
  expect(askCalls).toHaveLength(0);
  expect(nonGetBeforeSubmit).toEqual([]);

  await page
    .getByRole("textbox", { name: "向知识库提问的问题" })
    .fill("这个章节讲了什么？");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(1);
  expect(askCalls[0]).toEqual({
    question: "这个章节讲了什么？",
    kb_id: kb.id,
    topic_id: "topic-one",
    top_k: 8,
  });
  await expect(page.getByText("章节范围回答", { exact: true })).toBeVisible();
});

test("chapter ask blocks when chapter range fails to load, then retries and submits the chapter scope", async ({
  page,
}) => {
  const nodes = [
    makeTopicNode(kb.id, "topic-one", "配色章节"),
    makeTopicNode(kb.id, "topic-child", "配色子章节", "topic-one"),
  ];
  const askCalls: Array<Record<string, unknown>> = [];
  let failAskTree = false;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "配色资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: {},
    intercept: async ({ path, method, route, respond }) => {
      if (path === "/organization/topics/topic-one" && method === "GET") {
        await respond(makeTopicDetailFixture("配色章节"));
        return "handled";
      }
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        if (failAskTree) {
          await route.fulfill({
            status: 500,
            json: { code: "ERROR", message: "章节读取失败", data: null },
          });
          return "handled";
        }
        await respond({ version: 0, nodes, placements: [] });
        return "handled";
      }
      return "continue";
    },
    askHandler: async (payload, route) => {
      askCalls.push(structuredClone(payload as Record<string, unknown>));
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "重试后章节回答",
            sources: [],
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  await openKnowledgePanel(page);
  await page.locator('[data-topic-id="topic-one"]').click();
  failAskTree = true;
  await page
    .getByRole("button", { name: "向本章提问", exact: true })
    .click();
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "章节范围读取失败",
  );
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "不会自动改用当前知识库",
  );
  await page
    .getByRole("textbox", { name: "向知识库提问的问题" })
    .fill("失败范围问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await page.waitForTimeout(100);
  expect(askCalls).toHaveLength(0);
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "章节范围读取失败",
  );

  failAskTree = false;
  await page
    .getByRole("button", { name: "重试章节范围", exact: true })
    .click();
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "当前范围为本章及子章节：「配色章节（含子章节）」",
  );
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(1);
  expect(askCalls[0]).toEqual({
    question: "失败范围问题",
    kb_id: kb.id,
    topic_id: "topic-one",
    top_k: 8,
  });
  await expect(page.getByText("重试后章节回答", { exact: true })).toBeVisible();
});

test("chapter ask blocks when target chapter disappears and only widens after explicit user choice", async ({
  page,
}) => {
  const nodesWithTarget = [
    makeTopicNode(kb.id, "topic-one", "配色章节"),
    makeTopicNode(kb.id, "topic-other", "其他章节"),
  ];
  const nodesWithoutTarget = [makeTopicNode(kb.id, "topic-other", "其他章节")];
  const askCalls: Array<Record<string, unknown>> = [];
  let omitTarget = false;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "配色资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodesWithTarget },
    jobsByKb: {},
    intercept: async ({ path, method, respond }) => {
      if (path === "/organization/topics/topic-one" && method === "GET") {
        await respond(makeTopicDetailFixture("配色章节"));
        return "handled";
      }
      if (path === `/organization/kb/${kb.id}/tree` && method === "GET") {
        await respond({
          version: 0,
          nodes: omitTarget ? nodesWithoutTarget : nodesWithTarget,
          placements: [],
        });
        return "handled";
      }
      return "continue";
    },
    askHandler: async (payload, route) => {
      askCalls.push(structuredClone(payload as Record<string, unknown>));
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "手动改用当前库后的回答",
            sources: [],
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  await openKnowledgePanel(page);
  await page.locator('[data-topic-id="topic-one"]').click();
  omitTarget = true;
  await page
    .getByRole("button", { name: "向本章提问", exact: true })
    .click();
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "目标章节已失效",
  );
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "不会自动扩大范围",
  );
  await page
    .getByRole("textbox", { name: "向知识库提问的问题" })
    .fill("失效章节问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await page.waitForTimeout(100);
  expect(askCalls).toHaveLength(0);

  await page
    .getByRole("button", { name: "改用当前知识库范围", exact: true })
    .click();
  await expect(page.locator(".ask-topic-notice")).toHaveCount(0);
  await expect(page.locator(".query-scope-picker")).toContainText("当前知识库");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(1);
  expect(askCalls[0]).toEqual({
    question: "失效章节问题",
    kb_id: kb.id,
    top_k: 8,
  });
  await expect(
    page.getByText("手动改用当前库后的回答", { exact: true }),
  ).toBeVisible();
});

test("chapter ask ignores a late answer after changing scope and submits the newly chosen scope", async ({
  page,
}) => {
  const nodes = [makeTopicNode(kb.id, "topic-one", "配色章节")];
  const askCalls: Array<Record<string, unknown>> = [];
  let releaseLateAnswer!: () => void;
  const lateGate = new Promise<void>((resolve) => {
    releaseLateAnswer = resolve;
  });
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "配色资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: {},
    intercept: async ({ path, method, respond }) => {
      if (path === "/organization/topics/topic-one" && method === "GET") {
        await respond(makeTopicDetailFixture("配色章节"));
        return "handled";
      }
      return "continue";
    },
    askHandler: async (payload, route) => {
      askCalls.push(structuredClone(payload as Record<string, unknown>));
      if (payload.question === "迟到的章节问题") {
        await lateGate;
        await route.fulfill({
          json: {
            code: "OK",
            message: "",
            data: {
              answer: "旧章节迟到回答",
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
            answer: "新范围回答",
            sources: [],
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  await openKnowledgePanel(page);
  await page.locator('[data-topic-id="topic-one"]').click();
  await page
    .getByRole("button", { name: "向本章提问", exact: true })
    .click();
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "当前范围为本章及子章节：「配色章节（含子章节）」",
  );
  const questionBox = page.getByRole("textbox", {
    name: "向知识库提问的问题",
  });
  await questionBox.fill("迟到的章节问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(1);

  await page
    .getByRole("combobox", { name: "查询范围类型" })
    .press("ArrowDown");
  await page.getByTitle("全部知识库", { exact: true }).click();
  await expect(page.locator(".query-scope-picker")).toContainText("全部知识库");
  releaseLateAnswer();
  await page.waitForTimeout(150);
  await expect(
    page.getByText("旧章节迟到回答", { exact: true }),
  ).toHaveCount(0);

  await questionBox.fill("新范围问题");
  await page.getByRole("button", { name: "向知识库提问", exact: true }).click();
  await expect.poll(() => askCalls.length).toBe(2);
  expect(askCalls[1]).toEqual({ question: "新范围问题", top_k: 8 });
  await expect(page.getByText("新范围回答", { exact: true })).toBeVisible();
  await expect(
    page.getByText("旧章节迟到回答", { exact: true }),
  ).toHaveCount(0);
});

test("chapter entry actions stay usable at 320px with keyboard and preserve outline return position and focus", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const longName = "一个用于手机章节入口测试的非常非常长的章节名称";
  const nodes = Array.from({ length: 10 }, (_, index) =>
    makeTopicNode(
      kb.id,
      `topic-${String(index).padStart(2, "0")}`,
      `第${index + 1}章 ${longName}`,
    ),
  );
  let askCalls = 0;
  await mockP0Workspace(page, {
    kbs: [kb],
    contentsByKb: { [kb.id]: [makeMockContent(kb.id, 0, "章节资料")] },
    knowledgePointsByKb: { [kb.id]: 1 },
    nodesByKb: { [kb.id]: nodes },
    jobsByKb: {},
    intercept: async ({ path, method, respond }) => {
      if (path.startsWith("/organization/topics/") && method === "GET") {
        await respond(makeTopicDetailFixture("移动章节"));
        return "handled";
      }
      return "continue";
    },
    askHandler: async (_payload, route) => {
      askCalls += 1;
      await route.fulfill({
        json: {
          code: "OK",
          message: "",
          data: {
            answer: "移动端章节回答",
            sources: [],
            wiki_hit: false,
            wiki_created: false,
          },
        },
      });
    },
  });
  await openKnowledgePanel(page, true);
  const scroll = page.locator(".topic-tree-scroll");
  await expect
    .poll(async () =>
      scroll.evaluate(
        (element) => element.scrollHeight > element.clientHeight + 2,
      ),
    )
    .toBe(true);
  const targetId = "topic-05";
  const targetTitle = page.locator(`[data-topic-id="${targetId}"]`);
  await targetTitle.scrollIntoViewIfNeeded();
  const savedScroll = await scroll.evaluate((element) => element.scrollTop);
  await targetTitle.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".topic-layout")).toHaveClass(/is-mobile-detail/);
  await expect(
    page.getByRole("heading", { name: /第6章/, exact: false }),
  ).toBeVisible();

  const addButton = page.getByRole("button", {
    name: "在本章添加资料",
    exact: true,
  });
  const askButton = page.getByRole("button", {
    name: "向本章提问",
    exact: true,
  });
  await expect(addButton).toBeVisible();
  await expect(askButton).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await expect
    .poll(async () =>
      page
        .locator(".topic-detail")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    )
    .toBe(true);

  await addButton.focus();
  await page.keyboard.press("Enter");
  const drawer = page.locator(".ant-drawer-open .ant-drawer-content");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".import-chapter-context")).toContainText("第6章");
  await expect(drawer.locator(".import-topic-field")).toContainText("第6章");
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-drawer-open")).toHaveCount(0);

  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  await expect(page.locator(".topic-outline")).toBeVisible();
  await expect
    .poll(async () =>
      scroll.evaluate(
        (element, expected) => Math.abs(element.scrollTop - expected) <= 2,
        savedScroll,
      ),
    )
    .toBe(true);
  await expect
    .poll(async () =>
      page.evaluate(
        (id) => document.activeElement?.getAttribute("data-topic-id") === id,
        targetId,
      ),
    )
    .toBe(true);

  await page.keyboard.press("Enter");
  await expect(page.locator(".topic-layout")).toHaveClass(/is-mobile-detail/);
  const reopenedAskButton = page.getByRole("button", {
    name: "向本章提问",
    exact: true,
  });
  await reopenedAskButton.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".ask-topic-notice")).toContainText(
    "当前范围为本章及子章节：「第6章",
  );
  await expect(page.locator(".ask-panel")).toContainText("当前范围为本章及子章节");
  expect(askCalls).toBe(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await expect
    .poll(async () =>
      page
        .locator(".ask-panel")
        .evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    )
    .toBe(true);
  await page.screenshot({
    path: testInfo.outputPath("chapter-actions-320.png"),
    animations: "disabled",
  });
});
