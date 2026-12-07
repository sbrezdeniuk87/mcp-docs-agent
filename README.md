# mcp-starter — перший MCP-сервер на TypeScript

TypeScript-версія документ-сервера з курсу Anthropic «Introduction to Model Context Protocol».
Має всі три примітиви: **tools**, **resources** і **prompts**.

## Запуск

```bash
npm install
npm run build
npm run inspect    # відкриває MCP Inspector у браузері, де можна потестувати tools, resources і prompts
```

## Підключення до Claude Code

```bash
claude mcp add docs-server -- node /ПОВНИЙ/ШЛЯХ/mcp-starter/dist/index.js
```

## Підключення до Claude Desktop

Додай у `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "docs-server": {
      "command": "node",
      "args": ["/ПОВНИЙ/ШЛЯХ/mcp-starter/dist/index.js"]
    }
  }
}
```

Після цього перезапусти Claude Desktop і спитай: «Що написано в plan.md?»

## Що де в `src/index.ts`

| Примітив | Хто ініціює | У коді |
|---|---|---|
| Tool | Модель | `read_doc`, `edit_doc` |
| Resource | Додаток (клієнт) | `docs://documents`, `docs://documents/{docId}` |
| Prompt | Користувач | `format` |

## Завдання після курсу

1. Додай tool `create_doc` і tool `delete_doc`.
2. Додай autocomplete для `docId` у prompt (див. `completable` у SDK).
3. Заміни об'єкт `docs` на читання й запис файлів з диска (`fs/promises`).
