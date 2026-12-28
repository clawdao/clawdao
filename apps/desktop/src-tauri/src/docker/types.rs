use serde::{Deserialize, Serialize};

/// Docker service state
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerServiceState {
    pub state: String, // 'stopped' | 'starting' | 'running' | 'error'
    pub message: Option<String>,
    pub port: Option<u16>,
}

/// Prerequisites check result for real avatar functionality
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealAvatarPrerequisites {
    pub docker_installed: bool,
    pub docker_running: bool,
    pub nvidia_gpu_available: bool,
    pub nvidia_driver_installed: bool,
    pub duix_service_running: bool,
    pub duix_api_reachable: bool,
    pub all_ready: bool,
    #[serde(default)]
    pub details: Option<serde_json::Value>,
}

/// Real avatar training input
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealAvatarTrainInput {
    pub name: String,
    pub source_type: String, // 'photo' | 'video'
    pub source_file_path: String,
}

/// Real avatar training result
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealAvatarTrainResult {
    pub model_id: String,
    pub duix_model_id: String,
    pub status: String, // 'success' | 'fail'
    #[serde(default)]
    pub message: Option<String>,
}

/// Real avatar synthesis input
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealAvatarSynthesisInput {
    pub model_id: String,
    pub audio_file_path: String,
    #[serde(default)]
    pub text: Option<String>,
}

/// Real avatar synthesis result
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RealAvatarSynthesisResult {
    pub task_code: String,
    pub status: String, // 'pending' | 'running' | 'success' | 'fail'
    #[serde(default)]
    pub video_url: Option<String>,
    #[serde(default)]
    pub progress: Option<i32>,
    #[serde(default)]
    pub message: Option<String>,
}
