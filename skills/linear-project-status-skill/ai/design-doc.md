# Design Doc — Linear Project Status Skill

## Purpose

OpenCode skill для актуализации статусов проектов в Linear по итогам девсинков.
Читает транскрипт через Read AI MCP, собирает контекст из Linear GraphQL API через TypeScript-скрипты,
генерирует черновики апдейтов, публикует после явного confirm пользователя.

## Architecture

### MCP + Script-Driven Pre-Structured Output + LLM Prose + Script Publish

Данные поступают из двух источников:
- **Read AI MCP** — LLM получает transcript встречи через MCP-тулы (`get_meeting_by_id`, `get_meeting_transcript`)
- **Linear GraphQL API** — скрипт `scripts/collect-status-data.ts` собирает проекты, задачи, дедлайны и выводит **pre-structured JSON**

LLM **только**:
1. Получает transcript через Read AI MCP
2. Сопоставляет transcript с проектами
3. Определяет health на основе transcript + deadline + history
4. Пишет прозу (3 блока на проект: Девсинк / Задачи и статусы / Сроки)
5. Публикует через скрипт после confirm

Почему pre-structured output:
- **Скорость:** LLM не делает вычислений — просто подставляет готовые поля (deadline, issues by state, update history)
- **Экономия токенов:** -5+ LLM rounds по сравнению с MCP-версией
- **Детерминированность:** дедлайны, группировку задач, предыдущий health вычисляет скрипт — нет галлюцинаций
- **Надёжность:** меньше точек отказа. LLM занимается только тем, в чём сильна — нарратив и анализ

### Data Flow

```
User input (Read.AI URL + team name)
  ↓
LLM: Read AI MCP → get_meeting_transcript(MEETING_ID)
  → сохраняет transcript в /tmp/transcript.txt
  ↓
SKILL.md → Bash: bash run.sh collect --team "Agent" --transcript-file /tmp/transcript.txt
  ↓
collect-status-data.ts (Linear GraphQL batch + загрузка transcript из файла):
  ├─ Linear GraphQL API: team + projects(started) + updates(5) + issues + milestones(1)
  └─ Transcript загружается из файла (--transcript-file)
  ↓
Трансформация в скрипте:
  - milestones → deadlineText ("просрочен на 3 дня (дедлайн 25 мая)")
  - issues → issuesByState ("In Progress: 3, Todo: 5")
  - updates → updateHistory (5 последних + daysAgo)
  - previousHealth из последнего update
  ↓
stdout: pre-structured JSON (см. references/contracts.md)
  ↓
LLM получает JSON:
  1. Сопоставляет transcript с проектами
  2. Определяет health (offTrack | atRisk | onTrack)
  3. Пишет 3 блока прозы на проект
  4. Показывает черновики пользователю
  ↓
Пользователь: "публикуй все" или "1, 3" или "исправь 2: ..."
  ↓
SKILL.md → Bash: bash run.sh publish --updates '[{projectId, health, body}, ...]'
  ↓
publish-updates.ts: GraphQL mutation projectUpdateCreate × N
  ↓
stdout: JSON results [{projectId, success, error?}]
  ↓
LLM выводит список опубликованных со ссылками
```

**LLM rounds: 3 (MCP transcript → collect → drafts → publish).**

### Key Design Decisions

1. **Pre-structured JSON output.** Скрипт вычисляет всё детерминированное (deadline, issues grouping, previous health); LLM пишет только прозу.

2. **Read AI MCP для transcript.** LLM получает transcript встречи через MCP-тулы Read AI. Это даёт полный transcript без ограничений API.

3. **Linear через скрипт.** GraphQL API через `graphql-request`. Скрипт делает batch-запрос за один round-trip.

4. **Двухфазная запись.** Фаза 1 — только чтение (collect + MCP transcript). Фаза 2 — запись (publish) только после explicit confirm. Никаких "тихих" публикаций.

5. **Единственная write-операция.** Только `projectUpdateCreate` через `publish-updates.ts`. Не создаём задачи, не редактируем issues.

6. **Сопоставление transcript ↔ проекты.** LLM ищет упоминания по названию проекта и смежным темам в transcript. Если проект не упоминался → "Проект не обсуждался на встрече."

7. **Health decision.** LLM определяет на основе:
   - `deadlineStatus` (overdue → offTrack)
   - Transcript signals (блокеры, срыв → offTrack; риски → atRisk; всё по плану → onTrack)
   - `previousHealth` (для тренда)

8. **Блоки апдейта.** Каждый черновик = 3 блока:
   - **Девсинк:** связный нарратив 2-4 предложения (из transcript)
   - **Задачи и статусы:** из `issuesByState` + тренд из `updateHistory`
   - **Сроки:** из `deadlineText`

9. **LINEAR_API_KEY из env.** Ключ в `~/.zshrc`, читается через `process.env`. Read AI авторизуется через MCP OAuth.

10. **Chat-only output.** Результат — текст в чате, без файлов (кроме tmp транскрипта для передачи скрипту).

11. **Russian language.** Апдейты на русском. Названия проектов и задач — как в Linear.

12. **Pre-compile TS → JS.** `npm run build` собирает `ts` в `dist/`, запуск через `node` вместо `npx tsx` (быстрее на ~2 сек).

13. **Machine-readable errors.** Скрипт при ошибке выводит JSON `{"error": "<CODE>", "message": "..."}` — LLM парсит `error` и транслирует `message` пользователю.

### Script Structure

**Файлы:**
- `scripts/collect-status-data.ts` — сбор данных из Linear + загрузка transcript из файла
- `scripts/publish-updates.ts` — публикация в Linear

**collect-status-data.ts:**
```
├── parseArgs()                    — парсит --team, --transcript-file
├── fetchLinearData()              — GraphQL batch-запрос к Linear
├── loadTranscript()               — загрузка transcript из файла (полученного через MCP)
├── processDeadline()              — milestone → deadlineText, deadlineStatus
├── processIssuesByState()         — issues → {"In Progress": 3, "Todo": 5}
├── processUpdateHistory()         — updates → updateHistory с daysAgo
└── main()                         — оркестрация + вывод JSON в stdout
```

**publish-updates.ts:**
```
├── parseArgs()                    — парсит --updates <json-array>
├── publishUpdate()                — GraphQL mutation projectUpdateCreate
└── main()                         — последовательная публикация + вывод results
```

**CLI:**
```bash
# Collect (development)
npm run collect:dev -- --team "Agent" --transcript-file /tmp/transcript.txt

# Collect (production)
bash run.sh collect --team "Agent" --transcript-file /tmp/transcript.txt

# Publish (development)
npm run publish:dev -- --updates '[{"projectId":"...","health":"onTrack","body":"..."}]'

# Publish (production)
bash run.sh publish --updates '[{...}]'

# stdout: JSON
# stderr: JSON ошибка
# exit code: 0 = успех, 1 = ошибка
```

### Output Data Model

См. `references/contracts.md` — там полная схема `CollectOutput` и `PublishResult`.

### Error Handling

Script выводит JSON в stderr:
```typescript
{ error: string, message: string }

// error values:
"LINEAR_API_KEY_NOT_SET"
"INVALID_ARGS"
"TEAM_NOT_FOUND"
"LINEAR_API_ERROR"
"NO_ACTIVE_PROJECTS"
"UNEXPECTED_ERROR"
```

LLM читает `error` (для ветвления) + `message` (для пользователя).

### Performance

| Metric | Before (full MCP) | After (MCP + Scripts) |
|---|---|---|
| Data sources | Linear MCP + Read.AI MCP | Read AI MCP + Linear script (GraphQL batch) |
| API calls | 8+ MCP calls (getTeams, getProjects × N, getUpdates × N, ...) | 1 MCP call (transcript) + 1 GraphQL batch |
| LLM rounds | 8+ (call MCP, process, call MCP, process, ...) | 3 (transcript → collect → drafts → publish) |
| LLM computations | deadline, issues grouping, health, project URLs, ... | 0 (all pre-computed by script) |
| Timeout/retry | none | AbortController 30s + 3 retries |

### Transcript Matching Strategy

LLM сопоставляет transcript с проектами:

1. **Поиск по названию:** ищет упоминания `projectName` в transcript (включая сокращения, аббревиатуры)
2. **Семантический поиск:** ищет упоминания задач (identifier "MGN-123", ключевые фразы из `updateHistory`)
3. **Имена участников:** ищет упоминания lead/участников проекта
4. **Project not discussed:** если в transcript нет упоминаний → `health = previousHealth` или `onTrack`, блок "Девсинк" = "Проект не обсуждался на встрече."

### Health Determination Logic

**Priority 1: Deadline override**
- `deadlineStatus === "overdue"` → `offTrack` (если нет явных сигналов улучшения)

**Priority 2: Transcript signals**
- Критические блокеры, срыв планов, "не успеваем" → `offTrack`
- Риски, возможные задержки, проблемы с зависимостями → `atRisk`
- Всё по плану, прогресс, выполнены milestones → `onTrack`

**Priority 3: Default**
- Если проект не обсуждался → `previousHealth` (или `onTrack` если истории нет)

### Scalable Modes

Структура SKILL.md допускает новые режимы:
- **Создать задачи по action items** (из meeting action_items → Linear issues)
- **Batch update по нескольким командам** (collect для нескольких teams)
- **Historical comparison** (сравнение health trends за несколько встреч)

## Prerequisites

1. **`LINEAR_API_KEY`** — токен Linear API (обязательно). Получи здесь: https://linear.app/settings/api
2. **Read AI MCP сервер** — настроить MCP-сервер для Read.AI (OAuth-авторизация)

```bash
# ~/.zshrc
export LINEAR_API_KEY="lin_api_..."
```

Read AI MCP авторизуется через настройки MCP-сервера (OAuth flow).
