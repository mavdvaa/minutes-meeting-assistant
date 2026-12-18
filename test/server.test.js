const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { server, validateResult } = require("../app-server");

async function listen() {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("homepage is served", async () => {
  const baseUrl = await listen();
  try {
    const response = await fetch(`${baseUrl}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Текст встречи/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("empty transcript is rejected without calling a model", async () => {
  const baseUrl = await listen();
  try {
    const response = await fetch(`${baseUrl}/api/summarize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript: "   " }),
    });
    const body = await response.json();
    assert.equal(response.status, 400);
    assert.match(body.error, /Введите текст встречи/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("transcripts over the limit are rejected by the API", async () => {
  const baseUrl = await listen();
  try {
    const response = await fetch(`${baseUrl}/api/summarize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript: "а".repeat(30001) }),
    });
    const body = await response.json();
    assert.equal(response.status, 413);
    assert.match(body.error, /30 000 символов/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("missing provider key produces a clear service error", async () => {
  const originalOpenRouterKey = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  const baseUrl = await listen();
  try {
    const response = await fetch(`${baseUrl}/api/summarize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript: "Команда обсудила новый релиз." }),
    });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.match(body.error, /OPENROUTER_API_KEY/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;
  }
});

test("configured OpenRouter model is called and result is returned", async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENROUTER_API_KEY;
  const originalModel = process.env.OPENROUTER_MODEL;
  process.env.OPENROUTER_API_KEY = "test-key";
  delete process.env.OPENROUTER_MODEL;
  let requestUrl;
  let requestBody;
  let requestAuthorization;
  global.fetch = async (url, options) => {
    if (String(url).startsWith("https://openrouter.ai/")) {
      requestUrl = url;
      requestBody = JSON.parse(options.body);
      requestAuthorization = options.headers.Authorization;
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          summary: "Команда согласовала релиз.",
          tasks: [{ title: "Подготовить макет", owner: "Аня", due: null }],
        }) } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return originalFetch(url, options);
  };

  const baseUrl = await listen();
  try {
    const response = await fetch(`${baseUrl}/api/summarize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript: "Аня подготовит макет к релизу." }),
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(requestUrl, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(requestBody.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
    assert.equal(requestAuthorization, "Bearer test-key");
    assert.deepEqual(result.tasks, [{ title: "Подготовить макет", owner: "Аня", due: null }]);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENROUTER_MODEL;
    else process.env.OPENROUTER_MODEL = originalModel;
    await new Promise((resolve) => server.close(resolve));
  }
});

test("result validation preserves only explicit owner and due values", () => {
  const result = validateResult({
    summary: " Команда согласовала релиз. ",
    tasks: [
      { title: " Подготовить макет ", owner: " Аня ", due: null },
      { title: "Проверить форму", owner: null, due: null },
    ],
  });
  assert.deepEqual(result, {
    summary: "Команда согласовала релиз.",
    tasks: [
      { title: "Подготовить макет", owner: "Аня", due: null },
      { title: "Проверить форму", owner: null, due: null },
    ],
  });
});

test("missing optional task details are normalized to null", () => {
  assert.deepEqual(validateResult({
    summary: "Итоги встречи.",
    tasks: [{ title: "Подготовить макет" }],
  }), {
    summary: "Итоги встречи.",
    tasks: [{ title: "Подготовить макет", owner: null, due: null }],
  });
});

test("loading state is guarded and always reset after submission", () => {
  const appSource = fs.readFileSync(
    path.join(__dirname, "..", "public", "app.js"),
    "utf8"
  );
  const styleSource = fs.readFileSync(
    path.join(__dirname, "..", "public", "styles.css"),
    "utf8"
  );
  assert.match(appSource, /let isSubmitting = false/);
  assert.match(appSource, /if \(isSubmitting\) return/);
  assert.match(appSource, /setLoading\(true\)/);
  assert.match(appSource, /isSubmitting = false;\s*setLoading\(false\)/);
  assert.match(appSource, /loader\.hidden = !isLoading/);
  assert.match(styleSource, /\[hidden\] \{ display: none !important; \}/);
});
