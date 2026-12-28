//! SSRF URL 判据 —— 与 sidecar `packages/clawdao/src/server/routes/media.ts`
//! 的 `checkProxyUrl()` **判据同源**（安全审计 2026-12-07）。
//!
//! 背景：Rust 侧 `proxy_http_request` / `proxy_http_request_binary` 已迁到
//! sidecar（走 `resolveProxyUrl`），但 `proxy_http_request_stream` 因 Channel
//! 流式回传留在 Rust，此前**没有任何校验** ⇒ renderer 可让 Rust 进程请求
//! 云元数据 / 内网 / 任意 file(scheme) 并回传结果（SSRF + 数据外带）。
//!
//! 判据（与 TS 逐字一致）：
//!   - scheme 仅 http/https；
//!   - 始终拒绝 `0.0.0.0` / `169.254.169.254`；
//!   - loopback（localhost / 127.0.0.1 / ::1）默认拒绝（本命令无 localEndpoint
//!     标记通道 ⇒ 一律拒绝；本地模型走 sidecar 代理，不走这条）；
//!   - 私网 LAN IP 字面量（10/8、172.16/12、192.168/16、169.254/16、
//!     100.64/10 CGNAT）始终拒绝；
//!   - 其余公网 URL 放行。

use reqwest::Url;

/// 判据结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UrlDecision {
    Ok,
    InvalidUrl,
    SchemeNotAllowed,
    HostDenylisted,
    PrivateIpBlocked,
}

impl UrlDecision {
    pub fn is_ok(&self) -> bool {
        matches!(self, UrlDecision::Ok)
    }

    pub fn reason(&self) -> &'static str {
        match self {
            UrlDecision::Ok => "ok",
            UrlDecision::InvalidUrl => "invalid-url",
            UrlDecision::SchemeNotAllowed => "scheme-not-allowed",
            UrlDecision::HostDenylisted => "host-denylisted",
            UrlDecision::PrivateIpBlocked => "private-ip-blocked",
        }
    }
}

/// 解析 URL 并跑 SSRF 判据。与 TS `checkProxyUrl(raw, {})` 等价
/// （`allowLoopback` 默认 false，本命令不提供放行通道）。
pub fn check_proxy_url(raw: &str) -> UrlDecision {
    let Ok(url) = Url::parse(raw) else {
        return UrlDecision::InvalidUrl;
    };

    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return UrlDecision::SchemeNotAllowed;
    }

    let Some(host) = url.host_str() else {
        return UrlDecision::InvalidUrl;
    };
    let host_lower = host.to_ascii_lowercase();

    // ① 始终拒绝：未指定地址 / 云元数据。
    if host_lower == "0.0.0.0" || host_lower == "169.254.169.254" {
        return UrlDecision::HostDenylisted;
    }

    // ② loopback —— 本命令无 localEndpoint 标记 ⇒ 一律拒绝。
    //    ⚠️ URL 解析器的 IPv6 hostname 可能带也可能不带方括号（WHATWG
    //    保留 `[::1]`；reqwest::Url 实测也保留）⇒ 两种写法都进表，
    //    否则 `http://[::1]:port` 会漏过（TS 侧曾踩过同款坑）。
    if host_lower == "localhost"
        || host_lower == "127.0.0.1"
        || host_lower == "::1"
        || host_lower == "[::1]"
    {
        return UrlDecision::HostDenylisted;
    }

    // ③ 私网 LAN IP 字面量 —— 始终拒绝。
    if is_private_ipv4_literal(&host_lower) {
        return UrlDecision::PrivateIpBlocked;
    }

    UrlDecision::Ok
}

fn is_private_ipv4_literal(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() != 4 {
        return false;
    }
    let Ok(a) = parts[0].parse::<u8>() else {
        return false;
    };
    let Ok(b) = parts[1].parse::<u8>() else {
        return false;
    };
    a == 10
        || a == 127
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 169 && b == 254)
        || (a == 100 && (64..=127).contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_public_http_https() {
        assert_eq!(check_proxy_url("https://api.example.com/v1"), UrlDecision::Ok);
        assert_eq!(check_proxy_url("http://example.org:8080/x"), UrlDecision::Ok);
    }

    #[test]
    fn rejects_non_http_schemes() {
        assert_eq!(check_proxy_url("file:///etc/passwd"), UrlDecision::SchemeNotAllowed);
        assert_eq!(check_proxy_url("ftp://example.com/x"), UrlDecision::SchemeNotAllowed);
    }

    #[test]
    fn rejects_cloud_metadata_and_unspecified() {
        assert_eq!(
            check_proxy_url("http://169.254.169.254/latest/meta-data/"),
            UrlDecision::HostDenylisted
        );
        assert_eq!(check_proxy_url("http://0.0.0.0/x"), UrlDecision::HostDenylisted);
    }

    #[test]
    fn rejects_loopback() {
        assert_eq!(check_proxy_url("http://localhost:5291/api"), UrlDecision::HostDenylisted);
        assert_eq!(check_proxy_url("http://127.0.0.1:5291/api"), UrlDecision::HostDenylisted);
        assert_eq!(check_proxy_url("http://[::1]:5291/api"), UrlDecision::HostDenylisted);
    }

    #[test]
    fn rejects_private_lan_ips() {
        assert_eq!(check_proxy_url("http://10.0.0.1/x"), UrlDecision::PrivateIpBlocked);
        assert_eq!(check_proxy_url("http://172.16.0.1/x"), UrlDecision::PrivateIpBlocked);
        assert_eq!(check_proxy_url("http://192.168.1.1/x"), UrlDecision::PrivateIpBlocked);
        assert_eq!(check_proxy_url("http://100.64.0.1/x"), UrlDecision::PrivateIpBlocked);
    }

    #[test]
    fn rejects_malformed() {
        assert_eq!(check_proxy_url("not a url"), UrlDecision::InvalidUrl);
    }
}
