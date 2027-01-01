'use strict';

/**
 * Optimized single-chat Telegram <-> Antigravity bridge via Chrome DevTools Protocol (CDP).
 * Zero dependencies: uses Node.js built-in fetch + WebSocket.
 * Features:
 *  - Strictly locked to ALLOWED_CHAT_ID private DM
 *  - Sectioned inline menu + native Telegram command menu (setMyCommands)
 *  - /new, /back, /stop, /last, /status, /ping, /bind, /unbind, /restart
 *  - Photo support (downloads to uploads/ and passes local path to Antigravity)
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const readline = require('readline');

const CONFIG_FILE = path.join(__dirname, 'config.json');
let fileConfig = {};
try { if (fs.existsSync(CONFIG_FILE)) fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
let BOT_TOKEN = String(process.env.TELEGRAM_BOT_API_TOKEN || fileConfig.botToken || '').trim();
let ALLOWED_CHAT_ID = String(process.env.TELEGRAM_ALLOWED_CHAT_ID || fileConfig.allowedChatId || '').trim();
const CDP_PORT = Number(process.env.CDP_PORT || fileConfig.cdpPort || 9222);
const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const STATE_FILE = path.join(__dirname, 'state-cdp.json');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
let TG_API = `https://api.telegram.org/bot${BOT_TOKEN}`;
let TG_FILE_API = `https://api.telegram.org/file/bot${BOT_TOKEN}`;

const PHOTO_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours so images stay visible in Mini App chat

function removeFileSafe(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      log(`[PHOTO CLEANUP] deleted ${path.basename(filePath)}`);
    }
  } catch (err) {
    log(`[PHOTO CLEANUP] failed ${path.basename(filePath)}: ${err.message}`);
  }
}

function cleanupOldUploads() {
  try {
    if (!fs.existsSync(UPLOADS_DIR)) return;
    const now = Date.now();
    for (const file of fs.readdirSync(UPLOADS_DIR)) {
      const full = path.join(UPLOADS_DIR, file);
      try {
        const stat = fs.statSync(full);
        if (stat.isFile() && now - stat.mtimeMs > PHOTO_MAX_AGE_MS) {
          fs.unlinkSync(full);
          log(`[PHOTO CLEANUP] removed stale ${file}`);
        }
      } catch {}
    }
  } catch {}
}

try {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  cleanupOldUploads();
} catch {}

const logBuffer = [];
function log(line) {
  const ts = new Date().toLocaleTimeString('ru-RU', { hour12: false });
  const entry = `[${ts}] ${line}`;
  logBuffer.push(entry);
  if (logBuffer.length > 20) logBuffer.shift();
  console.log(entry);
}

let state = { offset: 0, boundConversationId: null, actionStack: [] };
try {
  if (fs.existsSync(STATE_FILE)) {
    state = { ...state, ...JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) };
  }
} catch {}

function saveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  } catch {}
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Telegram helpers
// ---------------------------------------------------------------------------
async function tgCall(method, body = {}) {
  const res = await fetch(`${TG_API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(`Telegram ${method}: ${data.description || res.status}`);
  }
  return data.result;
}

function splitMessage(text, limit = 4000) {
  const clean = (text || '').trim();
  if (!clean) return ['(пустой ответ)'];
  const chunks = [];
  let rest = clean;
  while (rest.length > limit) {
    let idx = rest.lastIndexOf('\n', limit);
    if (idx < limit * 0.5) idx = rest.lastIndexOf(' ', limit);
    if (idx < limit * 0.5) idx = limit;
    chunks.push(rest.slice(0, idx));
    rest = rest.slice(idx).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function sendText(chatId, text, extra = {}) {
  const chunks = splitMessage(text);
  for (let i = 0; i < chunks.length; i++) {
    const opts = i === chunks.length - 1 ? extra : {};
    await tgCall('sendMessage', { chat_id: chatId, text: chunks[i], ...opts });
  }
}

async function registerBotCommands() {
  const commands = [
    { command: 'start', description: '🏠 Главное меню' },
    { command: 'new', description: '✨ Новый чат' },
    { command: 'back', description: '↩️ Отменить последнее' },
    { command: 'stop', description: '🛑 Остановить генерацию' },
    { command: 'last', description: '📡 Последний ответ ИИ' },
    { command: 'status', description: '📊 Статус моста' },
    { command: 'ping', description: '🏓 Проверить связь' },
    { command: 'unbind', description: '🔓 Отвязать чат' },
    { command: 'restart', description: '🔄 Переподключить CDP' },
  ];
  await tgCall('setMyCommands', { commands });
  await tgCall('setChatMenuButton', { menu_button: { type: 'commands' } }).catch(() => {});
  log('Bot command menu registered');
}

function buildMainMenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '─── УПРАВЛЕНИЕ ───', callback_data: 'noop' }],
      [
        { text: '✨ Новый чат', callback_data: 'cmd:new' },
        { text: '↩️ Откат (/back)', callback_data: 'cmd:back' },
      ],
      [
        { text: '🛑 Стоп', callback_data: 'cmd:stop' },
        { text: '📡 Посл. ответ', callback_data: 'cmd:last' },
      ],
      [
        { text: '📌 Привязать чат', callback_data: 'cmd:bind_here' },
        { text: '🔓 Отвязать', callback_data: 'cmd:unbind' },
      ],
      [{ text: '─── МОСТ И ЧАТ ───', callback_data: 'noop' }],
      [
        { text: '📊 Статус', callback_data: 'cmd:status' },
        { text: '🏓 Пинг', callback_data: 'cmd:ping' },
      ],
      [
        { text: '🧹 Очистить стек', callback_data: 'cmd:clear_stack' },
        { text: '📷 Фото-режим', callback_data: 'cmd:photo_info' },
      ],
      [{ text: '─── СИСТЕМА ───', callback_data: 'noop' }],
      [
        { text: '📋 Логи', callback_data: 'cmd:logs' },
        { text: '🔄 Переподключить CDP', callback_data: 'cmd:restart' },
      ],
      [{ text: 'ℹ️ Справка', callback_data: 'cmd:help' }],
    ],
  };
}

function buildMainMenuText() {
  const connected = cdp.ws && cdp.ws.readyState === WebSocket.OPEN;
  const bound = state.boundConversationId ? state.boundConversationId.slice(0, 8) + '…' : 'авто';
  return [
    '🏠 Antigravity Telegram Bridge',
    '',
    `CDP: ${connected ? 'подключено ✅' : 'не подключено (проверь /ping)'}`,
    `Чат: ${bound}`,
    `В стеке отката: ${(state.actionStack || []).length}`,
    '',
    'Выбери действие или просто напиши / отправь фото:',
  ].join('\n');
}

async function sendMainMenu(chatId) {
  await tgCall('sendMessage', {
    chat_id: chatId,
    text: buildMainMenuText(),
    reply_markup: buildMainMenuKeyboard(),
  });
}

function backToMenuKeyboard() {
  return {
    inline_keyboard: [[{ text: '⬅️ Назад', callback_data: 'cmd:menu' }]],
  };
}

async function deleteMessageSafe(chatId, messageId) {
  if (!messageId) return;
  await tgCall('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {});
}

async function downloadTelegramPhoto(fileId) {
  const fileInfo = await tgCall('getFile', { file_id: fileId });
  const remotePath = fileInfo.file_path;
  const ext = path.extname(remotePath) || '.jpg';
  const localPath = path.join(UPLOADS_DIR, `tg_${Date.now()}${ext}`);
  const res = await fetch(`${TG_FILE_API}/${remotePath}`);
  if (!res.ok) throw new Error(`Не удалось скачать фото (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(localPath, buf);
  return localPath;
}

// ---------------------------------------------------------------------------
// Persistent CDP client (single cached WebSocket, auto-reconnect)
// ---------------------------------------------------------------------------
class CDPClient {
  constructor(port) {
    this.port = port;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.targetTitle = null;
  }

  disconnect() {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.pending.clear();
  }

  async ensureConnected() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    let listRes;
    try {
      listRes = await fetch(`http://127.0.0.1:${this.port}/json/list`, {
        signal: AbortSignal.timeout(2500),
      });
    } catch {
      throw new Error(`Antigravity не запущен с CDP-портом ${this.port}. Перезапусти через start.bat на рабочем столе.`);
    }
    if (!listRes.ok) throw new Error(`CDP HTTP ${listRes.status}`);
    const targets = await listRes.json();

    const page =
      targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && /antigravity/i.test(t.title || t.url || '')) ||
      targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);

    if (!page) {
      throw new Error('Окно Antigravity не найдено на CDP-порту ' + this.port);
    }

    this.targetTitle = page.title || page.url;

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('CDP WebSocket timeout'));
      }, 4000);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        resolve();
      });

      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        }
      });

      ws.addEventListener('close', () => {
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error('CDP connection closed'));
        }
        this.pending.clear();
        if (this.ws === ws) this.ws = null;
      });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error('CDP WebSocket error'));
      });
    });
  }

  async send(method, params = {}) {
    await this.ensureConnected();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime.evaluate error');
    }
    return res.result?.value;
  }
}

const cdp = new CDPClient(CDP_PORT);

// ---------------------------------------------------------------------------
// Transcript reader
// ---------------------------------------------------------------------------
function getTranscriptPaths(convId) {
  const dir = path.join(BRAIN_DIR, convId, '.system_generated', 'logs');
  return {
    compact: path.join(dir, 'transcript.jsonl'),
    full: path.join(dir, 'transcript_full.jsonl'),
  };
}

function readTranscriptSnapshot(convId) {
  const { compact, full } = getTranscriptPaths(convId);
  if (!fs.existsSync(compact)) return { count: 0, lastReply: null, lastStep: -1 };
  const lines = fs.readFileSync(compact, 'utf8').trim().split('\n').filter(Boolean);
  let lastReply = null;
  let lastStep = -1;
  let lastIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    try {
      const obj = JSON.parse(lines[i]);
      const hasToolCalls = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
      if (
        obj.type === 'PLANNER_RESPONSE' &&
        obj.source === 'MODEL' &&
        obj.status === 'DONE' &&
        !hasToolCalls &&
        typeof obj.content === 'string' &&
        obj.content.trim()
      ) {
        lastReply = obj;
        lastStep = obj.step_index ?? i;
        lastIdx = i;
      }
    } catch {}
  }

  if (
    lastReply &&
    Array.isArray(lastReply.truncated_fields) &&
    lastReply.truncated_fields.includes('content') &&
    fs.existsSync(full)
  ) {
    try {
      const fullLines = fs.readFileSync(full, 'utf8').trim().split('\n').filter(Boolean);
      const fullObj = JSON.parse(fullLines[lastIdx]);
      if (typeof fullObj.content === 'string' && fullObj.content.trim()) {
        return { count: lines.length, lastReply: fullObj.content.trim(), lastStep };
      }
    } catch {}
  }

  return { count: lines.length, lastReply: lastReply ? lastReply.content.trim() : null, lastStep };
}

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
async function getLiveConversationId() {
  try {
    const id = await cdp.eval(`(() => {
      const uuid = /\\/c\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
      const m = location.href.match(uuid);
      return m ? m[1] : null;
    })()`);
    return id || null;
  } catch {
    return null;
  }
}

async function detectConversationId() {
  if (state.boundConversationId) return state.boundConversationId;
  const id = await getLiveConversationId();
  if (id && fs.existsSync(getTranscriptPaths(id).compact)) return id;
  return id;
}

async function readDomState() {
  return cdp.eval(`(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const buttons = Array.from(document.querySelectorAll('button'));
    const isGenerating = buttons.some((b) => {
      if (!isVisible(b)) return false;
      const label = (b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || '').toLowerCase();
      return label.includes('отмена (ctrl') || label.includes('stop') || label.includes('cancel (ctrl');
    });
    const selectors = [
      '[data-message-author-role="assistant"]',
      '[data-role="assistant"]',
      '.prose',
      'article',
    ];
    let lastText = '';
    let count = 0;
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel)).filter((e) => isVisible(e) && e.innerText.trim().length > 0);
      if (els.length > 0) {
        count = els.length;
        lastText = els[els.length - 1].innerText.trim();
        break;
      }
    }
    return { isGenerating, count, lastText };
  })()`);
}

async function injectAndSend(text) {
  const focused = await cdp.eval(`(() => {
    const isVisible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 40 && r.height > 14;
    };
    const candidates = [
      ...Array.from(document.querySelectorAll('[contenteditable="true"]')),
      ...Array.from(document.querySelectorAll('textarea')),
    ].filter((el) => isVisible(el) && !el.disabled);

    if (candidates.length === 0) return false;
    candidates.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
    const el = candidates[0];
    el.focus();
    return true;
  })()`);

  if (!focused) {
    throw new Error('Поле ввода чата не найдено в окне Antigravity.');
  }

  await cdp.send('Input.insertText', { text });
  await sleep(100);

  if (text.startsWith('/') || text.includes(' /') || text.includes('@')) {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await sleep(80);
  }

  const clickedSend = await cdp.eval(`(() => {
    const isVisible = (el) => {
      if (!el || el.disabled) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > window.innerHeight - 240;
    };
    const buttons = Array.from(document.querySelectorAll('button')).filter(isVisible);
    const sendBtn = buttons.find((b) => {
      const label = (b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || '').toLowerCase();
      return label.includes('send') || label.includes('submit') || label.includes('отправ');
    });
    if (sendBtn) {
      sendBtn.click();
      return true;
    }
    return false;
  })()`);

  if (!clickedSend) {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      nativeVirtualKeyCode: 13,
    });
  }
}

let cancelWaitFlag = false;

async function abortGenerationIfRunning() {
  return cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !b.disabled;
    });
    const stopBtn = btns.find((b) => {
      const label = (b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
      return label.includes('отмена (ctrl') || label.includes('stop') || label.includes('cancel (ctrl');
    });
    if (stopBtn) {
      stopBtn.click();
      return true;
    }
    return false;
  })()`).catch(() => false);
}

async function undoLastUserMessage() {
  return cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && !b.disabled;
    });
    const undoBtns = btns.filter((b) => {
      const label = (b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
      return (
        label.includes('отменить до этого момента') ||
        label.includes('undo to this') ||
        label.includes('revert to this') ||
        label.includes('undo to here')
      );
    });
    if (undoBtns.length === 0) return { clicked: false };
    undoBtns.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
    undoBtns[0].click();
    return { clicked: true, count: undoBtns.length };
  })()`);
}

async function confirmUndoDialogIfShown() {
  return cdp.eval(`(() => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'));
    const scope = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
    if (!scope) return false;
    const btn = Array.from(scope.querySelectorAll('button')).find((b) => {
      if (b.disabled) return false;
      const t = (b.innerText || b.getAttribute('aria-label') || '').toLowerCase();
      return t.includes('отмен') || t.includes('подтверд') || t.includes('confirm') || t.includes('undo') || t.includes('revert');
    });
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  })()`).catch(() => false);
}

async function navigateToConversation(convId) {
  return cdp.eval(`((targetId) => {
    if (targetId) {
      const link = Array.from(document.querySelectorAll('a[href]')).find((a) =>
        (a.getAttribute('href') || '').includes('/c/' + targetId)
      );
      if (link) {
        link.click();
        return 'link';
      }
      history.pushState({}, '', '/c/' + targetId);
      window.dispatchEvent(new PopStateEvent('popstate'));
      return 'pushState';
    }
    history.back();
    return 'back';
  })(${JSON.stringify(convId || null)})`);
}

function pushAction(action) {
  if (!Array.isArray(state.actionStack)) state.actionStack = [];
  state.actionStack.push({ ...action, at: Date.now() });
  if (state.actionStack.length > 20) {
    state.actionStack = state.actionStack.slice(-20);
  }
  saveState();
}

// ---------------------------------------------------------------------------
// Actions (shared between commands and inline menu buttons)
// ---------------------------------------------------------------------------
async function actionNewChat(chatId, extra = {}, silent = false) {
  await cdp.ensureConnected();
  const prevConvId = await getLiveConversationId();
  const prevBoundId = state.boundConversationId;

  const clicked = await cdp.eval(`(() => {
    const els = Array.from(document.querySelectorAll('a, button'));
    const btn = els.find((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const href = el.getAttribute('href') || '';
      const txt = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').toLowerCase();
      return href === '/' || txt.includes('новый разговор') || txt.includes('new conversation') || txt.includes('new chat');
    });
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  })()`);

  state.boundConversationId = null;
  saveState();

  if (clicked) {
    pushAction({ type: 'new', prevConvId, prevBoundId });
    if (!silent) await sendText(chatId, '✨ Открыл новый чат в Antigravity.\nДля возврата к прошлому — /back', extra);
  } else {
    if (!silent) await sendText(chatId, 'Не нашёл кнопку «Новый разговор» в окне Antigravity.', extra);
  }
}

async function actionBack(chatId, extra = {}, silent = false) {
  await cdp.ensureConnected();
  const stack = Array.isArray(state.actionStack) ? state.actionStack : [];
  if (stack.length === 0) {
    if (!silent) await sendText(chatId, 'Нечего отменять — через бота пока не было действий.', extra);
    return;
  }

  const last = stack.pop();
  saveState();

  if (last.type === 'new') {
    const nav = await navigateToConversation(last.prevConvId);
    state.boundConversationId = last.prevBoundId ?? null;
    saveState();
    await sleep(600);

    if (!silent) {
      let lastReply = null;
      if (last.prevConvId) {
        lastReply = readTranscriptSnapshot(last.prevConvId).lastReply;
      }
      if (lastReply) {
        await sendText(chatId, `↩️ Вернул прошлый чат (${nav}) ✅\n\nПоследний ответ ИИ:\n${lastReply}`, extra);
      } else {
        await sendText(chatId, `↩️ Вернул прошлый чат (${nav}) ✅`, extra);
      }
    }
    return;
  }

  if (last.type === 'message') {
    cancelWaitFlag = true;
    for (const item of queue) removeFileSafe(item.cleanupFile);
    queue.length = 0;

    const stopped = await abortGenerationIfRunning();
    if (stopped) await sleep(350);

    const undoRes = await undoLastUserMessage();
    if (undoRes?.clicked) {
      await sleep(300);
      await confirmUndoDialogIfShown();
      if (!silent) {
        await sendText(
          chatId,
          `↩️ Последнее сообщение отменено и удалено из чата ✅${stopped ? '\n(Генерация остановлена.)' : ''}`,
          extra
        );
      }
    } else if (!silent) {
      await sendText(
        chatId,
        stopped
          ? '🛑 Генерация остановлена, но кнопку «Отменить до этого момента» не нашёл.'
          : 'Не нашёл кнопку «Отменить до этого момента» в окне Antigravity.',
        extra
      );
    }
    return;
  }

  if (last.type === 'bind') {
    state.boundConversationId = last.prevBoundId ?? null;
    saveState();
    if (!silent) await sendText(chatId, `↩️ Откатил привязку чата (теперь: ${state.boundConversationId || 'авто'})`, extra);
  }
}

async function actionTogglePin(targetConvId) {
  await cdp.ensureConnected();
  const convId = targetConvId || (await getLiveConversationId());
  if (!convId) throw new Error('Не удалось определить ID чата');

  const openedMenu = await cdp.eval(`((id) => {
    const link = Array.from(document.querySelectorAll('a[href*="/c/"]')).find((a) =>
      (a.getAttribute('href') || '').includes('/c/' + id)
    );
    if (!link) return false;
    const row = link.closest('li, [role="listitem"], div')?.parentElement || link.parentElement;
    if (!row) return false;
    const moreBtn = Array.from(row.querySelectorAll('button')).find((b) => {
      const lbl = (b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
      return lbl === 'ещё' || lbl === 'еще' || lbl === 'more' || lbl.includes('more options');
    });
    if (!moreBtn) return false;
    moreBtn.click();
    return true;
  })(${JSON.stringify(convId)})`);

  if (!openedMenu) throw new Error('Не нашёл меню «Ещё» у этого чата в сайдбаре.');

  await sleep(220);

  const result = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button'));
    const pinItem = items.find((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const t = (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase();
      return t.includes('закреп') || t.includes('откреп') || t === 'pin' || t === 'unpin' || t.includes('pin conversation') || t.includes('unpin conversation');
    });
    if (!pinItem) return null;
    const label = (pinItem.innerText || '').trim();
    pinItem.click();
    return label;
  })()`);

  if (!result) throw new Error('Не нашёл пункт «Закрепить / Открепить» в меню.');
  log(`[PIN TOGGLE] ${convId} -> ${result}`);
  return result;
}

async function actionDeleteChat(chatId, targetConvId) {
  await cdp.ensureConnected();
  const convId = targetConvId || (await detectConversationId());
  if (!convId) {
    throw new Error('Не удалось определить ID текущего чата');
  }

  // Click "Ещё" button next to that conversation's sidebar link
  const openedMenu = await cdp.eval(`((id) => {
    const link = Array.from(document.querySelectorAll('a[href*="/c/"]')).find((a) =>
      (a.getAttribute('href') || '').includes('/c/' + id)
    );
    if (!link) return false;
    const row = link.closest('li, [role="listitem"], div')?.parentElement || link.parentElement;
    if (!row) return false;
    const moreBtn = Array.from(row.querySelectorAll('button')).find((b) => {
      const lbl = (b.getAttribute('aria-label') || b.getAttribute('title') || '').toLowerCase();
      return lbl === 'ещё' || lbl === 'еще' || lbl === 'more' || lbl.includes('more options');
    });
    if (!moreBtn) return false;
    moreBtn.click();
    return true;
  })(${JSON.stringify(convId)})`);

  if (!openedMenu) {
    throw new Error('Не нашёл кнопку «Ещё» у этого чата в сайдбаре Antigravity.');
  }

  await sleep(220);

  // Click "Удалить" / "Delete" in the opened popup menu
  const clickedDelete = await cdp.eval(`(() => {
    const items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button'));
    const del = items.find((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const t = (el.innerText || el.getAttribute('aria-label') || '').trim().toLowerCase();
      return t === 'удалить' || t === 'delete' || t === 'удалить разговор' || t === 'delete conversation';
    });
    if (!del) return false;
    del.click();
    return true;
  })()`);

  if (!clickedDelete) {
    throw new Error('Не нашёл пункт «Удалить» в меню чата.');
  }

  await sleep(260);

  // Confirm delete dialog if shown
  await cdp.eval(`(() => {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]'));
    const scope = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
    if (!scope) return false;
    const btn = Array.from(scope.querySelectorAll('button')).find((b) => {
      if (b.disabled) return false;
      const t = (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase();
      return t === 'удалить' || t === 'delete' || t === 'подтвердить' || t === 'confirm';
    });
    if (btn) {
      btn.click();
      return true;
    }
    return false;
  })()`).catch(() => false);

  if (state.boundConversationId === convId) {
    state.boundConversationId = null;
    saveState();
  }
  log(`[DELETE CHAT] ${convId}`);
}

async function actionStop(chatId, extra = {}, silent = false) {
  await cdp.ensureConnected();
  cancelWaitFlag = true;
  for (const item of queue) removeFileSafe(item.cleanupFile);
  queue.length = 0;
  const stopped = await abortGenerationIfRunning();
  if (!silent) await sendText(chatId, stopped ? '🛑 Генерация остановлена.' : 'Сейчас ничего не генерируется.', extra);
}

async function actionLastReply(chatId, extra = {}) {
  await cdp.ensureConnected();
  const convId = await detectConversationId();
  if (!convId) {
    const dom = await readDomState().catch(() => ({ lastText: '' }));
    await sendText(chatId, dom.lastText || 'Не удалось определить текущий чат.', extra);
    return;
  }
  const snap = readTranscriptSnapshot(convId);
  await sendText(chatId, snap.lastReply || 'В этом чате пока нет готовых ответов ИИ.', extra);
}

async function actionStatus(chatId, extra = {}) {
  const connected = cdp.ws && cdp.ws.readyState === WebSocket.OPEN;
  let convId = state.boundConversationId;
  if (!convId && connected) {
    convId = await detectConversationId();
  }
  await sendText(
    chatId,
    [
      '📊 Статус моста',
      `Режим: 1 чат (CDP)`,
      `Подключено: ${connected ? 'да ✅' : 'нет ❌'}`,
      `Порт: ${CDP_PORT}`,
      `Привязка: ${state.boundConversationId || 'авто'}`,
      `Текущий ID: ${convId || 'не определён'}`,
      `В стеке /back: ${(state.actionStack || []).length}`,
      `В очереди: ${queue.length}`,
    ].join('\n'),
    extra
  );
}

async function actionPing(chatId, extra = {}) {
  try {
    await cdp.ensureConnected();
    await sendText(chatId, `🏓 pong ✅\nCDP: 127.0.0.1:${CDP_PORT}\nОкно: ${cdp.targetTitle}`, extra);
  } catch (err) {
    await sendText(chatId, `CDP недоступен ❌\n${err.message}`, extra);
  }
}

async function actionRestartCdp(chatId, extra = {}, silent = false) {
  cdp.disconnect();
  try {
    await cdp.ensureConnected();
    if (!silent) await sendText(chatId, `🔄 CDP переподключён ✅\nОкно: ${cdp.targetTitle}`, extra);
  } catch (err) {
    if (!silent) await sendText(chatId, `Не удалось переподключиться ❌\n${err.message}`, extra);
  }
}

async function actionBindHere(chatId, extra = {}) {
  await cdp.ensureConnected();
  const prev = state.boundConversationId;
  state.boundConversationId = null;
  const detected = await detectConversationId();
  if (!detected) {
    state.boundConversationId = prev;
    await sendText(chatId, 'Не удалось определить ID текущего чата из URL.\nМожно задать вручную: /bind <id>', extra);
    return;
  }
  pushAction({ type: 'bind', prevBoundId: prev });
  state.boundConversationId = detected;
  saveState();
  await sendText(chatId, `📌 Привязано к текущему чату:\n${detected}`, extra);
}

// ---------------------------------------------------------------------------
// Message sending + reply waiting
// ---------------------------------------------------------------------------
async function sendAndWaitForReply(chatId, text) {
  await cdp.ensureConnected();
  cancelWaitFlag = false;

  const convId = await detectConversationId();
  const baseTranscript = convId ? readTranscriptSnapshot(convId) : null;
  const baseDom = await readDomState().catch(() => ({ isGenerating: false, count: 0, lastText: '' }));

  pushAction({ type: 'message', convId, text: text.slice(0, 120) });
  log(`[TG -> AGY] conv=${convId || 'DOM'} baseStep=${baseTranscript?.lastStep ?? -1} text="${text.slice(0, 80)}"`);
  await injectAndSend(text);

  const startedAt = Date.now();
  const maxWaitMs = 2 * 60 * 1000;
  let lastTyping = 0;
  let lastSeenText = '';
  let stableSince = 0;
  let sawGenerating = false;

  while (Date.now() - startedAt < maxWaitMs) {
    if (cancelWaitFlag) {
      log('[WAIT CANCELLED by /back or /stop]');
      return null;
    }

    if (Date.now() - lastTyping > 4000) {
      tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
      lastTyping = Date.now();
    }

    await sleep(250);
    if (cancelWaitFlag) return null;

    if (convId && baseTranscript) {
      const snap = readTranscriptSnapshot(convId);
      if (snap.lastStep > baseTranscript.lastStep && snap.lastReply) {
        log(`[AGY -> TG] step=${snap.lastStep} len=${snap.lastReply.length}`);
        return snap.lastReply;
      }
      continue;
    }

    const dom = await readDomState().catch(() => ({ isGenerating: false, count: 0, lastText: '' }));
    if (dom.isGenerating) sawGenerating = true;

    const changed = dom.count > baseDom.count || (dom.lastText && dom.lastText !== baseDom.lastText);
    if (changed && dom.lastText) {
      if (dom.lastText !== lastSeenText) {
        lastSeenText = dom.lastText;
        stableSince = Date.now();
      } else if (!dom.isGenerating && (sawGenerating || Date.now() - stableSince >= 1500)) {
        log(`[AGY -> TG] DOM len=${dom.lastText.length}`);
        return dom.lastText;
      }
    }
  }

  log(`[TIMEOUT] conv=${convId || 'DOM'} waited=${Math.round((Date.now() - startedAt) / 1000)}s`);
  return 'Таймаут ожидания ответа от окна Antigravity (2 мин).';
}

const queue = [];
let busy = false;

async function processQueue() {
  if (busy) return;
  busy = true;
  while (queue.length > 0) {
    const { chatId, text, cleanupFile } = queue.shift();
    try {
      await tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
      const reply = await sendAndWaitForReply(chatId, text);
      if (reply !== null) {
        await sendText(chatId, reply);
      }
    } catch (err) {
      log(`Error: ${err.message}`);
      await sendText(chatId, `Ошибка: ${err.message}`).catch(() => {});
    } finally {
      removeFileSafe(cleanupFile);
    }
  }
  busy = false;
}

// ---------------------------------------------------------------------------
// Handlers (message + inline callback_query)
// ---------------------------------------------------------------------------
async function handleCallback(cb) {
  const chatId = String(cb?.message?.chat?.id ?? '');
  const messageId = cb?.message?.message_id;
  const data = cb?.data || '';
  if (chatId !== ALLOWED_CHAT_ID || cb?.message?.chat?.type !== 'private') return;

  // Fire in parallel without blocking the actual action
  tgCall('answerCallbackQuery', { callback_query_id: cb.id }).catch(() => {});
  if (data === 'noop') return;

  deleteMessageSafe(chatId, messageId);

  if (data === 'cmd:menu') {
    await sendMainMenu(chatId);
    return;
  }

  const backOpt = { reply_markup: backToMenuKeyboard() };

  try {
    if (data === 'cmd:new') return await actionNewChat(chatId, backOpt);
    if (data === 'cmd:back') return await actionBack(chatId, backOpt);
    if (data === 'cmd:stop') return await actionStop(chatId, backOpt);
    if (data === 'cmd:last') return await actionLastReply(chatId, backOpt);
    if (data === 'cmd:status') return await actionStatus(chatId, backOpt);
    if (data === 'cmd:ping') return await actionPing(chatId, backOpt);
    if (data === 'cmd:restart') return await actionRestartCdp(chatId, backOpt);
    if (data === 'cmd:bind_here') return await actionBindHere(chatId, backOpt);
    if (data === 'cmd:unbind') {
      pushAction({ type: 'bind', prevBoundId: state.boundConversationId });
      state.boundConversationId = null;
      saveState();
      return await sendText(chatId, '🔓 Привязка снята (теперь автоопределение чата).', backOpt);
    }
    if (data === 'cmd:clear_stack') {
      state.actionStack = [];
      saveState();
      return await sendText(chatId, '🧹 Стек отката /back очищен.', backOpt);
    }
    if (data === 'cmd:logs') {
      const txt = logBuffer.length > 0 ? logBuffer.slice(-15).join('\n') : 'Логи пока пустые.';
      return await sendText(chatId, `📋 Последние логи:\n\n${txt}`, backOpt);
    }
    if (data === 'cmd:photo_info') {
      return await sendText(
        chatId,
        '📷 Поддержка фото уже включена!\nПросто отправь картинку (можно с подписью) — бот сохранит её, передаст в Antigravity и сам удалит после ответа.',
        backOpt
      );
    }
    if (data === 'cmd:help') {
      return await sendText(
        chatId,
        'ℹ️ Как пользоваться:\n• Просто пиши текст — он уходит в открытый чат Antigravity.\n• Отправляй фото (с подписью или без) — агент сам прочитает картинку, а временный файл удалится.\n• /start — открыть это меню.\n• /new — новый чат.\n• /back — отменить последнее сообщение или вернуться в прошлый чат.\n• /stop — остановить генерацию.\n• /bind <id> — привязать к конкретному чату.',
        backOpt
      );
    }
  } catch (err) {
    await sendText(chatId, `Ошибка: ${err.message}`, backOpt).catch(() => {});
  }
}

async function handleMessage(msg) {
  const chatId = String(msg?.chat?.id ?? '');
  if (msg?.chat?.type !== 'private') return;

  // Auto-bind to the very first private chat if allowedChatId was skipped during setup
  if (!ALLOWED_CHAT_ID && chatId) {
    ALLOWED_CHAT_ID = chatId;
    fileConfig = { ...fileConfig, botToken: BOT_TOKEN, allowedChatId: ALLOWED_CHAT_ID };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(fileConfig, null, 2), 'utf8');
    log(`Auto-bound allowedChatId=${ALLOWED_CHAT_ID} and saved to config.json`);
    if (webAppUrl) {
      tgCall('setChatMenuButton', {
        chat_id: ALLOWED_CHAT_ID,
        menu_button: {
          type: 'web_app',
          text: 'Панель',
          web_app: { url: webAppUrl },
        },
      }).catch(() => {});
    }
    await sendText(chatId, `Бот привязан к вашему аккаунту (ID: ${ALLOWED_CHAT_ID}).\nТеперь доступ есть только у вас.`).catch(() => {});
  }

  if (chatId !== ALLOWED_CHAT_ID) return;

  // Handle incoming photo (with optional caption)
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    try {
      const largest = msg.photo[msg.photo.length - 1];
      const localPath = await downloadTelegramPhoto(largest.file_id);
      const caption = (msg.caption || '').trim() || 'Посмотри это изображение и ответь.';
      const prompt = `${caption}\n\n[Прикреплено фото из Telegram: ${localPath} — открой его через read_file]`;
      log(`[PHOTO] saved=${localPath}`);
      queue.push({ chatId, text: prompt });
      processQueue();
    } catch (err) {
      await sendText(chatId, `Ошибка загрузки фото: ${err.message}`);
    }
    return;
  }

  const text = (msg?.text || '').trim();
  if (!text) {
    await sendText(chatId, 'Поддерживаются текст и фото.');
    return;
  }

  if (text === '/start' || text === '/menu') return await sendMainMenu(chatId);
  if (text === '/new' || text === '/reset') return await actionNewChat(chatId);
  if (text === '/back') return await actionBack(chatId);
  if (text === '/stop') return await actionStop(chatId);
  if (text === '/last') return await actionLastReply(chatId);
  if (text === '/status') return await actionStatus(chatId);
  if (text === '/ping') return await actionPing(chatId);
  if (text === '/restart') return await actionRestartCdp(chatId);

  if (text.startsWith('/bind')) {
    const id = text.split(/\s+/)[1];
    if (!id) {
      await sendText(chatId, 'Укажи ID: /bind <conversation-id>\nЛибо нажми «📌 Привязать чат» в меню /start.');
      return;
    }
    pushAction({ type: 'bind', prevBoundId: state.boundConversationId });
    state.boundConversationId = id;
    saveState();
    await sendText(chatId, `📌 Привязано к беседе: ${id}`);
    return;
  }

  if (text === '/unbind') {
    pushAction({ type: 'bind', prevBoundId: state.boundConversationId });
    state.boundConversationId = null;
    saveState();
    await sendText(chatId, '🔓 Привязка снята (используется автоопределение).');
    return;
  }

  queue.push({ chatId, text });
  processQueue();
}

const WEBAPP_PORT = Number(process.env.WEBAPP_PORT || fileConfig.webappPort || 8787);
const WEBAPP_HTML_PATH = path.join(__dirname, 'webapp.html');
const CLOUDFLARED_PATH = fileConfig.cloudflaredPath || (fs.existsSync('C:\\Program Files (x86)\\cloudflared\\cloudflared.exe') ? 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe' : 'cloudflared');
let webAppUrl = null;
let cloudflaredProc = null;

function verifyInitData(initData) {
  if (!initData) return false;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get('hash');
    if (!hash) return false;
    params.delete('hash');
    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
    const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    if (hash !== expectedHash) return false;
    const userJson = params.get('user');
    if (!userJson) return false;
    const user = JSON.parse(userJson);
    return String(user.id) === ALLOWED_CHAT_ID;
  } catch {
    return false;
  }
}

async function listSidebarChats() {
  try {
    await cdp.ensureConnected();
    return await cdp.eval(`(() => {
      const seen = new Set();
      const out = [];
      const getSection = (el) => {
        let cur = el;
        for (let i = 0; i < 6 && cur; i++) {
          let sib = cur.previousElementSibling;
          while (sib) {
            const t = (sib.innerText || '').trim().toLowerCase();
            if (t === 'закрепленные' || t === 'закреплённые' || t === 'pinned') return 'pinned';
            if (t === 'выполняется' || t === 'running') return 'running';
            if (t === 'бездействует' || t === 'idle' || t === 'недавние' || t === 'recent') return 'idle';
            sib = sib.previousElementSibling;
          }
          cur = cur.parentElement;
        }
        return 'idle';
      };
      for (const a of document.querySelectorAll('a[href*="/c/"]')) {
        const href = a.getAttribute('href') || '';
        const m = href.match(/\\/c\\/([0-9a-f-]{36})/i);
        if (!m || seen.has(m[1])) continue;
        seen.add(m[1]);
        const title = (a.getAttribute('aria-label') || a.getAttribute('title') || a.innerText || '').trim();
        const section = getSection(a);
        out.push({
          id: m[1],
          title: title || ('Чат ' + m[1].slice(0, 6)),
          pinned: section === 'pinned',
          running: section === 'running',
        });
      }
      return out.slice(0, 30);
    })()`);
  } catch {
    return [];
  }
}

function extractUserImages(raw) {
  if (typeof raw !== 'string') return [];
  const found = [];
  // Antigravity uploaded images in ADDITIONAL_METADATA
  const metaMatches = raw.matchAll(/^\s*-\s+([A-Za-z]:[^\r\n]+\.(?:png|jpe?g|webp|gif))\s*$/gim);
  for (const m of metaMatches) {
    const p = m[1].trim().replace(/\//g, '\\');
    if (fs.existsSync(p) && !found.includes(p)) found.push(p);
  }
  // Telegram bridge attached photo
  const tgMatches = raw.matchAll(/\[Прикреплено фото из Telegram:\s*([^\]]+?\.(?:png|jpe?g|webp|gif))/gi);
  for (const m of tgMatches) {
    const p = m[1].trim().replace(/\//g, '\\');
    if (fs.existsSync(p) && !found.includes(p)) found.push(p);
  }
  return found;
}

function extractUserText(raw) {
  if (typeof raw !== 'string') return '';
  const m = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  let txt = m ? m[1].trim() : raw.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '').trim();
  txt = txt.replace(/\n*\[Прикреплено фото из Telegram:[^\]]*\]/gi, '').trim();
  return txt;
}

function summarizeToolCall(tc) {
  if (!tc || !tc.name) return null;
  const args = tc.args || {};
  const strip = (v) => (typeof v === 'string' ? v.replace(/^"|"$/g, '') : String(v ?? ''));
  let detail = '';
  if (args.toolSummary) detail = strip(args.toolSummary);
  else if (args.Path) detail = strip(args.Path).split(/[\\/]/).pop();
  else if (args.CommandLine) detail = strip(args.CommandLine).slice(0, 70);
  else if (args.query) detail = strip(args.query).slice(0, 60);
  else if (args.ToolName) detail = strip(args.ToolName);
  return { name: tc.name, detail };
}

function readConversationMessages(convId, limit = 60, isRunning = false) {
  if (!convId) return [];
  const { compact, full } = getTranscriptPaths(convId);
  if (!fs.existsSync(compact)) return [];

  const lines = fs.readFileSync(compact, 'utf8').trim().split('\n').filter(Boolean);
  let fullLines = null;
  const messages = [];
  let pendingThoughts = [];
  let pendingTools = [];
  let turnStartMs = null;

  for (let i = 0; i < lines.length; i++) {
    try {
      const obj = JSON.parse(lines[i]);
      let content = obj.content;
      if (
        Array.isArray(obj.truncated_fields) &&
        obj.truncated_fields.includes('content') &&
        fs.existsSync(full)
      ) {
        if (!fullLines) {
          fullLines = fs.readFileSync(full, 'utf8').trim().split('\n').filter(Boolean);
        }
        if (fullLines[i]) {
          try {
            const fullObj = JSON.parse(fullLines[i]);
            if (typeof fullObj.content === 'string') content = fullObj.content;
          } catch {}
        }
      }

      if (obj.type === 'USER_INPUT' && typeof content === 'string') {
        pendingThoughts = [];
        pendingTools = [];
        turnStartMs = obj.created_at ? Date.parse(obj.created_at) : null;
        const clean = extractUserText(content);
        const images = extractUserImages(content);
        if (clean || images.length > 0) {
          messages.push({ role: 'user', text: clean, images, step: obj.step_index ?? i });
        }
      } else if (obj.type === 'PLANNER_RESPONSE' && obj.source === 'MODEL') {
        if (typeof obj.thinking === 'string' && obj.thinking.trim()) {
          pendingThoughts.push(obj.thinking.trim());
        }
        const hasToolCalls = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
        if (hasToolCalls) {
          for (const tc of obj.tool_calls) {
            const sum = summarizeToolCall(tc);
            if (sum) pendingTools.push(sum);
          }
        } else if (typeof content === 'string' && content.trim()) {
          let durationSec = null;
          if (turnStartMs && obj.created_at) {
            const diff = Math.round((Date.parse(obj.created_at) - turnStartMs) / 1000);
            if (diff > 0 && diff < 3600) durationSec = diff;
          }
          messages.push({
            role: 'assistant',
            text: content.trim(),
            step: obj.step_index ?? i,
            thoughts: pendingThoughts,
            tools: pendingTools,
            durationSec,
          });
          pendingThoughts = [];
          pendingTools = [];
          turnStartMs = null;
        }
      }
    } catch {}
  }

  // Only emit live working bubble if Antigravity is actually generating right now
  if (isRunning && (pendingThoughts.length > 0 || pendingTools.length > 0)) {
    messages.push({
      role: 'working',
      text: '',
      step: 'live',
      thoughts: pendingThoughts,
      tools: pendingTools,
    });
  }

  return messages.slice(-limit);
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 65536) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function startWebAppServer() {
  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && (urlPath === '/' || urlPath === '/index.html')) {
      try {
        const html = fs.readFileSync(WEBAPP_HTML_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
      } catch (err) {
        res.writeHead(500);
        res.end(err.message);
      }
      return;
    }

    if (urlPath.startsWith('/api/')) {
      const fullUrlForAuth = new URL(req.url, `http://127.0.0.1:${WEBAPP_PORT}`);
      const initData = req.headers['x-tg-init-data'] || fullUrlForAuth.searchParams.get('initData') || '';
      if (!verifyInitData(initData)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Доступ запрещён' }));
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/image') {
        let imgPath = fullUrlForAuth.searchParams.get('path') || '';
        imgPath = imgPath.replace(/^file:\/\/\//i, '').replace(/\//g, '\\');
        const ext = path.extname(imgPath).toLowerCase();
        const mimeMap = {
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.webp': 'image/webp',
          '.gif': 'image/gif',
        };
        if (!mimeMap[ext] || !fs.existsSync(imgPath)) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        try {
          const data = fs.readFileSync(imgPath);
          res.writeHead(200, {
            'Content-Type': mimeMap[ext],
            'Cache-Control': 'private, max-age=3600',
          });
          res.end(data);
        } catch {
          res.writeHead(500);
          res.end('Read error');
        }
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/state') {
        const connected = Boolean(cdp.ws && cdp.ws.readyState === WebSocket.OPEN);
        if (!connected) {
          await cdp.ensureConnected().catch(() => {});
        }
        const nowConnected = Boolean(cdp.ws && cdp.ws.readyState === WebSocket.OPEN);
        const currentConvId = nowConnected ? await getLiveConversationId() : null;
        const chats = nowConnected ? await listSidebarChats() : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            connected: nowConnected,
            currentConvId,
            boundConversationId: state.boundConversationId,
            stackCount: (state.actionStack || []).length,
            chats,
            logs: logBuffer.slice(-12),
          })
        );
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/file') {
        const fullUrl = new URL(req.url, `http://127.0.0.1:${WEBAPP_PORT}`);
        let rawPath = fullUrl.searchParams.get('path') || '';
        try {
          rawPath = decodeURIComponent(rawPath);
        } catch {}
        // Strip file:/// prefix and #L... hash
        const hashIdx = rawPath.indexOf('#');
        const lineHash = hashIdx >= 0 ? rawPath.slice(hashIdx + 1) : '';
        if (hashIdx >= 0) rawPath = rawPath.slice(0, hashIdx);
        rawPath = rawPath.replace(/^file:\/\/\//i, '').replace(/\//g, '\\');

        if (!rawPath || !fs.existsSync(rawPath)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Файл не найден: ' + rawPath }));
          return;
        }
        try {
          const stat = fs.statSync(rawPath);
          if (!stat.isFile()) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Это папка, не файл' }));
            return;
          }
          const maxBytes = 256 * 1024;
          const truncated = stat.size > maxBytes;
          const fd = fs.openSync(rawPath, 'r');
          const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
          fs.readSync(fd, buf, 0, buf.length, 0);
          fs.closeSync(fd);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              name: path.basename(rawPath),
              path: rawPath,
              size: stat.size,
              truncated,
              lineHash,
              content: buf.toString('utf8'),
            })
          );
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }

      if (req.method === 'GET' && urlPath === '/api/messages') {
        const fullUrl = new URL(req.url, `http://127.0.0.1:${WEBAPP_PORT}`);
        const requestedId = fullUrl.searchParams.get('convId');
        const activeId = await getLiveConversationId();
        const convId = requestedId || activeId;
        let isRunning = false;
        if (convId && convId === activeId) {
          const dom = await readDomState().catch(() => ({ isGenerating: false }));
          isRunning = Boolean(dom?.isGenerating);
        }
        const messages = convId ? readConversationMessages(convId, 80, isRunning) : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ convId, messages, isRunning }));
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/send') {
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        if (!text) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Пустое сообщение' }));
          return;
        }
        try {
          await cdp.ensureConnected();
          if (body.isNewChat) {
            state.boundConversationId = null;
            saveState();
            const liveCur = await getLiveConversationId();
            if (liveCur) {
              await cdp.eval(`(() => {
                const a = Array.from(document.querySelectorAll('a, button')).find((el) => {
                  const r = el.getBoundingClientRect();
                  if (r.width === 0 || r.height === 0) return false;
                  const href = el.getAttribute('href') || '';
                  const txt = (el.innerText || el.getAttribute('aria-label') || '').toLowerCase();
                  return href === '/' || txt.includes('новый разговор') || txt.includes('new conversation');
                });
                if (a) a.click();
              })()`);
              // Wait until URL actually leaves /c/<old>
              for (let i = 0; i < 12; i++) {
                await sleep(150);
                if (!(await getLiveConversationId())) break;
              }
            }
          } else if (body.convId) {
            const liveCur = await getLiveConversationId();
            if (liveCur !== body.convId) {
              await navigateToConversation(body.convId);
              // Wait until Antigravity actually switches to body.convId
              for (let i = 0; i < 12; i++) {
                await sleep(150);
                if ((await getLiveConversationId()) === body.convId) break;
              }
            }
          }

          await injectAndSend(text);
          log(`[MINIAPP -> AGY] new=${Boolean(body.isNewChat)} target=${body.convId || 'NEW'} text="${text.slice(0, 80)}"`);

          let finalConvId = body.convId || null;
          if (body.isNewChat) {
            for (let i = 0; i < 12; i++) {
              await sleep(250);
              const detected = await getLiveConversationId();
              if (detected) {
                finalConvId = detected;
                break;
              }
            }
          } else if (!finalConvId) {
            finalConvId = await getLiveConversationId();
          }

          pushAction({ type: 'message', convId: finalConvId, text: text.slice(0, 120) });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, convId: finalConvId }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }

      if (req.method === 'POST' && urlPath === '/api/action') {
        const body = await readJsonBody(req);
        try {
          let message = 'Готово';
          if (body.action === 'new') {
            await actionNewChat(ALLOWED_CHAT_ID, {}, true);
            message = 'Открыл новый чат';
          } else if (body.action === 'back') {
            await actionBack(ALLOWED_CHAT_ID, {}, true);
            message = 'Откатил последнее действие';
          } else if (body.action === 'stop') {
            await actionStop(ALLOWED_CHAT_ID, {}, true);
            message = 'Остановил генерацию';
          } else if (body.action === 'delete') {
            await actionDeleteChat(ALLOWED_CHAT_ID, body.convId);
            message = 'Чат удалён';
          } else if (body.action === 'pin') {
            const label = await actionTogglePin(body.convId);
            message = label || 'Готово';
          } else if (body.action === 'restart') {
            await actionRestartCdp(ALLOWED_CHAT_ID, {}, true);
            message = 'CDP переподключён';
          } else if (body.action === 'switch' && body.convId) {
            await cdp.ensureConnected();
            await navigateToConversation(body.convId);
            for (let i = 0; i < 12; i++) {
              await sleep(120);
              if ((await getLiveConversationId()) === body.convId) break;
            }
            message = 'Переключил чат';
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, message }));
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
        return;
      }
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(WEBAPP_PORT, '127.0.0.1', () => {
    log(`Mini App server listening on http://127.0.0.1:${WEBAPP_PORT}`);
    startCloudflareTunnel();
  });
}

function startCloudflareTunnel() {
  // cloudflared can be a full path or installed in PATH
  try {
    cloudflaredProc = spawn(CLOUDFLARED_PATH, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${WEBAPP_PORT}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onData = (buf) => {
      const text = buf.toString();
      const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (match && match[0] !== webAppUrl) {
        webAppUrl = match[0];
        log(`Mini App HTTPS URL: ${webAppUrl}`);
        tgCall('setChatMenuButton', {
          chat_id: ALLOWED_CHAT_ID,
          menu_button: {
            type: 'web_app',
            text: 'Панель',
            web_app: { url: webAppUrl },
          },
        }).catch((err) => log(`setChatMenuButton error: ${err.message}`));
      }
    };
    cloudflaredProc.stdout.on('data', onData);
    cloudflaredProc.stderr.on('data', onData);
    cloudflaredProc.on('exit', (code) => log(`cloudflared exited (${code})`));
  } catch (err) {
    log(`Failed to start cloudflared: ${err.message}`);
  }
}

process.on('exit', () => {
  try {
    cloudflaredProc && cloudflaredProc.kill();
  } catch {}
});

async function promptConfigIfMissing() {
  if (BOT_TOKEN && ALLOWED_CHAT_ID) return;
  if (!BOT_TOKEN) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ask = (q) => new Promise((r) => rl.question(q, (a) => r(a.trim())));
    console.log('\n=== Antigravity Telegram Bridge Setup ===');
    BOT_TOKEN = await ask('Telegram Bot Token (from @BotFather): ');
    if (!ALLOWED_CHAT_ID) {
      ALLOWED_CHAT_ID = await ask('Your Telegram Chat ID (press Enter to auto-detect on first message): ');
    }
    rl.close();
  }
  if (!BOT_TOKEN) {
    console.error('ERROR: botToken is required.');
    process.exit(1);
  }
  fileConfig = {
    botToken: BOT_TOKEN,
    allowedChatId: ALLOWED_CHAT_ID || '',
    cdpPort: CDP_PORT,
    webappPort: WEBAPP_PORT,
  };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(fileConfig, null, 2), 'utf8');
  TG_API = `https://api.telegram.org/bot${BOT_TOKEN}`;
  TG_FILE_API = `https://api.telegram.org/file/bot${BOT_TOKEN}`;
  if (ALLOWED_CHAT_ID) {
    console.log('Saved config.json!\n');
  } else {
    console.log('Saved botToken to config.json. Send /start to your bot in Telegram to auto-bind your Chat ID!\n');
  }
}

async function main() {
  await promptConfigIfMissing();
  log(`Optimized CDP Telegram bridge started. Allowed=${ALLOWED_CHAT_ID || 'AUTO (waiting for first DM)'}, CDP=127.0.0.1:${CDP_PORT}`);
  registerBotCommands().catch((err) => log(`setMyCommands error: ${err.message}`));
  startWebAppServer();

  if (state.offset === 0) {
    try {
      const updates = await tgCall('getUpdates', { timeout: 0 });
      if (updates.length > 0) {
        state.offset = updates[updates.length - 1].update_id + 1;
        saveState();
      }
    } catch {}
  }

  while (true) {
    try {
      const updates = await tgCall('getUpdates', {
        offset: state.offset,
        timeout: 25,
        allowed_updates: ['message', 'callback_query'],
      });
      for (const u of updates) {
        state.offset = u.update_id + 1;
        saveState();
        if (u.callback_query) {
          handleCallback(u.callback_query).catch((err) => log(`Callback error: ${err.message}`));
        } else if (u.message) {
          handleMessage(u.message).catch((err) => log(`Handler error: ${err.message}`));
        }
      }
    } catch (err) {
      log(`Polling error: ${err.message}`);
      await sleep(3000);
    }
  }
}

main();
