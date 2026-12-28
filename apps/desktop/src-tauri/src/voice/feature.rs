//! Audio feature extraction for wake word detection
//!
//! Supports:
//! - Mel spectrogram (when ONNX model available)
//! - Fallback: raw audio features for simulation mode

/// Configuration for Mel spectrogram
#[derive(Clone, Debug)]
#[allow(dead_code)]
pub struct MelConfig {
    pub sample_rate: u32,
    pub n_fft: usize,
    pub hop_length: usize,
    pub n_mels: usize,
    pub f_min: f32,
    pub f_max: f32,
}

impl Default for MelConfig {
    fn default() -> Self {
        Self {
            sample_rate: 16000,
            n_fft: 512,
            hop_length: 128,
            n_mels: 40,
            f_min: 0.0,
            f_max: 8000.0,
        }
    }
}

/// Audio feature extractor
pub struct AudioFeatureExtractor {
    #[allow(dead_code)]
    config: MelConfig,
    /// Pre-emphasis coefficient
    preemph: f32,
    /// Previous sample for pre-emphasis
    prev_sample: f32,
}

impl AudioFeatureExtractor {
    pub fn new(config: MelConfig) -> Self {
        Self {
            config,
            preemph: 0.97,
            prev_sample: 0.0,
        }
    }

    /// Process a chunk of audio and return feature vector
    /// In simulation mode, returns simple energy-based features
    /// In ONNX mode, returns Mel spectrogram features
    pub fn process(&mut self, chunk: &[f32]) -> Vec<f32> {
        // Pre-emphasis
        let mut emphasized = Vec::with_capacity(chunk.len());
        for &sample in chunk {
            emphasized.push(sample - self.preemph * self.prev_sample);
            self.prev_sample = sample;
        }

        // Simple energy + zero-crossing rate features (simulation mode)
        // When ONNX models are loaded, this would compute Mel spectrogram
        let energy = emphasized.iter().map(|s| s * s).sum::<f32>() / emphasized.len() as f32;
        let zcr = compute_zero_crossing_rate(&emphasized);
        let rms = energy.sqrt();

        // Return a small feature vector
        vec![rms, zcr, energy.log10().max(-10.0) + 10.0]
    }

    /// Compute Mel spectrogram features (placeholder for ONNX mode)
    /// This would use rustfft + mel filterbank when fully implemented
    #[allow(dead_code)]
    pub fn compute_mel_spectrogram(&mut self, _chunk: &[f32]) -> Vec<f32> {
        // TODO: Implement full Mel spectrogram using rustfft + custom mel filterbank
        // For now, return simplified features
        self.process(_chunk)
    }
}

fn compute_zero_crossing_rate(samples: &[f32]) -> f32 {
    if samples.len() < 2 {
        return 0.0;
    }
    let crossings: usize = samples.windows(2).filter(|w| w[0] * w[1] < 0.0).count();
    crossings as f32 / (samples.len() - 1) as f32
}

/// Mel frequency to Hz
#[allow(dead_code)]
fn mel_to_hz(mel: f32) -> f32 {
    700.0 * (10.0f32.powf(mel / 2595.0) - 1.0)
}

/// Hz to Mel frequency
#[allow(dead_code)]
fn hz_to_mel(hz: f32) -> f32 {
    2595.0 * (1.0 + hz / 700.0).log10()
}
