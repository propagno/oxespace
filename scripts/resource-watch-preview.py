"""Loopback-only, read-only view of a single qualification. Exits after the run."""
import html
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import secrets
import sys
import time

path = Path(sys.argv[1]).resolve()
start = time.time()
route = "/" + secrets.token_urlsafe(18)
def render(s):
    metrics = s.get("metrics", {})
    count = metrics.get("samples", 0)
    elapsed = int(metrics.get("spanSec", 0))
    age = int(time.time() - s.get("updated", s.get("started", 0)))
    final = s["state"] in ("failed", "collected")
    state = {"failed": "Interrompida", "collected": "Coleta encerrada", "starting": "Iniciando",
             "sampling": "Coletando", "stale": "Sem amostras recentes"}.get(s["state"], "Verificar")
    if not final and age > 40:
        state = "Supervisor sem atualização"
    checkpoints = {e["minute"]: e["valid"] for e in s.get("checkpoints", [])}
    cards = ""
    for name, key, scale, unit in [("RAM privada", "privateResidentBytes", 2**20, "MiB"),
                                   ("CPU", "cpuPercent", 1, "%"), ("Processos", "processes", 1, "PIDs")]:
        data = metrics.get(key, {})
        def number(k):
            return f"{data[k]/scale:.2f}".replace(".", ",") if k in data else "—"
        cards += f"<article>{name}<h2>{number('median')} {unit}</h2>p95 · {number('p95')}<br>Pico · {number('max')}</article>"
    rows = ""
    for minute in sorted({m for m in [5,30,120,s["minutes"]] if m <= s["minutes"]}):
        label = ("Passou" if checkpoints[minute] else "Falhou") if minute in checkpoints else "Sem resultado" if final else "Pendente"
        rows += f"<li>{minute} min <b>{label}</b></li>"
    return f"""<!DOCTYPE html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <meta http-equiv="refresh" content="15"><title>OxeChat · Estabilidade</title>
    <style>body{{background:#0c131c;color:#c3d1df;font:15px/1.6 system-ui;margin:auto;max-width:850px;padding:5%}}
    b,small{{color:#65d6ca}}h1,h2{{color:#f9fbff;line-height:1.2}}section{{display:flex;flex-wrap:wrap;gap:1em}}
    article{{background:#152333;padding:1em;flex:1;min-width:130px;border-radius:10px}}ul{{padding:0}}li{{display:flex;justify-content:space-between;border-bottom:1px solid #213448;padding:9px 0}}
    progress{{width:100%;accent-color:#64e6cc}}h2{{margin:.4em 0}}small{{letter-spacing:.08em}}</style>
    <small>OXESPACE / OXECHAT · WINDOWS</small><h1>Estabilidade em repouso</h1>
    <b>{state}</b> · {elapsed//3600}h {elapsed//60%60}min {elapsed%60}s · {count} amostras
    <progress max="{s['minutes']*60}" value="{elapsed}"></progress>
    <p>Janela oculta · Sem inferência · Atualização {time.strftime('%d/%m %H:%M:%S', time.localtime(s['updated']))}</p>
    <section>{cards}</section><p>Os destaques mostram medianas desde o início da coleta.</p>
    <p>RAM privada em {metrics.get("privateResidentBytes", {}).get("count", 0)} de {count} amostras.</p><h2>Cobertura temporal e CPU</h2><ul>{rows}</ul>
    <p>RAM disponível na máquina · {s.get('freeBytes',0)/2**30:.2f} GiB</p>
    <p>Supervisor {int(s['owner'])} · Executor {int(s['runner'])}<br>{html.escape(s.get("run",""))}</p>
    <p>Este teste mede a estabilidade local do build em disco. A qualificação de produção também exige revisão do ciclo de vida e dos resultados finais.</p></html>"""


class Dashboard(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        if self.headers.get("Host") != host or self.path != route:
            return self.send_error(404)
        body = render(json.loads(path.read_text(encoding="utf8"))).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with HTTPServer(("127.0.0.1", 0), Dashboard) as server:
    server.timeout = 10
    host = f"127.0.0.1:{server.server_port}"
    print(f"http://{host}{route}", flush=True)
    while time.time() - start < 9 * 3600:
        state = json.loads(path.read_text(encoding="utf8"))
        if time.time() - state.get("finished", time.time()) > 1800:
            break
        server.handle_request()
