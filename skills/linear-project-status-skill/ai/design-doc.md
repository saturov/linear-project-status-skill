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
LLM: Read AI MCP → get_meeting_by_id(MEETING_ID, expand: ["transcript", "summary", "chapter_summaries", "action_items"])
  → сохраняет ВСЁ в /tmp/meeting.json
  ↓
SKILL.md → Bash: bash run.sh collect --team "Agent" --meeting-file /tmp/meeting.json
  ↓
collect-status-data.ts (Linear GraphQL batch + парсинг meeting.json):
  ├─ Linear GraphQL API: team + projects(started) + updates(5) + issues + milestones(1)
  └─ Meeting file → loadMeetingData():
      - transcript.turns (от Read AI) → transcriptLines (хронологический порядок, спикеры)
      - summary / chapters / actionItems → как есть
      - fallback: если transcript — строка, парсит её регуляркой
  ↓
Трансформация в скрипте:
  - milestones → deadlineText ("просрочен на 3 дня (дедлайн 25 мая)")
  - issues → issuesByState ("In Progress: 3, Todo: 5")
  - updates → updateHistory (5 последних + daysAgo)
  - previousHealth из последнего update
  - buildProjectContext → projectContext (шпаргалка: имя, лид, активные задачи, заголовки апдейтов)
  - buildSemanticAnchors → {issueIdentifiers, participantNames, recentUpdateKeywords}
  ↓
stdout: pre-structured JSON (см. references/contracts.md)
  ↓
LLM получает JSON с transcriptLines + chapters + summary + actionItems + projectContext:
  1. Сопоставляет chapters/transcriptLines с проектами (Шаги A-E)
  2. Определяет health (offTrack | atRisk | onTrack)
  3. Пишет 3 блока прозы на проект
  4. Self-verification (5 проверок, включая привязку к репликам/главам)
  5. Показывает черновики пользователю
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
├── buildSemanticAnchors()         — issues + history → {issueIdentifiers, participantNames, recentUpdateKeywords}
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

### Semantic Anchors (semanticAnchors in ProjectDraftData)

Скрипт предоставляет LLM семантические якоря для точного сопоставления транскрипта с проектами:

- **issueIdentifiers** — идентификаторы задач проекта (FZ-230, EQV-45). Самый надёжный способ привязки: упоминание идентификатора в транскрипте однозначно указывает на проект.
- **participantNames** — имена участников проекта (из assignees задач, зарезолвленные через name-mapping). Используются как вторичный критерий — только в сочетании с контекстом проекта.
- **recentUpdateKeywords** — ключевые слова из последних 3 апдейтов (uppercase-термины, дефисные слова, подчёркивания). Помогают различать проекты с похожей тематикой.

### Transcript Matching Strategy

LLM сопоставляет transcript с проектами по приоритету (Шаги A–E, подробно в `SKILL.md`):

1. **Шаг A — `meeting.chapters` (приоритет):** Read AI уже разметил встречу по темам. LLM сопоставляет `chapters[i].title`/`summary` с `projectName` / `projectContext.activeIssueTitles` / `leadFullName`. Это **главный** источник — экономит LLM работу по сегментации.

2. **Шаг B — `semanticAnchors.issueIdentifiers` + `transcriptLines`:** для каждого проекта ищет реплики с упоминанием `FZ-230`, `EQV-45` и т.д. Соседние реплики (тот же спикер / реплика-ответ) с высокой вероятностью тоже относятся к проекту. Расширяет окно на 1-2 реплики.

3. **Шаг C — `semanticAnchors.participantNames` (вторичный):** в окне реплик проверяет доминирующего спикера. Спикер ≠ привязка (человек может обсуждать несколько проектов), но сильный сигнал в сочетании с тематикой.

4. **Шаг D — фильтрация:** каждое предложение «Девсинк» должно однозначно относиться к `projectName`. Не уверен — выкинь.

5. **Шаг E — fallback:** если `transcriptLines === null` (только строковый `transcript` от legacy-флоу), LLM использует regex-поиск по `semanticAnchors.issueIdentifiers` + `participantNames` + `recentUpdateKeywords` в строке. Будь ещё осторожнее с фильтрацией.

6. **Project not discussed:** если ни один шаг не дал соответствия → `health = previousHealth` или `onTrack`, блок "Девсинк" = "Проект не обсуждался на встрече."

### Structured Transcript (`transcriptLines`)

Скрипт парсит Read AI `transcript.turns` в массив `transcriptLines`:
- Каждая реплика: `{ index, speaker, text, startMs, endMs }`.
- Хронологический порядок (Read AI отдаёт в обратном — скрипт переворачивает).
- Фильтрует пустые реплики.
- `UNKNOWN_SPEAKER` сохраняется как есть (LLM не должен присваивать имена).

Преимущества перед плоской строкой:
- LLM видит спикеров → может точнее сопоставлять с `semanticAnchors.participantNames`.
- LLM может «сослаться» на конкретные реплики при сопоставлении (Шаг B/C).
- Self-verification (Проверка 5) может проверить привязку предложения к реплике.

### Project Context (`projectContext`)

Шпаргалка по проекту — LLM одним взглядом понимает, о чём проект:
- `name`, `leadFullName`.
- `activeIssueTitles` — массив `{identifier, title}` (до 15 задач), LLM видит тематику.
- `activeIssueCount`.
- `recentUpdateHeadlines` — первые ~100 символов последних 3 апдейтов (с обрезкой по границе слова, без markdown).

Используется в Шаге A: при сопоставлении `chapters[]` с проектами LLM сравнивает `chapters[i].title`/`summary` с `activeIssueTitles` и `recentUpdateHeadlines` — это даёт более надёжную привязку, чем только по `projectName`.

### Self-Verification Pass

После написания черновиков LLM выполняет обязательную проверку:
1. **Нет чужого контента:** каждое предложение однозначно относится к проекту?
2. **Нет дублей:** одно и то же описание не попало в два проекта?
3. **Полнота:** все фрагменты обсуждения проекта объединены?
4. **Терминология:** идентификаторы и аббревиатуры написаны корректно?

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
