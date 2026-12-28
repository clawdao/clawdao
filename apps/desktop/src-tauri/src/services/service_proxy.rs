//! services/service_proxy.rs — minimal HTTP proxy for runtime-loaded
//! "remote" services.
//!
//! When a service manifest has `runtime: "remote"` and a `proxyBaseUrl`,
//! the Rust side does not spawn anything — it just forwards HTTP calls
//! from the renderer (or other Rust subsystems) to that URL. The
//! auth header is added automatically when `manifest.authTokenEnv` is
//! set (env-var name like `HERMES_TOKEN`).
//!
//! ponytail: this is a thin `reqwest` wrapper, not a full reverse
//! proxy. It exists to keep the CORS-free, auth-token-managed path
//! inside the Tauri shell so third-party services don't need to expose
//! CORS headers or accept the renderer's Bearer token directly.
//! Add streaming, multipart, etc. when a concrete service needs them.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // exposed for future Tauri command surface
pub struct ProxyRequest {
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct ProxyResponse {
    pub status: u16,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    pub body: Value,
}

/// Forward an HTTP request through `reqwest`. Returns the status +
/// response body (parsed as JSON if possible, otherwise as a JSON
/// string under `body.raw`).
#[allow(dead_code)]
pub async fn forward(req: ProxyRequest, bearer_token: Option<&str>) -> Result<ProxyResponse, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("reqwest build: {}", e))?;

    let mut builder = match req.method.to_uppercase().as_str() {
        "GET" => client.get(&req.url),
        "POST" => client.post(&req.url),
        "PUT" => client.put(&req.url),
        "DELETE" => client.delete(&req.url),
        "PATCH" => client.patch(&req.url),
        other => return Err(format!("unsupported HTTP method: {}", other)),
    };
    if let Some(token) = bearer_token {
        builder = builder.bearer_auth(token);
    }
    for (k, v) in &req.headers {
        if k.eq_ignore_ascii_case("authorization") {
            // Don't let the caller override the bearer we just set.
            continue;
        }
        builder = builder.header(k, v);
    }
    if let Some(body) = &req.body {
        builder = builder
            .header("Content-Type", "application/json")
            .body(body.clone());
    }
    let resp = builder
        .send()
        .await
        .map_err(|e| format!("request failed: {}", e))?;
    let status = resp.status().as_u16();
    let mut headers = HashMap::new();
    for (k, v) in resp.headers().iter() {
        if let Ok(s) = v.to_str() {
            headers.insert(k.to_string(), s.to_string());
        }
    }
    let body_text = resp
        .text()
        .await
        .map_err(|e| format!("read body: {}", e))?;
    let body: Value = serde_json::from_str(&body_text).unwrap_or_else(|_| {
        serde_json::json!({ "raw": body_text })
    });
    Ok(ProxyResponse {
        status,
        headers,
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_request_deserializes_from_camel_case() {
        let json = r#"{"method":"GET","url":"https://example.com/health","headers":{},"body":null}"#;
        let req: ProxyRequest = serde_json::from_str(json).unwrap();
        assert_eq!(req.method, "GET");
        assert_eq!(req.url, "https://example.com/health");
        assert!(req.body.is_none());
    }
}
