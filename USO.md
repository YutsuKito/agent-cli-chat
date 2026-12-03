# Como usar

Node.js 22.9+ e CLIs oficiais atualizadas. Sem dependências npm.

`npm start` abre o chat no navegador em `http://127.0.0.1:8765`. O endereço de abertura usa um código de sessão de uso único. O histórico visível fica na aba e os últimos turnos são enviados como contexto na conversa; o botão Novo chat limpa esse histórico. Não são retomadas sessões nativas.

## Modos, ferramentas e custo

As CLIs rodam como o agente normal delas, com as ferramentas, as configurações, o `CLAUDE.md` e os servidores MCP da sua máquina, dentro da pasta `BRIDGE_WORKDIR` (padrão: a pasta de onde você rodou `npm start`).

- **Solicitar aprovação** (padrão): no Claude, cada comando, edição, escrita, busca web ou chamada MCP aparece como um cartão com **Aprovar** e **Negar**; a ação só roda se você aprovar. Leituras e buscas no projeto rodam direto. No Codex, o modo `on-request` do próprio Codex, dentro da pasta de trabalho. No Antigravity, o `agy` nega sozinho o que precisar de aprovação, porque no modo headless não há como perguntar.
- **Yolo**: nenhuma pergunta. A CLI executa comandos, edita arquivos e usa a rede sem barreiras (`--dangerously-skip-permissions` no Claude e no Antigravity, `--dangerously-bypass-approvals-and-sandbox` no Codex).

Enquanto a CLI trabalha, o chat mostra as ações (ferramenta, comando ou arquivo, com ✓ ou ✗ no resultado), o tempo decorrido e os tokens até o momento. Depois da resposta, a lista fica em "Ações desta execução". No Claude, esses dados vêm do stream da própria CLI. Codex e Antigravity informam o que a CLI emite no seu formato de saída; esse formato ainda não foi verificado ponta a ponta nesta máquina (o login do Codex está expirado e o `agy` não está instalado).

O custo aparece em cada resposta quando a CLI informa (hoje, só o Claude informa `total_cost_usd`); o rodapé soma o que foi informado na conversa. Com assinatura, o valor é uma estimativa da cota equivalente à API, não cobrança.

Riscos que você precisa conhecer:
- Em Yolo, ou em qualquer modo com acesso a arquivos, o agente pode ler `.env`, que contém `BRIDGE_TOKEN`. Com esse token ele consegue chamar a API da ponte, inclusive as ações de app. O modo "Solicitar aprovação" protege contra ações indesejadas, não contra um agente que tente burlar o próprio bridge. Se você usa ações de app, mantenha `apps.json` vazio enquanto usa Yolo.
- O aprovador do chat só responde enquanto a aba está aberta. Sem resposta em 5 minutos, a ação é negada.
- Depois de uma negação o modelo pode tentar outro caminho para a mesma ação; cada tentativa gera um novo pedido.

`BRIDGE_TIMEOUT_MS` (padrão 600000, máximo 1800000) limita cada execução, incluindo o tempo de espera das aprovações.

## Uso programático

Para conectar outro app no mesmo computador, primeiro rode `npm run setup`. O comando gera o token da **ponte local** em `.env`. Reinicie o servidor. Não envie o token a front-ends e não exponha a porta na internet. As chaves dos provedores e os tokens dos apps não vão para o navegador nem para as CLIs.

```powershell
npm run bridge -- agents
npm run bridge -- models claude
'Resuma este texto em uma frase.' | npm run bridge -- chat claude claude-sonnet-5-5
npm run bridge -- apps
```

Na API, use `Authorization: Bearer <BRIDGE_TOKEN>` em todas as requisições:

| Rota | Corpo / retorno |
| --- | --- |
| `GET /healthz` | Status do serviço. |
| `GET /v1/agents` | Provedores, presença das CLIs e modelos oferecidos. Não comprova que o modelo está liberado no plano. |
| `POST /v1/run` | `{"agent":"claude","model":"claude-sonnet-5-5","effort":"high","mode":"approval","prompt":"Resuma este texto."}`. Modelo, effort e modo são opcionais; o modo padrão é `approval` (`yolo` para pular as aprovações). O effort precisa existir para o modelo escolhido (`GET /v1/agents`: `models`, `model_efforts`, `efforts`); caso contrário retorna `effort_not_available`. Retorna `text`, `usage`, `cost_usd` (`null` quando a CLI não informa) e `denied_actions`. |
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

- Codex: `codex login status` deve mostrar login com ChatGPT. Sandbox e aprovações seguem o modo escolhido.
- Claude Code: `claude auth status` deve indicar `authMethod: "claude.ai"`. Usa as ferramentas e os servidores MCP do seu Claude Code.
- Rede corporativa: o bridge repassa às CLIs as variáveis de proxy e de certificado (`HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS` etc.). Sem o proxy, o Claude não alcança a API e a chamada termina em `agent_timeout`. Chaves de API e `ANTHROPIC_BASE_URL` continuam fora do ambiente repassado.
- Codex: se a chamada falhar com `401` ou "Could not parse your authentication token", o login expirou mesmo com `codex login status` mostrando "Logged in". Refaça com `codex logout` e `codex login`.
- Antigravity: não há servidor separado. O bridge chama `agy` como processo filho, que reaproveita o login salvo por uma sessão interativa do `agy`; sem isso a chamada retorna `authentication required`. Os modelos vêm de `agy models` ao iniciar o servidor. O effort já vem no nome do modelo (ex.: `gemini-4-neon-high`), por isso o seletor de Esforço não aparece para o Antigravity.
- Antigravity: confirme na CLI que está no plano pessoal, não no Cloud por consumo. Em `~/.gemini/antigravity-cli/settings.json`, o perfil local precisa de `"toolPermission":"strict"` e não pode ter regras em `permissions.allow`. Preserve as demais opções. Depois defina `AGY_STRICT_PROFILE=1` em `.env`; essa checagem vale para o modo "Solicitar aprovação". Consulte `agy models` para saber quais nomes sua CLI aceita. O flag `--mode=plan` foi retirado; não confirmei na documentação consultada qual flag o `agy` usa para um modo só de leitura.
- Ajuste as opções exibidas pelos seletores nas variáveis `BRIDGE_CODEX_MODELS`, `BRIDGE_CLAUDE_MODELS` e `BRIDGE_ANTIGRAVITY_MODELS` (lista separada por vírgulas). Se o provedor negar um modelo, selecione Padrão da CLI ou atualize a lista. Não há fallback de provedor/modelo.
- Se a CLI não for achada no Windows, aponte `CODEX_ENTRY`, `CLAUDE_ENTRY` ou `AGY_ENTRY` para um executável oficial ou entrada JavaScript absoluta. Não aponte para `.cmd`.

Referências: [Codex](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude Code](https://code.claude.com/docs/en/headless), [Antigravity](https://antigravity.google/docs/cli/headless/). Para iniciar sem abrir uma aba, use `BRIDGE_OPEN_BROWSER=0`. Para testar sem chamar provedores, use `npm test`.
