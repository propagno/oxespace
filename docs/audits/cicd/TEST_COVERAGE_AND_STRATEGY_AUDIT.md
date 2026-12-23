# Cobertura e estratégia de testes

[Base imutável](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975/tests) · 1.6.14. Inspeção estática, censo de caminhos e indicadores textuais. Executei o seletor de E2E isoladamente com entradas sintéticas. Não executei suítes nem medi duração, cobertura real, repetibilidade, custo ou taxa de flake nesta análise. Ver [telemetria](CI_PERFORMANCE_AND_COST_ANALYSIS.md) para runs históricos.

## Censo reproduzível

Use `git ls-tree -r --name-only 585f88d`, aplique as expressões abaixo e agrupe pela primeira pasta sob cada raiz. Contagens são de arquivos candidatos, sem inferir quantos casos passaram. Categorias semânticas se sobrepõem.

|Universo|Censo e seleção|
|---|---|
|`^tests/.*\.(test\|spec)\.tsx?$`|1.500. unit 399, raiz 327, oxe152 283, integration 216, acceptance 208, ui 41, oxe160 10, i18n 6, live 6, design 2 e oxe153 2. Node separa .ts de .tsx e lista TS de UI em jsdom, vitest.config.ts:13–24,137–154. Inclui 65 nomes com native.test.|
|`^e2e/.*\.spec\.tsx?$`|283. Raiz 131, polish 77, acceptance 51, visual 9, oxc-f5 5, perf 3, release 2, brand, code, oxc, oxe152-hml2 e oxe152-p0 com 1 cada. 210 arquivos em e2e/visual/__screenshots__. Não somar imagens a testes.|
|Outros JS/TS|3 .bench.ts em tests/bench (hotpaths, services, thread-history), perf-gate/boot-probe.spec.ts separado. Playwright padrão exclui ferramentas, desempenho, visual, marca, pacotes e aceite por playwright.config.ts:20–42. Configurações próprias em playwright.{tools,visual,brand,acceptance}.config.ts:10–24.|
|Rust|404 linhas com `#[(tokio::)?test` considerando o colchete literal, em 102 de 115 arquivos .rs. Cargo test workspace via package.json:19–20 e action build-oxespace:69–70.|
|Android|133 arquivos Kotlin em src/test ou src/androidTest. 571 linhas @Test em 125 arquivos de mobile. 220 arquivos em app/src/test/snapshots. android.yml:56–82,107–110,149–199 combina lint, Paparazzi, protocolo, build e instrumentação condicional. Uma imagem ausente pode gerar aviso sem teste. Exigir relatório XML não vazio para plataforma anunciada.|
|Duplicação|Agrupando hashes Git de arquivos .test/.spec TS/TSX em tests e e2e não encontrei pares idênticos. Isso não exclui casos semanticamente duplicados. A interseção entre aceite, smoke e snapshots é legítima quando os oráculos diferem.|

## Qualidade observada

- **Comportamento e efeitos**. tests/thread-event-reducer.test.ts:39–69 verifica estados de tool, fila, interrupção e pedidos cancelados. A ordem exata de efeitos pode proteger transações, mas também torna refactors caros. Verificar também o que o usuário observa após recarregar o histórico.
- **Contratos e segurança**. tests/mcp-tools-contract.test.ts:15–98 testa nomes de canais, grupos, controle humano e preload. As expressões sobre nomes em 46 e 86 não provam que um handler indireto rejeita uma escrita. Complementar com requisições ao servidor sintético sem autoridade e confirmar estado inalterado. tests/integration/thread-mcp-budget.test.ts:21–48,84–122 mede exposição por função, custo e exclusões por provider.
- **Interface**. tests/ui/oxe463-oxechat-timeline-structural.test.tsx:1–22 combina RTL e leitura de CSS. Validar o layout calculado e a navegação por teclado além da estrutura. e2e/brand/brand-conformance.spec.ts:395–398 separa pending de enforced. e2e/visual/a11y-surfaces.spec.ts:13–18,47–54 trata axe e superfícies. Não inferir conformidade geral de acessibilidade. [Visual](https://github.com/propagno/oxespace/blob/585f88d/.github/workflows/visual.yml#L7-L25) informa diferenças de pixels. O gate agregado de CI não exige esse job externo.
- **Instalação e recuperação**. ci.yml:646–682,1082–1097 exercita ABI Electron, árvore de processos e pacote. tests/integration/upgrade-rehearsal.native.test.ts:149–263 valida valores, linhas, backup, idempotência, recusa de schema futuro, restauração e até mutações de controle. Excelente padrão a preservar. P1 de cobertura temporal. A linha 34 usa v1.3.3 por padrão e ci.yml:405,665 exige tag sem definir OXESPACE_UPGRADE_FROM. Conservar esta âncora e acrescentar última estável efetivamente publicada, banco ativo, interrupção e restauração por instalador. Teste de schema não comprova atualização do sistema inteiro.
- **Determinismo**. Em `git grep -n -E` sobre HEAD e pathspecs `tests/*.test.*`, `e2e/*.spec.*`, encontrei 105 linhas em 79 arquivos com it/test/describe seguido de skip, skipIf, todo, only, fixme ou runIf. Zero .only, um .todo (tests/unit/token-bridge.test.ts:161). Há condições legítimas de plataforma e rede em e2e/acceptance/B9.2-458-unused-pairing.spec.ts:51–54. Foram 293 linhas waitForTimeout( em 93 arquivos, 1.017 com vi.mock/spyOn/useFakeTimers em 420 arquivos e 819 com readFileSync em 440. Inclui comentários e fixtures. Não são provas de instabilidade. Substituir esperas temporais de sincronização por eventos, manter janelas de medição intencionais, registrar tentativas reais e exigir responsável e vencimento para quarentenas.
- **Isolamento**. vitest.config.ts:7–11 limpa ambiente da aplicação, tests/fixtures inclui servidor MCP falso, snapshot de tokens e VPN de três sistemas. Os seis arquivos em tests/live incluem conversas externas e bancos. Separar probes dependentes de instalação, rede ou conta de fixtures herméticas de PR. Não transmitir perfis ou credenciais em traces.
- **Cobertura**. [vitest.config.ts:119–154](https://github.com/propagno/oxespace/blob/585f88d/vitest.config.ts#L119-L154) permite uma repetição em CI. V8 cobre src, electron/main e shared TS, exclui vendor e declarações. Pisos globais de linhas, funções e statements 35%, branches 25%. Renderer 64/52/60/55% na mesma ordem. Shards suspendem pisos e o merge os aplica por SO (ci.yml:412–473). OxeQuery/OxePod usa 60% nas quatro medidas via package.json:30 e ci.yml:679–682. Não se estende a preload, CLI CJS, mobile ou daemon. Adotar regressão por módulo e branch crítica, com comparação entre amostras equivalentes.

## Experimento de seleção

Após verificar ausência de diff do script, passei cada caminho isolado por stdin para `node scripts/related-e2e.mjs --stdin --json`. Resultados reproduzíveis em 585f88d.

|Entrada|Smoke|Aceite|Consequência|
|---|---|---|---|
|resources/mcp-bridge/oxespace-mcp.cjs|vazio|vazio|O bridge pode mudar sem smoke impactado.|
|electron/main/mcp-internal/tool-registry.ts|smoke-hub e workspace|vazio|Fallback genérico sem indicação explícita de MCP.|
|docs/ARCHITECTURE.md|vazio|vazio|Esperado para documentação passiva.|

[Seletor](https://github.com/propagno/oxespace/blob/585f88d/scripts/related-e2e.mjs#L169-L224) faz fallback em src, electron e shared e limita a 15 smoke e 4 acceptance (linhas 17–18). [CI](https://github.com/propagno/oxespace/blob/585f88d/.github/workflows/ci.yml#L554-L615) permite sucesso com plano vazio. Isso não salta Vitest. Para recursos executáveis, nunca permitir plano vazio sem justificativa verificável. Proteger testes diretamente modificados contra truncamento, dividir excesso em shards e testar renomeação, exclusão, diffs mistos e classificação desconhecida.

## Contratos a tornar executáveis

Documentos locais fora de HEAD são propostas. Leitura cruzada de docs/audits/agent-execution-timeline/LIFECYCLE_SPECIFICATION.md:7–13, mcp/MCP_PROTOCOL_COMPLIANCE_MATRIX.md:3–17 e visual-ux/AI_UI_IMPLEMENTATION_CONTRACT.md:3–19. Não foram executados scripts desses diretórios.

|Fronteira e evidência atual|Automação proposta e prova negativa|Decisão humana|
|---|---|---|
|Evento e lifecycle. tests/thread-event-envelope.test.ts:5–28 e thread-event-reducer.test.ts:39–69|Versionar fixtures e decoder da última estável. Permutar duplicatas, lacunas, eventos tardios, cancelamento e reconexão. Exigir identidade por dono, geração e sequência, terminal absorvente, replay sem efeitos e estado idêntico para repetição. Inserir evento de outra geração e confirmar que nada muda.|Semântica de Unknown, compatibilidade e descontinuação.|
|Providers e apresentação. tests/thread-adapter-conformance.test.ts:10–12 cobre Codex e Claude neste harness. tests/thread-timeline-model.test.ts:8–52 verifica grupos, ordem e viewport.|Derivar lista de adapters do registro, exigir declaração de capacidade ou recusa explícita. Reproduzir traces sanitizados por versão, comparar grupos, ordem, replay e ações pendentes. Incluir Antigravity conforme capacidades.|Legibilidade, agrupamento semântico e fidelidade entre providers.|
|MCP. resources/mcp-bridge/oxespace-mcp.cjs:56,222–272 declara 2025-06-18. tool-registry.ts:16–39 agrega descritores.|Extrair nomes, schemas, papéis, escopos e orçamento do registry. Validar unicidade e exemplos, comparar com versão publicada, exercício stdio e RPC com cliente antigo e atual, initialize, list, call, erro, cancelamento quando suportado e revogação. Remover campo ou ampliar permissão deve exigir decisão explícita. Gerar tabela pública da mesma extração.|Nova tool, granularidade, risco de efeitos, privilégio e custo tolerável.|
|Design System e constituição visual. eslint.config.js:42–51, testes de marca e axe acima.|Validar tokens gerados, contraste, foco, truncamento, densidades, temas, larguras compactas, PT-BR/EN e controles nos dois SO. Induzir falta de nome acessível e regressão de token. Não atualizar golden e aprovar automaticamente no mesmo ato.|Hierarquia, voz regional, qualidade do texto e revisão de screenshots.|

Priorizar Q04, Q06 e Q11 da [matriz](CI_QUALITY_GATE_MATRIX.md). Medir por 30 dias testes executados, pulados e recuperados no retry por plataforma e razões dos planos vazios. Primeiro tornar visível, depois bloquear novos desvios comprovados.
