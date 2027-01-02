# Antigravity Telegram Bridge

Zero-dependency Telegram Bot & Mini App bridge for **Google Antigravity** using the Chrome DevTools Protocol (CDP).

Control your active Antigravity chats directly from Telegram — with a **mobile Gemini-style Mini App**, live thinking/tool traces, syntax-highlighted code blocks, clickable file viewer, pinned chats sync, message queue, photo support, and undo (`/back`).

**[English](#english) · [Русский](#русский)**

---

## Screenshots

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/screenshots/panel-chat.png" alt="Mini App Chat & Actions" width="260"/><br/><sub><b>Chat & AI Actions</b></sub></td>
    <td align="center" width="33%"><img src="docs/screenshots/panel-drawer.png" alt="Pinned Chats Drawer" width="260"/><br/><sub><b>Pinned Chats & Search</b></sub></td>
    <td align="center" width="33%"><img src="docs/screenshots/panel-models.png" alt="Models & Quotas Sheet" width="260"/><br/><sub><b>Model Picker & Quotas</b></sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/launcher-en.png" alt="AntigravityBridge.exe GUI Launcher (EN)" width="48%"/>
  <img src="docs/screenshots/launcher-ru.png" alt="AntigravityBridge.exe GUI Launcher (RU)" width="48%"/>
</p>

---

## English

> [!TIP]
> **Recommended: Use the «Панель» (Panel) Mini App button!**
> For the best experience, open the bot via the blue **«Панель»** button next to the message input in Telegram instead of plain chat messages. It gives you the full mobile Gemini/Antigravity UI: live thinking/commands trace, chat drawer with pinned chats, syntax highlighting, clickable file viewer, photo previews, message queue, and silent actions (no notification spam in chat).

### Features
- **Single-chat CDP sync** — injects messages directly into the open Antigravity window without spawning spam chats.
- **Zero dependencies** — uses only built-in Node.js modules (`fetch`, `WebSocket`, `http`, `crypto`).
- **Strictly private** — locked to a single Telegram `allowedChatId`, plus HMAC-SHA256 verification of Telegram WebApp `initData`.
- **Telegram Mini App (`webapp.html`)**:
  - AMOLED Gemini-style chat interface synced live with your PC.
  - Slide-out drawer (`=`) with search, **Pinned** chats sync, and running indicator dots.
  - **Context menu on chats**: right-click (PC) or 3-second long-press (phone) to **Pin / Unpin** or **Delete** a chat.
  - Collapsible **Thinking & Commands** trace (`Работа заняла Xs ›`) with live streaming progress.
  - **Syntax-highlighted** code blocks with language header and copy button.
  - **Clickable file chips** with an in-app code viewer and line highlighting (`#L12-L34`).
  - **Photo support** (both Antigravity uploads and Telegram photos) with fullscreen lightbox.
  - **Dynamic Send/Stop button** (`↑` / `■`) and **Queued Messages** card (`→` send now, `✎` edit, `🗑` delete).
  - Clean monochrome `⋯` action sheet (New chat, Undo, Stop, Delete chat, Reconnect CDP, Logs).
- **Silent Mini App actions** — button clicks inside the Mini App don't spam the Telegram chat.

### Requirements
- **Windows** with **Google Antigravity** installed.
- **Node.js 22+** (built-in `WebSocket` and `fetch`).
- *(Optional, for Mini App)* **cloudflared** (`winget install Cloudflare.cloudflared`) — provides a free HTTPS tunnel required by Telegram WebApps.

### Quick Start (GUI Launcher — Recommended)
1. Download **`AntigravityBridge.exe`** from the [Releases](../../releases/latest) page.
2. **Create a Telegram bot:** message [@BotFather](https://t.me/BotFather) → `/newbot` → copy the **Bot Token**.
3. Run **`AntigravityBridge.exe`**:
   - Paste your **Bot Token** (click **Show** to verify).
   - Leave **Chat ID** empty to auto-detect on your first `/start` message (or paste your numeric ID).
   - Click **Launch Antigravity (CDP)**, then **Start Bridge**.
   - *(Includes built-in `RU / EN` toggle and live logs!)*

### Quick Start (Source / `start.bat`)
1. **Create a Telegram bot:** message [@BotFather](https://t.me/BotFather) → `/newbot` → copy the **Bot Token**.
2. **Run `start.bat`** (double-click it).
   - On first run, paste your **Bot Token**.
   - For **Chat ID**, you can paste your ID **or just press Enter to skip** — the bot will automatically bind to the very first account that sends it `/start` in DM!
   - *Alternatively*, copy `config.example.json` to `config.json` and fill it in manually.
3. Open your bot in Telegram, press **Start**, and tap the **«Панель»** button next to the message input to open the Mini App.

### How to Connect the «Панель» (Mini App)
Telegram requires a valid **HTTPS** URL for Mini Apps. The bridge uses **`cloudflared`** to automatically create a free temporary HTTPS tunnel to your local PC — no domain, VPS, or router port forwarding needed.

1. **Install `cloudflared`** (one-time setup):
   ```powershell
   winget install Cloudflare.cloudflared
   ```
   *(Or download the Windows `.exe` from [Cloudflare releases](https://github.com/cloudflare/cloudflared/releases/latest) and place it in `C:\Program Files (x86)\cloudflared\cloudflared.exe`.)*
2. **Verify the path** *(optional)*:
   - The bridge auto-detects `cloudflared.exe` in `PATH` and standard `Program Files` folders.
   - If you put it elsewhere, pick it in **`AntigravityBridge.exe`** or set `"cloudflaredPath"` in `config.json`.
3. **Start Antigravity & the bridge**:
   - Launch Antigravity with CDP (`--remote-debugging-port=9222`) using **Launch Antigravity (CDP)** in `AntigravityBridge.exe` or via `start.bat`.
   - Start the bridge and wait 3–5 seconds until you see this line in the logs:
     ```
     Mini App HTTPS URL: https://xxxx-xxxx.trycloudflare.com
     ```
   - The bridge automatically registers the blue **«Панель»** button in your private DM with the bot.
4. **Open the Panel in Telegram**:
   - Open your bot in Telegram and send `/start` (required once so the bridge knows your `Chat ID` if you left it blank).
   - Tap the blue **«Панель»** button on the left side of the message input bar.
   - *If the button didn't show up right away:* close and reopen the chat with the bot (or restart the Telegram app).

**Troubleshooting**
- *`cloudflared not found; Mini App button disabled`* → Install `cloudflared` (step 1) and restart the bridge.
- *Panel opens, but shows `офлайн` / offline* → Make sure Antigravity was restarted with `--remote-debugging-port=9222` (close any old Antigravity window first).
- *Panel stopped opening after restart* → Each quick tunnel gets a new URL when the bridge restarts; wait a few seconds for the new `Mini App HTTPS URL` log and reopen **«Панель»**.
- *Tunnel URL fails to load on your network* → Check that Windows Firewall / antivirus / VPN allows `cloudflared.exe` outbound HTTPS connections.

### Bot Commands
| Command | Description |
| :--- | :--- |
| `/start`, `/menu` | Open inline control menu |
| `/new` | Open a new chat in Antigravity |
| `/back` | Undo the last message or return to the previous chat |
| `/stop` | Stop the current generation |
| `/last` | Re-send the last AI reply |
| `/status` | Show bridge and CDP status |
| `/ping` | Check CDP connection |
| `/bind <id>` | Bind to a specific conversation ID |
| `/unbind` | Clear manual conversation binding |
| `/restart` | Reconnect CDP WebSocket |

### Security Notice
Never commit `config.json`, `state-cdp.json`, or `uploads/` to GitHub — they are already listed in `.gitignore`.

---

## Русский

> [!TIP]
> **Рекомендуется использовать кнопку «Панель» (Mini App)!**
> Для максимального удобства открывайте бота через синюю кнопку **«Панель»** рядом с полем ввода в Telegram вместо обычной переписки. Она открывает полноценный мобильный интерфейс в стиле Gemini/Antigravity: живые размышления и команды, список чатов с закрепами, подсветка кода, встроенный просмотрщик файлов, фото, очередь сообщений и тихие действия без спама в чат.

### Возможности
- **Синхронизация в одном чате через CDP** — сообщения уходят прямо в открытое окно Antigravity, без создания лишних чатов.
- **0 зависимостей** — работает на чистом Node.js (`fetch`, `WebSocket`, `http`, `crypto`).
- **Приватный доступ** — принимает сообщения строго только от вашего `allowedChatId`, а API Mini App проверяет HMAC-SHA256 подпись `initData`.
- **Telegram Mini App (`webapp.html`)**:
  - Тёмный AMOLED-интерфейс в стиле мобильного Gemini.
  - Боковое меню (`=`) с поиском, живой синхронизацией раздела **«Закреплённые»** и индикатором активных чатов.
  - **Контекстное меню на чатах**: `ПКМ` на ПК или зажатие на **3 секунды** на телефоне — **Закрепить / Открепить** или **Удалить чат**.
  - Раскрывающийся блок **размышлений и команд** (`Работа заняла Xs ›`) с показом прогресса в реальном времени.
  - **Подсветка синтаксиса** в блоках кода с кнопкой копирования.
  - **Кликабельные ярлычки файлов** — открываются во встроенном просмотрщике кода с нумерацией и подсветкой строк (`#L12-L34`).
  - **Поддержка фото** — отображаются прямо в чате Mini App и открываются на весь экран по тапу.
  - **Умная кнопка отправки/стопа** (`↑` / `■`) и **очередь сообщений** (`→` отправить сразу, `✎` редактировать, `🗑` удалить).
  - Минималистичная шторка `⋯` (Новый чат, Откатить последнее, Остановить, Удалить чат, Переподключить CDP, Логи).
- **Тихий режим панели** — действия из Mini App не спамят уведомлениями в сам чат Telegram.

### Требования
- **Windows** и установленный **Google Antigravity**.
- **Node.js 22+** (для встроенных `WebSocket` и `fetch`).
- *(Опционально, для Mini App)* **cloudflared** (`winget install Cloudflare.cloudflared`) — автоматически поднимает бесплатный HTTPS-туннель для Telegram WebApp.

### Быстрый старт (через `.exe` — рекомендуемый)
1. Скачайте **`AntigravityBridge.exe`** со страницы [Releases](../../releases/latest).
2. **Создайте бота:** напишите [@BotFather](https://t.me/BotFather) → `/newbot` → скопируйте **токен**.
3. Запустите **`AntigravityBridge.exe`**:
   - Вставьте **Bot Token** (можно нажать **Показать** для проверки).
   - Поле **Chat ID** можно оставить пустым — бот сам привяжется к первому `/start` в ЛС (или впишите свой ID).
   - Нажмите **Запустить Antigravity (CDP)**, затем **Запустить мост**.
   - *(В окне есть переключатель `EN / RU` и живые логи!)*

### Быстрый старт (из исходников / `start.bat`)
1. **Создайте бота:** напишите [@BotFather](https://t.me/BotFather) → `/newbot` → скопируйте **токен**.
2. **Запустите `start.bat`** (двойным кликом).
   - При первом запуске вставьте **Bot Token**.
   - **Chat ID** можно ввести вручную **или просто нажать Enter, чтобы пропустить** — бот сам привяжется к первому аккаунту, который напишет ему `/start` в ЛС!
   - *Либо* скопируйте `config.example.json` → `config.json` и заполните вручную.
3. Откройте своего бота в Telegram, нажмите **Запустить** (`/start`) и нажмите кнопку **«Панель»** возле поля ввода.

### Как подключить «Панель» (Mini App)
Telegram требует валидный **HTTPS**-адрес для Mini App. Мост сам поднимает бесплатный временный туннель через **`cloudflared`** — домен, VPS и проброс портов на роутере не нужны.

1. **Установите `cloudflared`** (один раз):
   ```powershell
   winget install Cloudflare.cloudflared
   ```
   *(Либо скачайте `.exe` для Windows со страницы [релизов Cloudflare](https://github.com/cloudflare/cloudflared/releases/latest) и положите в `C:\Program Files (x86)\cloudflared\cloudflared.exe`.)*
2. **Проверьте путь** *(необязательно)*:
   - Мост автоматически находит `cloudflared.exe` в `PATH` и стандартных папках `Program Files`.
   - Если вы положили его в другое место — укажите путь в **`AntigravityBridge.exe`** или в параметре `"cloudflaredPath"` в `config.json`.
3. **Запустите Antigravity и мост**:
   - Запустите Antigravity с CDP (`--remote-debugging-port=9222`) кнопкой **«Запустить Antigravity (CDP)»** в `AntigravityBridge.exe` или через `start.bat`.
   - Запустите мост и подождите 3–5 секунд, пока в логах появится строка:
     ```
     Mini App HTTPS URL: https://xxxx-xxxx.trycloudflare.com
     ```
   - После этого мост сам пропишет синюю кнопку **«Панель»** в вашем личном чате с ботом.
4. **Откройте панель в Telegram**:
   - Откройте бота в Telegram и нажмите `/start` (если `Chat ID` был пустым, бот сначала должен к вам привязаться).
   - Нажмите синюю кнопку **«Панель»** слева от поля ввода сообщения.
   - *Если кнопка не появилась сразу:* закройте и заново откройте чат с ботом (или перезапустите Telegram).

**Если не работает**
- *`cloudflared not found; Mini App button disabled`* → установите `cloudflared` (шаг 1) и перезапустите мост.
- *Панель открывается, но пишет `офлайн`* → перезапустите Antigravity с флагом `--remote-debugging-port=9222` (сначала полностью закройте старое окно).
- *После перезапуска ПК/моста панель не открывается* → при каждом запуске туннель получает новый адрес; подождите несколько секунд до новой строки `Mini App HTTPS URL` в логах и откройте **«Панель»** заново.
- *Туннель не грузится* → проверьте, не блокирует ли `cloudflared.exe` антивирус, брандмауэр Windows или VPN.

### Команды бота
| Команда | Описание |
| :--- | :--- |
| `/start`, `/menu` | Открыть меню управления |
| `/new` | Открыть новый чат в Antigravity |
| `/back` | Отменить последнее сообщение или вернуться в прошлый чат |
| `/stop` | Остановить текущую генерацию |
| `/last` | Повторно прислать последний ответ ИИ |
| `/status` | Статус моста и CDP |
| `/ping` | Проверить связь с CDP |
| `/bind <id>` | Привязать к конкретному ID чата |
| `/unbind` | Снять ручную привязку |
| `/restart` | Переподключить CDP WebSocket |

### Безопасность
Не публикуйте `config.json`, `state-cdp.json` и папку `uploads/` на GitHub — они уже добавлены в `.gitignore`.

### License
GPL-3.0
