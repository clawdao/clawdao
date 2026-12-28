//! Keyword detection using ONNX models
//!
//! When ONNX models are available:
//! - Loads melspectrogram.onnx, embedding_model.onnx, and keyword models
//! - Runs inference via tract-onnx
//!
//! When models are unavailable:
//! - Returns None (simulation mode handled in mod.rs)

use std::collections::HashMap;
use std::path::Path;

/// Keyword detector using ONNX models
#[derive(Clone)]
pub struct KeywordDetector {
    /// Keyword ID -> ONNX model path
    keyword_models: HashMap<String, String>,
}

impl KeywordDetector {
    /// Load detector from model directory
    pub fn load_from_dir(model_dir: &Path) -> Result<Self, String> {
        let mut keyword_models = HashMap::new();

        // Scan for keyword models (*.onnx excluding base models)
        if let Ok(entries) = std::fs::read_dir(model_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if let Some(ext) = path.extension() {
                    if ext == "onnx" {
                        let name = path
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("unknown")
                            .to_string();
                        // Skip base models
                        if name != "melspectrogram"
                            && name != "embedding_model"
                            && name != "silero_vad"
                        {
                            log::info!("[WakeWord] Found keyword model: {}", name);
                            keyword_models.insert(name, path.to_string_lossy().to_string());
                        }
                    }
                }
            }
        }

        if keyword_models.is_empty() {
            return Err("No keyword models found".to_string());
        }

        Ok(Self { keyword_models })
    }

    /// Detect keywords from audio features
    /// Returns list of (keyword_id, confidence) for triggered keywords
    pub fn detect(&self, features: &[f32]) -> Option<Vec<(String, f32)>> {
        // TODO: Implement full ONNX inference pipeline:
        // 1. Run melspectrogram model on raw audio
        // 2. Run embedding model on mel features
        // 3. Run each keyword model on embeddings
        // 4. Apply EMA smoothing and thresholding
        //
        // For now, use a simple heuristic on the feature vector
        // This is a placeholder until ONNX models are fully integrated

        if features.is_empty() {
            return None;
        }

        let rms = features[0];
        let mut results = Vec::new();

        // Simple threshold-based detection (placeholder)
        // In full implementation, this would run tract-onnx inference
        for (keyword_id, _model_path) in &self.keyword_models {
            // Simulate detection based on energy
            // Higher energy = higher "confidence"
            let confidence = (rms * 5.0).min(1.0);
            if confidence > 0.3 {
                results.push((keyword_id.clone(), confidence));
            }
        }

        if results.is_empty() {
            None
        } else {
            Some(results)
        }
    }

    /// Load a new keyword model at runtime
    #[allow(dead_code)]
    pub fn load_keyword_model(&mut self, keyword_id: &str, model_path: &Path) -> Result<(), String> {
        if !model_path.exists() {
            return Err(format!("Model file not found: {:?}", model_path));
        }
        self.keyword_models
            .insert(keyword_id.to_string(), model_path.to_string_lossy().to_string());
        log::info!("[WakeWord] Loaded keyword model: {}", keyword_id);
        Ok(())
    }
}
