//! Integration smoke tests for the native inference layer against the REAL
//! bundled ONNX weights (`resources/models/`).
//!
//! Ignored by default: they need the weights on disk and pay the CoreML
//! compile (~2 s). Run explicitly with:
//!
//! ```sh
//! cargo test --test native_inference -- --ignored --nocapture
//! ```

use std::path::PathBuf;

use databallpro_lib::inference::backend::load_model_cached;
use databallpro_lib::inference::detector::{Calibration, FootballDetector};
use databallpro_lib::inference::frame::BgrFrame;
use databallpro_lib::inference::pitch_keypoints::{PitchKeypointModel, FIFA_CORNERS};

fn model_path(file: &str) -> Option<PathBuf> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources/models")
        .join(file);
    path.exists().then_some(path)
}

/// A plausible synthetic broadcast frame: green pitch, a few white blobs.
/// No real detections are expected — the point is that preprocessing, the
/// provider ladder, and the forward pass all survive on real weights.
fn synthetic_pitch_frame(width: usize, height: usize) -> BgrFrame {
    let mut data = vec![0u8; width * height * 3];
    for px in data.chunks_exact_mut(3) {
        px.copy_from_slice(&[40, 140, 60]); // grass-ish BGR
    }
    BgrFrame::new(width, height, data).unwrap()
}

#[test]
#[ignore = "requires bundled ONNX weights"]
fn detector_loads_and_runs_on_real_weights() {
    let Some(path) = model_path("best_stg2.onnx") else {
        eprintln!("skipping: best_stg2.onnx not present");
        return;
    };
    let model = load_model_cached(&path).expect("detector model must load");
    eprintln!(
        "detector backend: {} @ {:.1} fps (warmup {:.0} ms)",
        model.info.provider, model.info.fps, model.info.warmup_ms
    );

    let calibration = Calibration {
        points_pixel: [
            [100.0, 80.0],
            [1820.0, 80.0],
            [1900.0, 1000.0],
            [20.0, 1000.0],
        ],
        homography: databallpro_lib::models::calibration::solve_homography(
            [
                [100.0, 80.0],
                [1820.0, 80.0],
                [1900.0, 1000.0],
                [20.0, 1000.0],
            ],
            FIFA_CORNERS,
        )
        .unwrap(),
        field_corners: FIFA_CORNERS,
        keyframes: vec![],
    };
    let detector = FootballDetector::new(model, calibration);
    let frame = synthetic_pitch_frame(1920, 1080);
    let detections = detector
        .detect(&frame, 1.0, 0)
        .expect("forward pass must succeed");
    // An empty green frame should produce few/no detections; the assertion is
    // only that the pipeline runs and returns a sane list.
    eprintln!("detections on synthetic frame: {}", detections.len());
    assert!(detections.len() < 50);
}

#[test]
#[ignore = "requires bundled ONNX weights"]
fn pitch_keypoint_model_loads_and_runs_on_real_weights() {
    let Some(path) = model_path("pitch_keypoints.onnx") else {
        eprintln!("skipping: pitch_keypoints.onnx not present");
        return;
    };
    let model = load_model_cached(&path).expect("keypoint model must load");
    eprintln!(
        "keypoint backend: {} @ {:.1} fps (warmup {:.0} ms)",
        model.info.provider, model.info.fps, model.info.warmup_ms
    );
    let fitter = PitchKeypointModel::new(model);
    let frame = synthetic_pitch_frame(1920, 1080);
    // A featureless green frame must NOT produce a confident calibration —
    // "honestly returns None" is part of the contract.
    let fit = fitter.fit(&frame).expect("forward pass must succeed");
    assert!(
        fit.is_none(),
        "featureless frame produced a fit with confidence {:?}",
        fit.map(|f| f.confidence)
    );
}

#[test]
#[ignore = "requires bundled ONNX weights"]
fn pitch_keypoint_quantized_model_loads_and_runs_on_real_weights() {
    let Some(path) = model_path("pitch_keypoints_quantized.onnx") else {
        eprintln!("skipping: pitch_keypoints_quantized.onnx not present");
        return;
    };
    let model = load_model_cached(&path).expect("quantized keypoint model must load");
    eprintln!(
        "quantized keypoint backend: {} @ {:.1} fps (warmup {:.0} ms)",
        model.info.provider, model.info.fps, model.info.warmup_ms
    );
    let fitter = PitchKeypointModel::new(model);
    let frame = synthetic_pitch_frame(1920, 1080);
    let fit = fitter.fit(&frame).expect("forward pass must succeed");
    assert!(fit.is_none());
}

#[test]
#[ignore = "requires bundled ONNX weights"]
fn benchmark_pitch_keypoint_models() {
    use databallpro_lib::inference::backend::load_model;
    use std::time::Instant;

    let models = [
        ("FP32 (Original)", "pitch_keypoints.onnx"),
        ("INT8 (Quantized)", "pitch_keypoints_quantized.onnx"),
    ];

    let configs = [
        ("CPU Only", vec![("DBP_FORCE_CPU", "1")]),
        (
            "CoreML (CPU + GPU)",
            vec![("DBP_COREML_UNITS", "CPUAndGPU")],
        ),
        ("CoreML (All / ANE)", vec![("DBP_COREML_UNITS", "All")]),
    ];

    println!("\n=================== PITCH KEYPOINT BENCHMARK ===================");
    println!("| Model Variant | Hardware Config | Load/Warmup (ms) | Speed (FPS) |");
    println!("|---------------|-----------------|------------------|-------------|");

    for (model_name, filename) in &models {
        let Some(path) = model_path(filename) else {
            println!("| {:<13} | Skipping: {} not found |", model_name, filename);
            continue;
        };

        for (config_name, env_vars) in &configs {
            // Set environment variables
            for (key, val) in env_vars {
                std::env::set_var(key, val);
            }

            let start_load = Instant::now();
            let load_result = load_model(&path);
            let load_dur = start_load.elapsed().as_millis();

            // Clear environment variables
            for (key, _) in env_vars {
                std::env::remove_var(key);
            }

            match load_result {
                Ok(model) => {
                    let fitter = PitchKeypointModel::new(model);
                    let frame = synthetic_pitch_frame(1920, 1080);

                    // Perform a few runs to measure execution speed
                    let runs = 20;
                    let start_run = Instant::now();
                    for _ in 0..runs {
                        let _ = fitter.fit(&frame).expect("inference failed");
                    }
                    let elapsed = start_run.elapsed().as_secs_f64();
                    let fps = runs as f64 / elapsed;

                    println!(
                        "| {:<15} | {:<18} | {:<16} | {:<11.1} |",
                        model_name, config_name, load_dur, fps
                    );
                }
                Err(e) => {
                    println!(
                        "| {:<15} | {:<18} | Failed to load: {:?} |",
                        model_name, config_name, e
                    );
                }
            }
        }
    }
    println!("================================================================");
}
