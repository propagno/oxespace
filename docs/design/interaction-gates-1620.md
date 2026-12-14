# Contratos de interação para 1.6.20

Antes de alterar uma superfície, procurar uma composição em `src/ui` e seu uso no catálogo. Registrar no PR o componente reaproveitado, o estado mais restritivo, o mecanismo de recuperação e a evidência nos dois idiomas. Novas variantes exigem demonstrar por que as existentes falham. Manter avisos de custo, permissão e perda de dados visíveis na decisão.

| Contrato | Falha que impede integração | Cenário executável |
|---|---|---|
| UI-20-01 · Dialog, SettingRow e SegmentedControl | Ação primária cortada, seletor fora da tela ou rolagem lateral no formulário em 320 px. O corpo deve rolar independentemente das ações. | evolution.spec.ts · connection form, nos dois idiomas e em paisagem |
| UI-20-02 · Menu do painel | Setas alcançam ação desabilitada, Escape encerra dois níveis de uma vez ou o foco se perde. Manter nomes e controles de alto risco explícitos. | evolution.spec.ts · pane menu e brd16-menus.test.tsx |
| UI-20-03 · Conversas | Mudança de ordem mistura projetos, separa subagentes ou altera a seleção. Disponibilizar teclado e menu como alternativas ao arraste. Avisar se o armazenamento local falhar. | thread-sections-sidebar.test.tsx |
| UI-20-04 · Agentes | Solicitações pendentes escondidas no histórico, nome diferente na timeline ou instrução integral usada como título. Preservar a inspeção de detalhes. | thread-agent-roster.test.tsx e parallel-agents.test.ts |
| UI-20-05 · Channels | Falha de leitura parece lista vazia, criação eleva acesso sem escolha explícita ou rascunho aparece em outro canal. | channel-panel.test.tsx e evolution.spec.ts · channel setup |

## Verificação

1. Executar `npm run build` e `npx playwright test --config playwright.visual.config.ts evolution.spec.ts --workers=1 --update-snapshots=none`. As capturas anexas permitem revisar alinhamento e densidade. As asserções verificam geometria e interação.
2. Usar o job visual de `.github/workflows/validation.yml` para comparação de pixels e acessibilidade. Não regenerar referências para eliminar falhas. Em divergência, registrar commit, SO, imagem esperada, atual e diferença. Só aceitar nova referência após revisão humana.
3. Em mudanças nos componentes compartilhados, testar o tema claro e o escuro, texto ampliado, foco visível e o fluxo de cancelamento. Para toque real, validar teclado virtual, rotação, áreas seguras e retorno ao controle anterior. Registrar cenários não executados.
4. Ao revisar código gerado por agentes, solicitar o contrato aplicável por identificador e o teste correspondente. Rejeitar equivalentes locais de Button, Dialog, Menu ou SettingRow sem justificativa específica. Preservar tokens semânticos e a identidade Mandacaru.
