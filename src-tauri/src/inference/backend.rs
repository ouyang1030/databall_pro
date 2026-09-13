//! ONNX Runtime session management: execution-provider ladder, session cache,
//! and warm-up benchmark. Port of the sidecar's `backend.py`.
//!
//! Provider ladder (mirrors spec D-D5 and the Python implementation):
//!
//! * macOS (Apple Silicon) → CoreML (MLProgram) → CPU
//! * Windows              → DirectML → CPU
//! * everything else      → CPU
//!
//! Two hard-won behaviors are preserved from the Python side:
//!
//! 1. **A provider must survive a real forward pass, not just session
//!    construction.** CoreML accepts the RF-DETR graph at build time and then
//!    fails at the first `run()` unless the MLProgram format is used — so each
//!    candidate is benchmarked before being accepted, and a runtime failure
//!    falls through to the next rung instead of poisoning the app.
//! 2. **Sessions are cached per model path.** The first load pays the ~1.7 s
//!    ORT + CoreML compile; every later job reuses the warm session.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;

use super::{InferenceError, InferenceResult};

/// Provider names exactly as the Python sidecar reported them on the
/// `BackendBenchmark` wire message — the frontend backend badge keys off
/// these strings.
pub const COREML_NAME: &str = "CoreMLExecutionProvider";
pub const DIRECTML_NAME: &str = "DmlExecutionProvider";
pub const CPU_NAME: &str = "CPUExecutionProvider";

const BENCHMARK_WARMUP_RUNS: usize = 3;
const BENCHMARK_TIMED_RUNS: usize = 5;

/// One rung of the execution-provider ladder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    #[cfg(target_os = "macos")]
    CoreMl,
    #[cfg(target_os = "windows")]
    DirectMl,
    Cpu,
}

impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            #[cfg(target_os = "macos")]
            Provider::CoreMl => COREML_NAME,
            #[cfg(target_os = "windows")]
            Provider::DirectMl => DIRECTML_NAME,
            Provider::Cpu => CPU_NAME,
        }
    }
}

/// Providers to try, best first, for the current platform. CPU is always the
/// final rung, so the ladder can never come back empty-handed.
pub fn ranked_providers() -> Vec<Provider> {
    if std::env::var("DBP_FORCE_CPU").is_ok() {
        return vec![Provider::Cpu];
    }
    #[cfg(target_os = "macos")]
    {
        vec![Provider::CoreMl, Provider::Cpu]
    }
    #[cfg(target_os = "windows")]
    {
        vec![Provider::DirectMl, Provider::Cpu]
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        vec![Provider::Cpu]
    }
}

/// Result of picking + warming up a provider — forwarded to the frontend as
/// the `BackendBenchmark` message ("running on CoreML @ 28 fps").
#[derive(Debug, Clone)]
pub struct BackendInfo {
    pub provider: &'static str,
    pub fps: f32,
    pub warmup_ms: f32,
}

/// A warmed ONNX session plus its benchmark snapshot.
///
/// `Session::run` requires `&mut`, so the session sits behind a `Mutex`; all
/// current callers are sequential (single-job invariant), so there is no
/// contention in practice.
pub struct LoadedModel {
    session: Mutex<Session>,
    pub info: BackendInfo,
}

/// One named output tensor, copied out of the ORT arena so callers own their
/// data outright and the session lock is released before post-processing.
/// The copies are small (RF-DETR: 300×10 floats; keypoints: ~1.3 M floats,
/// ≈5 MB) next to the forward pass itself.
pub struct OutputTensor {
    pub name: String,
    pub shape: Vec<i64>,
    pub data: Vec<f32>,
}

impl LoadedModel {
    /// Run the model on a single f32 input tensor and return all outputs,
    /// preserving the model's declared output order.
    pub fn run(
        &self,
        input_name: &str,
        shape: [usize; 4],
        data: Vec<f32>,
    ) -> InferenceResult<Vec<OutputTensor>> {
        let shape_i64: Vec<i64> = shape.iter().map(|&d| d as i64).collect();
        let tensor = Tensor::from_array((shape_i64, data))?;
        let mut session = self
            .session
            .lock()
            .map_err(|e| InferenceError::Session(format!("session lock poisoned: {e}")))?;
        let outputs = session.run(ort::inputs![input_name => tensor])?;
        let mut result = Vec::with_capacity(outputs.len());
        for (name, value) in outputs.iter() {
            let (out_shape, out_data) = value.try_extract_tensor::<f32>()?;
            result.push(OutputTensor {
                name: name.to_string(),
                shape: out_shape.to_vec(),
                data: out_data.to_vec(),
            });
        }
        Ok(result)
    }

    /// Name + declared shape of the model's first input, with dynamic
    /// dimensions pinned to 1 — used for the dummy benchmark feed and to
    /// validate the model contract at load time.
    fn first_input(session: &Session) -> InferenceResult<(String, Vec<usize>)> {
        let input = session
            .inputs()
            .first()
            .ok_or_else(|| InferenceError::ModelContract("model declares no inputs".into()))?;
        let dims: Vec<usize> = input
            .dtype()
            .tensor_shape()
            .ok_or_else(|| {
                InferenceError::ModelContract(format!("input {} is not a tensor", input.name()))
            })?
            .iter()
            .map(|&d| if d > 0 { d as usize } else { 1 })
            .collect();
        Ok((input.name().to_string(), dims))
    }
}

/// Global session cache: model path → warmed session. Mirrors the Python
/// module-level `_session_cache`.
static CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<LoadedModel>>>> = OnceLock::new();

/// Memoized [`load_model`]. Subsequent calls with the same path return the
/// warm session in O(1). The provider chosen on first load sticks for the
/// process lifetime — same semantics as the Python cache.
pub fn load_model_cached(model_path: &Path) -> InferenceResult<Arc<LoadedModel>> {
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = cache
        .lock()
        .map_err(|e| InferenceError::Session(format!("model cache poisoned: {e}")))?;
    if let Some(model) = guard.get(model_path) {
        return Ok(Arc::clone(model));
    }
    let model = load_model(model_path)?;
    guard.insert(model_path.to_path_buf(), Arc::clone(&model));
    Ok(model)
}

/// Walk the provider ladder: build a session, run the warm-up benchmark, and
/// accept the first provider whose *forward pass* succeeds. Any failure —
/// construction or runtime — falls through to the next rung.
pub fn load_model(model_path: &Path) -> InferenceResult<Arc<LoadedModel>> {
    if !model_path.exists() {
        return Err(InferenceError::ModelNotFound(model_path.to_path_buf()));
    }

    let mut last_error: Option<InferenceError> = None;
    for provider in ranked_providers() {
        match try_load_with_provider(model_path, provider) {
            Ok(model) => {
                log::info!(
                    "native inference: loaded {} on {} — {:.1} fps (warmup {:.0} ms)",
                    model_path.display(),
                    model.info.provider,
                    model.info.fps,
                    model.info.warmup_ms,
                );
                return Ok(Arc::new(model));
            }
            Err(err) => {
                log::warn!(
                    "native inference: provider {} failed for {} (load or benchmark): {err}",
                    provider.name(),
                    model_path.display(),
                );
                last_error = Some(err);
            }
        }
    }
    Err(last_error.unwrap_or_else(|| InferenceError::Session("provider ladder was empty".into())))
}

fn try_load_with_provider(model_path: &Path, provider: Provider) -> InferenceResult<LoadedModel> {
    let builder = Session::builder()?.with_optimization_level(GraphOptimizationLevel::Level3)?;

    // DirectML requires sequential graph execution and disabled memory-pattern
    // optimization. Make both explicit so a Windows build cannot depend on ORT
    // defaults changing underneath it.
    #[cfg(target_os = "windows")]
    let builder = if provider == Provider::DirectMl {
        builder
            .with_parallel_execution(false)?
            .with_memory_pattern(false)?
    } else {
        builder
    };

    let mut builder = match provider {
        #[cfg(target_os = "macos")]
        Provider::CoreMl => {
            use ort::ep::coreml::{ComputeUnits, CoreML, ModelFormat};
            // MLProgram is required: the legacy NeuralNetwork format accepts
            // the rfdetr ≥ 1.7 graph at build time and fails at first run.
            //
            // CPUAndGPU (not All): the Apple Neural Engine is ~2× SLOWER than
            // the GPU for the RF-DETR backbone (measured: ALL 504 ms/frame vs
            // CPUAndGPU 458 ms vs CPUAndNeuralEngine 1026 ms). `All` lets CoreML
            // route some ops onto the ANE and loses ~10%; excluding it keeps
            // the whole graph on the faster GPU. The unsupported deformable-
            // attention ops (rank-6 reshapes / Gather) still fall to CPU either
            // way — that's cheap (<1% of frame time), so it isn't the concern.
            //
            // However, standard CNN/UNet style models (like keypoint detectors)
            // can benefit significantly from ANE (ComputeUnits::All). We check
            // the model filename or an environment variable override.
            let model_name = model_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("");
            let compute_units = if let Ok(env_val) = std::env::var("DBP_COREML_UNITS") {
                match env_val.as_str() {
                    "All" => ComputeUnits::All,
                    "CPUAndGPU" => ComputeUnits::CPUAndGPU,
                    "CPUAndNeuralEngine" => ComputeUnits::CPUAndNeuralEngine,
                    "CPUOnly" => ComputeUnits::CPUOnly,
                    _ => ComputeUnits::CPUAndGPU,
                }
            } else if model_name.contains("pitch_keypoints") {
                ComputeUnits::All
            } else {
                ComputeUnits::CPUAndGPU
            };

            builder.with_execution_providers([CoreML::default()
                .with_model_format(ModelFormat::MLProgram)
                .with_compute_units(compute_units)
                .build()
                .error_on_failure()])?
        }
        #[cfg(target_os = "windows")]
        Provider::DirectMl => {
            use ort::ep::directml::DirectML;
            builder.with_execution_providers([DirectML::default().build().error_on_failure()])?
        }
        Provider::Cpu => builder,
    };

    let session = builder.commit_from_file(model_path)?;
    let (input_name, dims) = LoadedModel::first_input(&session)?;
    if dims.len() != 4 {
        return Err(InferenceError::ModelContract(format!(
            "expected a rank-4 image input, got {dims:?} for {input_name}"
        )));
    }
    let shape = [dims[0], dims[1], dims[2], dims[3]];

    let model = LoadedModel {
        session: Mutex::new(session),
        info: BackendInfo {
            provider: provider.name(),
            fps: 0.0,
            warmup_ms: 0.0,
        },
    };

    // Warm up + benchmark. This is where a construct-fine/run-broken provider
    // actually fails, which is exactly what we want to detect here.
    let element_count: usize = shape.iter().product();
    let warmup_start = Instant::now();
    for _ in 0..BENCHMARK_WARMUP_RUNS {
        model.run(&input_name, shape, vec![0.0; element_count])?;
    }
    let timed_start = Instant::now();
    for _ in 0..BENCHMARK_TIMED_RUNS {
        model.run(&input_name, shape, vec![0.0; element_count])?;
    }
    let elapsed = timed_start.elapsed().as_secs_f32();
    let fps = if elapsed > 0.0 {
        BENCHMARK_TIMED_RUNS as f32 / elapsed
    } else {
        0.0
    };

    Ok(LoadedModel {
        info: BackendInfo {
            provider: provider.name(),
            fps,
            warmup_ms: warmup_start.elapsed().as_secs_f32() * 1000.0,
        },
        ..model
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ladder_always_ends_in_cpu() {
        let ladder = ranked_providers();
        assert_eq!(*ladder.last().unwrap(), Provider::Cpu);
        assert!(!ladder.is_empty());
    }

    #[test]
    fn missing_model_is_a_typed_error() {
        match load_model(Path::new("/nonexistent/model.onnx")) {
            Err(InferenceError::ModelNotFound(_)) => {}
            Err(other) => panic!("expected ModelNotFound, got {other}"),
            Ok(_) => panic!("expected an error for a missing model file"),
        }
    }
}
