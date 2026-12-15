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
  await expect(
    sidebar.getByRole("button", { name: "滚动测试知识库 19", exact: true }),
  ).toBeAttached();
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
    page.getByRole("button", { name: "首次生成主题树" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "首次生成主题树" }),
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
  await dialog.getByRole("combobox", { name: "试用材料", exact: true }).click();
  await page.getByTitle("知识内容 00", { exact: true }).click();
  await dialog.getByRole("button", { name: "使用真实材料试生成" }).click();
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
  await page.getByTitle("文件夹联合查询", { exact: true }).click();
  await page.getByRole("combobox", { name: "联合查询文件夹" }).click();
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
    kbs?: Array<typeof kb>;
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
  const kbs = options.kbs ?? [kb, kbTwo];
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
    if (path === "/folders") return respond([]);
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
  await expect(sidebar.locator(".kb-nav-row.active")).toContainText(kb.name);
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
  await sidebar.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.locator(".workspace-topbar")).toContainText("我的资料");
  await expect(page.getByRole("heading", { name: "我的资料", exact: true })).toBeVisible();
  await expect(page.getByText("绘画资料 0", { exact: true })).toBeVisible();
  await expect(page.getByText("测试资料 0", { exact: true })).toHaveCount(0);
  await expect(sidebar.locator(".kb-nav-row.active")).toContainText(kbTwo.name);
  await expect(
    sidebar.getByRole("button", { name: "我的资料", exact: true }),
  ).toHaveAttribute("aria-current", "page");

  await sidebar.getByRole("button", { name: "知识脉络", exact: true }).click();
  await expect(page.getByRole("heading", { name: "知识脉络", exact: true })).toBeVisible();
  await expect(page.locator(".knowledge-heading")).toContainText(kbTwo.name);
  await expect(page.getByText("配色章节", { exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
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
  await sidebar.getByRole("button", { name: kbTwo.name, exact: true }).click();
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

  await sidebar.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByRole("heading", { name: "搜索", exact: true })).toBeVisible();
  await expect(page.locator(".search-heading")).toContainText(kbTwo.name);
  await page.getByPlaceholder(/我收藏过哪些/).fill("构图");
  await page.getByPlaceholder(/我收藏过哪些/).press("Enter");
  await expect(page.getByText("来自绘画知识库的知识点", { exact: true })).toBeVisible();
  expect(searchCalls.length).toBe(1);
  expect(searchCalls[0].kb_id).toBe(kbTwo.id);
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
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
  await page.getByRole("button", { name: "新建知识库", exact: true }).click();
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
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("概览");
  await expect(page.locator(".overview-hero h1")).toContainText(kb.name);

  await sidebar.getByRole("button", { name: "我的资料", exact: true }).click();
  await page
    .getByRole("textbox", { name: "在当前知识库中筛选" })
    .fill("唯一");
  await expect(page.getByText("唯一知识库资料", { exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("我的资料");
  await expect(
    page.getByRole("textbox", { name: "在当前知识库中筛选" }),
  ).toHaveValue("唯一");

  await sidebar.getByRole("button", { name: "AI 问答", exact: true }).click();
  await page.getByRole("textbox").fill("保留这个问题");
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("AI 问答");
  await expect(page.getByRole("textbox")).toHaveValue("保留这个问题");

  await sidebar.getByRole("button", { name: "总结模板", exact: true }).click();
  await expect(page.locator(".topbar-page")).toHaveText("总结模板");
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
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
  const sidebar = page.getByRole("complementary", { name: "工作区导航" });
  await expect.poll(() => gated).toBeGreaterThan(0);
  await expect(page.locator(".workspace-topbar")).toContainText(kb.name);

  await sidebar.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.getByText("B资料", { exact: true })).toBeVisible();
  await expect(
    page.locator(".stat-card").filter({ hasText: "资料" }).locator("strong"),
  ).toHaveText("1");
  await expect(page.getByText("B章节", { exact: true })).toBeVisible();
  await expect(page.getByText("A新资料一", { exact: true })).toHaveCount(0);

  gateFirstAWave = false;
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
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

  await sidebar.getByRole("button", { name: kbTwo.name, exact: true }).click();
  await expect(page.locator(".workspace-topbar")).toContainText(kbTwo.name);
  await expect(page.locator(".topbar-page")).toHaveText("精选问答");
  await expect(page.getByText("B问题", { exact: true })).toBeVisible();
  await expect(page.getByText("旧A问题", { exact: true })).toHaveCount(0);

  gateFirstAWiki = false;
  await sidebar.getByRole("button", { name: kb.name, exact: true }).click();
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
  await page.getByRole("button", { name: kbTwo.name, exact: true }).click();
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
