# linear-project-status-skill

OpenCode skill для актуализации статусов проектов в Linear после девсинков.

## Что делает

1. Читает транскрипт встречи через Read.AI MCP
2. Собирает данные по всем In Progress проектам команды в Linear
3. Генерирует черновики апдейтов в стиле существующих апдейтов команды
4. Показывает черновики в чате для review
5. Публикует подтверждённые апдейты в Linear

## Пример использования

```
обнови статусы проектов команды Agent
встреча: https://app.read.ai/analytics/meetings/01JVXYZ...
```

## Prerequisites

Два MCP должны быть настроены в `~/.config/opencode/opencode.jsonc`:

### 1. Linear MCP (если не настроен)

```jsonc
{
  "mcp": {
    "linear": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@linear/mcp-server"]
    }
  }
}
```

### 2. Read.AI MCP

```jsonc
{
  "mcp": {
    "read-ai": {
      "type": "remote",
      "url": "https://api.read.ai/mcp"
    }
  }
}
```

При первом использовании Read.AI MCP потребуется авторизация через OAuth.
Требует план Pro или выше в Read.AI.

## Установка

В `~/.config/opencode/opencode.jsonc` добавь в `plugins`:

```jsonc
{
  "plugins": [
    "git@github.com:saturov/linear-project-status-skill.git"
  ]
}
```

## Структура

```
skills/linear-project-status-skill/
├── SKILL.md                — основной workflow агента
├── AGENTS.md               — правила безопасности
├── ai/
│   └── design-doc.md       — архитектурные решения
└── references/
    └── contracts.md        — форматы данных и схемы вывода
```

## Зависимости

- Linear MCP API
- Read.AI MCP API (`https://api.read.ai/mcp`)
- Без Python-скриптов — только AI + MCP
