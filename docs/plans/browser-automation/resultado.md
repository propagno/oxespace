# Piloto do Browser · Windows

[Rodada com Playwright integrado](ondas-vscode.md) · [Decisões de arquitetura](README.md) · [Comparativo](comparativo.md) · [Roteiros pendentes](validacao.md)

**Automação habilitada por padrão.** A qualificação multiplataforma continua pendente. O piloto automatiza a revisão local de um vídeo. O cenário usa identidades de teste em Code e Chat, o registro de ferramentas do aplicativo e uma página de teste. Ele mede o contrato e a resposta do navegador. A escolha espontânea da ferramenta por Claude, Codex ou Antigravity continua sem ensaio real.

## Como reproduzir

Ao iniciar sem a variável `OXESPACE_BROWSER_AUTOMATION`, o Browser oferece as 17 ações originais, os quatro controles de mídia e mais seis ações de interação. O valor `1` equivale ao padrão. Com `media`, apenas os controles de mídia são adicionados. Com `0` ou `off`, o Browser volta às 17 ações originais. Reiniciar o processo e a sessão de ferramentas após mudar a variável. O acesso do agente continua separado dessa opção.

1. Em uma tarefa de revisão, consultar `oxespace_preview_interact` com `action=status`. Quando a aba estiver fechada, abrir o endereço solicitado com `oxespace_open_web_preview`. Respeitar situações de pausa, bloqueio e intervenção humana. Confirmar que o estado seja `ready` e a página esteja carregada.
2. Executar `inspect`. Obter `targetToken`, `url` e a referência do vídeo. Passar `url` em `expectedUrl` e uma `operationId` única a cada nova operação. Uma repetição de transporte conserva a chave da operação original.
3. Usar `mediaState`, `mediaPlay`, `mediaPause` e `mediaSeek` com `seconds`. Exigir `verified` e conferir o tempo observado antes de usar `oxespace_capture_web_preview` com o mesmo alvo. A captura comprova o quadro visível, sem validar som ou sincronismo.
4. Ao pausar, trocar de aba ou navegar, descartar as referências. Reinspecionar antes de continuar. Se o resultado for incerto, verificar o estado antes de considerar outro efeito. Ações externas de execução livre continuam sob as regras do respectivo servidor.

### Comandos de verificação no PowerShell

```powershell
npm run build
npm run test:electron -- --maxWorkers=1 browser- preview- web-preview a49-preview-grants background-jobs
$env:OXE_BROWSER_REFERENCE = 'msedge'
$env:OXE_BROWSER_PT = '1' # Chat em português e tema escuro, Code em inglês e tema claro
node node_modules/@playwright/test/cli.js test e2e/browser-automation.spec.ts --workers=1 --retries=0
$env:OXE_BROWSER_STRESS = '1'
node node_modules/@playwright/test/cli.js test e2e/browser-visibility-stress.spec.ts --workers=1 --retries=0
npm run bench:web-preview
```

## Evidências e limites

| Ensaio local | Resultado observado | Limite da evidência |
|---|---|---|
| V01 em Code e Chat e controle independente no Edge | Um vídeo de teste de 30 s com 900 quadros. Conferência em 2 s, 12,5 s e 27 s. Verifica eventos de reprodução, pausa e busca e cor dos quadros capturados. | Identidade simulada, sem conteúdo de conta. Capturas de janela feitas pelo renderer podem omitir a superfície nativa. |
| Troca de contexto e modal | 250 ciclos, 1.000 transições. p95 até a asserção de visibilidade de 238 ms para Chat, 331 ms para Code, 75 ms para o modal e 63 ms para a restauração. Máximo de 992 ms na ida para Chat. | A amostra inclui o tempo do Playwright e a espera pela asserção. Não mede o tempo por quadro nem exclui sobreposição transitória. O modal é sintético. |
| Quatro abas | Painel em 722 ms, p95 de abertura de 852 ms na amostra de quatro abas. 4 → 8 → 4 processos. Memória de trabalho de 640 → 1.078 → 648 MiB. | Ensaio curto de Windows. Não permite concluir estabilidade prolongada. |

A amostra de visibilidade e o ensaio de quatro abas antecedem a última melhoria de diagnóstico de disponibilidade. Os logs locais ficam em `dist/qa` e não devem ser distribuídos com dados de conversas.

## Regressão dirigida

A rodada final passou de uma vez com 252 testes em 27 suítes no runtime do Electron, após rodadas com limites de tempo excedidos e falha na inicialização de workers. Os três cenários V01 passaram juntos no Windows sem retentativas, incluindo controle por teclado com Enter e Espaço, Code em inglês no tema claro e Chat em português no tema escuro. A seleção de opção exigiu confirmação separada. A bateria de quatro cenários de regressão do Browser também passou em rodada anterior.

Typecheck, verificação dos contratos MCP, tamanho de arquivos e verificações dos guias passaram. O ESLint dos arquivos alterados reportou sete avisos e nenhum erro. O lint global e a suíte completa do repositório não foram executados.

O rótulo em português de pausa ocupava 200 px para 197 px disponíveis. No ensaio visual isolado no Electron, o rótulo curto do arquivo de tradução ocupou 118 px e ficou integralmente visível. Essa última mudança de texto foi conferida aplicando a tradução no painel carregado. O pacote gerado antes do ajuste ainda contém a frase longa.

## Verificação de distribuição

O build de produção e as verificações de bundle passaram. O pacote Windows x64 descompactado foi gerado localmente com Electron 44.12.2 sem assinatura e sem publicação. Foram reutilizados os binários nativos de uma build local. A verificação de distribuição Rust passou no empacotamento e em `npm run verify:packaged-native`. Os testes do Browser usaram o build com a infraestrutura de teste do Electron. Não validaram o instalador.

A referência do Edge ultrapassou o limite de 30 segundos numa rodada conjunta. A repetição isolada passou em 4,4 segundos. Os tempos do cenário não representam uma medida de desempenho comparável entre produtos.

## Escopo ainda em qualificação

- Medição visual do desktop por quadro, entradas simultâneas, pop-ups, seleção de arquivos, diálogos e autenticação manual em vários provedores.
- Comparação do adaptador de interação em Shadow DOM e frames, expansão da verificação de efeitos e dos testes de interrupção, recuperação e concorrência real.
- Regressão integral, Linux e macOS, atualização e reversão com perfis de teste. A coleta contínua de oito horas não foi reiniciada.
- A implementação isolada não altera a instalação do mantenedor. A publicação permanece fora deste ensaio.
