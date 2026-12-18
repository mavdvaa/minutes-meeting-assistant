const http = require("node:http");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");

const publicDir = path.join(__dirname, "public");
const maxTranscriptLength = 30000;
const maxRequestSize = 2_000_000;

try {
  const envFile = fsSync.readFileSync(path.join(__dirname, ".env"), "utf8");
  for (const line of envFile.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || Object.hasOwn(process.env, match[1])) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const port = Number(process.env.PORT || 3000);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxRequestSize) {
      const error = new Error("Размер запроса превышает допустимый лимит.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    const error = new Error("Тело запроса должно содержать корректный JSON.");
    error.status = 400;
    throw error;
  }
}

function parseModelJson(content) {
  let cleaned = content.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  return JSON.parse(cleaned);
}

function validateResult(result) {
  if (
    !result ||
    typeof result.summary !== "string" ||
    !result.summary.trim() ||
    !Array.isArray(result.tasks) ||
    result.tasks.some(
      (task) =>
        !task ||
        typeof task.title !== "string" ||
        !task.title.trim() ||
        (task.owner != null && typeof task.owner !== "string") ||
        (task.due != null && typeof task.due !== "string")
    )
  ) {
    throw new Error("Модель вернула ответ в неожиданном формате.");
  }
  return {
    summary: result.summary.trim(),
    tasks: result.tasks.map((task) => ({
      title: task.title.trim(),
      owner: task.owner ? task.owner.trim() : null,
      due: task.due ? task.due.trim() : null,
    })),
  };
}

async function summarizeWithOpenAI(transcript) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    const error = new Error(
      "Провайдер ИИ не настроен. Укажите OPENROUTER_API_KEY в файле .env и перезапустите сервер."
    );
    error.status = 503;
    throw error;
  }

  const model = process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free";

  const systemPrompt = `Ты точно и кратко преобразуешь расшифровку встречи в объект JSON.
Правила:
- Верни только корректный JSON ровно с двумя ключами: "summary" и "tasks".
- "summary" — краткое нейтральное резюме того, что обсуждали на встрече.
- Пиши резюме и названия задач на том же языке, на котором написана расшифровка.
- "tasks" — массив объектов с ключами "title", "owner" и "due".
- Включай только конкретные действия, которые необходимо выполнить. Не включай общие решения и контрольные точки проекта.
- Указывай "owner" и "due" только если ответственное лицо или срок явно названы именно для этой задачи. В остальных случаях используй null.
- Дата релиза или проекта не является сроком выполнения других задач, если в расшифровке явно не указано обратное.
- Не догадывайся и не придумывай ответственных или сроки.
- Если задач не обсуждали, верни пустой массив "tasks".
- Формулируй резюме и названия задач ясно и кратко.
- Не создавай лишние задачи для общих решений.
- Пример формата: {"summary":"...","tasks":[{"title":"...","owner":null,"due":null}]}`;

  let response;
  try {
    response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Расшифровка встречи:\n\n${transcript}` },
        ],
      }),
      signal: AbortSignal.timeout(55_000),
    });
  } catch (cause) {
    const timedOut = cause.name === "TimeoutError" || cause.name === "AbortError";
    const error = new Error(
      timedOut
        ? "Провайдер ИИ не ответил вовремя. Повторите попытку."
        : "Не удалось связаться с провайдером ИИ. Проверьте подключение и повторите попытку."
    );
    error.status = timedOut ? 504 : 502;
    throw error;
  }

  if (!response.ok) {
    const message = response.status === 401 || response.status === 403
      ? "Ключ OpenRouter недействителен или не имеет доступа к модели."
      : response.status === 402
        ? "Для этого запроса недостаточно средств на балансе OpenRouter."
        : response.status === 429
          ? "Слишком много запросов к OpenRouter. Подождите и попробуйте снова."
          : `OpenRouter вернул ошибку (HTTP ${response.status}). Повторите попытку позже.`;
    const error = new Error(message);
    error.status = 502;
    throw error;
  }

  let completion;
  try {
    completion = await response.json();
  } catch {
    const error = new Error("Провайдер ИИ вернул некорректный ответ JSON.");
    error.status = 502;
    throw error;
  }
  const content = completion.choices?.[0]?.message?.content;
  if (!content) {
    const error = new Error("Провайдер ИИ вернул пустой ответ.");
    error.status = 502;
    throw error;
  }
  try {
    return validateResult(parseModelJson(content));
  } catch (error) {
    if (error instanceof SyntaxError) {
      error.message = "Модель вернула ответ в некорректном формате. Повторите попытку.";
    }
    error.status = 502;
    throw error;
  }
}

async function serveStatic(request, response, pathname) {
  let relativePath;
  try {
    relativePath = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  } catch {
    sendJson(response, 400, { error: "Некорректный адрес страницы." });
    return;
  }
  const filePath = path.resolve(publicDir, relativePath);
  if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
    sendJson(response, 403, { error: "Доступ запрещён." });
    return;
  }

  try {
    const file = await fs.readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    response.end(request.method === "HEAD" ? undefined : file);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      sendJson(response, 404, { error: "Страница не найдена." });
      return;
    }
    console.error("Ошибка загрузки статического файла:", error);
    sendJson(response, 500, { error: "Не удалось загрузить страницу." });
  }
}

async function handleSummarize(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST" });
    response.end("Метод запроса не поддерживается.");
    return;
  }

  try {
    const body = await readJson(request);
    const transcript = typeof body.transcript === "string" ? body.transcript.trim() : "";

    if (!transcript) {
      sendJson(response, 400, { error: "Введите текст встречи перед обработкой." });
      return;
    }
    if (transcript.length > maxTranscriptLength) {
      sendJson(response, 413, { error: "Текст слишком длинный. Используйте до 30 000 символов." });
      return;
    }

    const result = await summarizeWithOpenAI(transcript);
    sendJson(response, 200, result);
  } catch (error) {
    if (error.status === 413) {
      sendJson(response, 413, { error: error.message });
      return;
    }
    if (error.status === 400) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    console.error("Ошибка обработки встречи:", error);
    sendJson(response, error.status || 500, {
      error: error.message || "Не удалось обработать встречу. Повторите попытку.",
    });
  }
}

const server = http.createServer(async (request, response) => {
  let url;
  try {
    url = new URL(request.url, "http://localhost");
  } catch {
    sendJson(response, 400, { error: "Некорректный запрос." });
    return;
  }

  if (url.pathname === "/api/summarize") {
    await handleSummarize(request, response);
    return;
  }

  if (request.method === "GET" || request.method === "HEAD") {
    await serveStatic(request, response, url.pathname);
    return;
  }

  response.writeHead(405, { Allow: "GET, HEAD, POST" });
  response.end("Метод запроса не поддерживается.");
});

if (require.main === module) {
  server.listen(port, "0.0.0.0", () => {
    console.log(`Ассистент встреч запущен: http://localhost:${port}`);
  });
}

module.exports = { server, handleSummarize, validateResult, parseModelJson };
