use super::{OutputPhase, PtyDaemonAttachResult, PtySessionState, UnboundedSender};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};

// O leitor e a espera pelo filho podem manter o estado vivo após a remoção
// do mapa global. O ID sozinho já pode apontar para outra sessão.
pub(crate) struct Subscriptions {
    client_id: u64,
    states: HashMap<String, Weak<Mutex<PtySessionState>>>,
}

impl Subscriptions {
    pub(crate) fn new(client_id: u64) -> Self {
        Self {
            client_id,
            states: HashMap::new(),
        }
    }

    pub(crate) fn attach<T>(
        &mut self,
        id: String,
        state: &Arc<Mutex<PtySessionState>>,
        tx: UnboundedSender<Vec<u8>>,
        responder: impl FnOnce(PtyDaemonAttachResult) -> T,
    ) -> T {
        if let Some(previous) = self.states.insert(id, Arc::downgrade(state)) {
            // Reanexar à mesma sessão deve entregar o lote pendente ao cliente.
            if previous.as_ptr() != Arc::as_ptr(state) {
                self.unsubscribe(&previous);
            }
        }
        let mut s = state.lock().unwrap();
        s.flush_coalescer();
        if s.output_phase != OutputPhase::Closed {
            s.subscribers.insert(self.client_id, tx);
        }
        // Enfileirar antes de soltar o estado. Uma leitura ou saída logo após
        // a captura já não faz parte do replay. Não esperar pelo pipe aqui.
        responder(PtyDaemonAttachResult {
            session: s.info(),
            snapshot: s.screen.snapshot(),
            prologue: s.modes.prologue(),
            ring_tail: s.ring.snapshot(),
        })
    }

    fn unsubscribe(&self, target: &Weak<Mutex<PtySessionState>>) {
        if let Some(state) = target.upgrade() {
            state.lock().unwrap().subscribers.remove(&self.client_id);
        }
    }

    pub(crate) fn detach(&mut self, id: &str) {
        if let Some(target) = self.states.remove(id) {
            self.unsubscribe(&target);
        }
    }

    pub(crate) fn disconnect(self) {
        for target in self.states.values() {
            self.unsubscribe(target);
        }
    }
}
