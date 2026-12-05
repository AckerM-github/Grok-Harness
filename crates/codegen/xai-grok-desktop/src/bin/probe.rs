//! Headless ACP probe for the desktop client.
//!
//! Connects to the shared grok leader exactly like the desktop app (same client
//! type, same capabilities), opens a session, optionally sends one prompt, and
//! prints every event as one JSON object per line. This is the only way to
//! exercise the ACP path on a machine without the webview.
//!
//! Exit codes: 0 success, 1 connection/protocol error, 2 timeout.

use std::io::Write;
use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::sync::broadcast;
use xai_grok_desktop::acp::{AcpClient, AcpEvent, allow_once_option_id};

const USAGE: &str =
    "usage: grok-desktop-probe [--cwd <path>] [--prompt <text>] [--timeout <secs>] [--auto-allow]";

struct Args {
    cwd: PathBuf,
    prompt: Option<String>,
    timeout: Duration,
    auto_allow: bool,
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(args) => args,
        Err(err) => {
            eprintln!("error: {err:#}");
            eprintln!("{USAGE}");
            return ExitCode::from(1);
        }
    };

    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("error: could not start the Tokio runtime: {err}");
            return ExitCode::from(1);
        }
    };

    let timeout = args.timeout;
    // The timer future must be created inside the runtime, otherwise Tokio
    // panics with "there is no reactor running".
    match runtime.block_on(async { tokio::time::timeout(timeout, run(args)).await }) {
        Ok(Ok(())) => ExitCode::SUCCESS,
        Ok(Err(err)) => {
            eprintln!("error: {err:#}");
            ExitCode::from(1)
        }
        Err(_) => {
            eprintln!(
                "error: timed out after {}s waiting for the grok leader (the stage above is where it stalled)",
                timeout.as_secs()
            );
            ExitCode::from(2)
        }
    }
}

fn parse_args() -> Result<Args> {
    let mut args = std::env::args().skip(1);
    let mut cwd = std::env::current_dir().context("could not determine the current directory")?;
    let mut prompt = None;
    let mut timeout = Duration::from_secs(60);
    let mut auto_allow = false;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--cwd" => {
                let value = next_value(&mut args, "--cwd")?;
                cwd = PathBuf::from(value);
            }
            "--prompt" => {
                prompt = Some(next_value(&mut args, "--prompt")?);
            }
            "--timeout" => {
                let value = next_value(&mut args, "--timeout")?;
                let secs: u64 = value
                    .parse()
                    .with_context(|| format!("--timeout expects whole seconds, got {value:?}"))?;
                if secs == 0 {
                    bail!("--timeout must be greater than zero");
                }
                timeout = Duration::from_secs(secs);
            }
            "--auto-allow" => auto_allow = true,
            "--help" | "-h" => {
                println!("{USAGE}");
                std::process::exit(0);
            }
            other => bail!("unknown argument {other:?}"),
        }
    }

    Ok(Args {
        cwd,
        prompt,
        timeout,
        auto_allow,
    })
}

fn next_value(args: &mut impl Iterator<Item = String>, flag: &str) -> Result<String> {
    args.next()
        .with_context(|| format!("{flag} requires a value"))
}

async fn run(args: Args) -> Result<()> {
    // Progress goes to stderr so stdout stays pure JSON lines.
    eprintln!("connecting to the grok leader...");
    let client = AcpClient::connect()
        .await
        .context("could not connect to the grok leader")?;
    eprintln!("initializing ACP...");
    client.initialize().await.context("initialize failed")?;

    eprintln!("creating a session in {}", args.cwd.display());
    let session_id = client
        .new_session(&args.cwd)
        .await
        .context("session/new failed")?;
    emit(json!({"event": "session", "id": session_id}))?;

    let Some(prompt) = args.prompt else {
        return Ok(());
    };

    let mut events = client.events();
    let prompt_future = client.prompt(&session_id, &prompt);
    tokio::pin!(prompt_future);

    loop {
        tokio::select! {
            event = events.recv() => {
                match event {
                    Ok(AcpEvent::Update { session_id, update }) => {
                        emit(json!({"event": "update", "session_id": session_id, "update": update}))?;
                    }
                    Ok(AcpEvent::Resolved { session_id, tool_call_id }) => {
                        emit(json!({"event": "resolved", "session_id": session_id, "tool_call_id": tool_call_id}))?;
                    }
                    Ok(AcpEvent::Request { id, method, params }) => {
                        emit(json!({"event": "request", "id": id, "method": method, "params": params}))?;
                        answer_request(&client, id, &method, &params, args.auto_allow)?;
                    }
                    Ok(AcpEvent::Disconnected) => bail!("the leader connection closed"),
                    Err(broadcast::error::RecvError::Lagged(count)) => {
                        eprintln!("warning: dropped {count} events because the probe fell behind");
                    }
                    Err(broadcast::error::RecvError::Closed) => bail!("the ACP event stream closed"),
                }
            }
            response = &mut prompt_future => {
                let response = response.context("session/prompt failed")?;
                let stop_reason = response
                    .get("stopReason")
                    .or_else(|| response.get("stop_reason"))
                    .cloned()
                    .unwrap_or(Value::Null);
                emit(json!({"event": "done", "session_id": session_id, "stop_reason": stop_reason}))?;
                return Ok(());
            }
        }
    }
}

fn answer_request(
    client: &AcpClient,
    id: Value,
    method: &str,
    params: &Value,
    auto_allow: bool,
) -> Result<()> {
    if method != "session/request_permission" {
        // The desktop advertises no filesystem or terminal capabilities, so any
        // other reverse request is a protocol surprise. Answer it instead of
        // leaving the agent waiting.
        client.answer_error(
            id,
            -32601,
            format!("grok-desktop does not support {method}"),
        )?;
        return Ok(());
    }

    if !auto_allow {
        eprintln!(
            "note: permission request received; re-run with --auto-allow to answer it automatically (leaving it pending)"
        );
        return Ok(());
    }

    let Some(option_id) = allow_once_option_id(params) else {
        eprintln!("note: permission request has no allow_once option; leaving it pending");
        return Ok(());
    };

    client.answer(id, json!({"outcome": "selected", "optionId": option_id}))?;
    eprintln!("auto-allowed permission request with option {option_id}");
    Ok(())
}

fn emit(value: Value) -> Result<()> {
    let mut stdout = std::io::stdout().lock();
    serde_json::to_writer(&mut stdout, &value)?;
    writeln!(stdout)?;
    stdout.flush()?;
    Ok(())
}
