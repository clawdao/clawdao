use crate::docker::manager;
use crate::docker::types::{
    RealAvatarPrerequisites, RealAvatarSynthesisInput, RealAvatarSynthesisResult,
    RealAvatarTrainInput, RealAvatarTrainResult,
};
use tauri::command;

/// Check all prerequisites for real avatar functionality
#[command]
pub async fn get_real_avatar_prerequisites() -> Result<RealAvatarPrerequisites, String> {
    Ok(manager::get_prerequisites().await)
}

/// Start the real avatar Docker service
#[command]
pub async fn start_real_avatar_service(service_name: String) -> Result<crate::docker::types::DockerServiceState, String> {
    Ok(manager::start_service(&service_name).await)
}

/// Stop the real avatar Docker service
#[command]
pub async fn stop_real_avatar_service(service_name: String) -> Result<crate::docker::types::DockerServiceState, String> {
    Ok(manager::stop_service(&service_name).await)
}

/// Get current real avatar service status
#[command]
pub async fn get_real_avatar_service_status(service_name: String) -> Result<crate::docker::types::DockerServiceState, String> {
    Ok(manager::get_service_status(&service_name).await)
}

/// Train a real avatar model
#[command]
pub async fn train_real_avatar_model(
    input: RealAvatarTrainInput,
) -> Result<RealAvatarTrainResult, String> {
    Ok(manager::train_model(input).await)
}

/// Submit a real avatar video synthesis task
#[command]
pub async fn synthesize_real_avatar_video(
    input: RealAvatarSynthesisInput,
) -> Result<RealAvatarSynthesisResult, String> {
    Ok(manager::synthesize_video(input).await)
}

/// Query real avatar synthesis progress
#[command]
pub async fn query_real_avatar_synthesis(
    task_code: String,
) -> Result<RealAvatarSynthesisResult, String> {
    Ok(manager::query_synthesis(&task_code).await)
}
