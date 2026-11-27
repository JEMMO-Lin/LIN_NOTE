import { test, expect, type Page } from "@playwright/test";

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
      const filtered = contents.filter((item) =>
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
  await expect(page.getByText("共 55 条", { exact: false })).toBeVisible();
  await page.locator(".ant-pagination-item-7").click();
  await expect(page.getByText("知识内容 54", { exact: true })).toBeVisible();
  await page
    .getByRole("textbox", { name: "在当前知识库中筛选" })
    .fill("独有检索词");
  await expect(page.getByText("共 1 条", { exact: false })).toBeVisible();
  await expect(page.getByText("知识内容 54", { exact: true })).toBeVisible();
});

test("wiki supports editing, publishing and deleting", async ({
  page,
}, testInfo) => {
  await mockWorkspace(page);
  await page.getByRole("button", { name: "知识 Wiki", exact: true }).click();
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
    page.getByText("还没有 Wiki 条目", { exact: false }),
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
  await page.getByRole("button", { name: "知识问答", exact: true }).click();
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
  await page.getByRole("button", { name: "知识问答", exact: true }).click();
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
