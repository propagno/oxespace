# OxeChat · estabilidade no envio de mensagens

Referência de 24/12/2026, base 1.6.27 em `0fe5dcbd43139864dbc91add6adad3248dfb7779`. A worktree também contém a rodada de [recursos](oxechat-capacidade-1627.md). O teste de controle usou a interface anterior à correção nesta mesma worktree.

## Problema e decisão

O retorno de `thread:send` podia limpar a prévia antes da chegada da mensagem no histórico. O balão provisório ficava fora da lista virtual e a nota de entrega mudava a altura do balão salvo. Dois pedidos explícitos de rolagem ainda podiam tirar o leitor de uma resposta anterior.

O renderer agora apresenta a prévia na lista virtual e mantém a identidade React até a chegada de uma mensagem de usuário com ID novo e texto correspondente na mesma conversa. Os IDs persistidos e as chaves usadas para medir as linhas continuam canônicos. A prévia fica fora de busca, navegação e replay. Após a confirmação, as atualizações de streaming reutilizam o array de linhas. Uma falha descarta a prévia e mantém a recuperação do rascunho. Se o histórico ficar desatualizado por 10 s após o fim da ação, a prévia expira sem reenvio. Ainda não há ID de correlação de cliente para distinguir dois envios simultâneos de texto idêntico por clientes diferentes.

O envio de texto simples dispensa limpezas de coleções vazias. A leitura de confirmação é dispensada somente se a mensagem já chegou pela atualização da conversa selecionada. A indicação de envio não redimensiona o balão. Rejeições e entregas incertas conservam as ações. O status usa os marcos de despacho e aceite disponíveis mesmo sem evento de conexão. A preparação nativa já sobrepõe conexão e checkpoint depois das verificações aplicáveis. Esta correção se limita a estado e layout no renderer, sem mudança de protocolo, autorização, Git ou Rust.

## Reprodução

Windows 11 x64 10.0.26300, i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2. Build de produção, perfil temporário por execução, daemon Rust da 1.6.27, atualizador apontado para loopback, um worker e sem nova tentativa automática. Sem aquecimento adicional após a abertura da conversa. Use o caminho do daemon qualificado em `OXESPACE_RUST_PTY_DAEMON` e defina `OXESPACE_PTY_HOST=rust-daemon` e `OXESPACE_REQUIRE_RUST_DAEMON=1`.

```sh
npm run build
npx --no-install playwright test e2e/thread-jitter.spec.ts --workers=1 --retries=0
npx --no-install playwright test e2e/thread-jitter.spec.ts --workers=1 --retries=0 --grep "a sent prompt" --repeat-each=2
```

O teste cria 30 turnos com blocos de código, digita com intervalo de 20 ms, simula envio por IPC de 350 ms e mantém o histórico anterior por pelo menos 600 ms após a aparição do balão. Depois alterna a entrega de pendente para confirmada. Em um segundo envio mede a posição de uma linha de leitura após rolar 720 px para cima. O controle original cobriu apenas o primeiro envio. Os registros `send-frames` e `reading-anchor` trazem os valores por execução. A captura `sent.png` fica no diretório de resultados do Playwright.

| Cenário | p95 de input até rAF (ms) | Enter até balão (ms) | Quadros ausentes / observados | Variação vertical (px) | Leitura (px) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Controle EN escuro 1280×800 | 16 | 37 | 24 / 95 | 42,36 | — |
| EN escuro 1280×800 | 18 | 40 | 0 / 98 | 0,39 | 0 |
| PT-BR claro 1040×800 | 24 | 28 | 0 / 96 | 0,39 | 0 |
| EN escuro 1280×800 | 27 | 44 | 0 / 97 | 0,39 | 0 |
| PT-BR claro 1040×800 | 16 | 28 | 0 / 97 | 0,39 | 0 |
| EN escuro 1280×800 | 17 | 28 | 0 / 95 | 0,39 | 0 |
| PT-BR claro 1040×800 | 17 | 29 | 0 / 97 | 0,39 | 0 |

Cada repetição incluiu 45 eventos de entrada, entre eles a limpeza do campo. O rAF é uma aproximação anterior à pintura. As seis execuções preservaram o mesmo elemento, com um único despacho e um balão visível em cada quadro após a primeira aparição. O cenário separado de digitação multilinha e conclusão não perdeu o fim da conversa em 136 e 103 quadros, respectivamente.

Há evidência de estabilidade no cenário reproduzido. Uma única amostra de controle e a variação da máquina não permitem afirmar ganho de velocidade na digitação. Os testes usam eventos simulados e não medem tempo até o primeiro token, latência de rede ou recuperação após crash. Revalidar a candidata empacotada com provedores reais, anexos, históricos extensos e outros sistemas antes de generalizar os resultados. Reverter o conjunto de envio para restaurar a apresentação anterior, sem migração de dados.
