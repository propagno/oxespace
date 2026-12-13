# Licenciamento e conformidade

[LICENSE](../../../LICENSE) e package.json:5 declaram MIT. O titular concede uso, modificação e redistribuição sob as condições do texto, entre elas conservar avisos aplicáveis. Isso não concede automaticamente direitos sobre marcas ou componentes de terceiros. Esta triagem orienta diligência e não substitui parecer jurídico.

| Material e evidência | Decisão para a distribuição |
|---|---|
| [Minimal, MIT de Steph Ango](https://github.com/kepano/obsidian-minimal/blob/6d260b4e0ce60e9563b2d9a268310b88934d0384/LICENSE), docs/design/brand.md:1–10, src/design/tokens/{palette,schemes,schemeIds}.ts:1–6 e css.ts:101 | Há referência expressa às paletas e esquemas oficiais. Comparar histórico de importação, seleções e transformações com a revisão upstream efetiva. Se houve cópia substancial incluir copyright e texto MIT nos fontes e pacotes. Para inspiração puramente estética registrar autoria. Não inferir violação pela aparência. |
| [NOTICE](../../../NOTICE) 1–14, resources/agent-detection, manifest.ts e agent-state.service.ts | Manifests e port de herdr declarados. Preservar licença, atribuições e indicação de mudanças, verificar NOTICE upstream e redistribuição na imagem instalada conforme [Apache 2.0 §4](https://www.apache.org/licenses/LICENSE-2.0). Manter identidade MIT do código próprio. |
| Inter e IBM Plex Mono, mobile/android/app/src/main/assets/licenses e res/font, pacotes @fontsource | Dois registros OFL-1.1 no lock, textos Android presentes. Conferir arquivos de licença no desktop e restrições sobre nomes reservados se modificar fontes, segundo [OFL](https://openfontlicense.org/open-font-license-official-text/). |
| lucide-react, simple-icons, mascotes, Ramo, screenshots e marcas de provedores | Catalogar arquivo, autor, permissão, licença, modificações e política de marca. Validar consentimento e ausência de dados nas capturas. Não presumir endosso de Obsidian nem de provedores. |
| THIRD_PARTY_NOTICES.md:1–6, scripts/bundled-dependencies.mjs:191–212, electron-builder.yml:175–176,222–223 | Geração, lista permitida e verificação do worker OxeQuery são úteis. Estender verificação aos recursos e módulos dentro e fora do ASAR, APK e sidecars. Validar avisos extraídos do instalador e não apenas na árvore. |

Das 968 entradas npm, 765 declaram MIT, 35 Apache-2.0, 15 MPL-2.0, uma alternativa MPL ou Apache, elkjs oferece EPL-2.0 ou GPL-3.0-or-later e caniuse-lite CC-BY-4.0. Sem license no lock para buildcheck, cpu-features, khroma e ssh2. Ausência desse campo não significa ausência de licença. Conferir tarball exato e alcance de distribuição antes de avaliar compatibilidade. Encaminhar a especialista escolha de licença alternativa, arquivos MPL modificados, autoria de arte gerada, marcas, cópia de esquema e qualquer componente sem autorização clara. Sem evidência suficiente para atestar compatibilidade global.

Adotar declaração de direito de contribuição no PR, identificadores SPDX em novos componentes vendorizados e trilha de origem. DCO se aumentar a necessidade de comprovar autoria. CLA exigiria razão concreta como relicenciamento. Avaliar REUSE quando houver inventário completo, sem impor migração de cabeçalhos agora. Nenhuma troca de licença proposta.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
