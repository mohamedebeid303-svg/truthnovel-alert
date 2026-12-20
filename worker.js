const GITHUB_REPO = "mohamedebeid303-svg/truthnovel-alert";
const DATA_FILE = "data.json";
const ADMIN_CHAT_ID = "805162451";
const ACTIVE_TIME = 15 * 60 * 1000;
const SAVE_MAX_RETRIES = 3;
const MONITOR_WORKFLOW = "monitor.yml";
const MONITOR_BRANCH = "main";

// يقلل طلبات setMyCommands المتكررة داخل نسخة Worker نفسها.
let botCommandsConfigured = false;
let manualDispatchInFlight = false;

export default {
  async fetch(request, env) {
    try {
      if (request.method !== "POST") {
        return new Response("Sandrone Bot is running.", { status: 200 });
      }
      // استقبال إشعارات GitHub Actions منفصل عن تحديثات Telegram.
      const githubEvent = request.headers.get("X-GitHub-Event");
      if (githubEvent) {
        if (githubEvent === "workflow_run") {
          return await handleGitHubWebhook(request, env);
        }
        return new Response("Ignored GitHub event.", { status: 202 });
      }

      const update = await request.json();
      if (update.callback_query) {
        await handleCallback(update, env);
        return new Response("OK");
      }
      if (update.message) {
        await handleMessage(update.message, env);
      }
      return new Response("OK");
    } catch (error) {
  console.error("SANDRONE WORKER ERROR:", {
    name: error?.name,
    message: error?.message || String(error),
    stack: error?.stack
  });

  return new Response("OK");
}
  }
};

async function ensureBotCommands(env) {
  if (botCommandsConfigured) return;
  try {
    const commands = [
      { command: "start", description: "بدء استخدام البوت" },
      { command: "add", description: "إضافة عمل للمراقبة" },
      { command: "list", description: "عرض أعمالك" }
    ];
    const headers = { "Content-Type": "application/json" };
    const defaultResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setMyCommands`, {
      method: "POST", headers,
      body: JSON.stringify({ commands, scope: { type: "default" } })
    });
    if (!defaultResponse.ok) {
      throw new Error(`Telegram default commands setup failed: ${defaultResponse.status} ${await defaultResponse.text()}`);
    }
    const adminResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setMyCommands`, {
      method: "POST", headers,
      body: JSON.stringify({
        commands: [...commands, { command: "admin", description: "لوحة تحكم المبرمج" }],
        scope: { type: "chat", chat_id: Number(ADMIN_CHAT_ID) }
      })
    });
    if (!adminResponse.ok) {
      throw new Error(`Telegram setMyCommands failed: ${adminResponse.status} ${await adminResponse.text()}`);
    }
    botCommandsConfigured = true;
  } catch (error) {
    console.error("COMMAND SETUP ERROR:", error);
  }
}


// التحقق من توقيع GitHub Webhook باستخدام HMAC-SHA256.
async function verifyGitHubWebhookSignature(rawBody, signatureHeader, secret) {
  if (!secret || !signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = "sha256=" + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (expected.length !== signatureHeader.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ signatureHeader.charCodeAt(i);
  return difference === 0;
}

// GitHub يرسل هذا الحدث عند انتهاء workflow؛ نبلّغ المطوّر بالنتيجة الفعلية.
async function handleGitHubWebhook(request, env) {
  if (!env.GITHUB_WEBHOOK_SECRET) {
    console.error("GITHUB_WEBHOOK_SECRET is not configured.");
    return new Response("Webhook secret is not configured.", { status: 503 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get("X-Hub-Signature-256") || "";
  const valid = await verifyGitHubWebhookSignature(rawBody, signature, env.GITHUB_WEBHOOK_SECRET);
  if (!valid) return new Response("Invalid webhook signature.", { status: 401 });

  let payload;
  try { payload = JSON.parse(rawBody); }
  catch { return new Response("Invalid JSON payload.", { status: 400 }); }

  const run = payload.workflow_run;
  const workflowPath = String(payload.workflow?.path || "");
  if (
    payload.action !== "completed" ||
    !run ||
    payload.workflow?.name !== "TruthNovel Chapter Monitor" && !workflowPath.endsWith("/monitor.yml") && workflowPath !== "monitor.yml" ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== MONITOR_BRANCH
  ) {
    return new Response("Event ignored.", { status: 202 });
  }

  const conclusion = run.conclusion || "unknown";
  const succeeded = conclusion === "success";
  const statusLabel = succeeded ? "نجحت عملية إعادة البحث" : conclusion === "cancelled" ? "أُلغيت عملية إعادة البحث" : "فشلت عملية إعادة البحث";
  const runUrl = escapeHtml(run.html_url || `https://github.com/${GITHUB_REPO}/actions`);
  const duration = run.run_started_at && run.updated_at
    ? Math.max(0, Math.round((new Date(run.updated_at).getTime() - new Date(run.run_started_at).getTime()) / 1000))
    : null;
  const durationText = duration === null ? "غير متاح" : `${Math.floor(duration / 60)} دقيقة و${duration % 60} ثانية`;
  const message = `${succeeded ? "✅" : "❌"} <b>${statusLabel}</b>

` +
    `📌 Workflow: <code>${MONITOR_WORKFLOW}</code>
` +
    `🌿 الفرع: <code>${MONITOR_BRANCH}</code>
` +
    `🔎 النتيجة: <code>${escapeHtml(conclusion)}</code>
` +
    `⏱️ المدة: ${durationText}

` +
    `<a href="${runUrl}">عرض تفاصيل التشغيل وسجلاته على GitHub</a>`;

  const telegramResult = await sendMessage(env, ADMIN_CHAT_ID, message);
  if (!telegramResult?.ok) {
    console.error("Could not deliver workflow result to admin Telegram chat.");
    return new Response("Telegram notification failed.", { status: 502 });
  }
  return new Response("Workflow result delivered.", { status: 200 });
}

async function loadData(env) {
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${DATA_FILE}`;
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Sandrone-Bot"
    }
  });
  if (!response.ok) {
    throw new Error(`GitHub LOAD ERROR: ${response.status} ${await response.text()}`);
  }
  const result = await response.json();
  const decoded = atob(result.content.replace(/\n/g, ""));
  const jsonText = new TextDecoder().decode(
    Uint8Array.from(decoded, c => c.charCodeAt(0))
  );
  let data;
  try {
    data = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`GitHub DATA FILE IS NOT VALID JSON; refusing to overwrite it: ${String(error)}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("GitHub DATA FILE has an invalid root structure; expected an object.");
  }
  if (!data.users || typeof data.users !== "object" || Array.isArray(data.users)) {
    throw new Error("GitHub DATA FILE has an invalid users structure; refusing to overwrite it.");
  }
  if (!data.settings || typeof data.settings !== "object" || Array.isArray(data.settings)) data.settings = { maintenance: false };
  if (typeof data.settings.maintenance !== "boolean") data.settings.maintenance = false;
  return { data, sha: result.sha };
}

async function saveData(env, data, sha) {
  let currentData = data;
  let currentSha = sha;
  for (let attempt = 1; attempt <= SAVE_MAX_RETRIES; attempt++) {
    const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${DATA_FILE}`;
    const json = JSON.stringify(currentData, null, 2);
    const encoded = btoa(unescape(encodeURIComponent(json)));
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Sandrone-Bot"
      },
      body: JSON.stringify({ message: "Update Sandrone bot data", content: encoded, sha: currentSha })
    });
    if (response.ok) return await response.json();
    const errorText = await response.text();
    if (response.status === 409) {
      console.warn(`GitHub SAVE CONFLICT (attempt ${attempt}/${SAVE_MAX_RETRIES}). Reloading latest data...`);
      if (attempt === SAVE_MAX_RETRIES) {
        console.error("GitHub SAVE CONFLICT: retries exhausted.", errorText);
        throw new Error("GitHub SAVE ERROR: 409 after retries");
      }
      const latest = await loadData(env);
      currentData = mergeWorkerChanges(latest.data, currentData);
      currentSha = latest.sha;
      continue;
    }
    console.error("GitHub SAVE ERROR:", response.status, errorText);
    throw new Error(`GitHub SAVE ERROR: ${response.status}`);
  }
  throw new Error("GitHub SAVE ERROR: retries exhausted");
}
// دمج التغييرات مع الحفاظ على أحدث بيانات GitHub.
function mergeWorkerChanges(latestData, localData) {
  const merged = latestData;

  if (!merged.users || typeof merged.users !== "object" || Array.isArray(merged.users)) {
    merged.users = {};
  }

  if (!localData.users || typeof localData.users !== "object") {
    return merged;
  }

  for (const userId of Object.keys(localData.users)) {
    const localUser = localData.users[userId];
    if (!localUser) continue;

    if (!merged.users[userId]) {
      merged.users[userId] = localUser;
      continue;
    }

    const latestUser = merged.users[userId];

    if (!latestUser || typeof latestUser !== "object") {
      merged.users[userId] = localUser;
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(localUser, "last_active")) {
      latestUser.last_active = Math.max(
        Number(latestUser.last_active || 0),
        Number(localUser.last_active || 0)
      );
    }

    if (
      Object.prototype.hasOwnProperty.call(localUser, "first_seen") &&
      !Object.prototype.hasOwnProperty.call(latestUser, "first_seen")
    ) {
      latestUser.first_seen = localUser.first_seen;
    }

    // لا نعيد إضافة الأعمال المحذوفة من النسخة المحلية.
    // عند التعارض نعتمد قائمة الأعمال المحلية باعتبارها أحدث تعديل للمستخدم.
    if (Array.isArray(localUser.works)) {
      latestUser.works = localUser.works;
    }

    if (Object.prototype.hasOwnProperty.call(localUser, "state")) {
      latestUser.state = localUser.state;
    }

    if (Object.prototype.hasOwnProperty.call(localUser, "last_bot_message_id")) {
      latestUser.last_bot_message_id = localUser.last_bot_message_id;
    }
  }

  if (localData.settings && typeof localData.settings === "object") {
    merged.settings = {
      ...(merged.settings || {}),
      ...localData.settings
    };
  }

  return merged;
}

function mergeUserWorks(latestWorks, localWorks) {
  for (const localWork of localWorks) {
    if (!localWork || typeof localWork !== "object") continue;

    const localUrl = String(localWork.url || "").trim();
    const localName = String(localWork.name || "").trim();

    let match = localUrl
      ? latestWorks.find(work => work && String(work.url || "").trim() === localUrl)
      : null;

    if (!match && localName) {
      match = latestWorks.find(work => work && String(work.name || "").trim() === localName);
    }

    if (!match) {
      latestWorks.push(localWork);
      continue;
    }

    const localChapter = Number(localWork.last_chapter);
    const latestChapter = Number(match.last_chapter);

    if (
      Number.isFinite(localChapter) &&
      (!Number.isFinite(latestChapter) || localChapter > latestChapter)
    ) {
      match.last_chapter = localWork.last_chapter;
    }
  }
}

async function deleteMessage(env, chatId, messageId) {
  if (!messageId) return;

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/deleteMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          message_id: messageId
        })
      }
    );

    if (!response.ok) {
      console.error("DELETE MESSAGE ERROR:", await response.text());
    }
  } catch (error) {
    console.error("DELETE MESSAGE EXCEPTION:", error);
  }
}

async function deletePreviousBotMessage(env, chatId, data) {
  const user = data.users[String(chatId)];

  if (!user || !user.last_bot_message_id) return;

  await deleteMessage(env, chatId, user.last_bot_message_id);
  user.last_bot_message_id = null;
}

async function sendMessage(env, chatId, text, keyboard = null, data = null) {
  const isNormalMessage = data !== null;

  if (isNormalMessage) {
    await deletePreviousBotMessage(env, chatId, data);
  }

  const body = {
    chat_id: chatId,
    text,
    parse_mode: "HTML"
  };

  if (keyboard) {
    body.reply_markup = { inline_keyboard: keyboard };
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );

  if (!response.ok) {
    console.error(
      "Telegram sendMessage ERROR:",
      response.status,
      await response.text()
    );
    return null;
  }

  let result;

  try {
    result = await response.json();
  } catch {
    return null;
  }

  if (isNormalMessage && result?.ok && result.result?.message_id) {
    const user = data.users[String(chatId)];

    if (user) {
      user.last_bot_message_id = result.result.message_id;
    }
  }

  return result;
}

async function answerCallback(env, callbackId, text = "") {
  await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        callback_query_id: callbackId,
        text,
        show_alert: false
      })
    }
  );
}

function ensureUser(data, userId) {
  if (!data.users[userId]) {
    data.users[userId] = {
      works: [],
      state: null,
      first_seen: Date.now(),
      last_active: Date.now(),
      last_bot_message_id: null
    };

    return true;
  }

  if (!Object.prototype.hasOwnProperty.call(data.users[userId], "last_bot_message_id")) {
    data.users[userId].last_bot_message_id = null;
  }

  if (!Array.isArray(data.users[userId].works)) {
    data.users[userId].works = [];
  }

  return false;
}

function updateActivity(data, userId) {
  if (!data.users[userId]) {
    ensureUser(data, userId);
  }

  data.users[userId].last_active = Date.now();
}

function isAdmin(chatId) {
  return String(chatId) === String(ADMIN_CHAT_ID);
}

function isMaintenance(data) {
  return Boolean(data.settings && data.settings.maintenance);
}

function getTypeName(type) {
  return ({
    "رواية": "الرواية",
    "مانجا": "المانجا",
    "مانهوا": "المانهوا",
    "مانها": "المانها"
  })[type] || type;
}

function mainKeyboard() {
  return [
    [{ text: "➕ إضافة عمل", callback_data: "add" }],
    [{ text: "📚 أعمالي", callback_data: "list" }]
  ];
}

function workTypeKeyboard() {
  return [
    [
      { text: "📖 رواية", callback_data: "type_novel" },
      { text: "📚 مانجا", callback_data: "type_manga" }
    ],
    [
      { text: "📘 مانهوا", callback_data: "type_manhwa" },
      { text: "📕 مانها", callback_data: "type_manhua" }
    ]
  ];
}

async function startCommand(message, env, data, sha) {
  const userId = String(message.chat.id);

  ensureUser(data, userId);
  updateActivity(data, userId);

  await sendMessage(
    env,
    message.chat.id,
    "👋 <b>مرحبًا، معك Sandrone</b>\n\nسأساعدك في مراقبة أعمالك وإعلامك عند صدور فصل جديد.\n\nاختر أحد الخيارات من القائمة:",
    mainKeyboard(),
    data
  );

  await saveData(env, data, sha);
}

async function addCommand(message, env, data, sha) {
  const userId = String(message.chat.id);

  ensureUser(data, userId);

  data.users[userId].state = {
    step: "waiting_type"
  };

  updateActivity(data, userId);

  await sendMessage(
    env,
    message.chat.id,
    "➕ <b>إضافة عمل جديد</b>\n\nاختر نوع العمل:",
    workTypeKeyboard(),
    data
  );

  await saveData(env, data, sha);
}
async function listCommand(message, env, data, sha) {
  const user = data.users[String(message.chat.id)];

  if (!user || !user.works || user.works.length === 0) {
    await sendMessage(
      env,
      message.chat.id,
      "📚 لا توجد أعمال مضافة إلى قائمتك حاليًا.\n\nاضغط ➕ إضافة عمل لإضافة أول عمل.",
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  const keyboard = [];
  const blocks = [];

  user.works.forEach((work, index) => {
    const type = work.type || "رواية";

    blocks.push(
      `${index + 1}. <b>${escapeHtml(work.name)}</b>\n` +
      `🏷️ النوع: ${escapeHtml(type)}\n` +
      `🔢 آخر فصل: ${escapeHtml(work.last_chapter)}\n` +
      `🔗 ${escapeHtml(work.url)}`
    );

    keyboard.push([
      {
        text: `🗑️ حذف ${String(work.name).slice(0, 50)}`,
        callback_data: `remove_${index}`
      }
    ]);
  });

  await sendLongMessage(
    env,
    message.chat.id,
    "📚 <b>أعمالك المراقبة:</b>\n\n",
    blocks,
    3500,
    data
  );

  // أزرار الحذف تبقى في رسالة مستقلة حتى لا تتجاوز حدود Telegram.
  await sendMessage(
    env,
    message.chat.id,
    "اختر العمل الذي تريد حذفه:",
    keyboard,
    data
  );

  await saveData(env, data, sha);
}


// تقسيم الرسائل الطويلة إلى أجزاء لا تتجاوز الحد الآمن.
async function sendLongMessage(
  env,
  chatId,
  header,
  blocks,
  maxLength = 3500,
  data = null
) {
  let chunk = header;

  for (const block of blocks) {
    const addition = `${block}\n\n━━━━━━━━━━━━━━\n\n`;

    if (chunk.length + addition.length > maxLength && chunk !== header) {
      await sendMessage(env, chatId, chunk, null, data);
      chunk = "📚 <b>استكمال القائمة:</b>\n\n";
    }

    chunk += addition;
  }

  if (chunk.trim()) {
    await sendMessage(env, chatId, chunk, null, data);
  }
}


/*
 * يبدأ هذا الإجراء workflow_dispatch الخاص بملف monitor.yml.
 * يحتاج إلى Secret مستقل باسم GITHUB_ACTIONS_TOKEN
 * بصلاحية Actions: Read and write.
 */
async function triggerManualSearch(env) {
  if (manualDispatchInFlight) {
    return {
      alreadyRunning: true,
      runUrl: `https://github.com/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}`
    };
  }

  manualDispatchInFlight = true;

  try {
    if (!env.GITHUB_ACTIONS_TOKEN) {
      throw new Error("Missing Cloudflare secret: GITHUB_ACTIONS_TOKEN");
    }

    const headers = {
      Authorization: `Bearer ${env.GITHUB_ACTIONS_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Sandrone-Bot"
    };

    // فحص عمليات workflow_dispatch التي لا تزال قيد الانتظار أو التنفيذ.
    const runsUrl =
      `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}/runs?branch=${MONITOR_BRANCH}&per_page=30`;

    const runningResponse = await fetch(runsUrl, {
      method: "GET",
      headers
    });

    if (!runningResponse.ok) {
      throw new Error(
        `GitHub RUN CHECK ERROR: ${runningResponse.status} ${await runningResponse.text()}`
      );
    }

    const runningData = await runningResponse.json();

    const runningRun = (runningData.workflow_runs || []).find(run =>
      run.event === "workflow_dispatch" &&
      run.head_branch === MONITOR_BRANCH &&
      (run.status === "in_progress" || run.status === "queued")
    );

    if (runningRun) {
      return {
        alreadyRunning: true,
        runUrl: runningRun.html_url ||
          `https://github.com/${GITHUB_REPO}/actions`
      };
    }

    const dispatchUrl =
      `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}/dispatches`;

    const dispatchResponse = await fetch(dispatchUrl, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        ref: MONITOR_BRANCH
      })
    });

    if (dispatchResponse.status !== 204) {
      const errorText = await dispatchResponse.text();

      throw new Error(
        `GitHub WORKFLOW DISPATCH ERROR: ${dispatchResponse.status} ${errorText}`
      );
    }

    return {
      accepted: true,
      runUrl: `https://github.com/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}`
    };

  } finally {
    manualDispatchInFlight = false;
  }
}


async function handleCallback(update, env) {
  const callback = update.callback_query;
  const chatId = String(callback.message.chat.id);
  const action = callback.data;

  const { data, sha } = await loadData(env);

  const isAdminUser = isAdmin(chatId);

  ensureUser(data, chatId);
  updateActivity(data, chatId);

  if (isMaintenance(data) && !isAdminUser) {
    await answerCallback(env, callback.id);

    await sendMessage(
      env,
      chatId,
      "🔧 <b>البوت في وضع الصيانة حاليًا.</b>\n\nيرجى المحاولة مرة أخرى لاحقًا.",
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (action === "add") {
    await answerCallback(env, callback.id);

    data.users[chatId].state = {
      step: "waiting_type"
    };

    await sendMessage(
      env,
      chatId,
      "➕ <b>إضافة عمل جديد</b>\n\nاختر نوع العمل:",
      workTypeKeyboard(),
      data
    );

    await saveData(env, data, sha);
    return;
  }

  const types = {
    type_novel: "رواية",
    type_manga: "مانجا",
    type_manhwa: "مانهوا",
    type_manhua: "مانها"
  };

  if (types[action]) {
    const selectedType = types[action];

    data.users[chatId].state = {
      step: "waiting_name",
      type: selectedType
    };

    await answerCallback(
      env,
      callback.id,
      `تم اختيار: ${selectedType}`
    );

    await sendMessage(
      env,
      chatId,
      `🏷️ <b>نوع العمل:</b> ${escapeHtml(selectedType)}\n\n✏️ الآن أرسل اسم ${escapeHtml(getTypeName(selectedType))}.`,
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (action === "list") {
    await answerCallback(env, callback.id);
    await listCommand(callback.message, env, data, sha);
    return;
  }

  if (action.startsWith("remove_")) {
    const index = Number(action.split("_")[1]);
    const user = data.users[chatId];

    if (!user?.works?.[index]) {
      await answerCallback(env, callback.id, "العمل غير موجود.");
      return;
    }

    const work = user.works[index];

    await answerCallback(env, callback.id);

    await sendMessage(
      env,
      chatId,
      `⚠️ هل أنت متأكد من حذف ${escapeHtml(getTypeName(work.type || "رواية"))}:\n\n<b>${escapeHtml(work.name)}</b>\n\nسيتم إزالته من قائمتك فقط.`,
      [[
        {
          text: "✅ نعم، احذف",
          callback_data: `confirm_remove_${index}`
        },
        {
          text: "❌ إلغاء",
          callback_data: "cancel_remove"
        }
      ]],
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (action.startsWith("confirm_remove_")) {
    const index = Number(action.split("_")[2]);
    const user = data.users[chatId];

    if (!user?.works?.[index]) {
      await answerCallback(env, callback.id, "العمل غير موجود.");
      return;
    }

    const removed = user.works.splice(index, 1)[0];

    await answerCallback(env, callback.id, "تم الحذف.");

    await sendMessage(
      env,
      chatId,
      `🗑️ تم حذف ${escapeHtml(getTypeName(removed.type || "رواية"))} <b>${escapeHtml(removed.name)}</b> من قائمتك.`,
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (action === "cancel_remove") {
    await answerCallback(env, callback.id, "تم الإلغاء.");

    await sendMessage(
      env,
      chatId,
      "❌ تم إلغاء عملية الحذف.",
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (action === "admin_panel") {
    if (!isAdminUser) {
      await answerCallback(env, callback.id, "غير مصرح.");
      return;
    }

    await answerCallback(env, callback.id);
    await adminPanel(chatId, env, data);
    return;
  }

  if (action === "admin_manual_search") {
    if (!isAdminUser) {
      await answerCallback(env, callback.id, "غير مصرح.");
      return;
    }

    await answerCallback(env, callback.id, "جارٍ طلب إعادة البحث...");

    try {
      const result = await triggerManualSearch(env);

      if (result.alreadyRunning) {
        await sendMessage(
          env,
          chatId,
          `⏳ <b>عملية البحث جارية بالفعل.</b>\n\nلم أرسل عملية أخرى حتى لا يتكرر التشغيل.\n\n<a href="${escapeHtml(result.runUrl)}">متابعة تشغيل GitHub Actions</a>`
        );

        return;
      }

      await sendMessage(
        env,
        chatId,
        `✅ <b>قبل GitHub طلب إعادة البحث.</b>\n\nسيبدأ تشغيل <code>${MONITOR_WORKFLOW}</code> على الفرع <code>${MONITOR_BRANCH}</code>.\n\nيمكنك متابعة حالة التنفيذ والنتيجة النهائية من الرابط التالي:\n<a href="${escapeHtml(result.runUrl)}">فتح GitHub Actions</a>\n\n<i>ملاحظة: قبول الطلب (HTTP 204) يؤكد إرسال التشغيل إلى GitHub، لكنه لا يعني أن الفحص اكتمل بنجاح بعد.</i>`
      );

    } catch (error) {
      console.error("MANUAL SEARCH ERROR:", error);

      let reason = String(error?.message || error);

      if (reason.includes("Missing Cloudflare secret")) {
        reason = "لم يتم إعداد Secret باسم GITHUB_ACTIONS_TOKEN في Cloudflare Worker.";
      } else if (
        reason.includes("401") ||
        reason.includes("403")
      ) {
        reason = "رفض GitHub الطلب. تحقق من صلاحية Actions: Read and write للرمز GITHUB_ACTIONS_TOKEN.";
      }

      await sendMessage(
        env,
        chatId,
        `❌ <b>فشل طلب إعادة البحث.</b>\n\n${escapeHtml(reason)}`
      );
    }

    return;
  }
  if (action === "maintenance_on" || action === "maintenance_off") {
    if (!isAdminUser) {
      await answerCallback(env, callback.id, "غير مصرح.");
      return;
    }

    data.settings.maintenance = action === "maintenance_on";

    try {
      await saveData(env, data, sha);
    } catch (error) {
      console.error("MAINTENANCE SAVE ERROR:", error);

      await answerCallback(env, callback.id, "فشل حفظ حالة الصيانة.");

      await sendMessage(
        env,
        chatId,
        "❌ <b>تعذر تغيير وضع الصيانة.</b>\n\nلم يتم اعتماد التغيير لأن حفظ البيانات في GitHub فشل."
      );

      return;
    }

    await answerCallback(env, callback.id);

    if (data.settings.maintenance) {
      await broadcastMaintenance(env, data);

      await sendMessage(
        env,
        chatId,
        "🔴 <b>تم تفعيل وضع الصيانة.</b>\n\nالمستخدمون العاديون لن يتمكنوا من استخدام البوت حتى إيقاف الصيانة."
      );
    } else {
      await broadcastMaintenanceOff(env, data);

      await sendMessage(
        env,
        chatId,
        "🟢 <b>تم إيقاف وضع الصيانة.</b>\n\nعاد البوت للعمل للمستخدمين."
      );
    }

    return;
  }

  if (action === "admin_works") {
    if (!isAdminUser) {
      await answerCallback(env, callback.id, "غير مصرح.");
      return;
    }

    await answerCallback(env, callback.id);
    await showAllWorks(chatId, env, data);
    return;
  }

  if (action === "admin_broadcast") {
    if (!isAdminUser) {
      await answerCallback(env, callback.id, "غير مصرح.");
      return;
    }

    data.users[chatId].state = {
      step: "admin_broadcast"
    };

    await answerCallback(env, callback.id);

    await sendMessage(
      env,
      chatId,
      "📢 <b>إرسال رسالة جماعية</b>\n\nاكتب الآن الرسالة التي تريد إرسالها لجميع مستخدمي البوت.\n\n❌ للإلغاء أرسل /cancel"
    );

    await saveData(env, data, sha);
    return;
  }
}


async function handleMessage(message, env) {
  const chatId = String(message.chat.id);
  const text = (message.text || "").trim();

  const { data, sha } = await loadData(env);

  const isAdminUser = isAdmin(chatId);

  ensureUser(data, chatId);

  if (text === "/start") {
    await startCommand(message, env, data, sha);
    return;
  }

  if (text === "/admin") {
    if (!isAdminUser) {
      await sendMessage(
        env,
        chatId,
        "⛔ هذا الأمر متاح للمبرمج فقط.",
        null,
        data
      );

      await saveData(env, data, sha);
      return;
    }

    // إعداد أوامر البوت عند فتح لوحة الإدارة.
    if (!botCommandsConfigured) {
      await ensureBotCommands(env);
    }

    await adminPanel(chatId, env, data);
    return;
  }

  if (isAdminUser && text === "/cancel") {
    const adminState = data.users[chatId].state;

    if (adminState?.step === "admin_broadcast") {
      data.users[chatId].state = null;

      await sendMessage(
        env,
        chatId,
        "❌ تم إلغاء الرسالة الجماعية."
      );

      await saveData(env, data, sha);
      return;
    }
  }

  if (
    isAdminUser &&
    data.users[chatId].state?.step === "admin_broadcast"
  ) {
    if (!text) {
      await sendMessage(
        env,
        chatId,
        "❌ أرسل نص الرسالة الجماعية.\n\nأو أرسل /cancel للإلغاء."
      );

      return;
    }

    data.users[chatId].state = null;

    await saveData(env, data, sha);

    const result = await sendBroadcastMessage(env, data, text);

    await sendMessage(
      env,
      chatId,
      `✅ <b>انتهى الإرسال الجماعي.</b>\n\nتم الإرسال: ${result.sent}\nفشل الإرسال: ${result.failed}`
    );

    return;
  }

  if (isMaintenance(data) && !isAdminUser) {
    await sendMessage(
      env,
      chatId,
      "🔧 <b>البوت في وضع الصيانة حاليًا.</b>\n\nيرجى المحاولة مرة أخرى لاحقًا.",
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  const now = Date.now();
  const previousActivity = data.users[chatId].last_active || 0;
  const shouldSaveActivity = now - previousActivity > ACTIVE_TIME;

  updateActivity(data, chatId);

  if (text === "/add") {
    await addCommand(message, env, data, sha);
    return;
  }

  if (text === "/list") {
    await listCommand(message, env, data, sha);
    return;
  }

  const user = data.users[chatId];

  if (!user.state) {
    await sendMessage(
      env,
      chatId,
      "اختر أمرًا من القائمة 👇",
      mainKeyboard(),
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (user.state.step === "waiting_type") {
    await sendMessage(
      env,
      chatId,
      "🏷️ <b>اختر نوع العمل أولًا:</b>",
      workTypeKeyboard(),
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (user.state.step === "waiting_name") {
    const type = user.state.type;

    if (!text) {
      await sendMessage(
        env,
        chatId,
        `❌ أرسل اسم ${escapeHtml(getTypeName(type))}.`,
        null,
        data
      );

      await saveData(env, data, sha);
      return;
    }

    user.state = {
      step: "waiting_url",
      type,
      name: text
    };

    await sendMessage(
      env,
      chatId,
      `🔗 الآن أرسل رابط صفحة ${escapeHtml(getTypeName(type))}.`,
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (user.state.step === "waiting_url") {
    const url = text;
    const type = user.state.type;
    const typeName = getTypeName(type);

    let parsedUrl;

    try {
      parsedUrl = new URL(url);

      if (
        !["http:", "https:"].includes(parsedUrl.protocol) ||
        parsedUrl.username ||
        parsedUrl.password ||
        !parsedUrl.hostname
      ) {
        throw new Error("Invalid URL");
      }

      const hostname = parsedUrl.hostname.toLowerCase();

      const blockedHosts = [
        "localhost",
        "localhost.localdomain",
        "127.0.0.1",
        "0.0.0.0",
        "::1"
      ];

      if (
        blockedHosts.includes(hostname) ||
        hostname.endsWith(".localhost") ||
        hostname.endsWith(".local") ||
        hostname.endsWith(".internal")
      ) {
        throw new Error("Blocked hostname");
      }

      // رفض عناوين IPv4 الخاصة والمحلية.
      const ipv4Match = hostname.match(
        /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
      );

      if (ipv4Match) {
        const octets = ipv4Match.slice(1).map(Number);

        if (octets.some(value => value > 255)) {
          throw new Error("Invalid IP");
        }

        const [a, b] = octets;

        if (
          a === 10 ||
          a === 127 ||
          a === 0 ||
          (a === 169 && b === 254) ||
          (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168)
        ) {
          throw new Error("Private IP");
        }
      }
    } catch (error) {
      await sendMessage(
        env,
        chatId,
        `❌ الرابط غير صالح أو غير مسموح به.\n\nأرسل رابط صفحة ${escapeHtml(typeName)} يبدأ بـ <b>http://</b> أو <b>https://</b>.`,
        null,
        data
      );

      await saveData(env, data, sha);
      return;
    }

    try {
      const response = await fetch(parsedUrl.toString(), {
        method: "GET",
        redirect: "follow",
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
        }
      });

      const contentType = response.headers.get("content-type") || "";

      console.log("URL VALIDATION:", {
        requestedUrl: url,
        finalUrl: response.url,
        status: response.status,
        contentType
      });

      if (!response.ok) {
        const responseBody = await response.text();

        console.error("URL VALIDATION FAILED:", {
          requestedUrl: url,
          finalUrl: response.url,
          status: response.status,
          contentType,
          server: response.headers.get("server"),
          cfRay: response.headers.get("cf-ray"),
          bodyPreview: responseBody.slice(0, 1000)
        });

        let statusMessage =
          "رفض الموقع طلب الوصول. راجع سجلات Worker للتفاصيل.";

        if (response.status === 403) {
          statusMessage =
            "الموقع رفض طلب الخادم (قد تكون حماية من الطلبات الآلية).";
        } else if (response.status === 429) {
          statusMessage =
            "الموقع يحد من عدد الطلبات. حاول لاحقًا.";
        } else if (response.status === 404) {
          statusMessage =
            "الصفحة غير موجودة. تحقق من الرابط.";
        }

        await sendMessage(
          env,
          chatId,
          `⚠️ تعذر التحقق من صفحة العمل.\n\nرمز استجابة الموقع: ${response.status}\n\n${statusMessage}\n\nلم تتم إضافة العمل إلى قائمتك.`,
          null,
          data
        );

        await saveData(env, data, sha);
        return;
      }

      if (
        contentType &&
        !contentType.includes("text/html") &&
        !contentType.includes("application/xhtml+xml")
      ) {
        console.warn("Unexpected content type:", contentType);
      }

      // استجابة 200 لا تضمن أن الصفحة تحتوي على الفصل المطلوب.
      // قد تكون صفحة تحقق أو حظر من الموقع.
    } catch (error) {
      console.error("URL FETCH ERROR:", {
        url,
        message: String(error)
      });

      await sendMessage(
        env,
        chatId,
        "⚠️ تعذر الاتصال بصفحة العمل. تحقق من الرابط أو حاول مرة أخرى لاحقًا.",
        null,
        data
      );

      await saveData(env, data, sha);
      return;
    }

    user.state = {
      step: "waiting_chapter",
      type,
      name: user.state.name,
      url
    };

    await sendMessage(
      env,
      chatId,
      `🔢 ممتاز.\n\nأرسل رقم آخر فصل صدر من ${escapeHtml(typeName)} حاليًا.\n\nمثال: <b>125</b>`,
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (user.state.step === "waiting_chapter") {
    const type = user.state.type;
    const typeName = getTypeName(type);

    const chapter = Number(normalizeDigits(text));

    if (!Number.isInteger(chapter) || chapter < 0) {
      await sendMessage(
        env,
        chatId,
        `❌ أرسل رقم فصل صحيح لـ ${escapeHtml(typeName)}.\n\nمثال: <b>125</b>`,
        null,
        data
      );

      await saveData(env, data, sha);
      return;
    }

    user.works.push({
      type,
      name: user.state.name,
      url: user.state.url,
      last_chapter: chapter
    });

    const workName = user.state.name;

    user.state = null;

    await sendMessage(
      env,
      chatId,
      `✅ <b>تمت إضافة ${escapeHtml(typeName)} بنجاح!</b>\n\n📖 ${escapeHtml(workName)}\n🔢 آخر فصل: ${chapter}\n\nسيحتفظ Sandrone بهذه ${escapeHtml(typeName)} ضمن قائمتك.`,
      null,
      data
    );

    await saveData(env, data, sha);
    return;
  }

  if (shouldSaveActivity) {
    await saveData(env, data, sha);
  }
}


function normalizeDigits(text) {
  return String(text)
    .replace(/[٠-٩]/g, digit =>
      String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))
    )
    .replace(/[۰-۹]/g, digit =>
      String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit))
    );
}


async function adminPanel(chatId, env, data) {
  if (!isAdmin(chatId)) return;

  const users = Object.keys(data.users || {});
  const now = Date.now();

  let activeUsers = 0;
  let totalWorks = 0;

  for (const userId of users) {
    const user = data.users[userId];

    if (!user) continue;

    if (now - (user.last_active || 0) <= ACTIVE_TIME) {
      activeUsers++;
    }

    totalWorks += Array.isArray(user.works)
      ? user.works.length
      : 0;
  }

  const maintenance = isMaintenance(data);

  const botStatus = maintenance
    ? "🔴 في وضع الصيانة"
    : "🟢 يعمل";

  const panelText =
    "🛠️ <b>لوحة تحكم Sandrone</b>\n\n" +
    `🤖 حالة البوت: <b>${botStatus}</b>\n\n` +
    `👥 إجمالي المشتركين: <b>${users.length}</b>\n` +
    `🟢 المستخدمون النشطون: <b>${activeUsers}</b>\n` +
    `📚 إجمالي الأعمال المراقبة: <b>${totalWorks}</b>`;

  await sendMessage(
    env,
    chatId,
    panelText,
    [
      [
        {
          text: "📚 جميع الأعمال",
          callback_data: "admin_works"
        }
      ],
      [
        {
          text: "🔄 إعادة البحث عن الفصول",
          callback_data: "admin_manual_search"
        }
      ],
      [
        {
          text: "📢 رسالة جماعية",
          callback_data: "admin_broadcast"
        }
      ],
      [
        {
          text: maintenance
            ? "🟢 إيقاف الصيانة"
            : "🔴 تفعيل الصيانة",
          callback_data: maintenance
            ? "maintenance_off"
            : "maintenance_on"
        }
      ]
    ]
  );
}


async function showAllWorks(chatId, env, data) {
  const blocks = [];
  let total = 0;

  for (const userId of Object.keys(data.users || {})) {
    const user = data.users[userId];

    if (!user || !Array.isArray(user.works)) continue;

    for (const work of user.works) {
      total++;

      blocks.push(
        `👤 <b>المستخدم:</b> ${escapeHtml(userId)}\n` +
        `📖 <b>الاسم:</b> ${escapeHtml(work.name)}\n` +
        `🏷️ <b>النوع:</b> ${escapeHtml(work.type || "رواية")}\n` +
        `🔢 <b>آخر فصل:</b> ${escapeHtml(work.last_chapter)}\n` +
        `🔗 <b>الرابط:</b> ${escapeHtml(work.url)}`
      );
    }
  }

  if (total === 0) {
    await sendMessage(
      env,
      chatId,
      "📚 <b>جميع الأعمال المراقبة</b>\n\nلا توجد أعمال مراقبة حاليًا."
    );

    return;
  }

  const header =
    "📚 <b>جميع الأعمال المراقبة</b>\n\n";

  const maxLength = 3500;

  let chunk = header;

  for (const block of blocks) {
    const addition =
      `${block}\n\n━━━━━━━━━━━━━━\n\n`;

    if (
      chunk.length + addition.length > maxLength &&
      chunk !== header
    ) {
      await sendMessage(env, chatId, chunk);

      chunk =
        "📚 <b>استكمال قائمة الأعمال</b>\n\n";
    }

    // معالجة العمل الطويل حتى لا يتجاوز حد الرسالة.
    if (addition.length > maxLength) {
      if (chunk !== header) {
        await sendMessage(env, chatId, chunk);
        chunk =
          "📚 <b>استكمال قائمة الأعمال</b>\n\n";
      }

      await sendMessage(
        env,
        chatId,
        block.slice(0, maxLength)
      );

      continue;
    }

    chunk += addition;
  }

  if (chunk.trim() && chunk !== header) {
    await sendMessage(env, chatId, chunk);
  }

  await sendMessage(
    env,
    chatId,
    `📊 <b>إجمالي الأعمال المراقبة: ${total}</b>`
  );
}


async function broadcastMaintenance(env, data) {
  const message =
    "🔧 <b>تنبيه صيانة Sandrone</b>\n\n" +
    "تم تفعيل وضع الصيانة في Sandrone.\n\n" +
    "لن تتمكن من استخدام البوت مؤقتًا حتى انتهاء الصيانة.";

  for (const userId of Object.keys(data.users || {})) {
    if (String(userId) === String(ADMIN_CHAT_ID)) continue;

    try {
      await sendMessage(env, userId, message);
    } catch (error) {
      console.error("Broadcast error:", userId, error);
    }
  }
}


async function broadcastMaintenanceOff(env, data) {
  for (const userId of Object.keys(data.users || {})) {
    if (String(userId) === String(ADMIN_CHAT_ID)) continue;

    try {
      await sendMessage(
        env,
        userId,
        "🟢 <b>عاد Sandrone للعمل</b>"
      );
    } catch (error) {
      console.error(
        "Maintenance off broadcast error:",
        userId,
        error
      );
    }
  }
}


async function sendBroadcastMessage(env, data, message) {
  let sent = 0;
  let failed = 0;

  // تهريب النص قبل إرساله لأن الرسائل تستخدم HTML parse_mode.
  const safeMessage = escapeHtml(message);

  for (const userId of Object.keys(data.users || {})) {
    if (String(userId) === String(ADMIN_CHAT_ID)) continue;

    try {
      const result = await sendMessage(
        env,
        userId,
        safeMessage
      );

      if (result?.ok) {
        sent++;
      } else {
        failed++;
      }
    } catch (error) {
      failed++;

      console.error(
        "Broadcast message error:",
        userId,
        error
      );
    }
  }

  console.log(
    `Broadcast finished. Sent: ${sent}, Failed: ${failed}`
  );

  return {
    sent,
    failed
  };
}


function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}