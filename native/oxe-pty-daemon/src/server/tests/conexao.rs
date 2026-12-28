use super::*;
use std::future::Future;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::io::{duplex, join, AsyncReadExt, AsyncWriteExt, ReadBuf};
use tokio::time::timeout;

fn estado() -> Arc<DaemonState> {
    Arc::new(DaemonState::new(&ServerConfig {
        endpoint: String::new(),
        token: "a".repeat(32),
        idle_shutdown_ms: 0,
    }))
}

fn pedidos(state: &DaemonState) -> String {
    let hello = serde_json::json!({
        "type": "hello", "id": 1, "protocolVersion": PTY_DAEMON_PROTOCOL_VERSION,
        "token": state.token,
    });
    format!("{hello}\n{{\"type\":\"listSessions\",\"id\":2}}\n")
}

#[tokio::test]
async fn falha_de_escrita_libera_cliente_com_entrada_ainda_aberta() {
    timeout(Duration::from_secs(2), async {
        let state = estado();
        let (mut entrada, leitor) = duplex(512);
        let (mut saida, escritor) = duplex(1);
        let tarefa = tokio::spawn(handle_connection(join(leitor, escritor), state.clone()));
        entrada.write_all(pedidos(&state).as_bytes()).await.unwrap();
        assert_eq!(saida.read_u8().await.unwrap(), b'{');
        drop(saida);
        tarefa.await.unwrap();
        assert!(!state.has_active_clients());
        drop(entrada);
    })
    .await
    .expect("a falha de escrita deixou o leitor preso");
}

struct EntradaInterrompida(tokio::sync::oneshot::Receiver<()>);

impl AsyncRead for EntradaInterrompida {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        _: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.0)
            .poll(cx)
            .map(|_| Err(std::io::ErrorKind::ConnectionReset.into()))
    }
}

#[tokio::test]
async fn erro_de_leitura_cancela_escritor_sem_espaco() {
    timeout(Duration::from_secs(2), async {
        let state = estado();
        let (interromper, aviso) = tokio::sync::oneshot::channel();
        let leitor =
            std::io::Cursor::new(pedidos(&state).into_bytes()).chain(EntradaInterrompida(aviso));
        let (mut saida, escritor) = duplex(1);
        let tarefa = tokio::spawn(handle_connection(join(leitor, escritor), state.clone()));
        assert_eq!(saida.read_u8().await.unwrap(), b'{');
        interromper.send(()).unwrap();
        tarefa.await.unwrap();
        assert!(!state.has_active_clients());
        drop(saida);
    })
    .await
    .expect("o escritor reteve a conexão após o erro de leitura");
}

#[tokio::test]
async fn eof_drena_em_ordem_sem_bloquear_outro_cliente() {
    timeout(Duration::from_secs(2), async {
        let state = estado();
        let (mut lento, servidor) = duplex(8);
        let primeira = tokio::spawn(handle_connection(servidor, state.clone()));
        let lote = pedidos(&state);
        lento.write_all(lote.as_bytes()).await.unwrap();
        lento.shutdown().await.unwrap();
        let mut pendente = vec![lento.read_u8().await.unwrap()];

        let (mut rapido, servidor) = duplex(512);
        let segunda = tokio::spawn(handle_connection(servidor, state.clone()));
        rapido.write_all(lote.as_bytes()).await.unwrap();
        rapido.shutdown().await.unwrap();
        let mut recebido = Vec::new();
        rapido.read_to_end(&mut recebido).await.unwrap();
        segunda.await.unwrap();
        assert_eq!(state.active_clients.load(Ordering::SeqCst), 1);

        lento.read_to_end(&mut pendente).await.unwrap();
        primeira.await.unwrap();
        assert!(!state.has_active_clients());
        assert_eq!(pendente, recebido);
        assert_eq!(recebido.last(), Some(&b'\n'));
        let respostas: Vec<serde_json::Value> = std::str::from_utf8(&recebido)
            .unwrap()
            .lines()
            .map(|linha| serde_json::from_str(linha).unwrap())
            .collect();
        assert_eq!(respostas.len(), 2);
        assert_eq!(respostas[0]["id"], 1);
        assert_eq!(respostas[0]["ok"], true);
        assert_eq!(
            respostas[1],
            serde_json::json!({"id":2,"ok":true,"result":[]})
        );
    })
    .await
    .expect("a conexão lenta impediu a entrega das respostas");
}

#[tokio::test]
async fn shutdown_drains_reply_before_stopping_even_after_client_half_close() {
    use tokio::io::AsyncBufReadExt;
    let state = estado();
    let (client, pipe) = duplex(1);
    let task = tokio::spawn(handle_connection(pipe, state.clone()));
    let mut client = BufReader::new(client);
    let mut line = String::new();
    let batch = pedidos(&state).replace("listSessions", "shutdown");
    client.write_all(batch.as_bytes()).await.unwrap();
    client.shutdown().await.unwrap();
    client.read_line(&mut line).await.unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&line).unwrap()["id"],
        1
    );
    // Only one byte fits. Even after the old 25 ms sleep the second frame
    // cannot have finished until the client starts reading again.
    assert!(
        timeout(Duration::from_millis(45), state.shutdown_notify.notified())
            .await
            .is_err()
    );
    line.clear();
    client.read_line(&mut line).await.unwrap();
    let reply = serde_json::from_str::<serde_json::Value>(&line).unwrap();
    assert_eq!(reply["id"], 2);
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["result"]["terminated"], 0);
    timeout(Duration::from_secs(2), state.shutdown_notify.notified())
        .await
        .unwrap();
    task.await.unwrap();
    assert!(!state.has_active_clients());
}

#[tokio::test]
async fn shutdown_cannot_be_held_open_by_a_stalled_client() {
    let state = estado();
    let (mut client, pipe) = duplex(1);
    let task = tokio::spawn(handle_connection(pipe, state.clone()));
    let batch = pedidos(&state).replace("listSessions", "shutdown");
    client.write_all(batch.as_bytes()).await.unwrap();
    timeout(Duration::from_secs(2), state.shutdown_notify.notified())
        .await
        .unwrap();
    task.await.unwrap();
    assert!(!state.has_active_clients());
}
