const form = document.querySelector("#meeting-form");
const transcript = document.querySelector("#transcript");
const counter = document.querySelector("#char-count");
const button = document.querySelector("#submit-button");
const buttonLabel = document.querySelector("#button-label");
const loader = document.querySelector("#loader");
const validation = document.querySelector("#validation");
const errorBox = document.querySelector("#error-box");
const errorText = document.querySelector("#error-text");
const results = document.querySelector("#results");
const summaryText = document.querySelector("#summary-text");
const taskList = document.querySelector("#task-list");
const noTasks = document.querySelector("#no-tasks");
const taskCount = document.querySelector("#task-count");
const retryButton = document.querySelector("#retry-button");

let lastRequest = null;
let isSubmitting = false;

function updateCounter() {
  counter.textContent = `${transcript.value.length.toLocaleString("ru-RU")} / 30 000`;
}

function setLoading(isLoading) {
  button.disabled = isLoading;
  transcript.disabled = isLoading;
  loader.hidden = !isLoading;
  form.setAttribute("aria-busy", String(isLoading));
  buttonLabel.textContent = isLoading ? "Обрабатываем..." : "Создать резюме";
}

function showError(message) {
  errorText.textContent = message;
  errorBox.hidden = false;
  results.hidden = true;
  errorBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function clearError() {
  errorBox.hidden = true;
  validation.hidden = true;
  transcript.removeAttribute("aria-invalid");
}

function renderTasks(tasks) {
  taskList.replaceChildren();
  taskCount.textContent = String(tasks.length);
  noTasks.hidden = tasks.length !== 0;
  taskList.hidden = tasks.length === 0;

  tasks.forEach((task, index) => {
    const item = document.createElement("article");
    item.className = "task-item";

    const number = document.createElement("span");
    number.className = "task-number";
    number.textContent = String(index + 1).padStart(2, "0");

    const content = document.createElement("div");
    content.className = "task-content";
    const title = document.createElement("h3");
    title.textContent = task.title;
    content.append(title);

    const meta = document.createElement("div");
    meta.className = "task-meta";
    if (task.owner) {
      meta.append(createMetadata("Ответственный", task.owner));
    }
    if (task.due) {
      meta.append(createMetadata("Срок", task.due));
    }
    if (!task.owner && !task.due) {
      const unspecified = document.createElement("span");
      unspecified.className = "task-unspecified";
      unspecified.textContent = "Ответственный и срок не указаны";
      meta.append(unspecified);
    }
    content.append(meta);
    item.append(number, content);
    taskList.append(item);
  });
}

function createMetadata(label, value) {
  const item = document.createElement("span");
  const caption = document.createElement("b");
  caption.textContent = label;
  item.append(caption, document.createTextNode(` ${value}`));
  return item;
}

async function submitMeeting(requestText = null) {
  if (isSubmitting) return;

  clearError();
  const text = (requestText ?? transcript.value).trim();
  if (!text) {
    validation.hidden = false;
    transcript.setAttribute("aria-invalid", "true");
    transcript.focus();
    return;
  }

  lastRequest = text;
  isSubmitting = true;
  setLoading(true);

  try {
    const response = await fetch("/api/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript: text }),
    });
    const data = await response.json();

    if (!response.ok) {
      showError(data.error || "Не удалось обработать встречу.");
      return;
    }
    if (typeof data.summary !== "string" || !Array.isArray(data.tasks)) {
      showError("Сервер вернул результат в неожиданном формате. Повторите запрос.");
      return;
    }

    summaryText.textContent = data.summary;
    renderTasks(data.tasks);
    results.hidden = false;
    results.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch {
    showError("Не удалось связаться с сервером. Проверьте подключение и повторите попытку.");
  } finally {
    isSubmitting = false;
    setLoading(false);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  submitMeeting();
});

transcript.addEventListener("input", () => {
  updateCounter();
  if (transcript.value.trim()) clearError();
});

retryButton.addEventListener("click", () => {
  if (lastRequest) submitMeeting(lastRequest);
});

updateCounter();
