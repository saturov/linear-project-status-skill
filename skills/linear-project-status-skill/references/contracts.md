# Contracts — Linear Project Status Skill

## Mode 1: Status Update from DevSync

### Input

| Поле | Обязательно | Пример |
|---|---|---|
| Read.AI URL | Да | `https://app.read.ai/analytics/meetings/01JVXYZ...` |
| Название команды | Да | "Agent", "Backend", "Mobile" |

Meeting ID извлекается из URL: последний path-сегмент.

### Draft Output Format (Шаг 6)

```
## Предлагаемые апдейты — DD MMMM YYYY

### 1. 🟡 Название проекта (atRisk)

**Девсинк:**
Проект в работе, но есть риски. На прошлой неделе выполнено <X>,
но обнаружен блокер <Y>, который мешает <Z>. Сейчас команда работает
над <W>, ожидается завершение к <дата>.

**Задачи и статусы:**
In Progress: 3, Todo: 5, Done: 2.
Последний апдейт N дней назад: <тренд из истории апдейтов>.

Сроки: Дедлайн 10 июня, осталось 14 дней.

### 2. 🔴 Другой проект (offTrack) — *не обсуждался на встрече*

**Девсинк:**
Проект не обсуждался на встрече.

**Задачи и статусы:**
In Progress: 1, Blocked: 2.
Последний апдейт N дней назад: <тренд из истории апдейтов>.

Сроки: Дедлайн 1 июня просрочен на 1 день.

### 3. 🟢 Третий проект (onTrack)

**Девсинк:**
Проект в целом реализован по основной логике. Проверены <функции>.
Логика работает на <окружение>, но полноценная проверка пока ограничена
<блокер>. Сейчас нужно <следующие шаги>. Ожидается, что <ETA>.

**Задачи и статусы:**
In Progress: 2, Todo: 1.
Последний апдейт N дней назад: <тренд из истории апдейтов>.

Сроки: Срок не установлен, установите срок.

---
Опубликовать все? Или укажи номера (например: "1, 3"),
"исправь 2: <текст>", или "не публикуй 4".
```

**Иконки health:**

| health | Иконка |
|---|---|
| `offTrack` | 🔴 |
| `atRisk` | 🟡 |
| `onTrack` | 🟢 |
| не определён | ⚫ |

### Confirmation Output Format (Шаг 8)

```
Опубликовано N апдейтов:
- ✅ Название проекта 1 → https://linear.app/ORG/project/KEY
- ✅ Название проекта 2 → https://linear.app/ORG/project/KEY
```

### Health Status Mapping

| Критерий | health |
|---|---|
| Дедлайн просрочен ИЛИ критический блокер / срыв планов | `offTrack` |
| Риски названы, задержки возможны, нерешённые проблемы | `atRisk` |
| Прогресс нормальный, блокеров нет, всё по плану | `onTrack` |

### Дедлайн в тексте апдейта

| Ситуация | Формулировка |
|---|---|
| Просрочен на N дней | "Дедлайн <дата> просрочен на N дней" |
| Осталось N дней | "Дедлайн <дата>, осталось N дней" |
| Дедлайн сегодня | "Дедлайн сегодня" |
| Без дедлайна | "Срок не установлен, установите срок" |

### Ссылки на Linear

Формат проекта: `https://linear.app/ORG/project/KEY`

Где `ORG` — из `linear_linear_getOrganization`.

### MCP Tools

**Read-only (Фаза 1):**

| Tool | MCP | Purpose |
|---|---|---|
| `get_meeting_by_id` (или аналог) | Read.AI | Транскрипт + summary встречи |
| `linear_linear_getTeams` | Linear | Найти команду |
| `linear_linear_getOrganization` | Linear | Org slug для URL |
| `linear_linear_getViewer` | Linear | Текущий пользователь |
| `linear_linear_getProjects` | Linear | In Progress проекты |
| `linear_linear_getProjectUpdates` | Linear | История апдейтов + стиль |
| `linear_linear_getProjectIssues` | Linear | Задачи по статусам |
| `linear_linear_getMilestones` | Linear | Дедлайны |
| `linear_linear_getComments` | Linear | Комментарии к задачам (опционально) |

**Write (только после confirm — Фаза 2):**

| Tool | MCP | Purpose |
|---|---|---|
| `linear_linear_createProjectUpdate` | Linear | Опубликовать апдейт статуса |
