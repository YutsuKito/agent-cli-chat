# Como usar

Node.js 22.9+ e CLIs oficiais atualizadas. Sem dependências npm.

`npm start` abre o chat no navegador em `http://127.0.0.1:8765`. O endereço de abertura usa um código de sessão de uso único. O histórico visível fica na aba e os últimos turnos são enviados como contexto na conversa; o botão Novo chat limpa esse histórico. Não são retomadas sessões nativas.

## Uso programático

Para conectar outro app no mesmo computador, primeiro rode `npm run setup`. O comando gera o token da **ponte local** em `.env`. Reinicie o servidor. Não envie o token a front-ends e não exponha a porta na internet. As chaves dos provedores e os tokens dos apps não vão para o navegador nem para as CLIs.

```powershell
npm run bridge -- agents
npm run bridge -- models claude
'Resuma este texto em uma frase.' | npm run bridge -- chat claude sonnet
npm run bridge -- apps
```

Na API, use `Authorization: Bearer <BRIDGE_TOKEN>` em todas as requisições:

| Rota | Corpo / retorno |
| --- | --- |
| `GET /healthz` | Status do serviço. |
| `GET /v1/agents` | Provedores, presença das CLIs e modelos oferecidos. Não comprova que o modelo está liberado no plano. |
| `POST /v1/run` | `{"agent":"claude","model":"sonnet","prompt":"Resuma este texto."}`. O modelo é opcional. Retorna texto e usage quando a CLI reportar. |
| `GET /v1/apps` | Ações e campos que o operador registrou localmente. |
| `POST /v1/actions/prepare` | `{"app":"tarefas_local","action":"criar_tarefa","args":{"titulo":"Revisar proposta"}}`. Valida e retorna uma proposta de 5 min. |
| `POST /v1/actions/approve` | `{"id":"<id da proposta>"}`. Chama o app uma vez; o ID não pode ser reutilizado. |

### Registrar uma ação do app

Copie `apps.example.json` para `apps.json` e configure o seu adaptador ouvindo em `127.0.0.1`. Ele recebe um POST com `{idempotency_key, action, args}`. Valide o token e aplique as permissões da operação também no app. Quando configurado, `token_env` referencia uma variável local como `APP_ACTION_TAREFAS_TOKEN`; mantenha o valor em `.env`. O bridge não aceita URL, comando de shell ou credencial enviados pela API. As ações são chamadas pelo bridge diretamente; nenhum modelo recebe a lista, os parâmetros ou os resultados, a menos que você os coloque manualmente numa mensagem.

```powershell
'{"titulo":"Revisar proposta"}' | npm run bridge -- prepare tarefas_local criar_tarefa
# Depois de conferir a ação e os parâmetros retornados:
npm run bridge -- approve <id-da-proposta>
```

### Provedores e modelos

- Codex: `codex login status` deve mostrar login com ChatGPT. Usa modo somente leitura.
- Claude Code: `claude auth status` deve indicar `authMethod: "claude.ai"`. Ferramentas e MCP ficam desabilitados no chat.
- Antigravity: confirme na CLI que está no plano pessoal, não no Cloud por consumo. Em `~/.gemini/antigravity-cli/settings.json`, o perfil local precisa de `"toolPermission":"strict"` e não pode ter regras em `permissions.allow`. Preserve as demais opções. Depois defina `AGY_STRICT_PROFILE=1` em `.env`. O agente roda no modo plano; nunca habilita autoaprovação. Consulte `agy models` para saber quais nomes sua CLI aceita.
- Ajuste as opções exibidas pelos seletores nas variáveis `BRIDGE_CODEX_MODELS`, `BRIDGE_CLAUDE_MODELS` e `BRIDGE_ANTIGRAVITY_MODELS` (lista separada por vírgulas). Se o provedor negar um modelo, selecione Padrão da CLI ou atualize a lista. Não há fallback de provedor/modelo.
- Se a CLI não for achada no Windows, aponte `CODEX_ENTRY`, `CLAUDE_ENTRY` ou `AGY_ENTRY` para um executável oficial ou entrada JavaScript absoluta. Não aponte para `.cmd`.

Referências: [Codex](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude Code](https://code.claude.com/docs/en/headless), [Antigravity](https://antigravity.google/docs/cli/headless/). Para iniciar sem abrir uma aba, use `BRIDGE_OPEN_BROWSER=0`. Para testar sem chamar provedores, use `npm test`.
