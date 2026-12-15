//! outstanding-mcp: tracks the items in a Claude Code session that are waiting
//! on the user, outside the transcript. See DESIGN.md.

mod session;
mod store;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use anyhow::Result;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{
    CallToolResult, ContentBlock, ErrorData as McpError, Implementation, ServerCapabilities,
    ServerConfig,
};
use rmcp::{
    ServerHandler, ServiceExt, schemars, tool, tool_handler, tool_router, transport::stdio,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use store::{Changes, ItemType};

const INSTRUCTIONS: &str = "Tracks the items in this session that are waiting on the user \
(decisions, questions, and choices you made provisionally) outside the chat transcript. The \
user reads the open items in a side panel and answers in ordinary messages.\n\
- `raise` an item for each new thing that needs the user. Write the description so it carries \
all the context needed to act on it, without reading the transcript.\n\
- Use type `blocking` when work is waiting on the answer, and `provisional` when you went ahead \
with a choice the user should confirm or change.\n\
- When the situation changes, `update` the item instead of raising a new one.\n\
- `list` returns the open items when you need their ids or want to check what is still open.\n\
- When the user answers an item, `resolve` it. Leave items they didn't address open.\n\
- Do not re-list open items in chat. The panel shows them.\n\
- A message starting `[questions panel]` is the user answering items from the panel. \
`approved` (provisional items): the user accepts the choice as decided. `dismissed` (provisional \
items): the user has seen it and has no objection; the choice stands, but the user hasn't made it \
their decision. Resolve each approved or dismissed item. `replied` (any item): the user's answer \
in their own words, in the lines that follow; act on it like any other message, and resolve the \
item only if the reply settles it.\n\
- Only the lead agent uses these tools; subagents report to the lead.";

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct RaiseParams {
    /// Short name for the item.
    name: String,
    /// The main body, in markdown. Everything the user needs to act on the item:
    /// what happened, what the options or the provisional choice are, and why it
    /// matters. Don't point back at the transcript.
    description: String,
    /// `blocking`: work is waiting on the answer. `provisional`: you went ahead
    /// with a choice the user should confirm or change.
    #[serde(rename = "type")]
    kind: ItemType,
    /// Optional structured data to attach, as any JSON value.
    extra: Option<Value>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct UpdateParams {
    /// The item's id.
    id: u64,
    /// New name.
    name: Option<String>,
    /// New description; replaces the whole body.
    description: Option<String>,
    /// New type.
    #[serde(rename = "type")]
    kind: Option<ItemType>,
    /// New structured data; replaces what was attached.
    extra: Option<Value>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
struct ResolveParams {
    /// The item's id.
    id: u64,
}

#[derive(Clone)]
struct Outstanding;

impl Outstanding {
    /// The items file for the session the agent is in right now.
    fn items_path(&self) -> Result<PathBuf> {
        let session = session::current_session_id()?;
        session::items_path(&session::projects_dir()?, &session)
    }

    /// Reads the items file without changing it.
    fn read<T: Serialize>(&self, op: impl FnOnce(&Path) -> Result<T>) -> CallToolResult {
        self.run(op, false)
    }

    /// Changes the items file, then tells viewers it changed.
    fn write<T: Serialize>(&self, op: impl FnOnce(&Path) -> Result<T>) -> CallToolResult {
        self.run(op, true)
    }

    /// Runs one read-modify-write of the items file. The agent can call tools
    /// in parallel, so these are serialized.
    fn run<T: Serialize>(
        &self,
        op: impl FnOnce(&Path) -> Result<T>,
        wrote: bool,
    ) -> CallToolResult {
        static FILE_LOCK: Mutex<()> = Mutex::new(());
        let _guard = FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let result = self.items_path().and_then(|path| op(&path));
        if wrote && result.is_ok() {
            session::signal_change();
        }
        match result {
            Ok(value) => CallToolResult::success(vec![ContentBlock::text(
                serde_json::to_string_pretty(&value).unwrap_or_default(),
            )]),
            Err(e) => CallToolResult::error(vec![ContentBlock::text(format!("{e:#}"))]),
        }
    }
}

#[tool_router]
impl Outstanding {
    #[tool(
        description = "This session's open items, for matching the user's answers to item \
        ids and checking what is still open (for example after context compaction). Don't \
        re-list them in chat."
    )]
    async fn list(&self) -> Result<CallToolResult, McpError> {
        Ok(self.read(|path| store::list(path).map(|items| serde_json::json!({ "items": items }))))
    }

    #[tool(
        description = "Record an item that needs the user: a decision, a question, or a \
        choice you made provisionally. Returns the item with its id."
    )]
    async fn raise(
        &self,
        Parameters(p): Parameters<RaiseParams>,
    ) -> Result<CallToolResult, McpError> {
        Ok(self.write(|path| store::raise(path, p.name, p.description, p.kind, p.extra)))
    }

    #[tool(
        description = "Change an open item in place when its situation changes. Only the \
        fields you pass are changed."
    )]
    async fn update(
        &self,
        Parameters(p): Parameters<UpdateParams>,
    ) -> Result<CallToolResult, McpError> {
        let changes = Changes {
            name: p.name,
            description: p.description,
            kind: p.kind,
            extra: p.extra,
        };
        Ok(self.write(|path| store::update(path, p.id, changes)))
    }

    #[tool(
        description = "Mark an open item resolved, once the user has answered it. It \
        disappears from the panel."
    )]
    async fn resolve(
        &self,
        Parameters(p): Parameters<ResolveParams>,
    ) -> Result<CallToolResult, McpError> {
        Ok(self.write(|path| store::resolve(path, p.id)))
    }
}

#[tool_handler]
impl ServerHandler for Outstanding {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(
                "outstanding",
                env!("CARGO_PKG_VERSION"),
            ))
            .with_instructions(INSTRUCTIONS)
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    // stdout is the MCP transport; logs go to stderr.
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::from_default_env().add_directive("warn".parse()?),
        )
        .with_writer(std::io::stderr)
        .with_ansi(false)
        .init();

    let service = Outstanding.serve(stdio()).await?;
    service.waiting().await?;
    Ok(())
}
