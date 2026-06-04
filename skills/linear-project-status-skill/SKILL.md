---
name: linear-project-status-skill
description: Use when updating Linear project statuses after a dev sync meeting.
             Triggered by "обнови статусы", "запиши итоги девсинка", "сделай апдейт
             по проектам", "update project statuses from meeting". Requires a
             Read.AI meeting link and a Linear team name.
---

# Linear Project Status Skill

## Overview

Читает транскрипт девсинка через Read.AI API, собирает данные по всем активным проектам команды в Linear через TypeScript-скрипт, составляет апдейты и публикует после явного подтверждения пользователя.

Два скрипта возвращают **pre-structured JSON**: скрипт уже подготовил дедлайны, задачи, историю апдейтов, транскрипт встречи. LLM делает **только creative**: сопоставление транскрипта с проектами + проза (3 блока на проект).

Две фазы:
1. **Чтение:** `collect-status-data.ts` → JSON → LLM пишет черновики → показать пользователю
2. **Запись:** `publish-updates.ts` → Linear mutations (только после OK)

Единственная write-операция: `projectUpdateCreate`.

## When to Use

| Триггер | Режим |
|---|---|
| "обнови статусы проектов", "запиши итоги девсинка", "сделай апдейт по проектам", "update project statuses", "запиши что обсудили" | 1 — Status Update from DevSync |

## Workflow: Mode 1 — Status Update from DevSync

### Входные данные

Пользователь предоставляет:
1. Ссылку на встречу в Read.AI (`https://app.read.ai/analytics/meetings/<ID>`) или ID встречи
2. Название команды в Linear (имя или key)

Если что-то не предоставлено — спроси до начала работы.

### Шаг 1: Запусти скрипт для сбора данных

Запусти скрипт, который соберёт все данные из Read.AI и Linear за один batch-запрос и вернёт pre-structured JSON:

```bash
bash skills/linear-project-status-skill/run.sh collect --meeting <MEETING_ID> --team <TEAM_NAME>
```

**MEETING_ID** — извлеки из URL: `https://app.read.ai/analytics/meetings/<MEETING_ID>`

Скрипт:
- Делает параллельные запросы к Read.AI REST API и Linear GraphQL API
- Находит команду по имени или key
- Получает `urlKey` организации
- Находит все проекты команды со `state = "started"`
- Для каждого проекта собирает: обновы (5 последних), задачи (активные), milestones (1 ближайший)
- Получает транскрипт встречи из Read.AI (если `READ_AI_TOKEN` установлен)
- Вычисляет: deadline text, issues by state, previous health, update history
- Выводит готовый JSON в stdout

**Fallback для транскрипта:**
- Если `READ_AI_TOKEN` не установлен или Read.AI API вернул ошибку → скрипт принимает transcript через `--transcript-file <PATH>`
- В этом случае LLM должен попросить пользователя вставить текст транскрипта в чат, сохранить его в `/tmp/transcript.txt`, и перезапустить скрипт с `--transcript-file /tmp/transcript.txt`

**Обработка ошибок:**
- Если `LINEAR_API_KEY` не установлен → JSON на stderr с `"error": "LINEAR_API_KEY_NOT_SET"`. Скажи: "Переменная окружения LINEAR_API_KEY не установлена."
- Если `READ_AI_TOKEN` не установлен → LLM предлагает fallback (пользователь вставляет транскрипт вручную)
- Если команда не найдена → JSON на stderr с `"error": "TEAM_NOT_FOUND"`. Скажи: "Команда 'X' не найдена. Уточни название."
- Если нет активных проектов → JSON на stderr с `"error": "NO_ACTIVE_PROJECTS"`. Скажи: "У команды X нет активных проектов."
- Если API недоступен → JSON на stderr с `"error": "LINEAR_API_ERROR"` или `"READAI_API_ERROR"`. Сообщи об ошибке.

**Результат:** Pre-structured JSON с готовыми данными. Схема — в `references/contracts.md`.

### Шаг 2: Сопоставь транскрипт и напиши черновики

JSON уже содержит всё, что нужно для черновиков. Твоя задача — **сопоставление + проза**.

**Структура JSON:**
```jsonc
{
  "organization": { "urlKey": "acme" },
  "team": { "name": "Agent" },
  "meeting": {
    "source": "readai",  // или "manual" или "none"
    "transcript": "...",  // полный текст встречи
    "summary": "...",     // резюме от Read.AI
    "topics": ["...", "..."],
    "action_items": ["...", "..."]
  },
  "generatedAt": "15 июня 2026",
  "projects": [
    {
      "globalIndex": 1,
      "projectId": "proj_123",
      "projectName": "Автообзвон",
      "projectUrl": "https://linear.app/acme/project/autoobzvon/overview",
      "leadName": "ds",
      "leadFullName": "Данил Сараев",
      "leadSurname": "САРАЕВ",
      "deadlineText": "просрочен на 3 дня (дедлайн 12 июня)",
      "deadlineStatus": "overdue",
      "daysRemaining": -3,
      "issuesByState": { "In Progress": 2, "Todo": 5, "Done": 1 },
      "totalActiveIssues": 7,
      "previousHealth": "atRisk",
      "updateHistory": [
        { "body": "...", "health": "atRisk", "createdAt": "2026-06-10T...", "daysAgo": 5 },
        // ... до 5 записей
      ]
    }
  ]
}
```

**Как писать черновик для каждого проекта:**

```markdown
### N. **ЛИДЕР. [Название проекта](projectUrl)** [Эмодзи] (health)

**Девсинк:**
[2-4 предложения связного нарратива из transcript]

**Задачи и статусы:**
In Progress: X, Todo: Y, Done: Z.
Последний апдейт N дней назад: [тренд из updateHistory].

Сроки: [deadlineText или "Срок не установлен, установите срок"]
```

Где:
- `N` = `globalIndex` (сквозная нумерация)
- `ЛИДЕР` = `leadSurname` (заглавными, например "САРАЕВ")
- `[Название проекта](projectUrl)` = кликабельная ссылка на проект
- `[Эмодзи]` = по health (🔴/🟡/🟢/⚫)
- `(health)` = onTrack/atRisk/offTrack

**Что использовать из JSON напрямую:**
- `projectUrl` → для ссылки в заголовке: `[Название проекта](URL)`
- `deadlineText` → блок "Сроки:" (или "Срок не установлен" если null)
- `issuesByState` → блок "Задачи и статусы" (формат: "In Progress: 3, Todo: 5")
- `previousHealth` → для упоминания тренда ("health улучшился с atRisk до onTrack")
- `updateHistory[0].daysAgo` → "Последний апдейт N дней назад"

**Что писать от себя (только проза):**
- **Сопоставление:** для каждого проекта найди упоминания в `meeting.transcript` (по названию и смежным темам)
- **Health decision:** определи финальный health на основе:
  - `deadlineStatus` (overdue → offTrack, upcoming → atRisk если <= 7 дней)
  - Transcript signals (блокеры, срыв планов → offTrack; риски → atRisk; всё по плану → onTrack)
  - `previousHealth` (для контекста тренда)
- **Девсинк блок:** связный нарратив 2-4 предложения (не список!):
  - Оценка статуса одним предложением
  - Что сделано / изменилось (из transcript)
  - Блокеры и риски (из transcript)
  - Следующие шаги / ETA (из transcript action_items)
- Если проект **не упоминался** в transcript:
  - Блок "Девсинк": `"Проект не обсуждался на встрече."`
  - Health: как в `previousHealth` или `onTrack` если истории нет

**Эмодзи health:**
- 🔴 offTrack
- 🟡 atRisk
- 🟢 onTrack
- ⚫ health не определён

**Блок "Задачи и статусы":**
- Формат: "In Progress: 3, Todo: 5, Done: 2" (из `issuesByState`)
- Тренд: "Последний апдейт N дней назад: [health] улучшился с [prev] до [current]"

**Стиль:**
- Русский, конкретно, без воды, без управленческого жаргона
- Упомяни конкретные задачи (MGN-123) если назывались на встрече
- Не пересказывай весь transcript — только суть по проекту
- Блок "Девсинк" — связный текст, не список bullet points

### Шаг 3: Покажи черновики в чате

Формат — см. `references/contracts.md` (секция Draft Output Format).

После вывода всех черновиков напиши:
```
Опубликовать все? Или укажи номера (например: "1, 3"),
"исправь 2: <текст>", или "не публикуй 4".
```

**Не публикуй ничего в Linear до подтверждения.**

### Шаг 4: Обработай ответ пользователя

| Ответ | Действие |
|---|---|
| "всё" / "все" / "опубликовать все" | Публикуем все черновики |
| "1, 3" / названия проектов | Публикуем только указанные |
| "исправь N: <новый текст>" | Замени черновик N, покажи только его снова |
| "не публикуй N" | Убери N из списка, продолжай без него |
| "добавь в N: <текст>" | Допиши к черновику N, покажи обновлённый вариант |

После любого исправления показывай обновлённый черновик и снова жди подтверждения.

### Шаг 5: Опубликуй апдейты

Для каждого подтверждённого апдейта запусти скрипт публикации:

```bash
bash skills/linear-project-status-skill/run.sh publish --updates '[{"projectId":"proj_123","health":"onTrack","body":"**Девсинк:**\n..."},{"projectId":"proj_456","health":"atRisk","body":"..."}]'
```

Скрипт:
- Принимает JSON array обновлений через `--updates`
- Для каждого обновления вызывает GraphQL mutation `projectUpdateCreate`
- Возвращает JSON array результатов: `[{projectId, success, error?}]`

**Обработка результатов:**
- Все `success: true` → выведи список опубликованных со ссылками
- Если есть ошибки → сообщи для каждого неудачного проекта: "Проект X: ошибка публикации — [error]"

Формат после публикации: см. `references/contracts.md` (секция Confirmation Output Format).

---

## Error Handling

| Ситуация | Действие |
|---|---|
| `LINEAR_API_KEY` не установлен | "Переменная LINEAR_API_KEY не установлена. Добавь `export LINEAR_API_KEY=lin_api_...` в ~/.zshrc" |
| `READ_AI_TOKEN` не установлен | Предложи fallback: пользователь вставляет транскрипт вручную в чат → LLM сохраняет в `/tmp/transcript.txt` → перезапуск с `--transcript-file` |
| Read.AI API недоступен | "Read.AI API недоступен. Вставьте текст транскрипта вручную." |
| Команда не найдена | "Команда 'X' не найдена. Уточни название или key." |
| Нет проектов In Progress | "У команды X нет активных проектов в статусе In Progress." |
| `createProjectUpdate` вернул ошибку | "Ошибка публикации проекта X: [error]. Попробуй повторить позже." |

## Source of Truth

- `SKILL.md` — полный workflow режима
- `AGENTS.md` — правила безопасности и ограничения
- `references/contracts.md` — форматы вывода и схемы данных
- `ai/design-doc.md` — архитектурные решения

## Не делай

- Не публикуй апдейты без явного подтверждения пользователя
- Не вызывай MCP-тулы напрямую (используй только скрипты через `run.sh`)
- Не создавай задачи, не редактируй issues, не меняй статусы задач
- Не создавай файлов с результатами
- Не выдумывай факты, которых нет ни в транскрипте, ни в Linear
- Не используй write-операции кроме `createProjectUpdate` через `publish-updates.ts`
