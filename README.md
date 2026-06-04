# linear-project-status-skill

OpenCode skill для актуализации статусов проектов в Linear после девсинков.

## Что делает

1. Читает транскрипт встречи через Read.AI REST API (или принимает вручную)
2. Собирает данные по всем In Progress проектам команды в Linear (GraphQL API)
3. TypeScript-скрипт возвращает pre-structured JSON: дедлайны, задачи, история, транскрипт
4. LLM сопоставляет транскрипт с проектами и пишет черновики (только проза, 3 блока на проект)
5. Показывает черновики в чате для review
6. После подтверждения публикует через TypeScript-скрипт (GraphQL mutation)

## Пример использования

```
обнови статусы проектов команды Agent
встреча: https://app.read.ai/analytics/meetings/01JVXYZ...
```

## Prerequisites

### 1. Linear API (обязательно)

Добавь в `~/.zshrc`:

```bash
export LINEAR_API_KEY="lin_api_..."
```

Получить токен: https://linear.app/settings/api

### 2. Read.AI API (опционально)

Для автоматического получения транскриптов встреч добавь в `~/.zshrc`:

```bash
export READ_AI_TOKEN="..."
```

Получить токен: https://api.read.ai/docs (требует план Pro или выше)

**Fallback если `READ_AI_TOKEN` не установлен:**
- Скилл попросит вставить текст транскрипта вручную в чат
- Сохранит его в `/tmp/transcript.txt`
- Перезапустит скрипт с `--transcript-file`

## Установка

### OpenCode

В `~/.config/opencode/opencode.jsonc` добавь в `plugins`:

```jsonc
{
  "plugins": [
    "git@github.com:saturov/linear-project-status-skill.git"
  ]
}
```

### Claude Code

Создай симлинк:

```bash
ln -s /path/to/cloned/repo/skills/linear-project-status-skill ~/.claude/skills/linear-project-status-skill
```

## Структура

```
linear-project-status-skill/
├── .opencode/plugins/linear-project-status-skill.js   — OpenCode plugin
├── package.json                                        — npm scripts + dependencies
├── tsconfig.json                                       — TypeScript config (ES2022 ESM)
├── README.md
├── skills/linear-project-status-skill/
│   ├── SKILL.md                                        — основной workflow
│   ├── AGENTS.md                                       — правила безопасности
│   ├── run.sh                                          — runner (resolves symlinks)
│   ├── config/
│   │   └── name-mapping.json                           — маппинг имён Linear → полные имена
│   ├── references/
│   │   └── contracts.md                                — форматы данных и схемы
│   ├── ai/
│   │   └── design-doc.md                               — архитектурные решения
│   └── scripts/
│       ├── collect-status-data.ts                      — сбор данных (Read.AI + Linear)
│       └── publish-updates.ts                          — публикация в Linear
└── dist/                                               — compiled JS (npm run build)
```

## Зависимости

- **TypeScript-скрипты** с прямыми API-запросами (без MCP)
- `graphql-request` для Linear GraphQL API
- `AbortController` + retry (30s timeout, exponential backoff на 429/5xx)
- Read.AI REST API (+ fallback на manual transcript)

## Архитектура

**Script-Driven Pre-Structured Output + LLM Prose:**

1. **Скрипт собирает данные** через параллельные API-запросы (Read.AI + Linear)
2. **Скрипт возвращает pre-structured JSON**: вычисляет дедлайны, группирует задачи, извлекает историю апдейтов
3. **LLM делает только creative**: сопоставляет транскрипт с проектами, определяет health, пишет прозу (3 блока на проект)
4. **После confirm пользователя**: скрипт публикует через `projectUpdateCreate` mutation

**LLM rounds: 3** (collect → drafts → publish). Было 8+ с MCP-версией.

**Преимущества:**
- **Скорость:** меньше LLM rounds, скрипт быстрее MCP-коллов
- **Надёжность:** детерминированные вычисления (дедлайны, группировка) без галлюцинаций
- **Экономия токенов:** LLM обрабатывает только то, что не может скрипт (проза + анализ)
- **Без MCP:** не требует настроенных MCP-серверов Linear и Read.AI

## Workflow

1. **Collect:** `bash run.sh collect --meeting MEETING_ID --team TEAM_NAME`
   - Параллельный fetch Read.AI + Linear
   - Output: pre-structured JSON в stdout

2. **LLM drafts:** сопоставление transcript + написание черновиков (только проза)

3. **User review:** показать черновики, получить confirm ("публикуй все" / "1, 3" / "исправь 2: ...")

4. **Publish:** `bash run.sh publish --updates '[{...}]'`
   - GraphQL mutation `projectUpdateCreate`
   - Output: JSON результата (success/error для каждого проекта)

5. **Confirmation:** список опубликованных со ссылками

## Пример черновика

```markdown
### 1. 🟡 **Автообзвон** (atRisk)

**Девсинк:**
Проект в работе, но есть риски. На прошлой неделе запустили MVP-тестирование
на 10 клиентах, но 3 клиента не смогли пройти сценарий до конца из-за ошибки
в интеграции с CRM. Сейчас команда работает над фиксом, ожидается завершение к пятнице.

**Задачи и статусы:**
In Progress: 2, Todo: 5, Done: 1.
Последний апдейт 5 дней назад: atRisk (без изменений).

Сроки: осталось 7 дней (дедлайн 20 июня)
```

## License

MIT
