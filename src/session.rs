//! Which Claude Code session this server belongs to, and where its items file lives.
//!
//! The session can change under a running server: `/clear` starts a new session
//! but keeps the MCP server process, whose `CLAUDE_CODE_SESSION_ID` is then stale.
//! Inside herdr-core the terminal stays the same, and a SessionStart hook
//! keeps the terminal's `claude.session` label current, so that is read on every
//! call. Outside herdr-core the environment variable is all there is.

use std::path::{Path, PathBuf};
use std::process::Command;

use anyhow::{Context, Result, bail};
use serde_json::Value;

/// The terminal label a SessionStart hook keeps set to the session the
/// terminal runs (see herdr/hooks/claude-session-label.sh).
const SESSION_LABEL: &str = "claude.session";

/// The session this server's agent is in right now.
pub fn current_session_id() -> Result<String> {
    match std::env::var("HC_TERMINAL_ID") {
        Ok(terminal) if !terminal.is_empty() => terminal_session(&terminal),
        _ => std::env::var("CLAUDE_CODE_SESSION_ID")
            .context("no HC_TERMINAL_ID or CLAUDE_CODE_SESSION_ID in the environment"),
    }
}

/// The terminal label set after every change to the items file, so viewers
/// (the Herdr Questions panel) know to re-read it. Herdr passes labels between
/// machines as live data, so this works for remote terminals without a file
/// watcher.
const REVISION_LABEL: &str = "outstanding.rev";

/// Inside herdr-core, bumps the terminal's `outstanding.rev` label. Best
/// effort: a failure is logged and the change itself still stands.
pub fn signal_change() {
    let Ok(terminal) = std::env::var("HC_TERMINAL_ID") else {
        return;
    };
    if terminal.is_empty() {
        return;
    }
    let rev = chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Nanos, true);
    let result = Command::new("hc")
        .args(["label", &terminal, &format!("{REVISION_LABEL}={rev}")])
        .output();
    match result {
        Ok(out) if out.status.success() => {}
        Ok(out) => tracing::warn!(
            "hc label {terminal}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ),
        Err(e) => tracing::warn!("couldn't run hc: {e}"),
    }
}

/// Reads the terminal's `claude.session` label with `hc get <terminal> --json`.
fn terminal_session(terminal: &str) -> Result<String> {
    let out = Command::new("hc")
        .args(["get", terminal, "--json"])
        .output()
        .context("couldn't run hc")?;
    if !out.status.success() {
        bail!(
            "hc get {terminal}: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    let json: Value = serde_json::from_slice(&out.stdout).context("parsing hc get output")?;
    session_label(&json).with_context(|| format!("terminal {terminal}"))
}

/// The `claude.session` label from `hc get --json` output.
fn session_label(terminal: &Value) -> Result<String> {
    match terminal["labels"][SESSION_LABEL].as_str() {
        Some(session) if !session.is_empty() => Ok(session.to_string()),
        _ => bail!("no {SESSION_LABEL} label"),
    }
}

/// `~/.claude/projects`, where Claude Code keeps transcripts.
pub fn projects_dir() -> Result<PathBuf> {
    let home = std::env::var("HOME").context("HOME is not set")?;
    Ok(PathBuf::from(home).join(".claude/projects"))
}

/// The items file for a session: beside its transcript.
pub fn items_path(projects: &Path, session: &str) -> Result<PathBuf> {
    let transcript = format!("{session}.jsonl");
    let entries =
        std::fs::read_dir(projects).with_context(|| format!("reading {}", projects.display()))?;
    for entry in entries {
        let dir = entry?.path();
        if dir.join(&transcript).is_file() {
            return Ok(dir.join(format!("{session}.outstanding.json")));
        }
    }
    bail!(
        "no transcript for session {session} under {}",
        projects.display()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_session_label() {
        let terminal = json!({ "labels": { "claude.session": "abc", "where": "x" } });
        assert_eq!(session_label(&terminal).unwrap(), "abc");
    }

    #[test]
    fn missing_or_empty_label_is_an_error() {
        assert!(session_label(&json!({ "labels": {} })).is_err());
        assert!(session_label(&json!({ "labels": { "claude.session": "" } })).is_err());
        assert!(session_label(&json!({})).is_err());
    }

    #[test]
    fn items_file_sits_beside_the_transcript() {
        let projects = tempfile::tempdir().unwrap();
        let other = projects.path().join("-other");
        let mine = projects.path().join("-mine");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::create_dir_all(&mine).unwrap();
        std::fs::write(mine.join("s1.jsonl"), "").unwrap();

        let path = items_path(projects.path(), "s1").unwrap();
        assert_eq!(path, mine.join("s1.outstanding.json"));
    }

    #[test]
    fn no_transcript_is_an_error() {
        let projects = tempfile::tempdir().unwrap();
        assert!(items_path(projects.path(), "nope").is_err());
    }
}
