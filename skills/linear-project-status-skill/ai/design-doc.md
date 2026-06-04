# Design Doc — Linear Project Status Skill

## Purpose

OpenCode skill для актуализации статусов проектов в Linear по итогам девсинков.
Читает транскрипт из Read.AI REST API, собирает контекст из Linear GraphQL API через TypeScript-скрипты,
генерирует черновики апдейтов, публикует после явного confirm пользователя.

## Architecture

### Script-Driven Pre-Structured Output + LLM Prose + Script Publish

Все данные собираются двумя TypeScript-скриптами через прямые API-запросы (GraphQL / REST).
LLM **только**:
1. Сопоставляет транскрипт с проектами
2. Определяет health на основе transcript + deadline + history
3. Пишет прозу (3 блока на проект: Девсинк / Задачи и статусы / Сроки)
4. Публикует через скрипт после confirm

Почему pre-structured output:
- **Скорость:** LLM не делает вычислений — просто подставляет готовые поля (deadline, issues by state, update history)
- **Экономия токенов:** -5+ LLM rounds по сравнению с MCP-версией
- **Детерминированность:** дедлайны, группировку задач, предыдущий health вычисляет скрипт — нет галлюцинаций
- **Надёжность:** меньше точек отказа. LLM занимается только тем, в чём сильна — нарратив и анализ

### Data Flow

```
User input (Read.AI URL + team name)
  ↓
SKILL.md → Bash: bash run.sh collect --meeting "MEETING_ID" --team "Agent"
  ↓
collect-status-data.ts (параллельные запросы):
  ├─ Read.AI REST API: GET /meetings/{id}
  │    → transcript, summary, topics, action_items
  │    (READ_AI_TOKEN env; fallback: --transcript-file)
  └─ Linear GraphQL API: team + projects(started) + updates(5) + issues + milestones(1)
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

**LLM rounds: 2 (collect → drafts) + 1 (publish) = 3.** Было 8+ с MCP-версией.

### Key Design Decisions

1. **Pre-structured JSON output.** Скрипт вычисляет всё детерминированное (deadline, issues grouping, previous health); LLM пишет только прозу.

2. **Прямые API-запросы.** `graphql-request` для Linear (AbortController 30s + retry 1s/2s/4s на 429/5xx/timeout). `fetch` для Read.AI REST API.

3. **Read.AI first, fallback вручную.** Пробуем REST API с `READ_AI_TOKEN`, если недоступен/не установлен → просим вставить транскрипт в чат → сохраняем в `/tmp/transcript.txt` → перезапуск скрипта с `--transcript-file`.

4. **Двухфазная запись.** Фаза 1 — только чтение (collect). Фаза 2 — запись (publish) только после explicit confirm. Никаких "тихих" публикаций.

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

9. **LINEAR_API_KEY + READ_AI_TOKEN из env.** Ключи в `~/.zshrc`, читаются через `process.env`.

10. **Chat-only output.** Результат — текст в чате, без файлов (кроме tmp транскрипта при fallback).

11. **Russian language.** Апдейты на русском. Названия проектов и задач — как в Linear.

12. **Pre-compile TS → JS.** `npm run build` собирает `ts` в `dist/`, запуск через `node` вместо `npx tsx` (быстрее на ~2 сек).

13. **Machine-readable errors.** Скрипт при ошибке выводит JSON `{"error": "<CODE>", "message": "..."}` — LLM парсит `error` и транслирует `message` пользователю.

### Script Structure

**Файлы:**
- `scripts/collect-status-data.ts` — сбор данных из Read.AI + Linear
- `scripts/publish-updates.ts` — публикация в Linear

**collect-status-data.ts:**
```
├── parseArgs()                    — парсит --meeting-id, --team, --transcript-file
├── fetchLinearData()              — GraphQL batch-запрос с retry + timeout
├── fetchReadAIData()              — REST GET /meetings/{id} (или null если нет TOKEN)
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
npm run collect:dev -- --meeting "MEETING_ID" --team "Agent"

# Collect (production)
bash run.sh collect --meeting "MEETING_ID" --team "Agent"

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
"READAI_API_ERROR"
"NO_ACTIVE_PROJECTS"
"UNEXPECTED_ERROR"
```

LLM читает `error` (для ветвления) + `message` (для пользователя).

### Performance

| Metric | Before (MCP) | After (Scripts) |
|---|---|---|
| API calls | 8+ MCP calls (getTeams, getProjects × N, getUpdates × N, ...) | 2 parallel (Read.AI REST + Linear GraphQL batch) |
| LLM rounds | 8+ (call MCP, process, call MCP, process, ...) | 3 (collect → drafts → publish) |
| LLM computations | deadline, issues grouping, health, project URLs, ... | 0 (all pre-computed by scripts) |
| Startup (dev) | instant (MCP) | ~2s (npx tsx) |
| Startup (prod) | instant (MCP) | ~0s (node dist/*.js) |
| Timeout/retry | none | AbortController 30s + 3 retries |
| MCP dependency | Linear MCP + Read.AI MCP required | None |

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
- **Создать задачи по action items** (из meeting.action_items → Linear issues)
- **Batch update по нескольким командам** (collect для нескольких teams)
- **Historical comparison** (сравнение health trends за несколько встреч)

## Prerequisites

Переменные окружения:
1. **`LINEAR_API_KEY`** — токен Linear API (обязательно)
2. **`READ_AI_TOKEN`** — токен Read.AI API (опционально, fallback на manual transcript)

Без MCP — только TypeScript-скрипты + GraphQL / REST API.
