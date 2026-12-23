"""Create a local, restartable Markdown checkpoint from the two bounded qualification runs."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import time


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def report(watch, validation, candidate=None):
    now = time.time()
    m = watch.get("metrics", {})
    samples = m.get("samples", 0)
    measured = m.get("privateResidentBytes", {}).get("count", 0)
    missing = samples - measured
    duration = int(m.get("spanSec", 0))
    stages = validation["stages"]
    status = {"passed": "Aprovada", "running": "Em execução", "waiting": "Aguardando recursos",
              "failed": "Falhou", "sampling": "Em coleta", "collected": "Coletada",
              "incomplete": "Incompleta", "interrupted": "Interrompida", "stale": "Sem amostras recentes"}
    state = watch["state"]
    if state in ("starting", "sampling") and now - watch.get("updated", watch.get("started", 0)) > 60:
        state = "stale"
    lines = ["# Qualificação local do OxeSpace", "",
             f"Atualização local em {datetime.now():%d/%m/%Y às %Hh%Mmin%S}.",
             "", "## Estabilidade do build inicial em janela oculta", "",
             f"{status.get(state, state)} · {duration // 3600}h {duration // 60 % 60}min · {samples} amostras.",
             f"Memória privada disponível em {measured} de {samples} observações.",
             "A cobertura integral de memória falhou." if missing else "A revisão final exige a série completa.",
             "", "| Marco | Amostras | CPU p95 | Cobertura temporal e CPU |", "|---|---:|---:|---|"]
    checks = {item["minute"]: item for item in watch.get("checkpoints", [])}
    for minute in (5, 30, 120, 480):
        c = checks.get(minute)
        if c:
            lines.append(f"| {minute} min | {c['samples']} | {c['p95']:.2f}% | {'Passou' if c['valid'] else 'Falhou'} |")
        else:
            lines.append(f"| {minute} min | — | — | Sem resultado |")
    lines += ["", "Os dados incluem períodos com outras cargas na máquina. A mediana de RAM residente pode variar com a pressão de memória.",
              "", "## Candidata em worktree de validação", "",
              f"Base Git {validation['head'][:9]} com alterações locais. Estado da fila · {status.get(validation['status'], validation['status'])}.",
              "", "| Etapa | Estado | Tempo | Menor RAM disponível |", "|---|---|---:|---:|"]
    for name, stage in stages.items():
        elapsed = f"{int(stage['finished'] - stage['started'])} s" if 'finished' in stage else "—"
        free = str(stage["minimumFreeMiB"]) + " MiB" if "minimumFreeMiB" in stage else "—"
        lines.append(f"| {name} | {status.get(stage['status'], stage['status'])} | {elapsed} | {free} |")
    lines += ["", "Uma etapa ausente não está validada. O resultado de Windows não qualifica Linux ou macOS.",
              "O teste longo usa o build anterior às últimas alterações de visibilidade, MCP e resumo de instruções.",
              "Os relatórios não autorizam publicação.", ""]
    if candidate:
        metrics = candidate.get("metrics", {})
        span = int(metrics.get("spanSec", 0))
        age = time.time() - candidate.get("updated", 0)
        final = candidate.get("finished") is not None
        label = candidate["state"] if final or age <= 60 else "stale"
        lines += ["## Daemon corrigido em janela oculta", "",
                  f"Supervisor {candidate['owner']} · {status.get(label, label)} · {span//3600}h {span//60%60}min.",
                  f"RAM privada em {metrics.get('privateResidentBytes', {}).get('count', 0)} de {metrics.get('samples', 0)} amostras.",
                  "O resultado de seis horas pertence à correção de atribuição de processos no Rust.",
                  "A fila acima e a série de oito horas foram iniciadas com o daemon anterior.", ""]
        for item in candidate.get("checkpoints", []):
            lines.append(f"- {item['minute']} min · CPU p95 {item['p95']:.2f}% · {'Passou' if item['valid'] else 'Falhou'}")
        for gap in candidate.get("supervisionGaps", []):
            lines.append(f"- Supervisão externa interrompida por {gap['to'] - gap['from']:.0f} s. Aprovação integral pendente.")
        if final:
            lines.append(f"- Saída {candidate.get('exitCode')} · processos rastreados restantes {len(candidate.get('remaining', []))}")
    return "\n".join(lines)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('watch', type=Path)
    parser.add_argument('validation', type=Path)
    parser.add_argument('--separate', action='store_true')
    parser.add_argument('--candidate', type=Path)
    args = parser.parse_args()
    suffix = f'.{args.validation.parent.name}.md' if args.separate else '.md'
    if args.candidate:
        suffix = '.comparison.md'
    output = args.watch.with_suffix(suffix)
    end = time.monotonic() + 9 * 3600
    while time.monotonic() < end:
        try:
            a, b = read(args.watch), read(args.validation)
            temp = output.with_suffix('.md.tmp')
            c = read(args.candidate) if args.candidate else None
            temp.write_text(report(a, b, c), encoding='utf8')
            os.replace(temp, output)
            if a.get("finished") and b.get("finished") and (c is None or c.get("finished")):
                break
        except (OSError, json.JSONDecodeError):
            pass
        time.sleep(60)
