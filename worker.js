<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>worker.js - Sandrone Bot</title>
<style>
body{margin:0;background:#101318;color:#e8edf2;font-family:system-ui,sans-serif}
header{position:sticky;top:0;background:#1b222c;padding:14px 16px;border-bottom:1px solid #394452}
h1{font-size:18px;margin:0 0 8px}p{margin:0;font-size:13px;color:#b9c4d0}
pre{direction:ltr;text-align:left;white-space:pre;overflow:auto;margin:0;padding:18px;font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;tab-size:2}
button{margin-top:10px;padding:8px 14px;border:0;border-radius:8px;background:#e8edf2;color:#101318;font-weight:600}
</style>
</head>
<body>
<header><h1>ملف worker.js المعدّل</h1><p>يمكنك قراءة الكود هنا أو نسخه إلى محرر Cloudflare Worker.</p><button onclick="navigator.clipboard.writeText(document.querySelector('pre').innerText)">نسخ الكود</button></header>
<pre><code>const GITHUB_REPO = &quot;mohamedebeid303-svg/truthnovel-alert&quot;;
const DATA_FILE = &quot;data.json&quot;;
const ADMIN_CHAT_ID = &quot;805162451&quot;;
const ACTIVE_TIME = 15 * 60 * 1000;
const SAVE_MAX_RETRIES = 3;
const MONITOR_WORKFLOW = &quot;monitor.yml&quot;;
const MONITOR_BRANCH = &quot;main&quot;;

export default {
  async fetch(request, env) {
    try {
      if (request.method !== &quot;POST&quot;) {
        return new Response(&quot;Sandrone Bot is running.&quot;, { status: 200 });
      }
      const update = await request.json();
      await ensureBotCommands(env);
      if (update.callback_query) {
        await handleCallback(update, env);
        return new Response(&quot;OK&quot;);
      }
      if (update.message) {
        await handleMessage(update.message, env);
      }
      return new Response(&quot;OK&quot;);
    } catch (error) {
      console.error(&quot;SANDRONE WORKER ERROR:&quot;, error);
      return new Response(&quot;OK&quot;);
    }
  }
};

async function ensureBotCommands(env) {
  try {
    const commands = [
      { command: &quot;start&quot;, description: &quot;بدء استخدام البوت&quot; },
      { command: &quot;add&quot;, description: &quot;إضافة عمل للمراقبة&quot; },
      { command: &quot;list&quot;, description: &quot;عرض أعمالك&quot; }
    ];
    const headers = { &quot;Content-Type&quot;: &quot;application/json&quot; };
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setMyCommands`, {
      method: &quot;POST&quot;, headers,
      body: JSON.stringify({ commands, scope: { type: &quot;default&quot; } })
    });
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setMyCommands`, {
      method: &quot;POST&quot;, headers,
      body: JSON.stringify({
        commands: [...commands, { command: &quot;admin&quot;, description: &quot;لوحة تحكم المبرمج&quot; }],
        scope: { type: &quot;chat&quot;, chat_id: Number(ADMIN_CHAT_ID) }
      })
    });
  } catch (error) {
    console.error(&quot;COMMAND SETUP ERROR:&quot;, error);
  }
}

async function loadData(env) {
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${DATA_FILE}`;
  const response = await fetch(url, {
    method: &quot;GET&quot;,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: &quot;application/vnd.github+json&quot;,
      &quot;X-GitHub-Api-Version&quot;: &quot;2022-11-28&quot;,
      &quot;User-Agent&quot;: &quot;Sandrone-Bot&quot;
    }
  });
  if (!response.ok) {
    throw new Error(`GitHub LOAD ERROR: ${response.status} ${await response.text()}`);
  }
  const result = await response.json();
  const decoded = atob(result.content.replace(/\n/g, &quot;&quot;));
  const jsonText = new TextDecoder().decode(
    Uint8Array.from(decoded, c =&gt; c.charCodeAt(0))
  );
  let data;
  try { data = JSON.parse(jsonText); } catch { data = {}; }
  if (!data.users || typeof data.users !== &quot;object&quot;) data.users = {};
  if (!data.settings || typeof data.settings !== &quot;object&quot;) data.settings = { maintenance: false };
  if (typeof data.settings.maintenance !== &quot;boolean&quot;) data.settings.maintenance = false;
  return { data, sha: result.sha };
}

async function saveData(env, data, sha) {
  let currentData = data;
  let currentSha = sha;
  for (let attempt = 1; attempt &lt;= SAVE_MAX_RETRIES; attempt++) {
    const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${DATA_FILE}`;
    const json = JSON.stringify(currentData, null, 2);
    const encoded = btoa(unescape(encodeURIComponent(json)));
    const response = await fetch(url, {
      method: &quot;PUT&quot;,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: &quot;application/vnd.github+json&quot;,
        &quot;Content-Type&quot;: &quot;application/json&quot;,
        &quot;X-GitHub-Api-Version&quot;: &quot;2022-11-28&quot;,
        &quot;User-Agent&quot;: &quot;Sandrone-Bot&quot;
      },
      body: JSON.stringify({ message: &quot;Update Sandrone bot data&quot;, content: encoded, sha: currentSha })
    });
    if (response.ok) return await response.json();
    const errorText = await response.text();
    if (response.status === 409) {
      console.warn(`GitHub SAVE CONFLICT (attempt ${attempt}/${SAVE_MAX_RETRIES}). Reloading latest data...`);
      if (attempt === SAVE_MAX_RETRIES) {
        console.error(&quot;GitHub SAVE CONFLICT: retries exhausted.&quot;, errorText);
        throw new Error(&quot;GitHub SAVE ERROR: 409 after retries&quot;);
      }
      const latest = await loadData(env);
      currentData = mergeWorkerChanges(latest.data, currentData);
      currentSha = latest.sha;
      continue;
    }
    console.error(&quot;GitHub SAVE ERROR:&quot;, response.status, errorText);
    throw new Error(`GitHub SAVE ERROR: ${response.status}`);
  }
  throw new Error(&quot;GitHub SAVE ERROR: retries exhausted&quot;);
}

function mergeWorkerChanges(latestData, localData) {
  const merged = latestData;
  if (!merged.users || typeof merged.users !== &quot;object&quot;) merged.users = {};
  if (!localData.users || typeof localData.users !== &quot;object&quot;) return merged;
  for (const userId of Object.keys(localData.users)) {
    const localUser = localData.users[userId];
    if (!localUser) continue;
    if (!merged.users[userId]) { merged.users[userId] = localUser; continue; }
    const latestUser = merged.users[userId];
    if (!latestUser || typeof latestUser !== &quot;object&quot;) { merged.users[userId] = localUser; continue; }
    if (Object.prototype.hasOwnProperty.call(localUser, &quot;last_active&quot;)) {
      latestUser.last_active = Math.max(Number(latestUser.last_active || 0), Number(localUser.last_active || 0));
    }
    if (Object.prototype.hasOwnProperty.call(localUser, &quot;first_seen&quot;) &amp;&amp; !Object.prototype.hasOwnProperty.call(latestUser, &quot;first_seen&quot;)) {
      latestUser.first_seen = localUser.first_seen;
    }
    if (Array.isArray(localUser.works)) {
      if (!Array.isArray(latestUser.works)) latestUser.works = localUser.works;
      else mergeUserWorks(latestUser.works, localUser.works);
    }
    if (Object.prototype.hasOwnProperty.call(localUser, &quot;state&quot;)) latestUser.state = localUser.state;
    if (Object.prototype.hasOwnProperty.call(localUser, &quot;last_bot_message_id&quot;)) latestUser.last_bot_message_id = localUser.last_bot_message_id;
  }
  if (localData.settings &amp;&amp; typeof localData.settings === &quot;object&quot;) {
    merged.settings = { ...(merged.settings || {}), ...localData.settings };
  }
  return merged;
}

function mergeUserWorks(latestWorks, localWorks) {
  for (const localWork of localWorks) {
    if (!localWork || typeof localWork !== &quot;object&quot;) continue;
    const localUrl = String(localWork.url || &quot;&quot;).trim();
    const localName = String(localWork.name || &quot;&quot;).trim();
    let match = localUrl ? latestWorks.find(work =&gt; work &amp;&amp; String(work.url || &quot;&quot;).trim() === localUrl) : null;
    if (!match &amp;&amp; localName) match = latestWorks.find(work =&gt; work &amp;&amp; String(work.name || &quot;&quot;).trim() === localName);
    if (!match) { latestWorks.push(localWork); continue; }
    const localChapter = Number(localWork.last_chapter);
    const latestChapter = Number(match.last_chapter);
    if (Number.isFinite(localChapter) &amp;&amp; (!Number.isFinite(latestChapter) || localChapter &gt; latestChapter)) {
      match.last_chapter = localWork.last_chapter;
    }
  }
}

async function deleteMessage(env, chatId, messageId) {
  if (!messageId) return;
  try {
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/deleteMessage`, {
      method: &quot;POST&quot;, headers: { &quot;Content-Type&quot;: &quot;application/json&quot; },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId })
    });
    if (!response.ok) console.error(&quot;DELETE MESSAGE ERROR:&quot;, await response.text());
  } catch (error) { console.error(&quot;DELETE MESSAGE EXCEPTION:&quot;, error); }
}

async function deletePreviousBotMessage(env, chatId, data) {
  const user = data.users[String(chatId)];
  if (!user || !user.last_bot_message_id) return;
  await deleteMessage(env, chatId, user.last_bot_message_id);
  user.last_bot_message_id = null;
}

async function sendMessage(env, chatId, text, keyboard = null, data = null) {
  const isNormalMessage = data !== null;
  if (isNormalMessage) await deletePreviousBotMessage(env, chatId, data);
  const body = { chat_id: chatId, text, parse_mode: &quot;HTML&quot; };
  if (keyboard) body.reply_markup = { inline_keyboard: keyboard };
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: &quot;POST&quot;, headers: { &quot;Content-Type&quot;: &quot;application/json&quot; }, body: JSON.stringify(body)
  });
  if (!response.ok) {
    console.error(&quot;Telegram sendMessage ERROR:&quot;, response.status, await response.text());
    return null;
  }
  let result;
  try { result = await response.json(); } catch { return null; }
  if (isNormalMessage &amp;&amp; result?.ok &amp;&amp; result.result?.message_id) {
    const user = data.users[String(chatId)];
    if (user) user.last_bot_message_id = result.result.message_id;
  }
  return result;
}

async function answerCallback(env, callbackId, text = &quot;&quot;) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
    method: &quot;POST&quot;, headers: { &quot;Content-Type&quot;: &quot;application/json&quot; },
    body: JSON.stringify({ callback_query_id: callbackId, text, show_alert: false })
  });
}

function ensureUser(data, userId) {
  if (!data.users[userId]) {
    data.users[userId] = { works: [], state: null, first_seen: Date.now(), last_active: Date.now(), last_bot_message_id: null };
    return true;
  }
  if (!Object.prototype.hasOwnProperty.call(data.users[userId], &quot;last_bot_message_id&quot;)) data.users[userId].last_bot_message_id = null;
  if (!Array.isArray(data.users[userId].works)) data.users[userId].works = [];
  return false;
}
function updateActivity(data, userId) { if (!data.users[userId]) ensureUser(data, userId); data.users[userId].last_active = Date.now(); }
function isAdmin(chatId) { return String(chatId) === String(ADMIN_CHAT_ID); }
function isMaintenance(data) { return Boolean(data.settings &amp;&amp; data.settings.maintenance); }
function getTypeName(type) {
  return ({ &quot;رواية&quot;: &quot;الرواية&quot;, &quot;مانجا&quot;: &quot;المانجا&quot;, &quot;مانهوا&quot;: &quot;المانهوا&quot;, &quot;مانها&quot;: &quot;المانها&quot; })[type] || type;
}
function mainKeyboard() {
  return [[{ text: &quot;➕ إضافة عمل&quot;, callback_data: &quot;add&quot; }], [{ text: &quot;📚 أعمالي&quot;, callback_data: &quot;list&quot; }]];
}
function workTypeKeyboard() {
  return [
    [{ text: &quot;📖 رواية&quot;, callback_data: &quot;type_novel&quot; }, { text: &quot;📚 مانجا&quot;, callback_data: &quot;type_manga&quot; }],
    [{ text: &quot;📘 مانهوا&quot;, callback_data: &quot;type_manhwa&quot; }, { text: &quot;📕 مانها&quot;, callback_data: &quot;type_manhua&quot; }]
  ];
}

async function startCommand(message, env, data, sha) {
  const userId = String(message.chat.id);
  ensureUser(data, userId); updateActivity(data, userId);
  await sendMessage(env, message.chat.id,
    &quot;👋 &lt;b&gt;مرحبًا، معك Sandrone&lt;/b&gt;\n\nسأساعدك في مراقبة أعمالك وإعلامك عند صدور فصل جديد.\n\nاختر أحد الخيارات من القائمة:&quot;,
    mainKeyboard(), data);
  await saveData(env, data, sha);
}
async function addCommand(message, env, data, sha) {
  const userId = String(message.chat.id);
  ensureUser(data, userId);
  data.users[userId].state = { step: &quot;waiting_type&quot; };
  updateActivity(data, userId);
  await sendMessage(env, message.chat.id, &quot;➕ &lt;b&gt;إضافة عمل جديد&lt;/b&gt;\n\nاختر نوع العمل:&quot;, workTypeKeyboard(), data);
  await saveData(env, data, sha);
}
async function listCommand(message, env, data, sha) {
  const user = data.users[String(message.chat.id)];
  if (!user || !user.works || user.works.length === 0) {
    await sendMessage(env, message.chat.id, &quot;📚 لا توجد أعمال مضافة إلى قائمتك حاليًا.\n\nاضغط ➕ إضافة عمل لإضافة أول عمل.&quot;, null, data);
    await saveData(env, data, sha); return;
  }
  let text = &quot;📚 &lt;b&gt;أعمالك المراقبة:&lt;/b&gt;\n\n&quot;;
  const keyboard = [];
  user.works.forEach((work, index) =&gt; {
    const type = work.type || &quot;رواية&quot;;
    text += `${index + 1}. &lt;b&gt;${escapeHtml(work.name)}&lt;/b&gt;\n🏷️ النوع: ${escapeHtml(type)}\n🔢 آخر فصل: ${work.last_chapter}\n🔗 ${escapeHtml(work.url)}\n\n`;
    keyboard.push([{ text: `🗑️ حذف ${String(work.name).slice(0, 50)}`, callback_data: `remove_${index}` }]);
  });
  await sendMessage(env, message.chat.id, text, keyboard, data);
  await saveData(env, data, sha);
}

/*
 * يبدأ هذا الإجراء workflow_dispatch الخاص بملف monitor.yml.
 * لا يستخدم GITHUB_TOKEN الخاص بقراءة data.json وكتابتها؛ بل يحتاج
 * إلى Secret مستقل باسم GITHUB_ACTIONS_TOKEN بصلاحية Actions: Read and write.
 */
async function triggerManualSearch(env) {
  if (!env.GITHUB_ACTIONS_TOKEN) {
    throw new Error(&quot;Missing Cloudflare secret: GITHUB_ACTIONS_TOKEN&quot;);
  }

  const headers = {
    Authorization: `Bearer ${env.GITHUB_ACTIONS_TOKEN}`,
    Accept: &quot;application/vnd.github+json&quot;,
    &quot;X-GitHub-Api-Version&quot;: &quot;2022-11-28&quot;,
    &quot;User-Agent&quot;: &quot;Sandrone-Bot&quot;
  };

  const runsUrl = `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}/runs?branch=${MONITOR_BRANCH}&amp;status=in_progress&amp;per_page=10`;
  const runningResponse = await fetch(runsUrl, { method: &quot;GET&quot;, headers });

  if (!runningResponse.ok) {
    throw new Error(`GitHub RUN CHECK ERROR: ${runningResponse.status} ${await runningResponse.text()}`);
  }

  const runningData = await runningResponse.json();
  const runningRun = (runningData.workflow_runs || []).find(run =&gt; run.status === &quot;in_progress&quot; || run.status === &quot;queued&quot;);

  if (runningRun) {
    return {
      alreadyRunning: true,
      runUrl: runningRun.html_url || `https://github.com/${GITHUB_REPO}/actions`
    };
  }

  const dispatchUrl = `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}/dispatches`;
  const dispatchResponse = await fetch(dispatchUrl, {
    method: &quot;POST&quot;,
    headers: { ...headers, &quot;Content-Type&quot;: &quot;application/json&quot; },
    body: JSON.stringify({ ref: MONITOR_BRANCH })
  });

  if (dispatchResponse.status !== 204) {
    const errorText = await dispatchResponse.text();
    throw new Error(`GitHub WORKFLOW DISPATCH ERROR: ${dispatchResponse.status} ${errorText}`);
  }

  return {
    accepted: true,
    runUrl: `https://github.com/${GITHUB_REPO}/actions/workflows/${MONITOR_WORKFLOW}`
  };
}

async function handleCallback(update, env) {
  const callback = update.callback_query;
  const chatId = String(callback.message.chat.id);
  const action = callback.data;
  const { data, sha } = await loadData(env);
  const isAdminUser = isAdmin(chatId);
  if (isMaintenance(data) &amp;&amp; !isAdminUser) {
    await answerCallback(env, callback.id, &quot;🔧 البوت في وضع الصيانة حاليًا.&quot;);
    await sendMessage(env, chatId, &quot;🔧 &lt;b&gt;البوت في وضع الصيانة حاليًا.&lt;/b&gt;\n\nيرجى المحاولة مرة أخرى لاحقًا.&quot;, null, data);
    await saveData(env, data, sha); return;
  }
  ensureUser(data, chatId); updateActivity(data, chatId);
  if (action === &quot;add&quot;) {
    await answerCallback(env, callback.id);
    data.users[chatId].state = { step: &quot;waiting_type&quot; };
    await sendMessage(env, chatId, &quot;➕ &lt;b&gt;إضافة عمل جديد&lt;/b&gt;\n\nاختر نوع العمل:&quot;, workTypeKeyboard(), data);
    await saveData(env, data, sha); return;
  }
  const types = { type_novel: &quot;رواية&quot;, type_manga: &quot;مانجا&quot;, type_manhwa: &quot;مانهوا&quot;, type_manhua: &quot;مانها&quot; };
  if (types[action]) {
    const selectedType = types[action];
    data.users[chatId].state = { step: &quot;waiting_name&quot;, type: selectedType };
    await answerCallback(env, callback.id, `تم اختيار: ${selectedType}`);
    await sendMessage(env, chatId, `🏷️ &lt;b&gt;نوع العمل:&lt;/b&gt; ${escapeHtml(selectedType)}\n\n✏️ الآن أرسل اسم ${escapeHtml(getTypeName(selectedType))}.`, null, data);
    await saveData(env, data, sha); return;
  }
  if (action === &quot;list&quot;) {
    await answerCallback(env, callback.id); await listCommand(callback.message, env, data, sha); return;
  }
  if (action.startsWith(&quot;remove_&quot;)) {
    const index = Number(action.split(&quot;_&quot;)[1]); const user = data.users[chatId];
    if (!user?.works?.[index]) { await answerCallback(env, callback.id, &quot;العمل غير موجود.&quot;); return; }
    const work = user.works[index];
    await answerCallback(env, callback.id);
    await sendMessage(env, chatId,
      `⚠️ هل أنت متأكد من حذف ${escapeHtml(getTypeName(work.type || &quot;رواية&quot;))}:\n\n&lt;b&gt;${escapeHtml(work.name)}&lt;/b&gt;\n\nسيتم إزالته من قائمتك فقط.`,
      [[{ text: &quot;✅ نعم، احذف&quot;, callback_data: `confirm_remove_${index}` }, { text: &quot;❌ إلغاء&quot;, callback_data: &quot;cancel_remove&quot; }]], data);
    await saveData(env, data, sha); return;
  }
  if (action.startsWith(&quot;confirm_remove_&quot;)) {
    const index = Number(action.split(&quot;_&quot;)[2]); const user = data.users[chatId];
    if (!user?.works?.[index]) { await answerCallback(env, callback.id, &quot;العمل غير موجود.&quot;); return; }
    const removed = user.works.splice(index, 1)[0];
    await answerCallback(env, callback.id, &quot;تم الحذف.&quot;);
    await sendMessage(env, chatId, `🗑️ تم حذف ${escapeHtml(getTypeName(removed.type || &quot;رواية&quot;))} &lt;b&gt;${escapeHtml(removed.name)}&lt;/b&gt; من قائمتك.`, null, data);
    await saveData(env, data, sha); return;
  }
  if (action === &quot;cancel_remove&quot;) {
    await answerCallback(env, callback.id, &quot;تم الإلغاء.&quot;);
    await sendMessage(env, chatId, &quot;❌ تم إلغاء عملية الحذف.&quot;, null, data);
    await saveData(env, data, sha); return;
  }
  if (action === &quot;admin_panel&quot;) {
    if (!isAdminUser) { await answerCallback(env, callback.id, &quot;غير مصرح.&quot;); return; }
    await answerCallback(env, callback.id); await adminPanel(chatId, env, data); return;
  }
  if (action === &quot;admin_manual_search&quot;) {
    if (!isAdminUser) {
      await answerCallback(env, callback.id, &quot;غير مصرح.&quot;);
      return;
    }

    await answerCallback(env, callback.id, &quot;جارٍ طلب إعادة البحث...&quot;);
    try {
      const result = await triggerManualSearch(env);

      if (result.alreadyRunning) {
        await sendMessage(
          env,
          chatId,
          `⏳ &lt;b&gt;عملية البحث جارية بالفعل.&lt;/b&gt;\n\nلم أرسل عملية أخرى حتى لا يتكرر التشغيل.\n\n&lt;a href=&quot;${escapeHtml(result.runUrl)}&quot;&gt;متابعة تشغيل GitHub Actions&lt;/a&gt;`
        );
        return;
      }

      await sendMessage(
        env,
        chatId,
        `✅ &lt;b&gt;قبل GitHub طلب إعادة البحث.&lt;/b&gt;\n\nسيبدأ تشغيل &lt;code&gt;monitor.yml&lt;/code&gt; على الفرع &lt;code&gt;${MONITOR_BRANCH}&lt;/code&gt;.\n\nيمكنك متابعة حالة التنفيذ والنتيجة النهائية من الرابط التالي:\n&lt;a href=&quot;${escapeHtml(result.runUrl)}&quot;&gt;فتح GitHub Actions&lt;/a&gt;\n\n&lt;i&gt;ملاحظة: قبول الطلب (HTTP 204) يؤكد إرسال التشغيل إلى GitHub، لكنه لا يعني أن الفحص اكتمل بنجاح بعد.&lt;/i&gt;`
      );
    } catch (error) {
      console.error(&quot;MANUAL SEARCH ERROR:&quot;, error);
      let reason = String(error?.message || error);
      if (reason.includes(&quot;Missing Cloudflare secret&quot;)) {
        reason = &quot;لم يتم إعداد Secret باسم GITHUB_ACTIONS_TOKEN في Cloudflare Worker.&quot;;
      } else if (reason.includes(&quot;401&quot;) || reason.includes(&quot;403&quot;)) {
        reason = &quot;رفض GitHub الطلب. تحقق من صلاحية Actions: Read and write للرمز GITHUB_ACTIONS_TOKEN.&quot;;
      }
      await sendMessage(
        env,
        chatId,
        `❌ &lt;b&gt;فشل طلب إعادة البحث.&lt;/b&gt;\n\n${escapeHtml(reason)}`
      );
    }
    return;
  }
  if (action === &quot;maintenance_on&quot; || action === &quot;maintenance_off&quot;) {
    if (!isAdminUser) { await answerCallback(env, callback.id, &quot;غير مصرح.&quot;); return; }
    data.settings.maintenance = action === &quot;maintenance_on&quot;;
    try { await saveData(env, data, sha); }
    catch (error) {
      console.error(&quot;MAINTENANCE SAVE ERROR:&quot;, error);
      await answerCallback(env, callback.id, &quot;فشل حفظ حالة الصيانة.&quot;);
      await sendMessage(env, chatId, &quot;❌ &lt;b&gt;تعذر تغيير وضع الصيانة.&lt;/b&gt;\n\nلم يتم اعتماد التغيير لأن حفظ البيانات في GitHub فشل.&quot;); return;
    }
    await answerCallback(env, callback.id);
    if (data.settings.maintenance) {
      await broadcastMaintenance(env, data);
      await sendMessage(env, chatId, &quot;🔴 &lt;b&gt;تم تفعيل وضع الصيانة.&lt;/b&gt;\n\nالمستخدمون العاديون لن يتمكنوا من استخدام البوت حتى إيقاف الصيانة.&quot;);
    } else {
      await broadcastMaintenanceOff(env, data);
      await sendMessage(env, chatId, &quot;🟢 &lt;b&gt;تم إيقاف وضع الصيانة.&lt;/b&gt;\n\nعاد البوت للعمل للمستخدمين.&quot;);
    }
    return;
  }
  if (action === &quot;admin_works&quot;) {
    if (!isAdminUser) { await answerCallback(env, callback.id, &quot;غير مصرح.&quot;); return; }
    await answerCallback(env, callback.id); await showAllWorks(chatId, env, data); return;
  }
  if (action === &quot;admin_broadcast&quot;) {
    if (!isAdminUser) { await answerCallback(env, callback.id, &quot;غير مصرح.&quot;); return; }
    data.users[chatId].state = { step: &quot;admin_broadcast&quot; };
    await answerCallback(env, callback.id);
    await sendMessage(env, chatId, &quot;📢 &lt;b&gt;إرسال رسالة جماعية&lt;/b&gt;\n\nاكتب الآن الرسالة التي تريد إرسالها لجميع مستخدمي البوت.\n\n❌ للإلغاء أرسل /cancel&quot;);
    await saveData(env, data, sha); return;
  }
}

async function handleMessage(message, env) {
  const chatId = String(message.chat.id);
  const text = (message.text || &quot;&quot;).trim();
  const { data, sha } = await loadData(env);
  const isAdminUser = isAdmin(chatId);
  ensureUser(data, chatId);
  if (text === &quot;/start&quot;) { await startCommand(message, env, data, sha); return; }
  if (text === &quot;/admin&quot;) {
    if (!isAdminUser) {
      await sendMessage(env, chatId, &quot;⛔ هذا الأمر متاح للمبرمج فقط.&quot;, null, data);
      await saveData(env, data, sha); return;
    }
    await adminPanel(chatId, env, data); return;
  }
  if (isAdminUser &amp;&amp; text === &quot;/cancel&quot;) {
    const adminState = data.users[chatId].state;
    if (adminState?.step === &quot;admin_broadcast&quot;) {
      data.users[chatId].state = null;
      await sendMessage(env, chatId, &quot;❌ تم إلغاء الرسالة الجماعية.&quot;);
      await saveData(env, data, sha); return;
    }
  }
  if (isAdminUser &amp;&amp; data.users[chatId].state?.step === &quot;admin_broadcast&quot;) {
    if (!text) { await sendMessage(env, chatId, &quot;❌ أرسل نص الرسالة الجماعية.\n\nأو أرسل /cancel للإلغاء.&quot;); return; }
    data.users[chatId].state = null;
    await saveData(env, data, sha);
    const result = await sendBroadcastMessage(env, data, text);
    await sendMessage(env, chatId, `✅ &lt;b&gt;انتهى الإرسال الجماعي.&lt;/b&gt;\n\nتم الإرسال: ${result.sent}\nفشل الإرسال: ${result.failed}`);
    return;
  }
  if (isMaintenance(data) &amp;&amp; !isAdminUser) {
    await sendMessage(env, chatId, &quot;🔧 &lt;b&gt;البوت في وضع الصيانة حاليًا.&lt;/b&gt;\n\nيرجى المحاولة مرة أخرى لاحقًا.&quot;, null, data);
    await saveData(env, data, sha); return;
  }
  const now = Date.now();
  const previousActivity = data.users[chatId].last_active || 0;
  const shouldSaveActivity = now - previousActivity &gt; ACTIVE_TIME;
  updateActivity(data, chatId);
  if (text === &quot;/add&quot;) { await addCommand(message, env, data, sha); return; }
  if (text === &quot;/list&quot;) { await listCommand(message, env, data, sha); return; }
  const user = data.users[chatId];
  if (!user.state) {
    await sendMessage(env, chatId, &quot;اختر أمرًا من القائمة 👇&quot;, mainKeyboard(), data);
    await saveData(env, data, sha); return;
  }
  if (user.state.step === &quot;waiting_type&quot;) {
    await sendMessage(env, chatId, &quot;🏷️ &lt;b&gt;اختر نوع العمل أولًا:&lt;/b&gt;&quot;, workTypeKeyboard(), data);
    await saveData(env, data, sha); return;
  }
  if (user.state.step === &quot;waiting_name&quot;) {
    const type = user.state.type;
    if (!text) {
      await sendMessage(env, chatId, `❌ أرسل اسم ${escapeHtml(getTypeName(type))}.`, null, data);
      await saveData(env, data, sha); return;
    }
    user.state = { step: &quot;waiting_url&quot;, type, name: text };
    await sendMessage(env, chatId, `🔗 الآن أرسل رابط صفحة ${escapeHtml(getTypeName(type))}.`, null, data);
    await saveData(env, data, sha); return;
  }
  if (user.state.step === &quot;waiting_url&quot;) {
    const url = text;
    const type = user.state.type;
    const typeName = getTypeName(type);
    if (!/^https?:\/\/\S+$/i.test(url)) {
      await sendMessage(env, chatId, `❌ الرابط غير صحيح.\n\nأرسل رابط صفحة ${escapeHtml(typeName)} يبدأ بـ &lt;b&gt;http://&lt;/b&gt; أو &lt;b&gt;https://&lt;/b&gt;.`, null, data);
      await saveData(env, data, sha); return;
    }
    try {
      const response = await fetch(url, {
        method: &quot;GET&quot;,
        redirect: &quot;follow&quot;,
        headers: {
          &quot;User-Agent&quot;: &quot;Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36&quot;,
          &quot;Accept&quot;: &quot;text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8&quot;,
          &quot;Accept-Language&quot;: &quot;zh-CN,zh;q=0.9,en;q=0.8&quot;
        }
      });
      const contentType = response.headers.get(&quot;content-type&quot;) || &quot;&quot;;
      console.log(&quot;URL VALIDATION:&quot;, {
        requestedUrl: url,
        finalUrl: response.url,
        status: response.status,
        contentType
      });
      if (!response.ok) {
        // سجّل تفاصيل الرفض لتشخيصه، مع إبقاء التحقق صارمًا وعدم قبول الرابط.
        const responseBody = await response.text();
        console.error(&quot;URL VALIDATION FAILED:&quot;, {
          requestedUrl: url,
          finalUrl: response.url,
          status: response.status,
          contentType,
          server: response.headers.get(&quot;server&quot;),
          cfRay: response.headers.get(&quot;cf-ray&quot;),
          bodyPreview: responseBody.slice(0, 1000)
        });

        let statusMessage = &quot;رفض الموقع طلب الوصول. راجع سجلات Worker للتفاصيل.&quot;;
        if (response.status === 403) {
          statusMessage = &quot;الموقع رفض طلب الخادم (قد تكون حماية من الطلبات الآلية).&quot;;
        } else if (response.status === 429) {
          statusMessage = &quot;الموقع يحد من عدد الطلبات. حاول لاحقًا.&quot;;
        } else if (response.status === 404) {
          statusMessage = &quot;الصفحة غير موجودة. تحقق من الرابط.&quot;;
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
      if (contentType &amp;&amp; !contentType.includes(&quot;text/html&quot;) &amp;&amp; !contentType.includes(&quot;application/xhtml+xml&quot;)) {
        console.warn(&quot;Unexpected content type:&quot;, contentType);
      }
      // تنبيه: استجابة 200 لا تضمن أن الصفحة تحتوي على الفصل؛ قد تكون صفحة تحقق أو حظر.
    } catch (error) {
      console.error(&quot;URL FETCH ERROR:&quot;, { url, message: String(error) });
      await sendMessage(env, chatId, &quot;⚠️ تعذر الاتصال بصفحة العمل. تحقق من الرابط أو حاول مرة أخرى لاحقًا.&quot;, null, data);
      await saveData(env, data, sha); return;
    }
    user.state = { step: &quot;waiting_chapter&quot;, type, name: user.state.name, url };
    await sendMessage(env, chatId, `🔢 ممتاز.\n\nأرسل رقم آخر فصل صدر من ${escapeHtml(typeName)} حاليًا.\n\nمثال: &lt;b&gt;125&lt;/b&gt;`, null, data);
    await saveData(env, data, sha); return;
  }
  if (user.state.step === &quot;waiting_chapter&quot;) {
    const type = user.state.type;
    const typeName = getTypeName(type);
    const chapter = Number(normalizeDigits(text));
    if (!Number.isInteger(chapter) || chapter &lt; 0) {
      await sendMessage(env, chatId, `❌ أرسل رقم فصل صحيح لـ ${escapeHtml(typeName)}.\n\nمثال: &lt;b&gt;125&lt;/b&gt;`, null, data);
      await saveData(env, data, sha); return;
    }
    user.works.push({ type, name: user.state.name, url: user.state.url, last_chapter: chapter });
    const workName = user.state.name;
    user.state = null;
    await sendMessage(env, chatId, `✅ &lt;b&gt;تمت إضافة ${escapeHtml(typeName)} بنجاح!&lt;/b&gt;\n\n📖 ${escapeHtml(workName)}\n🔢 آخر فصل: ${chapter}\n\nسيحتفظ Sandrone بهذه ${escapeHtml(typeName)} ضمن قائمتك.`, null, data);
    await saveData(env, data, sha); return;
  }
  if (shouldSaveActivity) await saveData(env, data, sha);
}

function normalizeDigits(text) {
  return String(text)
    .replace(/[٠-٩]/g, digit =&gt; String(&quot;٠١٢٣٤٥٦٧٨٩&quot;.indexOf(digit)))
    .replace(/[۰-۹]/g, digit =&gt; String(&quot;۰۱۲۳۴۵۶۷۸۹&quot;.indexOf(digit)));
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
    if (now - (user.last_active || 0) &lt;= ACTIVE_TIME) activeUsers++;
    totalWorks += Array.isArray(user.works) ? user.works.length : 0;
  }
  const maintenance = isMaintenance(data);
  const botStatus = maintenance ? &quot;🔴 في وضع الصيانة&quot; : &quot;🟢 يعمل&quot;;
  const text = &quot;🛠️ &lt;b&gt;لوحة تحكم Sandrone&lt;/b&gt;\n\n&quot; +
    `🤖 حالة البوت: &lt;b&gt;${botStatus}&lt;/b&gt;\n\n` +
    `👥 إجمالي المشتركين: &lt;b&gt;${users.length}&lt;/b&gt;\n` +
    `🟢 المستخدمون النشطون: &lt;b&gt;${activeUsers}&lt;/b&gt;\n` +
    `📚 إجمالي الأعمال المراقبة: &lt;b&gt;${totalWorks}&lt;/b&gt;`;
  await sendMessage(env, chatId, text, [
    [{ text: &quot;📚 جميع الأعمال&quot;, callback_data: &quot;admin_works&quot; }],
    [{ text: &quot;🔄 إعادة البحث عن الفصول&quot;, callback_data: &quot;admin_manual_search&quot; }],
    [{ text: &quot;📢 رسالة جماعية&quot;, callback_data: &quot;admin_broadcast&quot; }],
    [{ text: maintenance ? &quot;🟢 إيقاف الصيانة&quot; : &quot;🔴 تفعيل الصيانة&quot;, callback_data: maintenance ? &quot;maintenance_off&quot; : &quot;maintenance_on&quot; }]
  ]);
}

async function showAllWorks(chatId, env, data) {
  let text = &quot;📚 &lt;b&gt;جميع الأعمال المراقبة&lt;/b&gt;\n\n&quot;;
  let total = 0;
  for (const userId of Object.keys(data.users || {})) {
    const user = data.users[userId];
    if (!user || !Array.isArray(user.works)) continue;
    for (const work of user.works) {
      total++;
      text += `👤 &lt;b&gt;المستخدم:&lt;/b&gt; ${escapeHtml(userId)}\n` +
        `📖 &lt;b&gt;الاسم:&lt;/b&gt; ${escapeHtml(work.name)}\n` +
        `🏷️ &lt;b&gt;النوع:&lt;/b&gt; ${escapeHtml(work.type || &quot;رواية&quot;)}\n` +
        `🔢 &lt;b&gt;آخر فصل:&lt;/b&gt; ${work.last_chapter}\n` +
        `🔗 &lt;b&gt;الرابط:&lt;/b&gt; ${escapeHtml(work.url)}\n\n━━━━━━━━━━━━━━\n\n`;
    }
  }
  text += total === 0 ? &quot;لا توجد أعمال مراقبة حاليًا.&quot; : `📊 &lt;b&gt;الإجمالي: ${total}&lt;/b&gt;`;
  await sendMessage(env, chatId, text);
}

async function broadcastMaintenance(env, data) {
  const message = &quot;🔧 &lt;b&gt;تنبيه صيانة Sandrone&lt;/b&gt;\n\nتم تفعيل وضع الصيانة في Sandrone.\n\nلن تتمكن من استخدام البوت مؤقتًا حتى انتهاء الصيانة.&quot;;
  for (const userId of Object.keys(data.users || {})) {
    if (String(userId) === String(ADMIN_CHAT_ID)) continue;
    try { await sendMessage(env, userId, message); }
    catch (error) { console.error(&quot;Broadcast error:&quot;, userId, error); }
  }
}
async function broadcastMaintenanceOff(env, data) {
  for (const userId of Object.keys(data.users || {})) {
    if (String(userId) === String(ADMIN_CHAT_ID)) continue;
    try { await sendMessage(env, userId, &quot;🟢 &lt;b&gt;عاد Sandrone للعمل&lt;/b&gt;&quot;); }
    catch (error) { console.error(&quot;Maintenance off broadcast error:&quot;, userId, error); }
  }
}
async function sendBroadcastMessage(env, data, message) {
  let sent = 0;
  let failed = 0;
  for (const userId of Object.keys(data.users || {})) {
    if (String(userId) === String(ADMIN_CHAT_ID)) continue;
    try {
      const result = await sendMessage(env, userId, message);
      if (result?.ok) sent++; else failed++;
    } catch (error) { failed++; console.error(&quot;Broadcast message error:&quot;, userId, error); }
  }
  console.log(`Broadcast finished. Sent: ${sent}, Failed: ${failed}`);
  return { sent, failed };
}
function escapeHtml(text) {
  return String(text)
    .replace(/&amp;/g, &quot;&amp;amp;&quot;)
    .replace(/&lt;/g, &quot;&amp;lt;&quot;)
    .replace(/&gt;/g, &quot;&amp;gt;&quot;)
    .replace(/&quot;/g, &quot;&amp;quot;&quot;);
}
</code></pre>
</body></html>