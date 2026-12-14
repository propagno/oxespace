//! Per-connection FIFO. No PTY mutex holder may wait on a pipe or on another client.
use crate::protocol::PTY_DAEMON_MAX_FRAME_BYTES;
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::{mpsc, Notify, OwnedSemaphorePermit, Semaphore};

// Independent reserves prevent bulk output consuming RPC/exit capacity. A
// minimum charge also bounds the number of tiny frames, even during a flood.
const DATA_BYTES: usize = 8 * 1024 * 1024;
const CONTROL_BYTES: usize = 2 * (PTY_DAEMON_MAX_FRAME_BYTES + 1);
const MIN_CHARGE: usize = 2048;
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Copy)]
pub(crate) enum Traffic {
    Data,
    Control,
}

struct Frame {
    line: Vec<u8>,
    // Retain the charge until the writer finishes, including partial writes.
    _capacity: OwnedSemaphorePermit,
}

struct Connection {
    queue: mpsc::Sender<Frame>,
    data: Arc<Semaphore>,
    control: Arc<Semaphore>,
    overloaded: Notify,
    space: Arc<Notify>,
}

#[derive(Clone)]
pub(crate) struct Outbound(Arc<Connection>);

pub(crate) struct Writer {
    queue: mpsc::Receiver<Frame>,
    space: Arc<Notify>,
}

pub(crate) fn channel() -> (Outbound, Writer) {
    with_limits(DATA_BYTES, CONTROL_BYTES)
}

#[cfg(test)]
pub(crate) fn tiny_channel() -> (Outbound, Writer) {
    with_limits(MIN_CHARGE, MIN_CHARGE)
}

fn with_limits(data: usize, control: usize) -> (Outbound, Writer) {
    let (queue, rx) = mpsc::channel((data + control) / MIN_CHARGE);
    let space = Arc::new(Notify::new());
    (
        Outbound(Arc::new(Connection {
            queue,
            data: Arc::new(Semaphore::new(data)),
            control: Arc::new(Semaphore::new(control)),
            overloaded: Notify::new(),
            space: space.clone(),
        })),
        Writer { queue: rx, space },
    )
}

impl Outbound {
    pub(crate) fn is_closed(&self) -> bool {
        self.0.queue.is_closed() || self.0.control.is_closed()
    }

    pub(crate) async fn closed(&self) {
        // Register before checking the flag so concurrent overload cannot be missed.
        let overloaded = self.0.overloaded.notified();
        if !self.is_closed() {
            tokio::select! {
                _ = self.0.queue.closed() => (),
                _ = overloaded => (),
            }
        }
    }

    // Pause incoming requests when the pipe lacks room for one full reply.
    // Never reserve capacity needed by an in-flight job while waiting.
    pub(crate) async fn ready(&self) {
        while self.0.control.available_permits() <= PTY_DAEMON_MAX_FRAME_BYTES && !self.is_closed()
        {
            self.0.space.notified().await;
        }
    }

    pub(crate) fn send(&self, line: Vec<u8>, traffic: Traffic) -> Result<(), ()> {
        let budget = match traffic {
            Traffic::Data => &self.0.data,
            Traffic::Control => &self.0.control,
        };
        let charge = line.capacity().max(MIN_CHARGE);
        let permit = u32::try_from(charge)
            .ok()
            .and_then(|size| budget.clone().try_acquire_many_owned(size).ok());
        if let Some(permit) = permit {
            // The queue can hold the maximum frame count of both pools
            // combined, so full is unexpected. Treat it as overload too.
            let frame = Frame {
                line,
                _capacity: permit,
            };
            match self.0.queue.try_send(frame) {
                Ok(()) => return Ok(()),
                Err(mpsc::error::TrySendError::Closed(_)) => return Err(()),
                Err(mpsc::error::TrySendError::Full(_)) => {}
            }
        }
        // Never resume after a missing frame. Stop the entire affected
        // connection and let the client reattach using the session snapshot.
        // Other subscribers and the session itself remain live.
        self.0.control.close();
        self.0.data.close();
        self.0.overloaded.notify_waiters();
        Err(())
    }
}

impl Writer {
    pub(crate) async fn run(self, writer: impl AsyncWrite + Unpin) {
        self.drain(writer, WRITE_TIMEOUT).await;
    }

    async fn drain(mut self, mut writer: impl AsyncWrite + Unpin, timeout: Duration) {
        while let Some(frame) = self.queue.recv().await {
            let write = async {
                writer.write_all(&frame.line).await?;
                writer.flush().await
            };
            if !matches!(tokio::time::timeout(timeout, write).await, Ok(Ok(()))) {
                break;
            }
            drop(frame);
            // One reader per connection. A permit published before it waits
            // is retained by Notify and the loop rechecks available bytes.
            self.space.notify_one();
        }
    }

    #[cfg(test)]
    pub(crate) fn try_recv(&mut self) -> Result<Vec<u8>, mpsc::error::TryRecvError> {
        self.queue.try_recv().map(|f| f.line)
    }

    #[cfg(test)]
    pub(crate) async fn recv(&mut self) -> Option<Vec<u8>> {
        self.queue.recv().await.map(|f| f.line)
    }

    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.queue.len()
    }

    #[cfg(test)]
    pub(crate) fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{duplex, AsyncReadExt},
        time::timeout,
    };

    #[tokio::test]
    async fn full_data_pool_preserves_control_order_and_fails_closed_on_overflow() {
        let (tx, mut rx) = with_limits(MIN_CHARGE * 2, MIN_CHARGE);
        tx.send(b"a".to_vec(), Traffic::Data).unwrap();
        tx.send(b"b".to_vec(), Traffic::Data).unwrap();
        tx.send(b"exit".to_vec(), Traffic::Control).unwrap();
        assert!(tx.send(b"c".to_vec(), Traffic::Data).is_err());
        timeout(Duration::from_secs(1), tx.closed()).await.unwrap();
        assert_eq!(rx.try_recv().unwrap(), b"a");
        assert_eq!(rx.try_recv().unwrap(), b"b");
        assert_eq!(rx.try_recv().unwrap(), b"exit");
        assert!(tx.send(b"d".to_vec(), Traffic::Data).is_err());
        assert!(rx.is_empty());
    }

    #[tokio::test]
    async fn charge_uses_allocated_capacity_and_notifies_an_existing_waiter() {
        let (tx, rx) = with_limits(MIN_CHARGE, MIN_CHARGE);
        let waiter = tx.clone();
        let waiting = tokio::spawn(async move { waiter.closed().await });
        tokio::task::yield_now().await;
        let mut oversized = Vec::with_capacity(MIN_CHARGE + 1);
        oversized.push(0);
        assert!(tx.send(oversized, Traffic::Control).is_err());
        timeout(Duration::from_secs(1), waiting)
            .await
            .unwrap()
            .unwrap();
        assert!(rx.is_empty());
    }

    #[tokio::test]
    async fn partial_write_holds_capacity_until_flush_and_unblocks_reader() {
        let (tx, rx) = with_limits(MIN_CHARGE, PTY_DAEMON_MAX_FRAME_BYTES + 1);
        let (mut peer, pipe) = duplex(1);
        let writing = tokio::spawn(rx.run(pipe));
        tx.send(b"abc".to_vec(), Traffic::Control).unwrap();
        assert_eq!(peer.read_u8().await.unwrap(), b'a');
        // A one-byte pipe still lacks space for the third byte.
        assert!(timeout(Duration::from_millis(10), tx.ready())
            .await
            .is_err());
        assert_eq!(
            tx.0.control.available_permits(),
            PTY_DAEMON_MAX_FRAME_BYTES + 1 - MIN_CHARGE
        );
        let mut rest = [0; 2];
        peer.read_exact(&mut rest).await.unwrap();
        assert_eq!(&rest, b"bc");
        timeout(Duration::from_secs(1), tx.ready()).await.unwrap();
        drop(tx);
        writing.await.unwrap();
    }

    #[tokio::test]
    async fn stalled_write_expires_and_releases_queued_buffers() {
        let (tx, rx) = with_limits(MIN_CHARGE, MIN_CHARGE);
        let (_peer, pipe) = duplex(1);
        tx.send(b"slow".to_vec(), Traffic::Data).unwrap();
        tx.send(b"reply".to_vec(), Traffic::Control).unwrap();
        timeout(
            Duration::from_secs(1),
            rx.drain(pipe, Duration::from_millis(10)),
        )
        .await
        .unwrap();
        assert!(tx.is_closed());
        assert_eq!(tx.0.data.available_permits(), MIN_CHARGE);
        assert_eq!(tx.0.control.available_permits(), MIN_CHARGE);
    }
}
