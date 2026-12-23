//! O mesmo laço decide entre aceitar um cliente e encerrar por ociosidade.
use super::{DaemonState, Duration, Notify};
use std::future::Future;

pub(super) async fn wait_for_shutdown(state: &DaemonState) {
    tokio::select! {
        _ = state.shutdown_notify.notified() => {}
        _ = wait_for_idle(
            &state.idle_activity_notify,
            || state.has_active_clients() || state.has_active_sessions(),
            || tokio::time::sleep(Duration::from_millis(state.idle_shutdown_ms)),
        ), if state.idle_shutdown_ms > 0 => {}
    }
}

async fn wait_for_idle<F: Future<Output = ()>>(
    activity: &Notify,
    busy: impl Fn() -> bool,
    delay: impl Fn() -> F,
) {
    // A partida sem clientes continua sem prazo até a primeira atividade.
    activity.notified().await;
    loop {
        if busy() {
            activity.notified().await;
            continue;
        }
        // Um único aviso pode representar tanto a abertura quanto o fechamento.
        // Reavaliar imediatamente, inclusive se o prazo também venceu.
        tokio::select! {
            biased;
            _ = activity.notified() => continue,
            _ = delay() => {
                if !busy() {
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::{handle_connection, ServerConfig};
    use std::cell::Cell;
    use std::sync::Arc;
    use std::task::{Context, Poll, Waker};

    fn estado(ms: u64) -> Arc<DaemonState> {
        Arc::new(DaemonState::new(&ServerConfig {
            endpoint: String::new(),
            token: "a".repeat(32),
            idle_shutdown_ms: ms,
        }))
    }

    #[tokio::test]
    async fn aceite_conta_antes_de_executar_a_tarefa() {
        let state = estado(100);
        let (_cliente, servidor) = tokio::io::duplex(8);
        let tarefa = handle_connection(servidor, state.clone());
        assert!(state.has_active_clients());
        drop(tarefa);
        assert!(!state.has_active_clients());
    }

    #[tokio::test]
    async fn avisos_agrupados_rearmam_inclusive_no_vencimento() {
        let atividade = Notify::new();
        let ultimo_prazo = Cell::new(None);
        let agora = Cell::new(0);
        let mut espera = std::pin::pin!(wait_for_idle(
            &atividade,
            || false,
            || {
                let relogio = &agora;
                let fim = relogio.get() + 100;
                ultimo_prazo.set(Some(fim));
                std::future::poll_fn(move |_| {
                    if relogio.get() >= fim {
                        Poll::Ready(())
                    } else {
                        Poll::Pending
                    }
                })
            },
        ));
        let mut cx = Context::from_waker(Waker::noop());
        assert!(espera.as_mut().poll(&mut cx).is_pending());
        assert_eq!(ultimo_prazo.get(), None);
        for t in [0, 40, 140] {
            agora.set(t);
            atividade.notify_one();
            atividade.notify_one();
            assert!(espera.as_mut().poll(&mut cx).is_pending());
            assert_eq!(ultimo_prazo.get(), Some(t + 100));
        }
        agora.set(239);
        assert!(espera.as_mut().poll(&mut cx).is_pending());
        agora.set(240);
        assert!(espera.as_mut().poll(&mut cx).is_ready());
    }

    #[tokio::test]
    async fn ultima_sessao_precisa_sair_e_prazo_reconfere_atividade() {
        let atividade = Notify::new();
        let ocupado = Cell::new(true);
        let prazo = Notify::new();
        let mut espera = std::pin::pin!(wait_for_idle(
            &atividade,
            || ocupado.get(),
            || prazo.notified(),
        ));
        let mut cx = Context::from_waker(Waker::noop());
        atividade.notify_one();
        assert!(espera.as_mut().poll(&mut cx).is_pending());
        ocupado.set(false);
        atividade.notify_one();
        assert!(espera.as_mut().poll(&mut cx).is_pending());
        ocupado.set(true);
        prazo.notify_one();
        assert!(espera.as_mut().poll(&mut cx).is_pending());
        ocupado.set(false);
        atividade.notify_one();
        assert!(espera.as_mut().poll(&mut cx).is_pending());
        prazo.notify_one();
        assert!(espera.as_mut().poll(&mut cx).is_ready());
    }

    #[tokio::test]
    async fn desligamento_antes_da_primeira_espera_nao_se_perde() {
        for ms in [0, 100] {
            let state = estado(ms);
            state.signal_shutdown();
            let mut espera = std::pin::pin!(wait_for_shutdown(&state));
            let mut cx = Context::from_waker(Waker::noop());
            assert!(espera.as_mut().poll(&mut cx).is_ready());
        }
    }

    #[tokio::test]
    async fn desligamento_explicito_funciona_com_e_sem_prazo() {
        for ms in [0, 100] {
            let state = estado(ms);
            let mut espera = std::pin::pin!(wait_for_shutdown(&state));
            let mut cx = Context::from_waker(Waker::noop());
            state.idle_activity_notify.notify_one();
            assert!(espera.as_mut().poll(&mut cx).is_pending());
            state.signal_shutdown();
            assert!(espera.as_mut().poll(&mut cx).is_ready());
        }
    }
}
