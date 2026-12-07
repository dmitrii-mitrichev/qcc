//! The plugins shipped with the daemon.
//!
//! They are ordinary plugins: compiled from `plugins/` to components at build time
//! and installed into the plugin directory the same way a third-party plugin is.

use std::io;
use std::path::Path;

pub struct BundledPlugin {
    pub id: &'static str,
    pub manifest: &'static str,
    pub wasm: &'static [u8],
    /// Other files of the plugin (its web bundle), by path inside its directory.
    pub files: &'static [(&'static str, &'static [u8])],
}

pub const MANIFEST_FILE: &str = "plugin.toml";
/// File name bundled manifests use for the component.
pub const WASM_FILE: &str = "plugin.wasm";

pub const PLUGINS: &[BundledPlugin] = include!(concat!(env!("OUT_DIR"), "/bundle.rs"));

pub fn plugin(id: &str) -> Option<&'static BundledPlugin> {
    PLUGINS.iter().find(|plugin| plugin.id == id)
}

/// Install every bundled plugin as `<plugins_dir>/<id>/`, replacing an older copy.
/// Files that are already up to date are left untouched.
pub fn install(plugins_dir: &Path) -> io::Result<()> {
    for plugin in PLUGINS {
        let dir = plugins_dir.join(plugin.id);
        std::fs::create_dir_all(&dir)?;
        write_if_changed(&dir.join(WASM_FILE), plugin.wasm)?;
        write_if_changed(&dir.join(MANIFEST_FILE), plugin.manifest.as_bytes())?;
        for (path, contents) in plugin.files {
            let path = dir.join(path);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            write_if_changed(&path, contents)?;
        }
    }
    Ok(())
}

fn write_if_changed(path: &Path, contents: &[u8]) -> io::Result<()> {
    if std::fs::read(path).is_ok_and(|existing| existing == contents) {
        return Ok(());
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, contents)?;
    std::fs::rename(&tmp, path)
}

/// A plugin an earlier daemon shipped and this one no longer does.
struct Retired {
    id: &'static str,
    /// The `description` line of every manifest it shipped with. It tells the
    /// copy an older daemon installed from a third-party plugin that took the
    /// id later, which must be left alone.
    description: &'static str,
}

const RETIRED: &[Retired] = &[Retired {
    id: "reviewers",
    description: "Reviewers that look at a thread's changes when its agent is done, and leave \
                  their findings as line comments or send them to the agent.",
}];

/// Remove the copies of retired bundled plugins an older daemon installed.
/// Left in place, such a copy would load as a third-party plugin without
/// permissions and fail. Returns the ids removed and those that could not be.
pub fn remove_retired(plugins_dir: &Path) -> Vec<(&'static str, io::Result<()>)> {
    RETIRED
        .iter()
        .filter(|retired| is_retired_copy(&plugins_dir.join(retired.id), retired))
        .map(|retired| (retired.id, std::fs::remove_dir_all(plugins_dir.join(retired.id))))
        .collect()
}

fn is_retired_copy(dir: &Path, retired: &Retired) -> bool {
    let Ok(manifest) = std::fs::read_to_string(dir.join(MANIFEST_FILE)) else {
        return false;
    };
    let has_line = |line: String| manifest.lines().any(|existing| existing.trim() == line);
    has_line(format!("id = {:?}", retired.id))
        && has_line(format!("description = {:?}", retired.description))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_manifest(dir: &Path, manifest: &str) {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join(MANIFEST_FILE), manifest).unwrap();
    }

    #[test]
    fn the_copy_of_a_retired_plugin_is_removed_and_a_plugin_that_took_its_id_is_kept() {
        let temp = tempfile::tempdir().unwrap();
        let plugins = temp.path();
        let stale = plugins.join("reviewers");
        write_manifest(
            &stale,
            &format!(
                "id = \"reviewers\"\nname = \"Reviewers\"\ndescription = {:?}\nversion = \"0.1.0\"\n",
                RETIRED[0].description
            ),
        );
        std::fs::create_dir_all(stale.join("profiles")).unwrap();
        std::fs::write(stale.join("profiles/general.md"), "x").unwrap();

        let removed = remove_retired(plugins);
        assert_eq!(removed.len(), 1);
        assert!(removed[0].1.is_ok());
        assert!(!stale.exists());
        assert!(remove_retired(plugins).is_empty());

        write_manifest(&stale, "id = \"reviewers\"\ndescription = \"Someone else's\"\n");
        assert!(remove_retired(plugins).is_empty());
        assert!(stale.exists());
    }
}
