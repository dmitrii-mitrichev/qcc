//! What the user chose for the desktop app. The daemon only keeps it, checks it
//! against the slots and the blocks the app published, and tells watchers of a
//! change; what each setting means is the app's business.

use qcc_protocol::jsonrpc::{RpcError, codes};
use qcc_protocol::methods::{
    DESKTOP_UPDATED, DesktopCatalog, DesktopPublishParams, DesktopResult, DesktopSetParams,
    DesktopSettings, DesktopUpdatedNotification, Empty,
};
use serde::{Deserialize, Serialize};

use super::{Core, notify};
use crate::settings;

/// The contents of `desktop.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Stored {
    #[serde(default)]
    settings: DesktopSettings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    catalog: Option<DesktopCatalog>,
}

fn save_error(error: std::io::Error) -> RpcError {
    RpcError::new(codes::INTERNAL_ERROR, format!("cannot save the desktop settings: {error}"))
}

impl Core {
    pub(super) fn desktop_get(&self) -> DesktopResult {
        DesktopResult {
            settings: self.desktop.settings.clone(),
            catalog: self.desktop.catalog.clone(),
        }
    }

    pub(super) fn desktop_set(&mut self, p: DesktopSetParams) -> Result<DesktopResult, RpcError> {
        let DesktopSetParams { settings: next } = p;
        next.check(self.desktop.catalog.as_ref())
            .map_err(|message| RpcError::new(codes::INVALID_PARAMS, message))?;
        if next != self.desktop.settings {
            let stored = Stored { settings: next, catalog: self.desktop.catalog.clone() };
            settings::save(&self.config.desktop(), &stored).map_err(save_error)?;
            self.desktop = stored;
            let settings = &self.desktop.settings;
            self.watchers.retain(|watcher| {
                let params = DesktopUpdatedNotification {
                    subscription: watcher.subscription,
                    settings: settings.clone(),
                };
                notify(&watcher.out, DESKTOP_UPDATED, params)
            });
        }
        Ok(self.desktop_get())
    }

    pub(super) fn desktop_publish(&mut self, p: DesktopPublishParams) -> Result<Empty, RpcError> {
        if self.desktop.catalog.as_ref() == Some(&p.catalog) {
            return Ok(Empty {});
        }
        let stored = Stored { settings: self.desktop.settings.clone(), catalog: Some(p.catalog) };
        settings::save(&self.config.desktop(), &stored).map_err(save_error)?;
        self.desktop = stored;
        Ok(Empty {})
    }
}
