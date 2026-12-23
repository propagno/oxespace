# Experiência de um novo contribuidor

## Ensaio executado em 12/12/2026

Windows x64 já provisionado, Git, Node 22.22.2 e npm 10.9.7. Clone local independente com git clone --no-local --no-tags --no-checkout e checkout destacado 585f88d7522266339249a00b0f0dd56cfaf09975 em diretório temporário. Arquivos sujos do checkout original não entraram. O ensaio testa uma árvore limpa com toolchain e caches de usuário potencialmente disponíveis. Não reproduz uma VM zerada, o tempo de rede de um clone público ou ausência de credenciais prévias. Nenhum segredo fornecido pela auditoria.

| Etapa no clone | Resultado |
|---|---|
| npm ci --ignore-scripts --no-audit --no-fund | 897 pacotes em 272,6 s, cinco avisos deprecated. Optou-se por separar instalação e rebuild, como no composite da CI. |
| npm run typecheck | Código 0 nos dois projetos TypeScript. |
| npm rebuild electron e npm run rebuild:native:electron | Ambos passaram com Electron 44.10.0, win32-x64 e ABI 149. |
| npm run verify:native | Código 0, ABI 149 confirmada. |
| npm run test:electron -- tests/thread-adapter-conformance.test.ts tests/mcp-tools-contract.test.ts | 12/12 passaram em 8,52 s, dois arquivos. |
| npm run build | Código 0. Renderer entry 268/299 kB, CSS base 456/500 kB, boot 1.115/1.600 kB. Worker de thread abriu e renderizou sem document. Worker OxeQuery carregou drivers Postgres, MongoDB e SSH. |
| npm run test:e2e -- e2e/smoke-hub.spec.ts | 1/1 em 24,3 s. Electron abriu workspace, Tools, diagnósticos e diálogo MCP. Fechamento levou 12,64 s em uma observação. e2e/smoke-hub.spec.ts:9–26 usa mock nativo e banco temporário. Não prova PTY real, SQLite em operação ou autenticação de provider. |

Algumas verificações ocorreram em paralelo. Não somar tempos como duração total. Não foram executados lint completo, suíte integral, npm run dev interativo, empacotamento ou instalação. O teste gráfico exercitou a saída compilada. Checkout limpo antes do smoke. O resultado funcional vale para o commit destacado, não equivale a reconstrução byte a byte de uma release.

## Fricções e fluxo recomendado

1. README:92–160 diferencia conta de CLI, Docker, gh e uv. Incluir caminho sem conta para conhecer a interface. Conectar [arquitetura](../../ARCHITECTURE.md) ao primeiro teste. Não exigir Docker para edição de UI sem banco externo.
2. CONTRIBUTING:13–25 pede cinco comandos e toolchain C/C++. No Windows explicitar workload C++ e SDK desde o início. No Linux manter pacote de bibliotecas conforme distro, Xvfb para headless e clone no filesystem Linux em WSL (docs/DEVELOPMENT_GUIDE.md:18–109). Não declarar paridade em macOS.
3. package.json:42,46–48 usa o mesmo script no postinstall e no rebuild Electron indicado após npm ci. Confirmar em CI limpa se o segundo é dispensável antes de encurtar o guia. O guia na linha 16 fixa ABI 125, contrariada pelo ensaio. Gerar a versão ou orientar native:doctor. Falha de dependência opcional exige verificar nativos antes de diagnosticar UI.
4. Caminho público proposto após clone e cd — npm ci, npm run verify:native, npm run dev. Em erro rodar native:doctor e rebuild:native:electron. Validar edição no renderer e reinício de main/preload separadamente, registrar console e logs sanitizados. HMR e debugger NV. Para repetir o caminho efetivamente testado usar a tabela. Para testes com banco usar test:electron, evitando trocar a ABI por npm test. Build antes de E2E.
5. Escolher uma mudança limitada, testar unidade e smoke da área, conferir types e lint, abrir PR com evidências. Hoje o bloqueio de origem em ci.yml:172–235,1173 não é óbvio pelo guia. [Contrato sugerido](AI_CONTRIBUTION_CONTRACT.md) preserva a integração interna e permite Git puro. Um fork real continua pendente de validação.

## Graus de reprodução

Funcional demonstrado parcialmente no Windows. Builds herméticos não demonstrados, há downloads npm, Electron, toolchain, prebuilds e serviços externos. Determinismo de saída não verificado, nem igualdade byte a byte. Registrar imagem e versões exatas, locale, hora, entradas geradas, diretório, variáveis públicas permitidas, hashes e ferramentas nativas. Comparar duas builds sem cache, primeiro árvore de arquivos e payload extraído sem assinaturas, depois ordem, timestamps e caminhos embutidos em mapas. Separar timestamp criptográfico de diferenças do compilador. Não remover assinatura do produto para obter igualdade. Prioridade à equivalência funcional, rastreabilidade e comparação normalizada antes de isolamento integral.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
