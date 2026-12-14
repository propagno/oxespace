use super::*;
use crate::protocol::{PtyDaemonAttachResult, PtyDaemonSessionInfo, PtyDaemonSnapshotResult};

#[test]
fn attach_direto_preserva_bytes_capacidade_e_ordem_sem_copiar_replay() {
    use crate::ring_buffer::DEFAULT_RING_CAPACITY_BYTES;

    let (tx, mut rx) = crate::outbound::channel();
    let bloco = "\x1b[31mação🚀\r\n\"\\\0";
    for tamanho in [0, bloco.len(), DEFAULT_RING_CAPACITY_BYTES] {
        for process in [None, Some("ação \"🚀\"".to_owned())] {
            let mut ring_tail = bloco.repeat(tamanho / bloco.len());
            ring_tail.push_str(&"x".repeat(tamanho % bloco.len()));
            let res = PtyDaemonAttachResult {
                session: PtyDaemonSessionInfo {
                    session_id: "s".into(),
                    pid: 7,
                    cols: 80,
                    rows: 24,
                    cwd: "C:\\á".into(),
                    started_at: 3,
                    alive: true,
                    process,
                },
                prologue: "\x1b[0m".into(),
                ring_tail,
                snapshot: "tela\n🚀".into(),
            };
            let original = res.ring_tail.as_ptr();
            send_response(&tx, PtyDaemonResponse::ok(u64::MAX, &res));
            let direta = PtyDaemonResponse::attached(u64::MAX, res);
            let PtyDaemonResponse::Ok { result, .. } = &direta else {
                panic!("resposta inesperada");
            };
            assert_eq!(result.ring_tail.as_ptr(), original);
            send_response(&tx, direta);
            let anterior = rx.try_recv().unwrap();
            let atual = rx.try_recv().unwrap();
            assert_eq!(atual.capacity(), anterior.capacity());
            assert!(atual == anterior, "linha divergente com {tamanho} bytes");
            assert!(rx.is_empty());
        }
    }
}

#[test]
fn recuperacao_e_erro_preservam_bytes_ordem_e_reserva_da_fila() {
    let ansi = "\x1b[31mação🚀\r\n\"\\\0".repeat(3072);
    let attach = PtyDaemonAttachResult {
        session: PtyDaemonSessionInfo {
            session_id: "s".into(),
            pid: 1,
            cols: 80,
            rows: 24,
            cwd: "s".into(),
            started_at: 1,
            alive: true,
            process: None,
        },
        prologue: "\x1b[0m".into(),
        ring_tail: ansi.clone(),
        snapshot: "tela".into(),
    };
    let tela = PtyDaemonSnapshotResult {
        ansi,
        plain: "ação🚀\n".repeat(3072),
        cols: 80,
        rows: 24,
        cursor_x: 0,
        cursor_y: 0,
    };
    let (tx, mut rx) = crate::outbound::channel();
    let mut esperadas = Vec::new();
    for resposta in [
        PtyDaemonResponse::ok(42, attach),
        PtyDaemonResponse::err(u64::MAX, "falha\n\"\\"),
        PtyDaemonResponse::ok(43, tela),
        PtyDaemonResponse::ok(1, 0),
    ] {
        let json = serde_json::to_string(&resposta).unwrap();
        esperadas.push(format!("{json}\n"));
        send_response(&tx, resposta);
    }
    for esperada in esperadas {
        let linha = rx.try_recv().unwrap();
        assert_eq!(linha.as_slice(), esperada.as_bytes());
        assert!(linha.capacity() <= esperada.capacity());
    }
    assert!(rx.is_empty());
    drop(rx);
    send_response(&tx, PtyDaemonResponse::err(0, "fechado"));
}

#[test]
fn lf_no_limite_da_reserva_nao_dobra_a_capacidade() {
    let (tx, mut rx) = crate::outbound::channel();
    let vazia = serde_json::to_vec(&PtyDaemonResponse::ok(1, "")).unwrap();
    for tamanho in [vazia.capacity() - 1, vazia.capacity(), vazia.capacity() + 1] {
        let resposta = PtyDaemonResponse::ok(1, "x".repeat(tamanho - vazia.len()));
        let mut esperado = serde_json::to_vec(&resposta).unwrap();
        assert_eq!(esperado.len(), tamanho);
        let capacidade = esperado.capacity().max(tamanho + 1);
        esperado.push(b'\n');
        send_response(&tx, resposta);
        let linha = rx.try_recv().unwrap();
        assert_eq!(linha, esperado);
        assert_eq!(linha.capacity(), capacidade);
    }
}
