use super::DaemonState;
use crate::protocol::PtyDaemonSessionInfo;
use std::sync::Arc;

impl DaemonState {
    pub(super) fn session_infos(&self) -> Vec<PtyDaemonSessionInfo> {
        // Fixar a composição e a ordem da lista, sem reter o master ou o escritor.
        // Cada estado pode mudar entre a captura e a leitura de seus campos.
        let states: Vec<_> = {
            let sessions = self.sessions.lock().unwrap();
            sessions.values().map(|s| Arc::clone(&s.state)).collect()
        };
        states
            .into_iter()
            .map(|state| state.lock().unwrap().info())
            .collect()
    }

    pub(super) fn existing_info(&self, id: &str) -> Option<PtyDaemonSessionInfo> {
        loop {
            let state = {
                let sessions = self.sessions.lock().unwrap();
                Arc::clone(&sessions.get(id)?.state)
            };
            let info = state.lock().unwrap().info();
            // A espera pode ter coincidido com remoção ou reutilização do ID.
            let sessions = self.sessions.lock().unwrap();
            if Arc::ptr_eq(&sessions.get(id)?.state, &state) {
                return info.alive.then_some(info);
            }
        }
    }
}
