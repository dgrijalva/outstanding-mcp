//! The items file: one JSON document per session.
//!
//! Resolved items stay in the file so they can be recovered by hand, but every
//! operation here treats them as deleted.

use std::path::Path;

use anyhow::{Context, Result, bail};
use chrono::{DateTime, Local};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ItemType {
    /// Work is waiting on the answer.
    Blocking,
    /// The agent went ahead with a choice the user should confirm or change.
    Provisional,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Open,
    Resolved,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: u64,
    pub name: String,
    pub description: String,
    #[serde(rename = "type")]
    pub kind: ItemType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<Value>,
    pub created: DateTime<Local>,
    pub updated: DateTime<Local>,
    pub status: Status,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct ItemsFile {
    pub items: Vec<Item>,
}

/// Fields to change on an item; `None` leaves a field as it is.
#[derive(Debug, Default)]
pub struct Changes {
    pub name: Option<String>,
    pub description: Option<String>,
    pub kind: Option<ItemType>,
    pub extra: Option<Value>,
}

/// Reads the file; a file that doesn't exist yet has no items.
pub fn load(path: &Path) -> Result<ItemsFile> {
    match std::fs::read(path) {
        Ok(bytes) => {
            serde_json::from_slice(&bytes).with_context(|| format!("parsing {}", path.display()))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(ItemsFile::default()),
        Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
    }
}

/// Writes the whole file at once (temp file + rename), so a watcher never sees
/// it half-written.
pub fn save(path: &Path, file: &ItemsFile) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_vec_pretty(file)?;
    std::fs::write(&tmp, json).with_context(|| format!("writing {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("replacing {}", path.display()))?;
    Ok(())
}

/// The open items, in id order.
pub fn list(path: &Path) -> Result<Vec<Item>> {
    let mut items: Vec<Item> = load(path)?
        .items
        .into_iter()
        .filter(|i| i.status == Status::Open)
        .collect();
    items.sort_by_key(|i| i.id);
    Ok(items)
}

pub fn raise(
    path: &Path,
    name: String,
    description: String,
    kind: ItemType,
    extra: Option<Value>,
) -> Result<Item> {
    let mut file = load(path)?;
    let id = file.items.iter().map(|i| i.id).max().unwrap_or(0) + 1;
    let now = Local::now();
    let item = Item {
        id,
        name,
        description,
        kind,
        extra,
        created: now,
        updated: now,
        status: Status::Open,
    };
    file.items.push(item.clone());
    save(path, &file)?;
    Ok(item)
}

pub fn update(path: &Path, id: u64, changes: Changes) -> Result<Item> {
    let mut file = load(path)?;
    let item = open_item(&mut file, id)?;
    if let Some(name) = changes.name {
        item.name = name;
    }
    if let Some(description) = changes.description {
        item.description = description;
    }
    if let Some(kind) = changes.kind {
        item.kind = kind;
    }
    if let Some(extra) = changes.extra {
        item.extra = Some(extra);
    }
    item.updated = Local::now();
    let item = item.clone();
    save(path, &file)?;
    Ok(item)
}

pub fn resolve(path: &Path, id: u64) -> Result<Item> {
    let mut file = load(path)?;
    let item = open_item(&mut file, id)?;
    item.status = Status::Resolved;
    item.updated = Local::now();
    let item = item.clone();
    save(path, &file)?;
    Ok(item)
}

/// An open item by id. Resolved items count as deleted.
fn open_item(file: &mut ItemsFile, id: u64) -> Result<&mut Item> {
    match file
        .items
        .iter_mut()
        .find(|i| i.id == id && i.status == Status::Open)
    {
        Some(item) => Ok(item),
        None => bail!("no open item {id}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn path() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.outstanding.json");
        (dir, path)
    }

    fn raise_one(path: &Path, name: &str) -> Item {
        raise(path, name.into(), "body".into(), ItemType::Blocking, None).unwrap()
    }

    #[test]
    fn raise_numbers_items_and_persists_them() {
        let (_dir, path) = path();
        assert_eq!(raise_one(&path, "a").id, 1);
        assert_eq!(raise_one(&path, "b").id, 2);

        let file = load(&path).unwrap();
        assert_eq!(file.items.len(), 2);
        assert_eq!(file.items[1].name, "b");
        assert_eq!(file.items[1].status, Status::Open);
        assert_eq!(file.items[1].created, file.items[1].updated);
    }

    #[test]
    fn ids_are_not_reused_after_resolving() {
        let (_dir, path) = path();
        raise_one(&path, "a");
        let b = raise_one(&path, "b");
        resolve(&path, b.id).unwrap();
        assert_eq!(raise_one(&path, "c").id, 3);
    }

    #[test]
    fn update_changes_only_given_fields() {
        let (_dir, path) = path();
        let a = raise_one(&path, "a");
        let updated = update(
            &path,
            a.id,
            Changes {
                description: Some("new body".into()),
                kind: Some(ItemType::Provisional),
                extra: Some(json!({ "pr": 717 })),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(updated.name, "a");
        assert_eq!(updated.description, "new body");
        assert_eq!(updated.kind, ItemType::Provisional);
        assert_eq!(updated.extra, Some(json!({ "pr": 717 })));
        assert_eq!(updated.created, a.created);
        assert!(updated.updated >= a.updated);
    }

    #[test]
    fn resolved_items_behave_as_deleted() {
        let (_dir, path) = path();
        let a = raise_one(&path, "a");
        resolve(&path, a.id).unwrap();
        assert!(resolve(&path, a.id).is_err());
        assert!(update(&path, a.id, Changes::default()).is_err());
        // Still in the file, for recovery by hand.
        assert_eq!(load(&path).unwrap().items[0].status, Status::Resolved);
    }

    #[test]
    fn list_returns_only_open_items() {
        let (_dir, path) = path();
        assert!(list(&path).unwrap().is_empty());
        raise_one(&path, "a");
        let b = raise_one(&path, "b");
        raise_one(&path, "c");
        resolve(&path, b.id).unwrap();
        let names: Vec<_> = list(&path).unwrap().into_iter().map(|i| i.name).collect();
        assert_eq!(names, ["a", "c"]);
    }

    #[test]
    fn unknown_id_is_an_error() {
        let (_dir, path) = path();
        assert!(resolve(&path, 9).is_err());
    }

    #[test]
    fn file_format() {
        let (_dir, path) = path();
        raise(
            &path,
            "keyring 4".into(),
            "**Decision needed**".into(),
            ItemType::Provisional,
            None,
        )
        .unwrap();
        let raw: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let item = &raw["items"][0];
        assert_eq!(item["type"], "provisional");
        assert_eq!(item["status"], "open");
        assert!(item.get("extra").is_none());
        assert!(item["created"].is_string());
    }
}
