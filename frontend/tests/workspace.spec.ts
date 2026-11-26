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

test("viewing and switching knowledge modes never starts a model job", async ({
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
  await page.getByText("知识问答", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: "向知识库提问" }),
  ).toBeVisible();
  await page.getByText("知识树", { exact: true }).click();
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
