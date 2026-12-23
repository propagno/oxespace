# Distribuição, assinatura e atualização

[Base 585f88d75](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975). Para números de artefatos, histórico e ensaios de recuperação, consultar [release](RELEASE_ENGINEERING_AUDIT.md) e [matriz de plataformas](CROSS_PLATFORM_BUILD_MATRIX.md).

## Experiência e superfície de manutenção

|Mecanismo|Estado no fluxo oficial e custo incremental|
|---|---|
|GitHub Releases, NSIS EXE|Automatizado, instalação por usuário e atualização integrada. SmartScreen possível, sem assinatura conforme README:104. Prioridade em autenticação antes de adicionar canais|
|AppImage e DEB|Automatizados. Portabilidade depende de glibc e runtime gráfico. AppImage atualizável, DEB manual. Manter ambos enquanto houver demanda e validar sandbox|
|APK|Automatizado em estáveis, assinatura em ambiente isolado e sideload com checagem manual. Sem distribuição por loja demonstrada. Exige instrução clara de origem e identidade|
|npm|package.json:44–45 e .github/actions/package-electron/action.yml:45–63 empacotam com publicação desativada. Sem npm publish oficial identificado. Avaliar somente para CLI ou bridge independente, com testes de consumidor e publicação confiável|
|Winget, Scoop, Chocolatey e MSI|Sem entrega oficial demonstrada. Catálogos exigem atualização de manifesto e hashes por versão. Priorizar Winget se houver demanda Windows após assinatura. MSI adiciona outro ciclo de instalação e suporte corporativo|
|RPM, AUR, Flatpak e Snap|Sem entrega oficial demonstrada. RPM exige dependências e testes de outra família, AUR requer mantenedor, sandboxes de Flatpak/Snap exigem validar PTY, filesystem, processos e CLIs do host. Não ampliar agora|
|Homebrew, DMG e PKG|Sem distribuição própria demonstrada. Canal macOS depende de build, runner, assinatura, notarização, testes e mantenedor. Homebrew também pode distribuir em Linux, sem necessidade provada|
|Play Store, App Store|Sem pipeline demonstrado. Avaliar custos, política de privacidade e continuidade de chave se Android ganhar demanda de loja. iOS fora do produto documentado|

A lista se limita ao repositório e assets oficiais. Não exclui pacotes comunitários. A configuração em electron-builder.yml:164–256 suporta hoje NSIS, AppImage e DEB. Capacidade potencial do empacotador não demonstra operação de outro destino.

## Caminho efetivo do cliente

Em [electron/main/updater.ts](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/electron/main/updater.ts) e electron-builder.yml:9–14, o provedor é GitHub. package.json:82,138 declara electron-updater ^6.8.11 e electron-builder ^26.18.0.

1. Linhas 23–70,101–130 e 192–216. Intervalo de seis horas. Sem pacote ou em Linux sem APPIMAGE, consulta manual pela API latest ou pelas 20 releases mais recentes, exclui drafts e compara versões. A lista limitada pode omitir beta antiga. O modo manual não substitui o instalador.
2. Linhas 109–125,164–189. Prévia começa em beta. As demais começam estáveis. auto baixa e instala ao sair, notify pede ação e off ou fixação suprimem verificações periódicas e automatismos. A fixação ainda permite consulta manual. allowDowngrade volta a false após definir canal. Um feed loopback de smoke é somente leitura.
3. Linhas 218–264,275–352. No instalável, a biblioteca faz busca e download, o aplicativo expõe estado, progresso, erro, instalação e reinício. O comentário em 253–254 transfere confirmação ao renderer antes de contornar o bloqueio de fechamento. Testar também saída normal, outro chamador IPC e múltiplas janelas com sessões em andamento. Falha de leitura do JSON de preferências retorna ao padrão auto (129–130), risco de reativar updates sem intenção. Preferir fallback notify com aviso em caso de corrupção.
4. A release verifica SHA-512 do caminho principal antes de publicar. Os YAML observados de v1.6.18 contêm versão, files, path, hash e releaseDate, sem assinatura incorporada visível. As datas de geração de Windows e Linux diferem. [A documentação da biblioteca](https://www.electron.build/docs/features/auto-update/) descreve controles de atualização. A presença desses controles nas versões fixadas e sua execução real em cada plataforma precisam de ensaio. A aplicação não exige explicitamente a validação da attestação GitHub pelo cliente neste caminho.

## Fronteiras de confiança e custo

**P1.** Um hash confiável detecta corrupção. Um binário e seu hash substituídos conjuntamente na mesma origem exigem autenticação independente. A lista desktop atestada ajuda quem verifica a procedência. Não há prova de comprometimento nem de que forks possam escrever no feed. A assinatura de commit autentica a alteração, a de tag vincula a referência, a de binário identifica o editor e a de manifesto vincula versão, canal e bytes autorizados. Tratar cada uma separadamente.

- Antes de expandir distribuição automática, comprovar em fixture isolada que manifesto adulterado, expirado, repetido ou de canal errado e payload com identidade trocada falham antes da instalação. Avaliar suporte nativo da versão travada a metadados assinados e rotação, ou validação da lista atestada vinculada ao repositório, workflow e SHA aprovados. Se a garantia faltar, oferecer modo de notificação e instrução de verificação, inclusive para a primeira versão que instala a raiz de confiança. Mudança do padrão exige decisão de produto.
- Windows precisa avaliar [assinatura compatível com electron-builder](https://www.electron.build/docs/features/code-signing/code-signing-win/) para app e instalador, com timestamp, editor esperado e verificação em máquina limpa. Comparar certificado com guarda protegida e [serviço gerenciado por volume](https://azure.microsoft.com/en-us/pricing/details/artifact-signing/), incluindo elegibilidade geográfica, custódia e renovação. Cotação local e orçamento NV. A alternativa imediata é verificar atestação e digest sem nova contratação, com a limitação de não conferir identidade Authenticode.
- Linux deve manter procedência verificável e validação dos metadados, com assinatura de repositório se criar APT no futuro. macOS exigiria [Developer ID](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) e [notarização](https://developer.apple.com/documentation/notaryapi). A [adesão Apple](https://developer.apple.com/help/account/membership/program-enrollment) indica US$ 99 anuais sujeitos a condições locais, além de runners e manutenção. Adiar.
- Android usa zipalign, apksigner e verificação de esquema v2 ou v3 em release.yml:549–591. mobile/android/RELEASING.md:19–52,87–96 orienta backup e comparação do certificado. Não verificar apenas se alguma assinatura é válida. Comparar a impressão com referência aprovada antes de publicar. Inventário de expiração, cópia recuperável e isolamento real de credenciais são NV. Testar restauração em ambiente segregado sem revelar material e validar [continuidade da assinatura Android](https://developer.android.com/studio/publish/app-signing) em aparelhos antigos antes de rotacionar. Designar titular e suplente, alertas a 90, 60 e 30 dias, ensaio e registro de revogação.

## Recuperação verificável

electron/main/db/index.ts:16–18,94–101,132–162 recusa banco mais novo e faz backup pré-migração com integrity_check e user_version, mantendo três cópias. Não assumir que esse backup contém preferências, chaves, sessões externas ou alterações posteriores.

|Falha simulada|Resposta esperada e evidência|
|---|---|
|Perda de rede ou disco cheio|Interromper antes da troca, preservar executável e dados, validar novamente cache e digest ao retomar. Registrar estado final sem caminhos privados|
|Sessão ativa ou rascunho|Cancelar saída, confirmar processo vivo e edição intacta. Reabrir após aceite e comparar perfil e trabalho persistido|
|Falha após migração|Parar escrita e preservar banco atual e respectivos arquivos WAL em cópia consistente. Restaurar cópia verificada em perfil separado, comparar dados e versão antes de qualquer troca. Preferir correção adiante se houver gravações posteriores|
|Atualização inválida ou comprometida|Pausar canal, alertar usuários para desativar automação, confirmar última versão confiável por meio independente e preparar patch superior. Ensaiar recusa de downgrade e publicação de aviso. Uma pausa remota garantida nos clientes instalados permanece NV|

A liberação exige testes do caminho real de download e reinstalação com identidade de teste em VM isolada. A [matriz](CROSS_PLATFORM_BUILD_MATRIX.md) separa esses testes dos ensaios de troca de pacotes já existentes.
