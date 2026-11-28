//! Files where a thread works: the app's viewer and file tree read them
//! (`thread.read_file`, `thread.list_dir`, `thread.stat`), and so does the
//! `files` import, by which plugins read text files there and in their own data
//! folder. Nothing outside those folders is read, whatever a path says.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use base64::Engine as _;
use qcc_domain::guess_mime;
use qcc_plugin_host::FileRoot;
use qcc_protocol::jsonrpc::{RpcError, codes};
use qcc_protocol::methods::{
    FileContent, PathMatch, ThreadListDirParams, ThreadListDirResult, ThreadPathsParams,
    ThreadPathsResult, ThreadReadFileParams, ThreadReadFileResult, ThreadStatParams,
    ThreadStatResult,
};

use super::{Core, Responder, thread_not_found};
use crate::paths::{DEFAULT_LIMIT, MAX_LIMIT, list_dir};

/// The largest file a plugin reads whole.
const MAX_FILE_BYTES: u64 = 1024 * 1024;

/// The largest text `thread.read_file` reads unless asked for less or more.
const DEFAULT_TEXT_BYTES: u64 = 2 * 1024 * 1024;

/// The most `thread.read_file` reads of anything.
const MAX_READ_BYTES: u64 = 16 * 1024 * 1024;

/// How much of a file is looked at to tell text from binary.
const SNIFF_BYTES: usize = 8 * 1024;

/// The most paths one `thread.stat` asks about.
const MAX_STAT_PATHS: usize = 1000;

fn invalid(message: impl Into<String>) -> RpcError {
    RpcError::new(codes::INVALID_PARAMS, message)
}

impl Core {
    /// `thread.paths`: matched off the core task, since a scan can take a while.
    /// A working directory that is not there yet (its environment is being
    /// prepared) has no paths.
    pub(super) fn thread_paths(&self, p: ThreadPathsParams, responder: Responder) {
        let Some(thread) = self.supervisor.thread(&p.thread_id) else {
            return responder.reply::<ThreadPathsResult>(Err(thread_not_found(&p.thread_id)));
        };
        let root = PathBuf::from(&thread.cwd);
        let limit = p.limit.map_or(DEFAULT_LIMIT, |limit| (limit as usize).min(MAX_LIMIT));
        let index = self.paths.clone();
        tokio::task::spawn_blocking(move || {
            let (paths, incomplete) = if root.is_dir() {
                index.search(&root, &p.query, limit)
            } else {
                (Vec::new(), false)
            };
            responder.reply(Ok(ThreadPathsResult { paths, incomplete }));
        });
    }

    /// The working directory of a thread, for the app's reads of its files.
    fn thread_root(&self, thread_id: &qcc_domain::ThreadId) -> Result<PathBuf, RpcError> {
        self.supervisor
            .thread(thread_id)
            .map(|thread| PathBuf::from(&thread.cwd))
            .ok_or_else(|| thread_not_found(thread_id))
    }

    /// `thread.read_file`, off the core task.
    pub(super) fn thread_read_file(&self, p: ThreadReadFileParams, responder: Responder) {
        let root = match self.thread_root(&p.thread_id) {
            Ok(root) => root,
            Err(error) => return responder.reply::<ThreadReadFileResult>(Err(error)),
        };
        let limit = p.max_bytes.unwrap_or(DEFAULT_TEXT_BYTES).min(MAX_READ_BYTES);
        tokio::task::spawn_blocking(move || responder.reply(read_file(&root, &p.path, limit)));
    }

    /// `thread.list_dir`, off the core task.
    pub(super) fn thread_list_dir(&self, p: ThreadListDirParams, responder: Responder) {
        let root = match self.thread_root(&p.thread_id) {
            Ok(root) => root,
            Err(error) => return responder.reply::<ThreadListDirResult>(Err(error)),
        };
        tokio::task::spawn_blocking(move || responder.reply(read_dir(&root, &p.path)));
    }

    /// `thread.stat`, off the core task.
    pub(super) fn thread_stat(&self, p: ThreadStatParams, responder: Responder) {
        let root = match self.thread_root(&p.thread_id) {
            Ok(root) => root,
            Err(error) => return responder.reply::<ThreadStatResult>(Err(error)),
        };
        if p.paths.len() > MAX_STAT_PATHS {
            return responder.reply::<ThreadStatResult>(Err(invalid(format!(
                "at most {MAX_STAT_PATHS} paths at once"
            ))));
        }
        tokio::task::spawn_blocking(move || {
            responder.reply(Ok(ThreadStatResult { found: stat(&root, &p.paths) }))
        });
    }

    /// The folder a plugin's `files` call counts from.
    fn file_root(&self, plugin: &str, root: &FileRoot) -> Result<PathBuf, String> {
        match root {
            FileRoot::Own => Ok(self.config.plugin_data_dir(plugin)),
            FileRoot::Thread(id) => self
                .supervisor
                .thread(id)
                .map(|thread| PathBuf::from(&thread.cwd))
                .ok_or_else(|| format!("thread {id} does not exist")),
            FileRoot::WorkingDir(dir) => {
                let wanted = Path::new(dir);
                let wanted_real = wanted.canonicalize().ok();
                let known = self.supervisor.threads().any(|thread| {
                    let cwd = Path::new(&thread.cwd);
                    cwd == wanted
                        || (wanted_real.is_some() && cwd.canonicalize().ok() == wanted_real)
                });
                if known {
                    Ok(wanted.to_path_buf())
                } else {
                    Err(format!("{dir:?} is not a folder a thread works in"))
                }
            }
            // Which folders under it may be read, the host checked against the
            // plugin's `home-files` permission.
            FileRoot::Home => std::env::var_os("HOME")
                .filter(|home| !home.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| "the home folder is not known".to_owned()),
        }
    }

    pub(super) fn plugin_read_file(
        &self,
        plugin: &str,
        root: &FileRoot,
        path: &str,
    ) -> Result<Option<String>, String> {
        let Some(path) = inside(&self.file_root(plugin, root)?, path)? else {
            return Ok(None);
        };
        if !path.is_file() {
            return Ok(None);
        }
        let file =
            std::fs::File::open(&path).map_err(|error| format!("cannot read {path:?}: {error}"))?;
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| format!("cannot read {path:?}: {error}"))?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(format!("{path:?} is larger than {MAX_FILE_BYTES} bytes"));
        }
        String::from_utf8(bytes).map(Some).map_err(|_| format!("{path:?} is not text"))
    }

    pub(super) fn plugin_list_files(
        &self,
        plugin: &str,
        root: &FileRoot,
        dir: &str,
    ) -> Result<Vec<String>, String> {
        let Some(dir) = inside(&self.file_root(plugin, root)?, dir)? else {
            return Ok(Vec::new());
        };
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return Ok(Vec::new());
        };
        let mut names: Vec<String> =
            entries.flatten().filter_map(|entry| entry.file_name().into_string().ok()).collect();
        names.sort();
        Ok(names)
    }
}

/// `relative` as the working directory has it: `/`-separated, without `.` parts.
/// Only meaningful for a path [`inside`] took.
fn normalized(relative: &str) -> String {
    Path::new(relative)
        .components()
        .filter_map(|c| match c {
            Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// A file under `root` read to be shown: text up to `limit` bytes, a picture up to
/// [`MAX_READ_BYTES`], anything else only named.
fn read_file(root: &Path, relative: &str, limit: u64) -> Result<ThreadReadFileResult, RpcError> {
    let not_found = || invalid(format!("{relative} does not exist"));
    let path = inside(root, relative).map_err(invalid)?.ok_or_else(not_found)?;
    let metadata = std::fs::metadata(&path).map_err(|_| not_found())?;
    if metadata.is_dir() {
        return Err(invalid(format!("{relative} is a folder")));
    }
    let size = metadata.len();
    let cannot = |error: std::io::Error| invalid(format!("cannot read {relative}: {error}"));
    let mut file = std::fs::File::open(&path).map_err(cannot)?;
    let mut head = vec![0; SNIFF_BYTES];
    let read = read_up_to(&mut file, &mut head).map_err(cannot)?;
    head.truncate(read);
    let name = path.file_name().map(|name| name.to_string_lossy()).unwrap_or_default();
    let mime = guess_mime(&name, &head);
    let picture = mime.starts_with("image/");
    let most = if picture { MAX_READ_BYTES } else { limit };
    let result = |content| ThreadReadFileResult { path: normalized(relative), size, content };
    if size > most {
        return Ok(result(FileContent::TooLarge { limit: most }));
    }
    if !picture && head.contains(&0) {
        return Ok(result(FileContent::Binary));
    }
    let mut bytes = head;
    // The file may have grown since it was measured: never more than the limit.
    (&mut file).take(most + 1 - bytes.len() as u64).read_to_end(&mut bytes).map_err(cannot)?;
    if bytes.len() as u64 > most {
        return Ok(result(FileContent::TooLarge { limit: most }));
    }
    let content = if picture {
        FileContent::Image {
            mime: mime.to_owned(),
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        }
    } else {
        match String::from_utf8(bytes) {
            Ok(text) => FileContent::Text { text },
            Err(_) => FileContent::Binary,
        }
    };
    Ok(result(content))
}

/// Fill `buffer` as far as the file goes.
fn read_up_to(file: &mut std::fs::File, buffer: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buffer.len() {
        match file.read(&mut buffer[filled..])? {
            0 => break,
            n => filled += n,
        }
    }
    Ok(filled)
}

/// The entries of a folder under `root`.
fn read_dir(root: &Path, relative: &str) -> Result<ThreadListDirResult, RpcError> {
    let not_found = || invalid(format!("{relative:?} does not exist"));
    let dir = inside(root, relative).map_err(invalid)?.ok_or_else(not_found)?;
    if !dir.is_dir() {
        return Err(invalid(format!("{relative} is not a folder")));
    }
    let root = root.canonicalize().map_err(|_| not_found())?;
    let (entries, incomplete) = list_dir(&root, &dir, &normalized(relative));
    Ok(ThreadListDirResult { entries, incomplete })
}

/// Which of `paths` are there under `root`; a path that leads out is not.
fn stat(root: &Path, paths: &[String]) -> Vec<PathMatch> {
    paths
        .iter()
        .filter_map(|relative| {
            let path = inside(root, relative).ok()??;
            Some(PathMatch { path: relative.clone(), dir: path.is_dir(), positions: Vec::new() })
        })
        .collect()
}

/// `relative` under `root`, if it is there. A path that climbs out, by `..`, by
/// being absolute or through a link, is refused; one that does not exist is `None`.
fn inside(root: &Path, relative: &str) -> Result<Option<PathBuf>, String> {
    let relative = Path::new(relative);
    let plain =
        relative.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if !plain {
        return Err(format!("{relative:?} must be a relative path that stays inside its folder"));
    }
    let (Ok(root), Ok(path)) = (root.canonicalize(), root.join(relative).canonicalize()) else {
        return Ok(None);
    };
    if !path.starts_with(&root) {
        return Err(format!("{relative:?} leads out of its folder"));
    }
    Ok(Some(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_stays_inside_its_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        std::fs::create_dir_all(root.join(".qcc/reviewers")).unwrap();
        std::fs::write(root.join(".qcc/reviewers/a.md"), "a").unwrap();
        std::fs::write(dir.path().join("secret"), "s").unwrap();

        let found = inside(&root, ".qcc/reviewers/a.md").unwrap().unwrap();
        assert!(found.ends_with(".qcc/reviewers/a.md"));
        assert_eq!(inside(&root, "missing.md").unwrap(), None);
        assert!(inside(&root, "../secret").is_err());
        assert!(inside(&root, "/etc/passwd").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("secret"), root.join("link")).unwrap();
            assert!(inside(&root, "link").is_err(), "a link out of the root is refused");
        }
    }

    fn content(root: &Path, path: &str) -> FileContent {
        read_file(root, path, DEFAULT_TEXT_BYTES).unwrap().content
    }

    #[test]
    fn files_are_read_as_text_pictures_or_neither() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.rs"), "fn main() {}\n").unwrap();
        std::fs::write(root.join("logo.png"), b"\x89PNG\r\n\x1a\n\0\0rest").unwrap();
        std::fs::write(root.join("blob.bin"), [1u8, 0, 2, 3]).unwrap();
        std::fs::write(root.join("latin1.txt"), [b'c', b'a', b'f', 0xe9]).unwrap();
        std::fs::write(root.join("big.txt"), "x".repeat(100)).unwrap();

        let read = read_file(root, "./src/a.rs", DEFAULT_TEXT_BYTES).unwrap();
        assert_eq!(read.path, "src/a.rs");
        assert_eq!(read.size, 13);
        assert_eq!(read.content, FileContent::Text { text: "fn main() {}\n".into() });
        let FileContent::Image { mime, data } = content(root, "logo.png") else {
            panic!("a picture is read as one");
        };
        assert_eq!(mime, "image/png");
        assert!(!data.is_empty());
        assert_eq!(content(root, "blob.bin"), FileContent::Binary);
        assert_eq!(content(root, "latin1.txt"), FileContent::Binary);
        assert_eq!(
            read_file(root, "big.txt", 10).unwrap().content,
            FileContent::TooLarge { limit: 10 }
        );
        assert!(read_file(root, "src", DEFAULT_TEXT_BYTES).is_err(), "a folder is not a file");
        assert!(read_file(root, "missing.rs", DEFAULT_TEXT_BYTES).is_err());
    }

    #[test]
    fn nothing_outside_the_root_is_read_listed_or_found() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.rs"), "a").unwrap();
        std::fs::create_dir(dir.path().join("outside")).unwrap();
        std::fs::write(dir.path().join("secret"), "s").unwrap();
        std::fs::write(dir.path().join("outside/x"), "x").unwrap();

        for path in ["../secret", "src/../../secret", "/etc/passwd"] {
            assert!(read_file(&root, path, DEFAULT_TEXT_BYTES).is_err(), "{path} is refused");
            assert!(read_dir(&root, path).is_err(), "{path} is not listed");
        }
        assert!(read_dir(&root, "..").is_err());
        let paths: Vec<String> =
            ["src/a.rs", "src", "../secret", "/etc/passwd", "missing"].map(String::from).into();
        let found: Vec<(String, bool)> =
            stat(&root, &paths).into_iter().map(|m| (m.path, m.dir)).collect();
        assert_eq!(found, [("src/a.rs".to_owned(), false), ("src".to_owned(), true)]);

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(dir.path().join("secret"), root.join("secret-link")).unwrap();
            symlink(dir.path().join("outside"), root.join("outside-link")).unwrap();
            symlink(root.join("src/a.rs"), root.join("inner-link")).unwrap();
            assert!(read_file(&root, "secret-link", DEFAULT_TEXT_BYTES).is_err());
            assert!(read_file(&root, "outside-link/x", DEFAULT_TEXT_BYTES).is_err());
            assert!(read_dir(&root, "outside-link").is_err());
            let links: Vec<String> = ["secret-link", "outside-link/x"].map(String::from).into();
            assert!(stat(&root, &links).is_empty());
            // A link that stays inside is read, and listed; those leading out are not.
            assert_eq!(content(&root, "inner-link"), FileContent::Text { text: "a".into() });
            let names: Vec<(String, bool)> = read_dir(&root, "")
                .unwrap()
                .entries
                .into_iter()
                .map(|e| (e.name, e.link))
                .collect();
            assert_eq!(names, [("src".to_owned(), false), ("inner-link".to_owned(), true)]);
            // A folder reached through a link lists its entries under the link.
            symlink(root.join("src"), root.join("src-link")).unwrap();
            let through: Vec<String> = read_dir(&root, "./src-link")
                .unwrap()
                .entries
                .into_iter()
                .map(|e| e.path)
                .collect();
            assert_eq!(through, ["src-link/a.rs"]);
        }
    }

    #[test]
    fn a_folder_lists_as_git_sees_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("src/deep")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/x")).unwrap();
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::create_dir_all(root.join(".github")).unwrap();
        std::fs::write(root.join(".gitignore"), "/build\n*.log\n").unwrap();
        std::fs::write(root.join("README.md"), "r").unwrap();
        std::fs::write(root.join("debug.log"), "l").unwrap();
        std::fs::write(root.join("src/lib.rs"), "l").unwrap();
        std::fs::write(root.join("src/trace.log"), "l").unwrap();

        let listed = read_dir(root, "").unwrap();
        let names: Vec<(&str, bool)> =
            listed.entries.iter().map(|e| (e.name.as_str(), e.dir)).collect();
        assert_eq!(
            names,
            [(".github", true), ("src", true), (".gitignore", false), ("README.md", false)]
        );
        assert_eq!(listed.entries[3].size, Some(1));
        let inner = read_dir(root, "src").unwrap();
        let paths: Vec<&str> = inner.entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["src/deep", "src/lib.rs"], "the root's .gitignore holds below it");
    }
}
