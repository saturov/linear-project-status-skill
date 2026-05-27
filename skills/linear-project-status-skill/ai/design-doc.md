# Design Doc — Linear Project Status Skill

## Purpose

OpenCode skill для актуализации статусов проектов в Linear по итогам девсинков.
Читает транскрипт из Read.AI MCP, собирает контекст из Linear, генерирует апдейты
в стиле команды, публикует после явного confirm пользователя.

## Architecture

### AI-Driven (Zero Scripts)

Все операции через два MCP: Linear и Read.AI. Python-скрипты не используются.
Вся логика — AI-рассуждение: сопоставление транскрипта с проектами,
определение health status, стиль-матчинг с существующими апдейтами.

### Data Flow

```
User input (Read.AI URL + team name)
  ↓
  ├─ Read.AI MCP: get_meeting_by_id(<meeting_id>)
  │    → transcript, summary, topics, action_items
  │
  └─ Linear MCP (параллельно):
       getTeams + getProjects(started) + getOrganization + getViewer
         ↓
         [для каждого проекта, параллельно]:
           getProjectUpdates(limit=5)  → история стиля
           getProjectIssues            → задачи по статусам
           getMilestones               → дедлайн
           [getComments]               → только для проблемных задач
  ↓
  AI: сопоставление transcript ↔ проекты
  AI: генерация черновиков (стиль-матчинг по истории апдейтов)
  ↓
  Показать черновики пользователю → await confirm / edit
  ↓
  createProjectUpdate × N (только после ОК)
  ↓
  Показать опубликованные с ссылками
```

### Key Design Decisions

1. **Двухфазный цикл.** Фаза 1 — только чтение, фаза 2 — запись только после
   explicit confirm. Никаких "тихих" публикаций автоматом.

2. **Единственная write-операция.** Только `createProjectUpdate`. Не создаём
   задачи, не редактируем issues, не меняем статусы.

3. **Стиль-матчинг.** Читаем последние 2-3 апдейта каждого проекта перед
   генерацией. Новый апдейт должен звучать как написанный тем же человеком.

4. **Read.AI MCP first, fallback вручную.** Пробуем MCP, если недоступен —
   просим вставить текст. Скилл не падает без Read.AI.

5. **Project not discussed → явная пометка.** Не молчим и не пропускаем.
   Пишем "не обсуждался, требует обсуждения" + LinearLinear-сводка по задачам.

6. **Parallel fetch.** Все данные по проектам — одним batch-вызовом.
   Параллельный фетч Linear + Read.AI с шага 1.

7. **Russian language.** Апдейты на русском. Названия проектов и задач —
   как в Linear.

8. **Scalable modes.** Структура SKILL.md предполагает добавление режима
   "создать задачи по action items из встречи" (v2).

## Prerequisites

Пользователь должен иметь два MCP в конфиге OpenCode:
1. **Linear MCP** — обычно уже настроен
2. **Read.AI MCP** — remote server `https://api.read.ai/mcp`, OAuth 2.1
