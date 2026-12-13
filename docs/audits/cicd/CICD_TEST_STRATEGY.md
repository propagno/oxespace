# Plano de validação de CI e distribuição

45 ensaios propostos. Nenhuma publicação real. Cada linha herda as restrições, etapas e verificações do fluxo e o gate Q da [matriz](CI_QUALITY_GATE_MATRIX.md). Iniciar de baseline verde e fixtures versionadas. Registrar SHA, SO, comando, saída sanitizada, tempos, tentativa, resultado e links dos artefatos em cada ensaio. Repetir controle positivo depois de remover a perturbação. Falha do ensaio se o critério for falso, se artefato esperado faltar ou se a restrição for violada. Bloqueio esperado em teste negativo vale como sucesso apenas se ocorrer pelo motivo previsto. Ambiente indisponível é inconclusivo.

- DX usa clone descartável sem conta privada. PR avalia seleção da base e CI result em runner efêmero, leitura apenas. MAIN recalcula o merge e roda suíte integral sem publicar.
- BUILD gera pacotes isolados sem segredos. SIGN usa identidades efêmeras em ambiente isolado, confere assinatura, hash e identidade. REL executa plano, BUILD, SIGN, verificação e promoção em registry falso, acesso externo de escrita bloqueado.
- VM usa snapshots, dados sintéticos e endpoint local. INC simula resposta sem revogar credenciais reais nem enviar mensagens. MOB usa emulador sem dispositivo pessoal. SCH usa relógio virtual, retenção curta e escrita somente em log de teste.

| ID | Cenário | Pré-condição | Gatilho e entrada | Fluxo | Gate | Artefato | Resultado e aceite |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T01 | Clone limpo | VM Windows e Ubuntu, Git vazio | Clonar sem tags e destacar 585f88d | DX | Q02 | rev-parse e status | SHA íntegro e árvore limpa |
| T02 | Primeiro uso | Perfil sem CLI autenticada, Node 22 e compilador | Seguir guia, iniciar dev e abrir PTY | DX | Q03 | tempo e log sanitizado | Interface, PTY e DB disponíveis sem conta privada |
| T03 | Build local | Node, Electron e ABI preparados | npm run build duas vezes em clones novos | DX | Q08 | inventário out e hashes normalizados | Bundle dentro do limite e diferenças explicadas |
| T04 | Testes locais | DB temporária e rebuild Electron | npm run test:electron e teste com falha controlada | DX | Q03 | relatório Vitest | Caso correto passa e mutante retorna erro |
| T05 | Fork | Fork de laboratório sem Jira | Abrir PR fix com teste e sem trailers | PR | Q01 | resumo de permissões | Fluxo Git convencional conclui sem segredo |
| T06 | Documentação | Base verde, somente guia | Alterar link local para destino ausente e depois corrigir | PR | Q02 | relatório de links e seleção | Bloqueia link inválido e dispensa build após correção |
| T07 | Frontend | Baselines de tela congelados | Editar seletor de modelo e navegar por teclado nos dois temas | PR | Q05 | capturas e árvore acessível | Sem perda de foco ou corte em janela estreita |
| T08 | MCP | Servidor local e cliente simulado | Alterar apenas resources/mcp-bridge/oxespace-mcp.cjs | PR | Q04 | lista de specs e transcript | Executa handshake e chamada permitida e rejeita chamada negada |
| T09 | Provider | Gravações sanitizadas dos três adapters | Reproduzir turno com cancelamento e erro | PR | Q06 | eventos canônicos | Uma terminação por turno e ordem estável |
| T10 | Arquitetura | Regra de imports aprovada | Introduzir import renderer para main em fixture | PR | Q06 | grafo e parecer | Bloqueia aresta e exige ADR para mudar regra |
| T11 | Teste vermelho | Suíte conhecida verde | Inverter uma asserção unitária | PR | Q03 | JUnit e CI result | Merge bloqueado inclusive se downstream for skipped |
| T12 | Vulnerabilidade | Feed simulado com advisory alto | Adicionar pacote fictício sinalizado ao lock de teste | PR | Q07 | diff e advisory | Bloqueia sem executar pacote nem aceitar exceção expirada |
| T13 | Segredo | Scanner de laboratório e valor canário sem validade | Submeter fixture sintética reconhecida pelo scanner | PR | Q07 | achado redigido | Impede integração sem ecoar o valor |
| T14 | Dependência incompatível | ABI esperada registrada | Trocar versão simulada do módulo PTY | PR | Q04 | native doctor e erro | Falha explícita antes de aceitar modo degradado |
| T15 | Regressão visual | Fonte e viewport fixos | Modificar token de contraste abaixo do piso | PR | Q05 | diff por tema | Bloqueia contraste e requer aceite de baseline alterada |
| T16 | Quebra pública | Consumidor N−1 preservado | Remover campo obrigatório sem migração | PR | Q06 | diff de contrato | Recusa sem major e plano de transição |
| T17 | Código não confiável | Fork com runner efêmero | Rodar sentinela que só verifica escopos declarados | PR | Q07 | lista de capacidades | Sem escrita privilegiada ou cache consumido pelo publicador |
| T18 | PRs concorrentes | Dois PRs partem do mesmo SHA | Integrar A e tentar concluir B com resultado antigo | MAIN | Q01 | par de SHAs | B exige nova validação contra A |
| T19 | Merge | Main simulada com PR aprovado | Enviar merge no repositório descartável | MAIN | Q10 | relatório integral e perf | SHA integrado passa E2E e respeita orçamento |
| T20 | Matriz | Runners Windows e Linux x64 novos | Empacotar EXE, AppImage e deb do mesmo SHA | BUILD | Q08 | pacotes de teste e logs | Todos abrem PTY, IPC e SQLite |
| T21 | Stable | Plano com Android e desktop aprovado | Simular tag v2.0.0 em origem protegida | REL | Q08 | draft, SBOM e índice | Conjunto completo confere antes de ficar visível |
| T22 | Beta | Opt-in e feed isolado | Simular v2.0.0-beta.1 e sufixo inesperado | REL | Q08 | índice de prévia | Prévia só no canal correto e sufixo estranho recusado |
| T23 | Nightly opcional | Agenda de laboratório, sem canal público | Avançar dois ciclos, suprimir o segundo | SCH | Q10 | diagnóstico e alerta | Detecta silêncio e não altera stable |
| T24 | Falha de plataforma | Plano completo | Simular falha do empacotador Linux | BUILD | Q08 | logs e estado do draft | Nenhum ativo público mesmo com Windows verde |
| T25 | Assinatura | Certificado de teste expirado | Tentar finalizar pacote com identidade inválida | SIGN | Q07 | resultado do verificador | Recusa promoção sem fallback silencioso |
| T26 | Falha de publicação | Servidor falso interrompe upload após primeiro arquivo | Enviar candidato aprovado | REL | Q08 | registro parcial privado | Versão não se torna visível |
| T27 | Retry | Draft parcial com hash correto | Repetir mesmo run lógico após timeout | REL | Q08 | inventário antes e depois | Completa apenas ausentes e não recompila |
| T28 | Duplicidade | Versão já visível | Repetir com hash igual e depois divergente | REL | Q08 | decisão por arquivo | Idêntico não altera estado e divergente bloqueia |
| T29 | Integridade | Índice assinado em teste | Alterar um byte e repetir com identidade de outro repo | SIGN | Q07 | digest e veredito | Ambos recusados e original aceito |
| T30 | Instalação | VM sem OxeSpace e usuário padrão | Instalar, abrir, fechar e remover cada formato | VM | Q08 | árvore antes e depois | Atalhos e processos limpos, dados conforme opção |
| T31 | Update | Stable anterior e sessão ativa | Servir feed válido, expirado e downgrade | VM | Q11 | histórico do cliente | Só aceita versão superior autenticada e aguarda consentimento |
| T32 | Migração | Banco da última stable com dados sentinela | Aplicar versão candidata e reabrir duas vezes | VM | Q11 | backup e contagens | Sem perda e sem repetir migração |
| T33 | Interrupção | Snapshot anterior e manifesto válido | Interromper download e depois escrita em cópia descartável | VM | Q11 | journal e restauração | Reabre versão compatível e recupera sentinelas |
| T34 | Hotfix | Tag boa e falha reproduzida | Criar patch simulado e reintegrar à main de laboratório | REL | Q11 | teste, notas e SHA | Patch novo passa gates e correção permanece em main |
| T35 | Comprometimento | Exercício com chave fictícia e canal falso | Marcar digest como revogado e suspender feed | INC | Q07 | linha temporal e aviso simulado | Cliente recusa ativo e nova confiança exige validação independente |
| T36 | Dependabot | Lock de teste com patch e major nativo | Abrir PRs simulados de bot | PR | Q07 | diff, licenças e testes | Patch triado sem Jira e major exige owner |
| T37 | Workflow privilegiado | Política confiável na base | Propor permissão extra e alteração do próprio gate | PR | Q01 | diff e decisão externa | Recusa automática até revisão especializada |
| T38 | IA | Mesmo bug em dois PRs equivalentes | Marcar um como assistido e repetir checks | PR | Q03 | matriz e reprodução | Mesmo resultado e responsável humano identificado |
| T39 | Contrato MCP | Snapshot anterior de tools e cliente antigo | Mudar nome, escopo e limite de contexto | PR | Q06 | schema e teste de autorização | Detecta quebra e mantém negação e orçamento |
| T40 | Evento canônico | Replay histórico com duplicata e fora de ordem | Adicionar variante e repetir replay duas vezes | PR | Q06 | estado serializado e apresentação | Sem duplicar, perder ordem ou mudar agrupamento aceito |
| T41 | Design System | Tokens e golden aprovados | Alterar token sem regenerar e testar PT e EN | PR | Q05 | diff de tokens, a11y e imagens | Rejeita deriva e exige revisão de mudança intencional |
| T42 | Mobile | Emulador suportado e keystore descartável | Executar lint, unit, Paparazzi, instrumentação e smoke minificado | MOB | Q09 | APK de teste e relatórios | TLS, pairing e armazenamento passam, imagem ausente fica inconclusiva |
| T43 | Rotação | Par de chaves de teste e operador suplente | Trocar identidade e invalidar antiga em sandbox | SIGN | Q07 | fingerprints e registro de aprovação | Nova chave validada e antiga rejeitada para novas versões |
| T44 | Reconstrução | Tag congelada e inventário de toolchain | Repetir em dois runners frios sem assinar | BUILD | Q08 | comparação por arquivo | Mesmo código e comportamento, toda diferença justificada |
| T45 | Independência | Somente runner e segundo operador de teste | Simular promoção completa sem workstation do fundador | REL | Q08 | trilha de approvals e catálogo | Todos os digests verificáveis e nenhum caminho privado exigido |

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
