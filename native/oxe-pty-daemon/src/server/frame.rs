use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt};

// Reutiliza o espaço de pedidos pequenos enquanto o cliente estiver ocioso.
const MAX_RETAINED_BYTES: usize = 64 * 1024;

/// Retorna falso em EOF sem dados ou se o quadro exceder o limite, incluindo LF.
/// O chamador encerra a leitura nos dois casos, sem interpretar o prefixo.
pub(super) async fn read<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    buf: &mut Vec<u8>,
    limit: usize,
) -> std::io::Result<bool> {
    if buf.capacity() > MAX_RETAINED_BYTES {
        *buf = Vec::new();
    } else {
        buf.clear();
    }
    let n = (&mut *reader)
        .take(limit as u64)
        .read_until(b'\n', buf)
        .await?;
    if n == 0 {
        return Ok(false);
    }
    if n == limit && buf.last() != Some(&b'\n') {
        // Só EOF real valida a última linha sem LF. Espiar evita dobrar a
        // capacidade do Vec para acrescentar um único byte de excesso.
        return Ok(reader.fill_buf().await?.is_empty());
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{duplex, AsyncWriteExt, BufReader};
    use tokio::time::{timeout, Duration};

    #[tokio::test]
    async fn preserva_crlf_utf8_e_proximo_quadro_em_todos_os_cortes() {
        let primeiro = "{\"texto\":\"ação🚀\"}\r\n";
        let ultimo = "{\"id\":2}";
        let lote = format!("{primeiro}{ultimo}");
        for tamanho in 1..=lote.len() {
            let mut reader = BufReader::with_capacity(tamanho, lote.as_bytes());
            let mut buf = Vec::new();
            assert!(read(&mut reader, &mut buf, primeiro.len()).await.unwrap());
            assert_eq!(buf, primeiro.as_bytes());
            assert!(read(&mut reader, &mut buf, ultimo.len()).await.unwrap());
            assert_eq!(buf, ultimo.as_bytes());
            assert!(!read(&mut reader, &mut buf, ultimo.len()).await.unwrap());
            assert!(buf.is_empty());
        }
    }

    #[tokio::test]
    async fn recusa_prefixo_json_com_excesso_sem_consumir_o_byte_seguinte() {
        let prefixo = b"{\"id\":1}";
        for byte in [b'\n', b' ', 0xff] {
            let mut lote = prefixo.to_vec();
            lote.push(byte);
            let mut reader = lote.as_slice();
            let mut buf = Vec::new();
            assert!(!read(&mut reader, &mut buf, prefixo.len()).await.unwrap());
            assert_eq!(buf.as_slice(), prefixo);
            assert_eq!(reader, &[byte]);
        }
    }

    #[tokio::test]
    async fn exige_eof_real_para_aceitar_quadro_cheio_sem_lf() {
        let (mut cliente, servidor) = duplex(2);
        cliente.write_all(b"{}").await.unwrap();
        let mut reader = BufReader::new(servidor);
        let mut buf = Vec::new();
        let leitura = read(&mut reader, &mut buf, 2);
        tokio::pin!(leitura);
        tokio::select! {
            biased;
            _ = &mut leitura => panic!("aceitou ou recusou antes de conhecer o próximo byte"),
            _ = std::future::ready(()) => {}
        }
        cliente.shutdown().await.unwrap();
        assert!(timeout(Duration::from_secs(2), leitura)
            .await
            .unwrap()
            .unwrap());
    }

    #[tokio::test]
    async fn recusa_sem_esperar_lf_ou_fechamento() {
        let (mut cliente, servidor) = duplex(65);
        cliente.write_all(&[b'x'; 65]).await.unwrap();
        let mut reader = BufReader::with_capacity(3, servidor);
        let mut buf = Vec::new();
        let aceito = timeout(Duration::from_secs(2), read(&mut reader, &mut buf, 64))
            .await
            .expect("o leitor esperou pelo fim do quadro excessivo")
            .unwrap();
        assert!(!aceito);
        assert_eq!(buf.len(), 64);
        drop(cliente);
    }

    #[tokio::test]
    async fn libera_reserva_grande_e_reutiliza_pequena() {
        let mut buf = Vec::with_capacity(MAX_RETAINED_BYTES + 1);
        let mut reader = &b"{}\n{}\n"[..];
        assert!(read(&mut reader, &mut buf, 32).await.unwrap());
        assert!(buf.capacity() <= MAX_RETAINED_BYTES);
        let capacidade = buf.capacity();
        assert!(read(&mut reader, &mut buf, 32).await.unwrap());
        assert_eq!(buf.capacity(), capacidade);
    }
}
