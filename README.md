# Linear Project Status Skill

Автоматическая генерация статусных апдейтов для Linear-проектов на основе transcript'ов девсинков из Read AI.

## Как это работает

1. **Transcript источника** — получение transcript'а встречи:
   - **Read.AI MCP** (основной) — LLM получает transcript через MCP-тулы (`get_meeting_by_id`, `get_meeting_transcript`) и сохраняет в файл
   - **Manual fallback** — пользователь копирует transcript вручную и сохраняет в `/tmp/transcript.txt`
2. **Linear GraphQL Script** — скрипт `collect-status-data.ts` собирает данные из Linear API:
   - Активные проекты команды
   - Milestones → вычисляет `deadlineText` (просрочен/осталось N дней)
   - Issues → группирует по статусам (`issuesByState`)
   - Project updates → извлекает `updateHistory` (последние 5 с `daysAgo`)
3. **Pre-structured JSON** — скрипт возвращает готовые данные, LLM не тратит токены на вычисления
4. **LLM creative work** — сопоставляет transcript с проектами, определяет `health`, пишет 3 блока прозы
5. **Публикация** — после подтверждения пользователя `publish-updates.ts` создаёт `projectUpdateCreate` mutation

## Установка

### 1. Linear API Key (обязательно)

Получи ключ здесь: https://linear.app/settings/api

Добавь в `~/.zshrc`:
```bash
export LINEAR_API_KEY="lin_api_..."
```

### 2. Read AI MCP сервер (обязательно)

Настрой Read AI MCP для получения transcript'ов встреч:

1. Установи MCP сервер для Read.AI
2. Авторизуйся через OAuth flow при первом запуске
3. Проверь доступность тулов: `get_meeting_by_id`, `get_meeting_transcript`

### 3. Установи skill

```bash
ln -s /path/to/linear-project-status-skill/skills/linear-project-status-skill ~/.claude/skills/
```

## Использование

```
Пользователь: "обнови статусы команды Agent, встреча: https://app.read.ai/analytics/meetings/01JVXYZ"

LLM workflow:
1. LLM получает transcript через Read AI MCP (get_meeting_transcript)
   - Сохраняет в /tmp/transcript.txt
2. bash run.sh collect --team "Agent" --transcript-file /tmp/transcript.txt
   - Собирает данные из Linear (проекты, milestones, issues, updates)
   - Загружает transcript из файла
   - Возвращает pre-structured JSON
3. LLM пишет черновики (3 блока на проект: Девсинк / Задачи и статусы / Сроки)
4. Показывает черновики пользователю
5. Пользователь: "публикуй все" или "1, 3" или "исправь 2: ..."
6. bash run.sh publish --updates '[{projectId, health, body}, ...]'
```

### Manual transcript fallback

Если Read.AI API недоступен:

```
Пользователь: "обнови статусы команды Agent, встреча: https://app.read.ai/analytics/meetings/01JVXYZ"

LLM:
1. Просит пользователя открыть ссылку и скопировать transcript
2. Сохраняет transcript в /tmp/transcript.txt
3. bash run.sh collect --team "Agent" --transcript-file "/tmp/transcript.txt"
4. Продолжает workflow как обычно
```

### Пример вывода

```markdown
### 1. **САРАЕВ. [Автообзвон](https://linear.app/acme/project/autoobzvon)** 🟡 (atRisk)

**Девсинк:**
На прошлой неделе запустили MVP-тестирование на 10 клиентах. 3 клиента не смогли 
пройти сценарий до конца из-за ошибки в интеграции с CRM. Сейчас команда работает 
над фиксом, ожидается завершение к пятнице.

**Задачи и статусы:**
In Progress: 3, Todo: 5, Done: 2.
Последний апдейт 5 дней назад: atRisk → atRisk (без изменений).

**Сроки:**
Дедлайн 10 июня, осталось 14 дней.
```

## Структура проекта

```
linear-project-status-skill/
├── skills/linear-project-status-skill/
│   ├── SKILL.md                      # Workflow и триггеры
│   ├── AGENTS.md                     # Правила безопасности
│   ├── run.sh                        # Запуск скриптов
│   ├── scripts/
│   │   ├── collect-status-data.ts   # Сбор данных из Linear + загрузка transcript
│   │   └── publish-updates.ts       # Публикация апдейтов
│   ├── config/
│   │   └── name-mapping.json        # Маппинг display_name → полное имя
│   ├── references/
│   │   └── contracts.md             # Форматы данных (CollectOutput, PublishResult)
│   └── ai/
│       └── design-doc.md            # Архитектурные решения
└── README.md
```

## Безопасность

- **Read.AI** — только через MCP-тулы (никаких прямых API-вызовов)
- **Linear** — только через скрипты (никаких прямых GraphQL-запросов из LLM)
- **Write-операции** — только `projectUpdateCreate` (никаких `createIssue`, `updateIssue`)
- **Подтверждение** — публикации только после явного согласия пользователя
- **Контекст** — работа только с указанной командой (не читать проекты других команд)
- **Конфиденциальность** — не сохранять transcript'ы в файлы (только `/tmp/transcript.txt`)

## Производительность

| Метрика | Full MCP | MCP + Scripts |
|---------|----------|---------------|
| LLM rounds | 8+ (многократные MCP-вызовы) | 3 (transcript → collect → publish) |
| API calls | 8+ (getTeams, getProjects × N, ...) | 1 MCP + 1 GraphQL batch |
| Вычисления | LLM считает deadline, issues grouping | Скрипт (детерминированно) |
| Токены | Много на повторные вычисления | Только на creative work |

## Error Handling

Скрипты возвращают JSON ошибки в stderr:
```json
{
  "error": "LINEAR_API_KEY_NOT_SET",
  "message": "Linear API key not found in environment"
}
```

Возможные ошибки:
- `LINEAR_API_KEY_NOT_SET` — не установлена переменная окружения
- `INVALID_ARGS` — неверные аргументы командной строки
- `TEAM_NOT_FOUND` — команда не найдена в Linear
- `LINEAR_API_ERROR` — ошибка при запросе к Linear API
- `NO_ACTIVE_PROJECTS` — у команды нет активных проектов
- `UNEXPECTED_ERROR` — непредвиденная ошибка

LLM парсит `error` для ветвления логики и транслирует `message` пользователю.

## Зависимости

- **Read AI MCP сервер** — для получения transcript'ов встреч
- **Linear API** — GraphQL endpoint, требуется `LINEAR_API_KEY`
- **Node.js** ≥18 — для запуска TypeScript-скриптов
- **graphql-request** — GraphQL клиент для Linear API

## Лицензия

MIT
