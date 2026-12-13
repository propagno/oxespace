const fs=require('node:fs'), ts=require('typescript')
const tools=require('./extract.cjs')
const home='electron/main/mcp-internal/'
const bridge=fs.readFileSync('resources/mcp-bridge/oxespace-mcp.cjs','utf8')
const retry=new Set(bridge.split('const READ_ONLY_TOOLS = new Set([')[1].split('])')[0].match(/oxespace_\w+/g))
const files=fs.readdirSync(home).filter(f=>f.endsWith('.ts'))
const sources=Object.fromEntries(files.map(f=>[f,fs.readFileSync(home+f,'utf8')]))
const domains={}
for(const [file,source] of Object.entries(sources)){
 const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true)
 const loc=node=>ast.getLineAndCharacterOfPosition(node.getStart()).line+1
 const visit=node=>{
  if(ts.isCallExpression(node)&&node.expression.getText()==='domainTool'){
    const [name,,body]=node.arguments
    domains[name.text]={file,line:loc(node),actions:body.properties.map(prop=>{
      const get=k=>prop.initializer.properties.find(p=>p.name.getText()===k)?.initializer
      const run=get('run')
      return {name:prop.name.getText(),line:loc(run),level:get('level').text,required:get('required')?.getText()||'—',access:get('requiredAccess')?.getText(),approval:get('confirm')?loc(get('confirm')):null}
    })}
  }
  ts.forEachChild(node,visit)
 }
 visit(ast)
}
// Analyst observations keyed by suffix. UI is the nearest feature, not an equivalence certificate.
const info={}
function group(ui,svc,policy,rows){
 for(const line of rows.trim().split('\n')){
  const [suffix,cls,risk,hook,op,permission=policy]=line.split('|')
  if(info[suffix]||!op)throw Error(line)
  info[suffix]={ui,svc,permission,cls,risk,hook,op}
 }
}
group('MCP / contexto','ToolRegistry','E',`
capabilities|RF|1|tool-registry:150|catálogo + grupos da conversa, limites
execution_context|RG|2|tool-registry:150|WorkspaceService + projectIdentity + execGit, branch e HEAD
tools_enable|FM|1|tool-registry:128|bridge:264 ativa grupo, servidor direto apenas valida e informa|grupo disponível
tools_search|RF|2|tool-search:304|runToolsSearch + McpManager, ranking de ferramentas|escopo explícito ou ativo, filtros
project_context|RG|2|tool-registry:213|execGit, lista raiz e nomes de instruções|E, query ignorada
`)
group('Delegated Work','DelegationService','E, participante',`
delegation_preflight|RG|2|135|preflight, destino e branch|E, destino autorizado
delegation_open|MI|2|94|resolveTargetWorkspaceId + openDelegationCreateDialog, rascunho|E, diálogo
delegation_targets|RF|2|134|coordinator.targets, projetos autorizados|E
delegation_result|R|2|142|details, resultado e recibos
delegation_acknowledge|M|1|152|coordinator.acknowledge, persiste cursor
list_agents|RF|1|81|delegationAgents, perfis|E
delegate_task|MOLC|3|91|create, worktree persistente e agente|E, destino e perfil
delegation_status|R|2|146|authorize, estado da tarefa
delegation_context|R|2|147|authorize, handoff e fontes
delegation_update|MO|2|149|update, altera estado|E, delegado
delegation_checkpoint|M|2|150|checkpoint, anexa progresso
delegation_message|MO|2|151|message, envia texto
delegation_inbox|R|2|140|inbox, eventos após cursor|E
delegation_control|MOA|3|156|control, retoma, aprova ou cancela|E, origem
work_plan|MOLC|3|225|create por item, recibos sem atomicidade global|E, perfil e destino
work_status|R|2|146|authorize, estado
work_result|R|2|142|details, resultado
work_message|MO|2|151|message, envia texto
work_cancel|MO|3|156|control, cancela|E, origem
`)
group('Canais','ChannelApplicationService','T',`
channels|R|2|channel-tools:35|list/listAll/read, membros e mensagens
channels_change|MXOA|4|channel-tools:102|create/update/delete/send e gestão de membros
channel_work|MO|3|channel-tools:219|assignFrom/replyFrom/resultFrom/cancelFrom/manageFrom|T, membro
`)
group('OxeAgents Studio','OxeAgentsService','B',`
oxeagents|R|3|oxe-agents-mcp-tools:153|list/get, memória e skills pessoais
oxeagent_open|MAOIC|4|oxe-agents-mcp-tools:225|create/update/saveMemory/saveSkill + openOxeAgent, envio opcional
`)
group('OxeChat / handoff','ThreadManager + SQLite','T, destino próprio',`
thread_create|MO|2|thread-handoff-tools:116|ThreadProjectService + transação, cria conversa|T, limite por origem
thread_send|MOL|3|thread-handoff-tools:164|send, entrega texto e persiste estado
thread_read|R|2|thread-handoff-tools:210|read, estado e mensagens incrementais
`)
group('OxeQuery','AgentGateway','E, leitura da conexão',`
db_connections|RF|2|201|connections, metadados|E
db_describe|R|2|202|describe, schema
db_query|RI|3|203|query, linhas SQL|E, leitura + aprovação
mongo_find|RI|3|204|mongo(find), documentos|E, leitura + aprovação
mongo_aggregate|RI|3|205|mongo(aggregate), pipeline|E, leitura + aprovação
db_execute|MXI|4|206|execute, altera dados ou DDL|E, escrita fora de produção + aprovação
mongo_write|MXI|4|207|mongoWrite, insere, substitui ou exclui|E, escrita fora de produção + aprovação
db_explain|RG|2|211|explain, plano SQL
db_activity|RG|2|212|activity, decisões|E
`)
group('Containers','AgentGateway','E',`
containers_list|R|2|208|containerList, estado e portas
container_logs|RG|3|209|containerLogs, cauda
container_action|MAI|3|210|containerAction, inicia/para/reinicia|E + aprovação
`)
group('','', 'D',`
git|R|2|-|Git / GitService + checkpoints
github|R|2|-|GitHub / GitHub CLI via AppServices.github
threads|R|3|-|OxeChat / ThreadManager + SessionService
tasks|R|2|-|Quadro / TaskService
skills|R|2|-|Skills / SkillService
terminal|R|3|-|Terminal / terminal.peek
mcp_servers|R|2|-|Configuração MCP / McpManager
search|R|2|-|Busca / SearchService
diagnostics|RG|1|app-read-tools:265|Diagnóstico / diagnosticsRuntime.analysisSummary via IPC|B
usage|RG|2|-|Uso / ContextUsageService + AgentCreditsService
git_change|MXI|4|-|Git / AppServices.github + checkpoints
github_change|MAOI|4|-|GitHub / AppServices.github, PR, release e CI
threads_change|MOAI|3|-|OxeChat / ThreadManager
tasks_change|MXI|4|-|Quadro / TaskService, inclui verify
skills_change|MAI|3|-|Skills / SkillService
workspace_change|M|1|-|Workspace / notify
mcp_servers_change|MAI|4|-|Configuração MCP / McpManager
settings|R|2|-|Preferências / WorkspaceService + PolicyStore
integration|R|2|-|Integrações / IntegrationService
agents|RLG|3|-|Painéis / AgentStateService + PaneBusService + TerminalManager
agents_change|MOALI|4|-|Painéis / TerminalManager + PaneBusService + Workspace
`)
group('Código','WorkspaceService','W',`
list_workspaces|R|2|140|listWorkspaces, raízes e estado|B
list_panes|R|2|151|listPanes, painéis
list_worktrees|R|2|168|listWorktrees, GitHubWorktreeApi
create_worktree|M|3|174|createWorktree, GitHubWorktreeApi + WorktreeEventBus|W + GW
remove_worktree|MXI|4|192|removeWorktree, guard.remove sem excluir branch + WorktreeEventBus|W + GC
`)
group('Scripts / jobs','BackgroundManager','W',`
list_scripts|R|2|207|listScripts, discoverScripts via FileSystemService|W
run_script|MOL|4|220|runScript, discoverScripts + start, processo|W + GW
list_background_jobs|R|2|243|listBackgroundJobs, list
stop_background_job|MO|3|255|stopBackgroundJob, stop|W + GW, job do workspace
get_job_output|RG|3|286|getJobOutput, getOutput e avanço de cursor|W, job do workspace
`)
group('Web Preview','BrowserPreview','E, prévia habilitada',`
open_web_preview|MI|3|382|openWebPreview, WebPreviewBus, navega|E + GW local ou GC externo e política de host
capture_web_preview|RM|3|462|captureWebPreview, preview.capture e arquivo opcional
preview_interact|MI|4|546|previewInteract, preview.run, navega, interage e envia arquivo
`)
group('Dispositivos','AndroidAgentAccess / lifecycle','E, aprovação',`
device_screenshot|RI|3|499|deviceScreenshot, PNG e recuperação ADB|E, acesso do dispositivo e consentimento
android_avd_start|MIL|3|android-lifecycle-handler:99|inicia emulador
android_apk_install|MAIL|4|android-lifecycle-handler:107|instala app|E, APK do projeto + aprovação
android_app_launch|MI|3|android-lifecycle-handler:119|abre app
android_logcat_tail|RG|3|android-lifecycle-handler:126|logcatTail, cauda|E, acesso do dispositivo
`)
group('Revisão local','QualityControllerService','escopo do projeto', 'quality_check|RG|2|424|qualityCheck, check via FileSystemService')
const tests={}
const hits=require('node:child_process').execFileSync('rg',['--no-heading','--with-filename','-n','-o','-g','*.{test,spec}.{ts,tsx,js,jsx}','\\boxespace_\\w+\\b','tests','e2e'],{encoding:'utf8',maxBuffer:32*1024*1024})
for(const hit of hits.split(/\r?\n/).sort()){
 const [file,line,key]=hit.split(':')
 if(!key)continue
 const map=tests[key]??={}
 const p=file.replaceAll('\\','/')
 map[p]=Math.min(map[p]??Infinity,Number(line))
}
const names=tools.map(t=>t.descriptor.name)
const uiMap=fs.readFileSync('shared/oxespace-mcp-tools.ts','utf8')
const uiNames=[...uiMap.matchAll(/^\s*(oxespace_\w+):/gm)].map(m=>m[1])
const noUi=names.filter(n=>!uiNames.includes(n))
const noTool=uiNames.filter(n=>!names.includes(n))
const {encode}=require('gpt-tokenizer/encoding/o200k_base')
const {encode:cl}=require('gpt-tokenizer/encoding/cl100k_base')
const cache={}
new Function('exports',ts.transpileModule(sources['tool-result-cache.ts'],{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(cache)
const actions=Object.values(domains).flatMap(d=>d.actions)
const choices=tools.map(t=>t.descriptor.inputSchema.properties.action?.enum?.length||1)
let doc=`# Inventário do MCP próprio

**${names.length} descritores únicos** em activeTools, incluindo cinco aliases work_*. A expansão apenas do seletor action resulta em ${choices.reduce((a,b)=>a+b)} rotas nominais (uma por valor do enum ou uma se ausente). Há ${actions.length} ações em ${Object.keys(domains).length} chamadas de domainTool. São medidas de superfície, sem deduplicar intenções ou contar submodos como mongo_write.op.

## Como verificar

Na raiz, com dependências locais instaladas, execute \`node docs/audits/mcp/evidence/inventory.cjs\`. O [extrator](evidence/extract.cjs) empacota com esbuild o módulo do registro em memória e avalia o registro sem invocar handlers. Para CJS fixa import.meta.url no arquivo do carregador de textos da aplicação. Isto não simula inicialização completa do Electron. A análise usa AST TypeScript para localizar implementações das ações e notas revisadas por sufixo para os demais handlers. [Catálogo JSON](evidence/catalog.json) conserva descrições, schemas e annotations integrais na ordem do servidor. [Referências de testes](evidence/inventory-tests.json) indexam a primeira linha com cada nome literal por arquivo test ou spec em tests e e2e. Testes parametrizados podem não citar o nome e comentários ou testes de UI também contam. Não há inferência de cobertura de branches, uso real ou aprovação de testes.

Todos os caminhos curtos .ts partem de electron/main/mcp-internal/. O registry em tool-registry.ts:242–486 alimenta local-rpc-server.ts:123. O bridge em resources/mcp-bridge/oxespace-mcp.cjs:246–267 pode listar zero, filtrar ou interceptar enable. A oferta por conversa está em electron/main/services/conversation/thread-mcp.ts:32–82, com ferramentas em vários grupos. Resultados externos de tools_search são variáveis por instalação, sem registro local correspondente. native/crates/oxed-mcp/src/registry.rs:14–45 define registro genérico e validador, sem adicionar descritores ao activeTools. A referência a oxespace_search na linha 152 está em teste.

## Leitura da matriz

- O namespace público é oxespace_. Cada nome completo tem ficha abaixo. Domínio e tela indicam a superfície mais próxima. Um recurso de diagnóstico ou descoberta pode existir só para o agente. A correspondência funcional não assegura contrato GUI idêntico.
- R leitura do negócio, M mutação, X destrutiva, A administração, O orquestração, F descoberta, L longa ou dispara trabalho de longa duração, I interativa, C composta, G diagnóstico. Combinações indicam caminhos distintos ou efeitos auxiliares. Risco máximo estimado pela capacidade, de 1 (metadados ou efeito local reduzido), 2 (dados do projeto ou edição reversível), 3 (conteúdo sensível, processos ou coordenação) a 4 (destruição, execução de código, alteração privilegiada ou efeito externo grave). Não é severidade de gap.
- B significa controle comum do RPC e toolCallBlocked (local-rpc-server.ts:178, tool-policy.ts:139), sem requisito adicional de identidade visível no handler. Todos os caminhos RPC herdam B. E exige execução autenticada, T exige E de thread, W resolve workspace Code (tool-handlers.ts:73–105). GW e GC são gated write e confirm em app-settings-actions.ts:88–110. D exige resolveScope e política por ação (domain-tool.ts:80–108,120–174). Read pode resolver workspace sem execução, write e confirm passam por AgentActions. Confirm pode depender de ownership e leitura pode escalar. As fichas mostram o nível declarado e a linha da função de decisão. A indicação requiresWorkspace é metadado do registro.
- Tempo em segundos por tentativa de RPC via bridge, ×3 é máximo apenas para falha de infraestrutura -32603 (bridge:59–70,199–216,266). Não é SLA do handler. Cancelamento MCP não conectado aos handlers em nenhuma ficha. work_cancel, control, stop e interrupt são operações próprias de domínio. Concorrência sugerida, sem comprovação de exclusão mútua ou capacidade de carga. R significa repetição sem mutação de negócio, sem promessa de retorno constante. ? significa idempotência não garantida.
- Entradas contam propriedades de primeiro nível. Não há outputSchema nos ${names.length} registros. A saída comum é content[] de texto (frequentemente JSON) ou imagem e isError opcional, conforme shared/types/mcp-internal.ts:55–77. Limite textual padrão de 32.000 caracteres em tool-result-bound.ts:8 e local-rpc-server.ts:228. Bytes medem o descritor JSON compacto em UTF-8. Manutenção estimada alta para 6+ ações, 10+ campos ou operação composta, média para múltiplas ações, 4+ campos ou mutação, baixa no restante. É uma heurística de revisão.
- Estado implementado indica handler localizado. Disponibilidade depende de execução, plataforma, serviços injetados e políticas. Nenhum uso por usuários finais foi presumido.

### Contexto e cache

Cada ficha informa contagens de tokens do descritor isolado (gpt-tokenizer, o200k_base e cl100k_base). A soma não equivale ao catálogo serializado com separadores nem ao consumo de um provedor. A política de cache foi consultada em getToolCachePolicy (tool-result-cache.ts:108) para cada valor de action sem outros campos. A elegibilidade pode mudar com os parâmetros. O RPC trata fresh fora dos contratos antes de consultar o cache (local-rpc-server.ts:181–218). A regra db_tables em tool-result-cache.ts:113 não corresponde a um registro. Em get_job_output, a atualização de cursor implícito (tool-handlers.ts:310–314,355) merece teste com resposta perdida e reenvio automático. Preferir sinceOffset explícito nas leituras incrementais.

## Divergências a revisar

1. delegation-tools.ts:201–256 conserva cinco aliases anunciados para 1.5.0. Status, resultado, mensagem e cancelamento compartilham a implementação. work_plan compõe várias criações com chaves cortadas a 64 caracteres (linha 242). Migrar clientes por equivalência com delegação, mantendo o planejamento composto e testando colisões antes de alterar aliases.
2. project_context aceita query sem usá-la (tool-registry.ts:209–238). open_web_preview promete fila na descrição (linha 397), mas também responde opened (tool-handlers.ts:402). Em agents o mesmo timeoutMs recebe limites distintos (agent-tools.ts:325,364), fundidos por Object.assign (domain-tool.ts:121). Ações menores como terminal.output ou workspace_change.notify ainda exigem action. Em sentido oposto, preview_interact combina inspeção, navegação e upload.
3. OxespaceToolSpec é apresentação, sem registro executável. Em shared/oxespace-mcp-tools.ts:15–116 há nomes fora de activeTools (${noTool.length}) — ${noTool.join(', ')||'nenhum'}. Sem entrada literal nesse mapa (${noUi.length}) — ${noUi.join(', ')||'nenhum'}. Há fallback a partir da linha 117. No bridge:61, oxespace_ping tem regra de repetição sem registro. Isso demonstra divergência, sem concluir que compatibilidade histórica esteja morta.
4. Há leitura sobreposta em threads.read e thread_read, com escopos distintos. list_agents identifica perfis de delegação, agents observa painéis e oxeagents consulta perfis pessoais. Preferir exemplos de intenção e alvo. OxeAgent aberto pode atualizar várias entidades e solicitar envio. O diagnóstico importa IPC diretamente (app-read-tools.ts:266). Handoff escreve SQL no adaptador (thread-handoff-tools.ts:131–195). Essas fronteiras dificultam reuso.
5. Configuração e policy são leituras. workspace_change só notifica. terminal só consulta saída. Não há rota própria para criar workspace, editar permissões, CRUD geral de arquivos, Jira ou cliente HTTP arbitrário neste registro. Scripts e integrações de terceiros não comprovam paridade. Preservar o que funciona e definir casos de uso compartilhados com a GUI antes da expansão.

## Quadro por ferramenta

|Nome|Domínio e GUI|Classe / risco|Permissão|Parâm.|Bytes|Tempo|Idemp. / paralelo|Manutenção|Testes¹|
|---|---|---|---|---:|---:|---|---|---|---:|
`
let cards=''
const testIndex={}
for(const [i,tool] of tools.entries()){
 const {name,inputSchema,description}=tool.descriptor
 const suffix=name.slice(9)
 const a=info[suffix]
 if(!a)throw Error(name)
 const d=domains[name]
 const n=Object.keys(inputSchema.properties).length
 const b=Buffer.byteLength(JSON.stringify(tool.descriptor))
 const t=testIndex[name]=tests[name]||{}
 let {ui,svc,hook,permission,op,cls,risk}=a
 if(!ui){[ui,svc]=op.split(' / ');op=inputSchema.properties.action?.enum?.join(', ')||'resumo Markdown'}
 if(d){
  if(d.actions.map(x=>x.name).join()!==inputSchema.properties.action.enum.join())throw Error(name)
  hook=d.file+':'+d.line+' → domain-tool.ts:130'
 }else if(hook.includes(':'))hook=hook.replace(':','.ts:')
 else if(svc==='DelegationService')hook='delegation-tools.ts:'+(suffix==='work_plan'?'225':'72 → '+hook)
 else if(svc==='AgentGateway')hook='oxequery-tools.ts:25 → ../services/oxequery/agent-gateway.ts:'+hook
 else hook='tool-handlers.ts:'+hook
 const time=['capabilities','open_web_preview'].includes(suffix)?'10':retry.has(name)?'20 ×3':suffix==='tools_enable'?'local ou 120':'120'
 const safe=cls.includes('R')&&!cls.includes('M')&&suffix!=='get_job_output'
 const idem=safe?'R':['delegate_task','thread_create','thread_send','work_plan'].includes(suffix)?'chave':suffix==='tools_enable'?'conjunto':'?'
 const parallel=safe&&!cls.includes('I')?'leitura': 'serializar por alvo'
 const complexity=n>=10||choices[i]>=6||cls.includes('C')?'alta':choices[i]>1||n>=4||cls.includes('M')?'média':'baixa'
 doc+='|['+name+'](#'+name+')|'+ui+'|'+cls+' / '+risk+'|'+permission+'|'+n+'|'+b+'|'+time+'|'+idem+' / '+parallel+'|'+complexity+'|'+Object.keys(t).length+'|\n'
 const state=suffix.startsWith('work_')?'alias implementado':suffix==='project_context'?'parcial, query sem efeito':'implementado'
 cards+='\n### '+name+'\n\n'+description.split('\n')[0]+'\n\n'
 cards+='- '+state+' · '+hook+' → '+svc+' · '+op+'.\n'
 cards+='- Obrigatórios no schema — '+(inputSchema.required?.join(', ')||'nenhum')+'. requiresWorkspace = '+tool.requiresWorkspace+'. Evidência de teste — '+(Object.entries(t).slice(0,1).map(([p,l])=>p+':'+l).join()||'sem referência literal')+'.\n'
 const selectedCache=(inputSchema.properties.action?.enum||['']).flatMap(action=>{
   const policy=cache.getToolCachePolicy(name,action?{action}:{})
   return policy?[(action?action+' ':'')+(policy.ttlMs/1000)+' s'+(policy.requiresAuthCheck?' (E)':'')]:[]
 })
 const serialized=JSON.stringify(tool.descriptor)
 cards+='- Tokens o200k / cl100k — '+encode(serialized).length+' / '+cl(serialized).length+'. Cache (E indica requiresAuthCheck) — '+(selectedCache.join(', ')||'sem política aplicável')+'.\n'
 if(d){
  cards+='\n|Ação|Nível e acesso|Exigidos no handler|run / confirm (linha)|\n|---|---|---|---|\n'
  for(const x of d.actions)cards+='|'+x.name+'|'+x.level+(x.access?' '+x.access:'')+'|'+x.required+'|'+x.line+' / '+(x.approval||'—')+'|\n'
 }
 cards+='\n<details><summary>Input schema integral e descrição do registro</summary>\n\n~~~json\n'+JSON.stringify(tool.descriptor,null,2)+'\n~~~\n\n</details>\n'
}
doc+='\n¹ Arquivos de teste com referência literal, sem atribuir cobertura comportamental.\n\n## Contratos e caminhos de execução\n'+cards
fs.writeFileSync(__dirname+'/inventory-tests.json',JSON.stringify(testIndex,null,2)+'\n')
fs.writeFileSync(__dirname+'/../MCP_TOOL_INVENTORY.md',doc)
console.log(doc.split('\n')[2])
