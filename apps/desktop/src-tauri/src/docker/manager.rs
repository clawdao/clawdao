use super::types::{
    DockerServiceState, RealAvatarPrerequisites, RealAvatarSynthesisInput,
    RealAvatarSynthesisResult, RealAvatarTrainInput, RealAvatarTrainResult,
};
use std::process::Command;

const DUIX_DEFAULT_PORT: u16 = 8080;
const DUIX_HEALTH_URL: &str = "http://localhost:8080/health";

/// Check if Docker is installed and running
fn check_docker() -> (bool, bool) {
    let installed = Command::new("docker")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    let running = if installed {
        Command::new("docker")
            .args(["info", "--format", "{{.ServerVersion}}"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    } else {
        false
    };

    (installed, running)
}

/// Check if NVIDIA GPU is available
fn check_nvidia_gpu() -> (bool, bool) {
    // Check nvidia-smi
    let driver_installed = Command::new("nvidia-smi")
        .arg("--query-gpu=driver_version")
        .arg("--format=csv,noheader")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    let gpu_available = if driver_installed {
        Command::new("nvidia-smi")
            .args(["--query-gpu=memory.used", "--format=csv,noheader,nounits"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    } else {
        false
    };

    (driver_installed, gpu_available)
}

/// Check if Duix service container is running
fn check_duix_container() -> bool {
    let output = Command::new("docker")
        .args(["ps", "--filter", "name=duix-avatar", "--format", "{{.Names}}"])
        .output();

    match output {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            stdout.trim().contains("duix-avatar")
        }
        _ => false,
    }
}

/// Check if Duix API is reachable
async fn check_duix_api() -> bool {
    match reqwest::get(DUIX_HEALTH_URL).await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

/// Get all prerequisites for real avatar functionality
pub async fn get_prerequisites() -> RealAvatarPrerequisites {
    let (docker_installed, docker_running) = check_docker();
    let (nvidia_driver_installed, nvidia_gpu_available) = check_nvidia_gpu();
    let duix_service_running = check_duix_container();
    let duix_api_reachable = check_duix_api().await;

    let all_ready = docker_installed
        && docker_running
        && nvidia_gpu_available
        && duix_service_running
        && duix_api_reachable;

    let details = serde_json::json!({
        "dockerVersion": if docker_installed {
            Command::new("docker")
                .arg("--version")
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().to_string())
        } else {
            None
        },
        "nvidiaDriverVersion": if nvidia_driver_installed {
            Command::new("nvidia-smi")
                .args(["--query-gpu=driver_version", "--format=csv,noheader"])
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .map(|s| s.trim().to_string())
        } else {
            None
        },
    });

    RealAvatarPrerequisites {
        docker_installed,
        docker_running,
        nvidia_gpu_available,
        nvidia_driver_installed,
        duix_service_running,
        duix_api_reachable,
        all_ready,
        details: Some(details),
    }
}

/// Get Duix service status
pub async fn get_service_status(service_name: &str) -> DockerServiceState {
    let running = check_duix_container();

    if running {
        let api_ok = check_duix_api().await;
        DockerServiceState {
            state: if api_ok { "running".to_string() } else { "starting".to_string() },
            message: Some(format!("{} container is running", service_name)),
            port: Some(DUIX_DEFAULT_PORT),
        }
    } else {
        DockerServiceState {
            state: "stopped".to_string(),
            message: Some(format!("{} container is not running", service_name)),
            port: None,
        }
    }
}

/// Start Duix Docker service (placeholder — requires docker-compose.yml)
pub async fn start_service(service_name: &str) -> DockerServiceState {
    // TODO: Implement actual docker compose up
    // For now, return not-ready state with guidance
    let (docker_installed, docker_running) = check_docker();
    if !docker_installed {
        return DockerServiceState {
            state: "error".to_string(),
            message: Some("Docker is not installed. Please install Docker first.".to_string()),
            port: None,
        };
    }
    if !docker_running {
        return DockerServiceState {
            state: "error".to_string(),
            message: Some("Docker daemon is not running. Please start Docker.".to_string()),
            port: None,
        };
    }

    DockerServiceState {
        state: "error".to_string(),
        message: Some(format!(
            "Please start {} manually with: docker compose -f duix-compose.yml up -d",
            service_name
        )),
        port: None,
    }
}

/// Stop Duix Docker service (placeholder)
pub async fn stop_service(service_name: &str) -> DockerServiceState {
    let output = Command::new("docker")
        .args(["stop", service_name])
        .output();

    match output {
        Ok(o) if o.status.success() => DockerServiceState {
            state: "stopped".to_string(),
            message: Some(format!("{} stopped successfully", service_name)),
            port: None,
        },
        _ => DockerServiceState {
            state: "error".to_string(),
            message: Some(format!("Failed to stop {}. It may not be running.", service_name)),
            port: None,
        },
    }
}

const DUIX_API_BASE: &str = "http://localhost:8080";

/// Submit a model training task via Duix API
pub async fn train_model(input: RealAvatarTrainInput) -> RealAvatarTrainResult {
    let client = reqwest::Client::new();
    let url = format!("{}/model/addModel", DUIX_API_BASE);

    let body = serde_json::json!({
        "name": input.name,
        "sourceType": input.source_type,
        "sourceFilePath": input.source_file_path,
    });

    match client.post(&url).json(&body).send().await {
        Ok(resp) => {
            if resp.status().is_success() {
                match resp.json::<serde_json::Value>().await {
                    Ok(data) => {
                        let model_id = data.get("data")
                            .and_then(|d| d.get("modelId"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        let duix_id = data.get("data")
                            .and_then(|d| d.get("duixModelId"))
                            .and_then(|v| v.as_str())
                            .unwrap_or(&model_id)
                            .to_string();
                        RealAvatarTrainResult {
                            model_id: if model_id.is_empty() { uuid::Uuid::new_v4().to_string() } else { model_id },
                            duix_model_id: duix_id,
                            status: "success".to_string(),
                            message: data.get("message").and_then(|v| v.as_str()).map(|s| s.to_string()),
                        }
                    }
                    Err(e) => RealAvatarTrainResult {
                        model_id: uuid::Uuid::new_v4().to_string(),
                        duix_model_id: "".to_string(),
                        status: "fail".to_string(),
                        message: Some(format!("Failed to parse response: {}", e)),
                    },
                }
            } else {
                RealAvatarTrainResult {
                    model_id: uuid::Uuid::new_v4().to_string(),
                    duix_model_id: "".to_string(),
                    status: "fail".to_string(),
                    message: Some(format!("API error: {}", resp.status())),
                }
            }
        }
        Err(e) => RealAvatarTrainResult {
            model_id: uuid::Uuid::new_v4().to_string(),
            duix_model_id: "".to_string(),
            status: "fail".to_string(),
            message: Some(format!("Request failed: {}. Is Duix service running?", e)),
        },
    }
}

/// Submit a video synthesis task via Duix API
pub async fn synthesize_video(input: RealAvatarSynthesisInput) -> RealAvatarSynthesisResult {
    let client = reqwest::Client::new();
    let url = format!("{}/video/easy/submit", DUIX_API_BASE);

    let body = serde_json::json!({
        "modelId": input.model_id,
        "audioFilePath": input.audio_file_path,
        "text": input.text,
    });

    match client.post(&url).json(&body).send().await {
        Ok(resp) => {
            if resp.status().is_success() {
                match resp.json::<serde_json::Value>().await {
                    Ok(data) => {
                        let task_code = data.get("data")
                            .and_then(|d| d.get("taskCode"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string();
                        RealAvatarSynthesisResult {
                            task_code: if task_code.is_empty() { uuid::Uuid::new_v4().to_string() } else { task_code },
                            status: "pending".to_string(),
                            message: data.get("message").and_then(|v| v.as_str()).map(|s| s.to_string()),
                            video_url: None,
                            progress: Some(0),
                        }
                    }
                    Err(e) => RealAvatarSynthesisResult {
                        task_code: uuid::Uuid::new_v4().to_string(),
                        status: "fail".to_string(),
                        message: Some(format!("Failed to parse response: {}", e)),
                        video_url: None,
                        progress: None,
                    },
                }
            } else {
                RealAvatarSynthesisResult {
                    task_code: uuid::Uuid::new_v4().to_string(),
                    status: "fail".to_string(),
                    message: Some(format!("API error: {}", resp.status())),
                    video_url: None,
                    progress: None,
                }
            }
        }
        Err(e) => RealAvatarSynthesisResult {
            task_code: uuid::Uuid::new_v4().to_string(),
            status: "fail".to_string(),
            message: Some(format!("Request failed: {}. Is Duix service running?", e)),
            video_url: None,
            progress: None,
        },
    }
}

/// Query synthesis progress via Duix API
pub async fn query_synthesis(task_code: &str) -> RealAvatarSynthesisResult {
    let client = reqwest::Client::new();
    let url = format!("{}/video/easy/query?taskCode={}", DUIX_API_BASE, task_code);

    match client.get(&url).send().await {
        Ok(resp) => {
            if resp.status().is_success() {
                match resp.json::<serde_json::Value>().await {
                    Ok(data) => {
                        let status = data.get("data")
                            .and_then(|d| d.get("status"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("pending")
                            .to_string();
                        let progress = data.get("data")
                            .and_then(|d| d.get("progress"))
                            .and_then(|v| v.as_i64())
                            .map(|v| v as i32);
                        let video_url = data.get("data")
                            .and_then(|d| d.get("videoUrl"))
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string());

                        RealAvatarSynthesisResult {
                            task_code: task_code.to_string(),
                            status,
                            video_url,
                            progress,
                            message: data.get("message").and_then(|v| v.as_str()).map(|s| s.to_string()),
                        }
                    }
                    Err(e) => RealAvatarSynthesisResult {
                        task_code: task_code.to_string(),
                        status: "fail".to_string(),
                        message: Some(format!("Failed to parse response: {}", e)),
                        video_url: None,
                        progress: None,
                    },
                }
            } else {
                RealAvatarSynthesisResult {
                    task_code: task_code.to_string(),
                    status: "fail".to_string(),
                    message: Some(format!("API error: {}", resp.status())),
                    video_url: None,
                    progress: None,
                }
            }
        }
        Err(e) => RealAvatarSynthesisResult {
            task_code: task_code.to_string(),
            status: "fail".to_string(),
            message: Some(format!("Request failed: {}. Is Duix service running?", e)),
            video_url: None,
            progress: None,
        },
    }
}
