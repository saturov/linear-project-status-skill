# Contracts — Linear Project Status Skill

## Mode 1: Status Update from DevSync

### Input

| Поле | Обязательно | Пример |
|---|---|---|
| Meetling ID (из Read.AI URL) | Да | `01JVXYZ...` |
| Team slug (имя или key команды) | Да | `agent`, `backend` |
| TRANSCRIPT_FILE (опционально) | Нет | `/tmp/transcript.txt` |

Meeting ID извлекается из URL: `https://app.read.ai/analytics/meetings/<MEETING_ID>`

### Data Source

Данные поступают из двух источников:
1. **Read AI MCP** — LLM получает **все** доступные данные о встрече (transcript + summary + chapter_summaries + action_items) через MCP-тулы и сохраняет в `/tmp/meeting.json`
2. **Linear GraphQL API** — скрипт `scripts/collect-status-data.ts` собирает проекты, задачи, дедлайны и выводит **pre-structured JSON** в stdout

LLM передаёт данные встречи скрипту через `--meeting-file /tmp/meeting.json` (новый флаг). Скрипт также принимает `--transcript-file` для обратной совместимости (только строковый transcript, без структуры).

### `/tmp/meeting.json` schema (LLM собирает из Read AI MCP)

```typescript
interface MeetingFile {
  // Может быть строкой (legacy/ручной ввод) или объектом { speakers, turns } от Read AI MCP
  transcript: string | { speakers: Array<{ name: string }>; turns: TranscriptTurn[] } | null;
  summary: string | null;            // от Read AI summary, может быть null
  chapters: Array<{                  // от Read AI chapter_summaries
    title: string;
    summary: string;
  }> | null;
  actionItems: string[] | null;      // от Read AI action_items
}

interface TranscriptTurn {
  start_time_ms: number;
  end_time_ms: number;
  speaker: { name: string };         // имя спикера или "UNKNOWN_SPEAKER"
  text: string;
}
```

### Collect Output Schema (JSON from collect script)

```typescript
interface CollectOutput {
  organization: { urlKey: string };
  team: { name: string };
  meeting: {
    source: "mcp" | "none";
    transcript: string | null;              // legacy, для полнотекстового поиска
    transcriptLines: TranscriptLine[] | null;  // НОВОЕ: реплики со спикерами
    summary: string | null;                 // НОВОЕ: от Read AI
    chapters: Array<{ title: string; summary: string }> | null;  // НОВОЕ
    actionItems: string[] | null;           // НОВОЕ
  };
  generatedAt: string; // "DD MMMM YYYY" на русском
  groups: ProjectGroup[];
}

interface TranscriptLine {
  index: number;           // 0-based, в хронологическом порядке
  speaker: string;         // имя спикера или "UNKNOWN_SPEAKER"
  text: string;
  startMs: number;         // от Read AI start_time_ms
  endMs: number;
}

interface ProjectGroup {
  initiative: string | null;  // null = "Без инициативы"
  projects: ProjectDraftData[];
}

interface ProjectDraftData {
  globalIndex: number;
  projectId: string;
  projectName: string;
  projectUrl: string;
  leadName: string | null;
  leadFullName: string | null;
  leadSurname: string | null;
  deadlineText: string | null;
  deadlineStatus: "overdue" | "upcoming" | "on-time" | null;
  daysRemaining: number | null;
  issuesByState: Record<string, number>;
  totalActiveIssues: number;
  previousHealth: "onTrack" | "atRisk" | "offTrack" | null;
  updateHistory: Array<{
    body: string;
    health: string;
    createdAt: string;
    daysAgo: number;
  }>;
  semanticAnchors: {
    issueIdentifiers: string[];
    participantNames: string[];
    recentUpdateKeywords: string[];
  };
  projectContext: {                        // НОВОЕ: сжатая шпаргалка
    name: string;
    leadFullName: string | null;
    activeIssueTitles: Array<{
      identifier: string;
      title: string;
    }>;
    activeIssueCount: number;
    recentUpdateHeadlines: string[];
  };
}
```

### Publish Output Schema (JSON from publish script)

```typescript
type PublishResult = Array<{
  projectId: string;
  success: boolean;
  error?: string;
}>;
```

### Draft Output Format (показывается пользователю после LLM-обработки)

```
## Предлагаемые апдейты — DD MMMM YYYY

### 1. **САРАЕВ. [Название проекта](https://linear.app/ORG/project/KEY)** 🟡 (atRisk)

**Девсинк:**
Проект в работе, но есть риски. На прошлой неделе выполнено <X>,
но обнаружен блокер <Y>, который мешает <Z>. Сейчас команда работает
над <W>, ожидается завершение к <дата>.

**Задачи и статусы:**
In Progress: 3, Todo: 5, Done: 2.
Последний апдейт 5 дней назад: <тренд>.

Сроки: Дедлайн 10 июня, осталось 14 дней.

### 2. **ПЕТРОВ. [Другой проект](https://linear.app/ORG/project/KEY)** 🔴 (offTrack) — *не обсуждался на встрече*

**Девсинк:**
Проект не обсуждался на встрече.

**Задачи и статусы:**
In Progress: 1, Blocked: 2.
Последний апдейт 10 дней назад: <тренд>.

Сроки: Дедлайн 1 июня просрочен на 1 день.

### 3. **ИВАНОВ. [Третий проект](https://linear.app/ORG/project/KEY)** 🟢 (onTrack)

**Девсинк:**
Проект в целом реализован по основной логике. Проверены <функции>.
Логика работает на <окружение>. Сейчас нужно <следующие шаги>.

**Задачи и статусы:**
In Progress: 2, Todo: 1.
Последний апдейт 3 дня назад: <тренд>.

Сроки: Срок не установлен, установите срок.

---
Опубликовать все? Или укажи номера (например: "1, 3"),
"исправь 2: <текст>", или "не публикуй 4".
```

**Формат заголовка проекта:**
- `N` = `globalIndex` (сквозная нумерация из JSON)
- `ФМИЛИЯ` = `leadSurname` (заглавными, например "САРАЕВ")
- `[Название](URL)` = кликабельная ссылка на проект (`projectUrl`)
- `[Эмодзи]` = 🔴 offTrack / 🟡 atRisk / 🟢 onTrack / ⚫ не определён
- `(health)` = onTrack/atRisk/offTrack
- `— *не обсуждался на встрече*` = если проект не упоминался в transcript

**Иконки health:**

| health | Иконка |
|---|---|
| `offTrack` | 🔴 |
| `atRisk` | 🟡 |
| `onTrack` | 🟢 |
| не определён | ⚫ |

### Confirmation Output Format (после публикации)

```
Опубликовано N апдейтов:
- ✅ Название проекта 1 → https://linear.app/ORG/project/KEY
- ✅ Название проекта 2 → https://linear.app/ORG/project/KEY
```

### Health Status Mapping (LLM определяет на основе transcript + deadline)

| Критерий | health |
|---|---|
| Дедлайн просрочен ИЛИ критический блокер / срыв планов | `offTrack` |
| Риски названы, задержки возможны, нерешённые проблемы | `atRisk` |
| Прогресс нормальный, блокеров нет, всё по плану | `onTrack` |

### Дедлайн в тексте апдейта

| Ситуация | Формулировка |
|---|---|
| Просрочен на N дней | "Сроки: Дедлайн <дата> просрочен на N дней" |
| Осталось N дней | "Сроки: Дедлайн <дата>, осталось N дней" |
| Дедлайн сегодня | "Сроки: Дедлайн сегодня" |
| Без дедлайна | "Сроки: Срок не установлен, установите срок" |

### Ссылки на Linear

Формат проекта: `https://linear.app/ORG/project/KEY`

### Error Schema (JSON из stderr при exit code != 0)

```typescript
interface ScriptError {
  error: "LINEAR_API_KEY_NOT_SET" | "INVALID_ARGS" | "LINEAR_API_ERROR" | "NO_ACTIVE_PROJECTS" | "UNEXPECTED_ERROR";
  message: string;
}
```

### LLM's job

Скрипт **уже** предоставил:
- `meeting.transcriptLines` — реплики со спикерами в хронологическом порядке (основной источник для сопоставления)
- `meeting.chapters` — разбивка встречи по темам от Read AI (приоритетный источник при сопоставлении)
- `meeting.summary` — общее саммари встречи (для контекста)
- `meeting.actionItems` — конкретные обязательства
- `meeting.transcript` — строковый fallback (для полнотекстового поиска, если `transcriptLines` недоступен)
- `projects[].projectContext` — сжатая шпаргалка: название, лид, активные задачи, последние апдейты
- `deadlineText` — готовый текст дедлайна ("просрочен на 3 дня (дедлайн 25 мая)")
- `issuesByState` — группировка задач по статусам
- `previousHealth` — health из последнего апдейта (для тренда)
- `updateHistory` — 5 последних апдейтов (для стиля и тренда)
- `projectUrl` — ссылка на проект
- `semanticAnchors` — идентификаторы задач, имена участников, ключевые слова для дополнительного сопоставления

LLM **только**:
1. **Сопоставляет** `meeting.chapters` / `transcriptLines` / `transcript` с проектами (см. Transcript matching algorithm)
2. **Определяет health** на основе: deadline status + transcript signals + previous health
3. **Пишет прозу** (3 блока на проект: Девсинк / Задачи и статусы / Сроки) используя готовые поля
4. **Показывает черновики** пользователю, получает подтверждение
5. **Публикует** через `scripts/publish-updates.ts`

### Transcript matching algorithm (Шаги A–E)

Для каждого проекта выполни последовательно:

| Шаг | Источник | Что делать |
|---|---|---|
| **A** | `meeting.chapters` | Сопоставь `chapters[i]` с `projectName` / `projectContext.activeIssueTitles` / `leadFullName`. Если соответствие — используй `chapters[i].summary` как основу для «Девсинк» (перефразируй, не копируй) и подкрепи репликами из `transcriptLines`. |
| **B** | `semanticAnchors.issueIdentifiers` + `transcriptLines` | Найди реплики с упоминанием идентификаторов задач (FZ-230, EQV-45). Расширь окно на 1-2 соседних реплики. |
| **C** | `semanticAnchors.participantNames` + `transcriptLines` | В окне реплик проверь доминирующего спикера. Это вторичный сигнал, не основной. |
| **D** | Фильтрация | Каждое предложение «Девсинк» должно однозначно относиться к [projectName]. Не уверен — выкинь. |
| **E** | Fallback | Если `transcriptLines === null` — используй regex-поиск по строковому `meeting.transcript` через `semanticAnchors.issueIdentifiers` + `semanticAnchors.participantNames` + `recentUpdateKeywords`. Будь ещё осторожнее. |

### What LLM uses from new fields

| Поле | Зачем |
|---|---|
| `meeting.summary` | Общий контекст встречи (опционально, для вводного абзаца). |
| `meeting.chapters` | **Приоритетный источник** для сопоставления: Read AI уже разметил встречу по темам. |
| `meeting.transcriptLines` | Реплики со спикерами — для точной привязки и проверки фактов. |
| `meeting.actionItems` | Конкретные обязательства, можно цитировать в «Девсинк» (блок «следующие шаги»). |
| `projects[].projectContext` | Шпаргалка по проекту: что за проект, какие задачи активны, о чём писали в прошлый раз. Используй для понимания тематики при сопоставлении. |

**Что использовать из JSON напрямую:**
- `deadlineText` → блок "Сроки:" (или "Срок не установлен" если null)
- `issuesByState` → блок "Задачи и статусы" (формат: "In Progress: 3, Todo: 5")
- `previousHealth` → для упоминания тренда ("health улучшился с atRisk до onTrack")
- `updateHistory[0].daysAgo` → "Последний апдейт N дней назад"
- `projectUrl` → для ссылки в заголовке: `[Название проекта](URL)`

**Что писать от себя (проза):**
- Из `meeting.chapters[].summary` + `transcriptLines` — перефразировать в связный нарратив
- Из `meeting.actionItems` — конкретные следующие шаги
- Определить финальный `health` на основе transcript signals + deadline + history
- Блок "Девсинк" — связный нарратив 2-4 предложения (не список)
- Если проект не упоминался → "Проект не обсуждался на встрече."
