# Agent CLI Chat

Chat local que roda no seu computador e conversa com as CLIs de IA que você já tem instaladas e autenticadas: **Codex**, **Claude Code** e **Antigravity** (`agy`). Você escolhe o provedor, o modelo e o esforço, e acompanha em tempo real o que o agente está fazendo, quanto tempo leva e quantos tokens gasta.

O projeto também expõe uma **ponte local** (API HTTP e linha de comando) para outros apps no mesmo computador. A ponte executa somente ações registradas por você; as chaves e os tokens dos apps nunca vão para o navegador nem para as CLIs.

> Este projeto não tem dependências npm. Tudo roda com Node.js.

## Recursos

- **Chat no navegador** em `http://127.0.0.1:8765`, com histórico na aba e botão "Novo chat".
- **Três provedores** (Codex, Claude Code, Antigravity), usando as CLIs oficiais já logadas na sua conta.
- **Seleção de modelo e esforço**. Os modelos vêm de cada CLI; o campo de esforço só aparece quando o modelo tem níveis.
- **Dois modos de execução**:
  - *Solicitar aprovação* (padrão): as ações de risco aparecem no chat para você aprovar ou negar.
  - *Yolo*: a CLI age sem pedir nada.
- **Acesso às ferramentas do agente normal**: as CLIs usam suas configurações, o `CLAUDE.md`, os servidores MCP e a pasta de trabalho definida em `BRIDGE_WORKDIR`.
- **Progresso ao vivo**: ferramentas, comandos, arquivos, trechos de texto, resultados, tokens e tempo decorrido enquanto o agente trabalha. Ao final, a lista de ações fica guardada na resposta.
- **Custo**: o valor informado pela CLI em cada resposta, com total da conversa. Quando a CLI não informa custo, o chat diz isso.
- **Ponte local**: API com token (`/v1/run`, `/v1/agents`, ações de app) e comandos de terminal (`npm run bridge`).

## Requisitos

- **Node.js 22.9 ou superior**
- As CLIs que você quer usar, instaladas e logadas:
  - **Codex**: `codex login status` deve mostrar *Logged in using ChatGPT*.
  - **Claude Code**: `claude auth status` deve mostrar `"authMethod": "claude.ai"`.
  - **Antigravity**: `agy` instalado e com login feito por uma sessão interativa. Veja a seção de provedores.

## Instalação e execução

```powershell
git clone https://github.com/YutsuKito/agent-cli-chat
cd agent-cli-chat
npm run setup    # cria o .env com o token local (não é impresso)
npm start        # sobe o servidor e abre o chat em http://127.0.0.1:8765
```

- `npm run setup` só cria o `.env` se ele não existir. Não apague o `.env` depois de usar: o token local está lá.
- Para subir sem abrir o navegador, use `BRIDGE_OPEN_BROWSER=0 npm start`.
- Se o navegador não abrir, entre pela tela de login com o `BRIDGE_TOKEN` que está no `.env`.

## Modos de execução

| Modo | O que acontece | Como funciona em cada CLI |
| --- | --- | --- |
| **Solicitar aprovação** (padrão) | Ações de risco pedem sua aprovação no chat. Leituras e buscas no projeto rodam direto. | **Claude:** um hook `PreToolUse` envia cada comando, edição, escrita, busca web ou chamada MCP ao chat, com os botões *Aprovar* e *Negar*. Sem resposta em 5 minutos, a ação é negada. **Codex:** modo `on-request` dentro da pasta de trabalho. **Antigravity:** o `agy` nega sozinho o que exigir aprovação, porque no modo headless não há como perguntar. |
| **Yolo** | Nenhuma pergunta. A CLI executa comandos, edita arquivos e acessa a rede. | **Claude:** `--dangerously-skip-permissions`. **Codex:** `--dangerously-bypass-approvals-and-sandbox`. **Antigravity:** `--dangerously-skip-permissions`. |

> Use Yolo somente quando souber o que está pedindo ao agente. Veja os [riscos](#segurança).

## Provedores

| Provedor | Modelos | Esforço | Custo | Progresso ao vivo | Status |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** | IDs exatos de modelos ativos (Fable 5.x, Opus 5.x/4.x, Sonnet 5.x/4.6, Haiku 5.5/4.5) | low, medium, high, xhigh, max, conforme o modelo | Informado pela CLI | Completo | Testado |
| **Codex** | Modelos visíveis em `codex debug models` | low até ultra, conforme o modelo | Não informado pela CLI | Parcial (formato de eventos não verificado) | Experimental |
| **Antigravity** | `agy models` ao iniciar; lista de reserva na documentação | Não há seletor: o effort já vem no nome do modelo (ex.: `gemini-4-neon-high`) | Não informado pela CLI | Parcial (formato não verificado) | Experimental |

Observações:

- O Claude usa `--effort` e `--model` com os IDs listados. Aliases como `sonnet` ou `opus` não aparecem no seletor.
- Para o Codex, o catálogo local é lido de `codex debug models`. Modelos ocultos (como os da família Daybreak) ficam de fora.
- Para o Antigravity, o servidor lê os modelos com `agy models` na inicialização. Sem o `agy` instalado, a lista de reserva é usada.
- Se a CLI não estiver no `PATH`, aponte `CODEX_ENTRY`, `CLAUDE_ENTRY` ou `AGY_ENTRY` para o executável oficial ou para a entrada JavaScript, com caminho absoluto. Não use `.cmd`.
- Em redes corporativas, as variáveis de proxy e de certificado (`HTTPS_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS` e similares) são repassadas às CLIs. Sem o proxy, o Claude não alcança a API e a chamada termina em `agent_timeout`.

## Configuração

Valores são lidos do `.env` (criado por `npm run setup`) ou do ambiente.

| Variável | Padrão | Para que serve |
| --- | --- | --- |
| `BRIDGE_TOKEN` | gerado pelo setup | Token da ponte local. Nunca é enviado ao navegador nem às CLIs. |
| `BRIDGE_PORT` | `8765` | Porta do servidor (1024 a 65535). |
| `BRIDGE_WORKDIR` | pasta de onde o servidor foi iniciado | Pasta em que as CLIs trabalham. Precisa existir. |
| `BRIDGE_TIMEOUT_MS` | `600000` | Tempo máximo de cada execução, incluindo a espera por aprovações (1000 a 1800000). |
| `BRIDGE_OPEN_BROWSER` | aberto | `0` para não abrir o navegador ao iniciar. |
| `BRIDGE_CODEX_MODELS` | catálogo do projeto | Lista de modelos do Codex, separada por vírgulas. |
| `BRIDGE_CLAUDE_MODELS` | catálogo do projeto | Lista de modelos do Claude, separada por vírgulas. |
| `BRIDGE_ANTIGRAVITY_MODELS` | `agy models` | Lista de modelos do Antigravity, separada por vírgulas. |
| `AGY_STRICT_PROFILE` | `0` | Com `1`, o modo "Solicitar aprovação" do Antigravity exige o perfil seguro (veja abaixo). |
| `CODEX_ENTRY`, `CLAUDE_ENTRY`, `AGY_ENTRY` | busca no `PATH` | Caminho absoluto do executável ou da entrada JavaScript da CLI. |

Exemplo de `.env`:

```dotenv
BRIDGE_TOKEN=...gerado pelo setup...
BRIDGE_PORT=8765
BRIDGE_WORKDIR=C:\Users\voce\projetos\meu-app
BRIDGE_TIMEOUT_MS=900000
BRIDGE_CLAUDE_MODELS=claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5
```

### Antigravity: perfil seguro

Para o modo "Solicitar aprovação" funcionar com o Antigravity, o perfil local precisa estar em modo estrito. Em `~/.gemini/antigravity-cli/settings.json`:

- `"toolPermission": "strict"`
- sem regras em `permissions.allow`

Depois defina `AGY_STRICT_PROFILE=1` no `.env`. Essa checagem não vale para o modo Yolo.

## Uso

### Pelo chat

1. Escolha **Provedor**, **Modelo**, **Esforço** (quando houver) e **Modo**.
2. Envie a mensagem. Enquanto a CLI trabalha, você vê as ações, o tempo e os tokens.
3. No modo de aprovação, responda aos cartões que aparecerem acima do campo de mensagem.
4. Ao terminar, a resposta mostra tempo total, espera por aprovação, tokens, custo e a lista de ações.

### Pela API

Todas as rotas exigem `Authorization: Bearer <BRIDGE_TOKEN>`.

```powershell
curl -H "Authorization: Bearer $env:BRIDGE_TOKEN" -H "Content-Type: application/json" `
  -d '{"agent":"claude","model":"claude-sonnet-5-5","effort":"high","mode":"approval","prompt":"Resuma o README em uma frase."}' `
  http://127.0.0.1:8765/v1/run
```

| Rota | Função |
| --- | --- |
| `GET /v1/agents` | Provedores, CLIs instaladas, modelos, efforts, modos e pasta de trabalho. |
| `POST /v1/run` | Executa uma mensagem. Campos: `agent`, `prompt`, `model`, `effort`, `mode` (`approval` ou `yolo`). |
| `GET /v1/apps` | Apps e ações registradas. |
| `POST /v1/actions/prepare` | Valida uma ação de app e devolve uma proposta de 5 minutos. |
| `POST /v1/actions/approve` | Executa a proposta aprovada, uma única vez. |

A resposta de `/v1/run` traz `text`, `usage`, `cost_usd` (`null` quando a CLI não informa), `elapsed_ms`, `approval_wait_ms`, `denied_actions` e `activity` (as ações da execução).

### Pela linha de comando

```powershell
npm run bridge -- agents
npm run bridge -- models claude
'Resuma este texto em uma frase.' | npm run bridge -- chat claude claude-sonnet-5-5
npm run bridge -- apps
```

> O comando `chat` usa o modo padrão (*Solicitar aprovação*). As aprovações aparecem no chat do navegador; se ninguém responder em 5 minutos, a ação é negada.

### Ações de app

Para deixar um app local executar ações registradas:

1. Copie `apps.example.json` para `apps.json` e ajuste o endpoint, que deve ouvir em `127.0.0.1`.
2. Guarde o token do app no `.env`, na variável indicada em `token_env` (ex.: `APP_ACTION_TAREFAS_TOKEN`).
3. Use `npm run bridge -- prepare <app> <ação>` com os argumentos em JSON pelo stdin, confira a proposta e então rode `npm run bridge -- approve <id>`.

O adaptador do app recebe `{idempotency_key, action, args}` e deve validar o token e as permissões por conta própria. O bridge não aceita URL, comando ou credencial enviados pela API. Detalhes em [USO.md](USO.md).

## Segurança

- O servidor escuta só em `127.0.0.1` e recusa requisições com outro `Host` ou `Origin`. O chat do navegador usa cookie `HttpOnly` de sessão, obtido com um código de uso único.
- O `BRIDGE_TOKEN` e os tokens dos apps ficam no `.env`. Não são enviados ao navegador nem às CLIs.
- As CLIs recebem só variáveis do sistema, de perfil e de rede (proxy e certificados). Chaves de API e `ANTHROPIC_BASE_URL` ficam de fora.
- Em **Yolo**, ou em qualquer modo com acesso a arquivos, o agente pode ler o `.env`, que contém o `BRIDGE_TOKEN`. Com esse token, ele consegue chamar a API da ponte, inclusive as ações de app. Se você usa ações de app, mantenha o `apps.json` vazio enquanto estiver em Yolo.
- O modo "Solicitar aprovação" é um ponto de controle para ações indesejadas. Não é uma barreira contra um agente que tente burlar a própria ponte.
- A cobrança das CLIs segue sua conta. Com assinatura, o custo mostrado é uma estimativa equivalente à API, não uma cobrança.

## Solução de problemas

| Sintoma | Causa provável | O que fazer |
| --- | --- | --- |
| Codex responde com `401` ou "Could not parse your authentication token" | O login expirou, mesmo com `codex login status` mostrando *Logged in*. | Rode `codex logout` e depois `codex login`. |
| `claude_subscription_login_required` | O Claude Code não está logado com a conta claude.ai. | Rode `claude auth status` e entre de novo se necessário. |
| `agent_timeout` e o Claude não responde | Rede corporativa sem o proxy no ambiente da CLI. | Defina `HTTPS_PROXY` (e `NO_PROXY`/certificados, se houver) no ambiente que roda `npm start`. |
| `bridge_busy` | Já existe uma execução em andamento; a ponte atende uma por vez. | Aguarde a execução terminar ou ela atingir o tempo limite. |
| `effort_not_available` | O esforço escolhido não existe para o modelo. | Escolha outro esforço ou deixe em *Padrão da CLI*. |
| `agy_strict_profile_required` | `AGY_STRICT_PROFILE=1` sem o perfil estrito configurado. | Ajuste o `settings.json` do Antigravity (seção acima). |
| `cli_missing` | A CLI não foi encontrada no `PATH`. | Defina `CODEX_ENTRY`, `CLAUDE_ENTRY` ou `AGY_ENTRY`. |
| O chat fica em "Executando" por muito tempo | A CLI está trabalhando ou aguardando sua aprovação. | Veja a linha "Aguardando sua aprovação" e as ações na mensagem; cada ação mostra o tempo. |
| `BRIDGE_WORKDIR precisa ser uma pasta existente` | A pasta informada não existe. | Corrija o caminho no `.env`. |

## Testes

```powershell
npm test
```

A suíte cobre a API, o controle de acesso, os modos de execução, as aprovações, o progresso, os modelos e o comportamento dos processos. Os testes usam CLIs simuladas e não chamam provedores.

## Estrutura do projeto

| Arquivo | Função |
| --- | --- |
| `server.mjs` | Servidor HTTP: rotas da API, autenticação, execução e respostas. |
| `providers.mjs` | Chamadas às CLIs: argumentos por modo, leitura da saída, progresso e custo. |
| `models.mjs` | Catálogo de modelos e níveis de esforço por provedor. |
| `approvals.mjs` | Fila de aprovações do modo "Solicitar aprovação". |
| `approval-hook.mjs` | Hook `PreToolUse` do Claude Code que consulta a fila de aprovações. |
| `progress.mjs` | Registro ao vivo das ações e dos tokens da execução atual. |
| `browser-ui.mjs` | Sessão do navegador: login, cookie e código de uso único. |
| `app-actions.mjs` | Registro e execução das ações de app, com aprovação explícita. |
| `bridge.mjs` | Comandos de terminal (`npm run bridge`). |
| `setup.mjs` | Gera o `.env` com o token local. |
| `ui/` | Interface do chat (HTML, CSS e JavaScript). |
| `test.mjs` | Suíte de testes (`npm test`). |
| `USO.md` | Guia detalhado de uso, API e configuração. |

## Mais informações

- [USO.md](USO.md): detalhes de uso, API, modos, custo e riscos.
- Documentação oficial: [Codex](https://learn.chatgpt.com/docs/non-interactive-mode), [Claude Code](https://code.claude.com/docs/en/headless), [Antigravity](https://antigravity.google/docs/cli/headless/).
