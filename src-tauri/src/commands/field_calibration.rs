//! Field calibration commands (Epic 4 Sprint 2, T12).
//!
//! The 4-point picker in `CalibrationDialog` calls these to persist the
//! homography, validate the picked points geometrically while the user
//! drags markers, and verify the saved calibration against a sample
//! detection batch after save.

use crate::commands::blocking;
use crate::db::{DuckDb, DuckDbWriteLease, SqliteDb};
use crate::error::{AppError, AppResult};
use crate::inference::field_calib::track::AUTO_MAP_FRAME_STEP;
use crate::models::calibration::{
    apply_homography, invert_3x3, solve_homography, solve_homography_n,
    solve_homography_n_weighted, CalibrationCorrespondence, CalibrationError, FieldCalibration,
    FIFA_FIELD_CORNERS,
};
use crate::sidecar::protocol::{FieldTrackFrame, SidecarMessage};
use crate::sidecar::{FieldJobReservation, FieldJobReservationError, SidecarManager};
use crate::utils::path::validate_path;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use specta::{specta, Type};
use tauri::{AppHandle, Emitter, Manager, State, Window};
use uuid::Uuid;

// Pure-math degeneracy checks, kept apart from the DB / sidecar flows.
mod geometry;
mod review;
use geometry::{outline_is_usable, points_are_collinear, MAX_REFERENCE_RESIDUAL_M};

/// Detection batch row used by `verify_calibration_with_frame`. The Python
/// detector returns bbox as `[u, v, w, h]` in pixels — we only need the
/// bottom-center to test "is this player standing inside the field?", so
/// `x` + `y` + `width` + `height` is all we accept.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    pub total: u32,
    pub inside: u32,
    pub passed: bool,
}

const VERIFY_PASS_RATIO: f64 = 0.8;

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// Raw row tuple shape from the `video_calibrations` query (all 10 columns
/// in declared order). Kept as a type alias so `calibration_from_row` doesn't
/// take many positional arguments (clippy::too_many_arguments).
type CalibrationRow = (
    String,
    String,
    String,
    i32,
    String,
    String,
    String,
    String,
    Option<String>,
    String,
);

/// Column list shared by every `video_calibrations` SELECT so the projection
/// and `calibration_from_row`'s tuple order can't drift apart.
const CALIBRATION_COLUMNS: &str = "id, project_id, video_id, segment_idx,
     points_pixel_json, homography_json, inverse_homography_json,
     field_corners_json, correspondences_json, created_at";

/// Sparse keyframes: every row that is not part of the dense Auto map track —
/// user keyframes, plus legacy results of the retired single-frame Auto map.
/// What the keyframe list shows and what a track-less clip interpolates across.
const SPARSE_KEYFRAME_SQL: &str = "(source IS NULL OR source != 'auto_track')";

/// User-verified keyframes: sparse rows without a confidence. A manual save
/// never carries one (`persist_calibration` clears it on every write); the only
/// sparse rows that do are legacy single-frame Auto map results, which are
/// automatic and must not override the dense track or count as hand-checked.
const MANUAL_KEYFRAME_SQL: &str =
    "(source IS NULL OR source != 'auto_track') AND confidence IS NULL";

/// Pull a `CalibrationRow` out of a rusqlite row in `CALIBRATION_COLUMNS` order.
fn read_calibration_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CalibrationRow> {
    Ok((
        row.get::<_, String>(0)?,
        row.get::<_, String>(1)?,
        row.get::<_, String>(2)?,
        row.get::<_, i32>(3)?,
        row.get::<_, String>(4)?,
        row.get::<_, String>(5)?,
        row.get::<_, String>(6)?,
        row.get::<_, String>(7)?,
        row.get::<_, Option<String>>(8)?,
        row.get::<_, String>(9)?,
    ))
}

fn calibration_from_row(row: CalibrationRow) -> AppResult<FieldCalibration> {
    let (
        id,
        project_id,
        video_id,
        segment_idx,
        points_pixel_json,
        homography_json,
        inverse_homography_json,
        field_corners_json,
        correspondences_json,
        created_at,
    ) = row;
    let points_pixel: [[f64; 2]; 4] =
        serde_json::from_str(&points_pixel_json).map_err(AppError::from)?;
    let homography: [f64; 9] = serde_json::from_str(&homography_json).map_err(AppError::from)?;
    let inverse_homography: [f64; 9] =
        serde_json::from_str(&inverse_homography_json).map_err(AppError::from)?;
    let field_corners: [[f64; 2]; 4] =
        serde_json::from_str(&field_corners_json).map_err(AppError::from)?;
    let correspondences: Option<Vec<CalibrationCorrespondence>> = match &correspondences_json {
        Some(json) => serde_json::from_str(json).map_err(AppError::from)?,
        None => None,
    };
    Ok(FieldCalibration {
        id,
        project_id,
        video_id,
        segment_idx,
        points_pixel,
        homography,
        inverse_homography,
        field_corners,
        correspondences,
        created_at,
    })
}

/// LiveTagPro-style N-point calibration: accepts ≥4 arbitrary (pixel,
/// field) correspondences from the dense reference atlas in the UI, solves
/// the homography via DLT least-squares (SVD), and persists alongside the
/// legacy 4-corner record so downstream consumers (sidecar / overlay
/// drawer) keep working unchanged.
///
/// For schema-compat with the existing `video_calibrations` table, the
/// canonical FIFA pitch corners stay in `field_corners_json`, and
/// `points_pixel_json` carries the first 4 pixel correspondences supplied
/// by the user (purely a display / debug aid — the H matrix is what
/// downstream code actually reads). A future schema migration can persist
/// the full N-tuple list.
#[tauri::command]
#[specta]
pub async fn save_calibration_from_correspondences(
    app: AppHandle,
    project_id: String,
    video_id: String,
    time_ms: i64,
    correspondences: Vec<CalibrationCorrespondence>,
    // Optional per-correspondence weight (same order/length as `correspondences`).
    // Lets the inline editor weight hand-corrected points above auto-seeded ones
    // so the save matches the live weighted preview. None / length mismatch ⇒
    // uniform least-squares.
    weights: Option<Vec<f32>>,
) -> AppResult<FieldCalibration> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        save_from_correspondences_inner(
            sqlite,
            &project_id,
            &video_id,
            time_ms,
            &correspondences,
            weights.as_deref(),
        )
    })
    .await
}

/// The body of [`save_calibration_from_correspondences`] — the one path the
/// app actually saves through. Shared with the tests so they assert the
/// command's behaviour rather than a copy's.
fn save_from_correspondences_inner(
    sqlite: &SqliteDb,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
    correspondences: &[CalibrationCorrespondence],
    weights: Option<&[f32]>,
) -> AppResult<FieldCalibration> {
    if correspondences.len() < 4 {
        return Err(AppError::Validation(format!(
            "Calibration requires ≥ 4 reference points, got {}",
            correspondences.len()
        )));
    }
    // A set that lies on one line cannot determine a homography. It has to be
    // caught here rather than after the solve: the collapsed matrix the solver
    // returns satisfies every one of those points exactly, so no reprojection
    // check downstream would notice.
    let pixel_pts: Vec<[f64; 2]> = correspondences.iter().map(|c| c.pixel_xy).collect();
    let field_pts: Vec<[f64; 2]> = correspondences.iter().map(|c| c.field_xy).collect();
    if points_are_collinear(&pixel_pts) || points_are_collinear(&field_pts) {
        return Err(AppError::Validation(
            "Calibration reference points all lie on one line".into(),
        ));
    }

    // Snap to an existing manual keyframe within one frame so re-correcting the
    // same frame upserts it instead of spawning a near-duplicate (sub-frame
    // playhead drift between seeks). Done here, not on the client, so the lookup
    // shares the save's transaction — one IPC round-trip instead of two.
    let time_ms = snap_to_manual_keyframe(sqlite, project_id, video_id, time_ms)?;

    let pairs: Vec<([f64; 2], [f64; 2])> = correspondences
        .iter()
        .map(|c| (c.pixel_xy, c.field_xy))
        .collect();
    let homography = match &weights {
        Some(w) if w.len() == pairs.len() => {
            let w64: Vec<f64> = w.iter().map(|&x| x as f64).collect();
            solve_homography_n_weighted(&pairs, &w64).map_err(map_calib_err)?
        }
        _ => solve_homography_n(&pairs).map_err(map_calib_err)?,
    };
    if !homography.iter().all(|v| v.is_finite()) {
        return Err(AppError::Validation(
            "Calibration reference points do not define a usable view of the pitch".into(),
        ));
    }
    // Does the solved matrix actually put the reference points where the user
    // put them? When the correspondence order folds the pitch over itself the
    // solver has no matrix of the form it looks for and returns a collapsed one
    // — finite, convex once reprojected, and tens of metres wrong. The median
    // keeps a minority of loose auto-seeded points from failing a good save.
    let mut residuals: Vec<f64> = correspondences
        .iter()
        .map(|c| {
            let got = apply_homography(&homography, c.pixel_xy);
            ((got[0] - c.field_xy[0]).powi(2) + (got[1] - c.field_xy[1]).powi(2)).sqrt()
        })
        .collect();
    residuals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let median = residuals[residuals.len() / 2];
    if !median.is_finite() || median > MAX_REFERENCE_RESIDUAL_M {
        return Err(AppError::Validation(format!(
            "Calibration does not fit its reference points (off by {median:.1} m); \
             check that each point is on the feature it names"
        )));
    }
    let inverse = invert_3x3(homography).map_err(map_calib_err)?;

    // `points_pixel` is what the sidecar's detector reads to build the ROI
    // polygon — it MUST represent the four pitch corners in pixel space, NOT
    // the user's first four reference clicks (which can be anywhere on the
    // pitch: center spot, penalty spots, etc.). With the wrong polygon every
    // real detection gets dropped and the sanity check fails with
    // `mean_count ≈ 0`. Reproject the canonical FIFA corners through the
    // freshly-solved inverse-H to get the correct pitch boundary in pixels.
    let points_pixel: [[f64; 2]; 4] = [
        apply_homography(&inverse, FIFA_FIELD_CORNERS[0]),
        apply_homography(&inverse, FIFA_FIELD_CORNERS[1]),
        apply_homography(&inverse, FIFA_FIELD_CORNERS[2]),
        apply_homography(&inverse, FIFA_FIELD_CORNERS[3]),
    ];

    // The only geometric property worth refusing a save over: an outline
    // that folds over itself. The homography is then not a view of a pitch,
    // the ROI polygon built from it is meaningless, and every projection
    // downstream is wrong. Where the corners land is deliberately not
    // checked — a moving broadcast camera puts them far off frame.
    if !outline_is_usable(&points_pixel) {
        return Err(AppError::Validation(
            "Calibration reference points do not define a usable view of the pitch".into(),
        ));
    }

    let id = Uuid::new_v4().to_string();
    let created_at = now_iso();
    let points_json = serde_json::to_string(&points_pixel)?;
    let homography_json = serde_json::to_string(&homography)?;
    let inverse_json = serde_json::to_string(&inverse)?;
    let corners_json = serde_json::to_string(&FIFA_FIELD_CORNERS)?;
    // Persist the exact reference points the user / auto-map placed so the
    // inline editor redraws + drags them (not just the four pitch corners).
    let correspondences_json = Some(serde_json::to_string(&correspondences)?);

    persist_calibration(
        sqlite,
        &id,
        project_id,
        video_id,
        time_ms,
        &points_json,
        &homography_json,
        &inverse_json,
        &corners_json,
        correspondences_json.as_deref(),
        &created_at,
    )?;

    let loaded = load_calibration_internal(sqlite, project_id, video_id, time_ms)?;
    loaded.ok_or_else(|| AppError::Database("Calibration row missing after insert".into()))
}

/// Snap a manual save's `time_ms` to the nearest existing manual (non-
/// `auto_track`) keyframe within `KEYFRAME_SNAP_MS`, else return it unchanged.
/// Keeps re-edits of one frame collapsed onto a single keyframe rather than
/// scattering near-duplicates as the playhead lands a few ms off between seeks.
fn snap_to_manual_keyframe(
    sqlite: &SqliteDb,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
) -> AppResult<i64> {
    const KEYFRAME_SNAP_MS: i64 = 50;
    sqlite.with_conn(|conn| {
        let nearest: Option<i64> = conn
            .query_row(
                &format!(
                    "SELECT time_ms FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2
                       AND {SPARSE_KEYFRAME_SQL}
                       AND ABS(time_ms - ?3) <= ?4
                     ORDER BY ABS(time_ms - ?3) ASC LIMIT 1"
                ),
                params![project_id, video_id, time_ms, KEYFRAME_SNAP_MS],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;
        Ok(nearest.unwrap_or(time_ms))
    })
}

/// Upsert one calibration keyframe keyed by `(project, video, time_ms)`. Shared
/// by both save paths (4-corner and N-point). `segment_idx` is parked at 0 — the
/// keyframe identity is now the time, not the segment.
///
/// A save is always a *manual* keyframe, whatever row it lands on: on conflict
/// it clears `source` and `confidence`. Otherwise a correction saved on the
/// exact ms of a dense `auto_track` frame (every third frame, and frame-accurate
/// seeking lands on them) would stay an `auto_track` row — hidden from the
/// keyframe list, not credited as hand-checked, and overwritten by the next
/// Auto map — and re-editing a legacy auto keyframe would keep its old
/// confidence and still read as automatic.
#[allow(clippy::too_many_arguments)]
fn persist_calibration(
    sqlite: &SqliteDb,
    id: &str,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
    points_json: &str,
    homography_json: &str,
    inverse_json: &str,
    corners_json: &str,
    correspondences_json: Option<&str>,
    created_at: &str,
) -> AppResult<()> {
    sqlite.with_conn(|conn| {
        conn.execute(
            "INSERT INTO video_calibrations
                (id, project_id, video_id, segment_idx, time_ms,
                 points_pixel_json, homography_json, inverse_homography_json,
                 field_corners_json, correspondences_json, created_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(project_id, video_id, time_ms) DO UPDATE SET
                 points_pixel_json = excluded.points_pixel_json,
                 homography_json = excluded.homography_json,
                 inverse_homography_json = excluded.inverse_homography_json,
                 field_corners_json = excluded.field_corners_json,
                 correspondences_json = excluded.correspondences_json,
                 confidence = NULL,
                 source = NULL,
                 created_at = excluded.created_at",
            params![
                id,
                project_id,
                video_id,
                time_ms,
                points_json,
                homography_json,
                inverse_json,
                corners_json,
                correspondences_json,
                created_at,
            ],
        )?;
        Ok(())
    })
}

#[tauri::command]
#[specta]
pub async fn load_calibration(
    app: AppHandle,
    project_id: String,
    video_id: String,
    time_ms: i64,
) -> AppResult<Option<FieldCalibration>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        load_calibration_internal(sqlite, &project_id, &video_id, time_ms)
    })
    .await
}

#[tauri::command]
#[specta]
pub async fn verify_calibration_with_frame(
    app: AppHandle,
    calibration_id: String,
    sample_detections: Vec<BBox>,
) -> AppResult<VerifyReport> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        verify_calibration_inner(sqlite, &calibration_id, &sample_detections)
    })
    .await
}

/// The body of [`verify_calibration_with_frame`], shared with the tests so they
/// assert the command's behaviour instead of a copy's.
fn verify_calibration_inner(
    sqlite: &SqliteDb,
    calibration_id: &str,
    sample: &[BBox],
) -> AppResult<VerifyReport> {
    let calib = sqlite.with_conn(|conn| {
        conn.query_row(
            &format!("SELECT {CALIBRATION_COLUMNS} FROM video_calibrations WHERE id = ?1"),
            params![calibration_id],
            read_calibration_row,
        )
        .optional()
        .map_err(|e| AppError::Database(e.to_string()))?
        .ok_or_else(|| AppError::NotFound(format!("Calibration not found: {calibration_id}")))
        .and_then(calibration_from_row)
    })?;

    let total = sample.len() as u32;
    let mut inside = 0u32;
    let [min_x, min_y, max_x, max_y] = bounds_of(&calib.field_corners);
    for bbox in sample {
        let bottom = [bbox.x + bbox.width / 2.0, bbox.y + bbox.height];
        let field = apply_homography(&calib.homography, bottom);
        if field[0] >= min_x && field[0] <= max_x && field[1] >= min_y && field[1] <= max_y {
            inside += 1;
        }
    }
    let passed = if total == 0 {
        false
    } else {
        (inside as f64 / total as f64) >= VERIFY_PASS_RATIO
    };
    Ok(VerifyReport {
        total,
        inside,
        passed,
    })
}

fn map_calib_err(e: CalibrationError) -> AppError {
    AppError::Validation(e.to_string())
}

fn load_calibration_internal(
    sqlite: &SqliteDb,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
) -> AppResult<Option<FieldCalibration>> {
    sqlite.with_conn(|conn| {
        let row = conn
            .query_row(
                &format!(
                    "SELECT {CALIBRATION_COLUMNS} FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2 AND time_ms = ?3"
                ),
                params![project_id, video_id, time_ms],
                read_calibration_row,
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;

        match row {
            None => Ok(None),
            Some(row) => Ok(Some(calibration_from_row(row)?)),
        }
    })
}

/// Nearest exact calibration to `time_ms` when a dense per-frame track exists.
/// Returns `None` (→ caller interpolates sparse keyframes) when no track is
/// present. A manual keyframe within `manual_override_ms` of the playhead beats
/// the track frame so user corrections win locally.
// Superseded in `calibration_at_time` by the manual-delta blend over the dense
// track (which holds corrections across frames instead of a hard override
// window). Retained for its unit tests, which still document the track-interp +
// nearest-frame fallbacks now shared by `auto_track_corners_at`.
#[cfg_attr(not(test), allow(dead_code))]
fn nearest_track_calibration(
    sqlite: &SqliteDb,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
    manual_override_ms: i64,
) -> AppResult<Option<FieldCalibration>> {
    sqlite.with_conn(|conn| {
        let track_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track')",
                params![project_id, video_id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| AppError::Database(e.to_string()))?
            != 0;
        if !track_exists {
            return Ok(None);
        }
        // 1. A manual keyframe close to the playhead overrides the track.
        let manual = conn
            .query_row(
                &format!(
                    "SELECT {CALIBRATION_COLUMNS} FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2
                       AND {MANUAL_KEYFRAME_SQL}
                       AND ABS(time_ms - ?3) <= ?4
                     ORDER BY ABS(time_ms - ?3) ASC LIMIT 1"
                ),
                params![project_id, video_id, time_ms, manual_override_ms],
                read_calibration_row,
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;
        if let Some(row) = manual {
            return Ok(Some(calibration_from_row(row)?));
        }
        // 2. Otherwise blend the two dense track frames bracketing the playhead.
        //    The track is solved per-frame independently, so even after the
        //    sidecar's One-Euro corner smoothing a little stair-stepping remains
        //    between sampled frames; linearly interpolating the bracketing
        //    corners removes it (and adds a light extra low-pass). Frames are
        //    tens of ms apart, so unlike the old multi-second keyframe blend this
        //    introduces no perceptible lag. If the two bracketing frames are far
        //    apart (heavily subsampled track / a gap), fall back to the nearest
        //    exact frame to avoid reintroducing lag.
        let lower = conn
            .query_row(
                "SELECT time_ms, points_pixel_json FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
                   AND time_ms <= ?3
                 ORDER BY time_ms DESC LIMIT 1",
                params![project_id, video_id, time_ms],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;
        let upper = conn
            .query_row(
                "SELECT time_ms, points_pixel_json FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
                   AND time_ms >= ?3
                 ORDER BY time_ms ASC LIMIT 1",
                params![project_id, video_id, time_ms],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;

        if let (Some((t0, j0)), Some((t1, j1))) = (&lower, &upper) {
            if t1 > t0 && (t1 - t0) <= MAX_TRACK_GAP_MS {
                let c0: [[f64; 2]; 4] = serde_json::from_str(j0).map_err(AppError::from)?;
                let c1: [[f64; 2]; 4] = serde_json::from_str(j1).map_err(AppError::from)?;
                let a = (time_ms - t0) as f64 / (t1 - t0) as f64;
                let mut points_pixel = [[0.0_f64; 2]; 4];
                for i in 0..4 {
                    points_pixel[i][0] = c0[i][0] * (1.0 - a) + c1[i][0] * a;
                    points_pixel[i][1] = c0[i][1] * (1.0 - a) + c1[i][1] * a;
                }
                let homography =
                    solve_homography(points_pixel, FIFA_FIELD_CORNERS).map_err(map_calib_err)?;
                let inverse = invert_3x3(homography).map_err(map_calib_err)?;
                return Ok(Some(FieldCalibration {
                    id: format!("track-interp@{time_ms}"),
                    project_id: project_id.to_string(),
                    video_id: video_id.to_string(),
                    segment_idx: 0,
                    points_pixel,
                    homography,
                    inverse_homography: inverse,
                    field_corners: FIFA_FIELD_CORNERS,
                    correspondences: None,
                    created_at: now_iso(),
                }));
            }
        }

        // Single side, or the bracket is too wide: return the nearest exact
        // frame (keeps its real correspondences) — but only while the track
        // still covers `time_ms`. Same cap, and for the same reason, as
        // [`track_corners_at`]: an unbounded nearest lets one stray row answer
        // for the whole clip.
        let track = conn
            .query_row(
                &format!(
                    "SELECT {CALIBRATION_COLUMNS} FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
                       AND ABS(time_ms - ?3) <= ?4
                     ORDER BY ABS(time_ms - ?3) ASC LIMIT 1"
                ),
                params![project_id, video_id, time_ms, MAX_TRACK_GAP_MS],
                read_calibration_row,
            )
            .optional()
            .map_err(|e| AppError::Database(e.to_string()))?;
        match track {
            Some(row) => Ok(Some(calibration_from_row(row)?)),
            None => Ok(None),
        }
    })
}

/// Solve + bulk-insert a batch of per-frame field calibrations as `auto_track`
/// rows in one transaction. The `ON CONFLICT ... WHERE source='auto_track'`
/// guard means a track frame that lands on the exact ms of a manual keyframe is
/// dropped rather than clobbering the user's correction.
fn insert_calibration_track_frames_inner(
    sqlite: &SqliteDb,
    sqlite_path: &std::path::Path,
    project_id: &str,
    video_id: &str,
    frames: &[FieldTrackFrame],
    replace_existing: bool,
) -> AppResult<()> {
    // Precompute (json...) outside the lock so the transaction stays short.
    struct Row {
        id: String,
        time_ms: i64,
        points_json: String,
        homography_json: String,
        inverse_json: String,
        corners_json: String,
        correspondences_json: Option<String>,
        confidence: f32,
        created_at: String,
    }
    let corners_json = serde_json::to_string(&FIFA_FIELD_CORNERS)?;
    let mut rows: Vec<Row> = Vec::with_capacity(frames.len());
    for f in frames {
        // Prefer the well-conditioned N-point DLT when on-screen correspondences
        // are present (partial views whose corners extrapolate off-screen);
        // otherwise the 4-corner solve.
        let (homography, correspondences_json) = match &f.correspondences {
            Some(c) if c.len() >= 4 => {
                let pairs: Vec<([f64; 2], [f64; 2])> =
                    c.iter().map(|p| ([p[0], p[1]], [p[2], p[3]])).collect();
                let h = solve_homography_n(&pairs).map_err(map_calib_err)?;
                let corr: Vec<CalibrationCorrespondence> = c
                    .iter()
                    .map(|p| CalibrationCorrespondence {
                        pixel_xy: [p[0], p[1]],
                        field_xy: [p[2], p[3]],
                    })
                    .collect();
                (h, Some(serde_json::to_string(&corr)?))
            }
            _ => {
                let h =
                    solve_homography(f.points_pixel, FIFA_FIELD_CORNERS).map_err(map_calib_err)?;
                (h, None)
            }
        };
        let inverse = invert_3x3(homography).map_err(map_calib_err)?;
        rows.push(Row {
            id: Uuid::new_v4().to_string(),
            time_ms: f.time_ms,
            points_json: serde_json::to_string(&f.points_pixel)?,
            homography_json: serde_json::to_string(&homography)?,
            inverse_json: serde_json::to_string(&inverse)?,
            corners_json: corners_json.clone(),
            correspondences_json,
            confidence: f.confidence,
            created_at: now_iso(),
        });
    }

    sqlite.with_conn_at(sqlite_path, |conn| {
        let tx = conn.unchecked_transaction()?;
        if replace_existing {
            // Scoped to the span this batch actually covers, never the whole
            // clip. A fresh pass is delivered batch by batch and any of them may
            // be the last one — the user can cancel mid-run, and a cancelled run
            // still completes and is accepted. Clearing the whole track up front
            // meant cancelling a re-run at 5% destroyed a complete previous
            // track and left 5% behind. Range-scoped, each batch replaces
            // exactly what it re-measured and an interrupted pass leaves the
            // earlier track standing beyond where it got to.
            if let (Some(first), Some(last)) = (rows.first(), rows.last()) {
                let (lo, hi) = (
                    first.time_ms.min(last.time_ms),
                    first.time_ms.max(last.time_ms),
                );
                tx.execute(
                    "DELETE FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
                       AND time_ms BETWEEN ?3 AND ?4",
                    params![project_id, video_id, lo, hi],
                )?;
            }
        }
        {
            let mut stmt = tx.prepare(
                "INSERT INTO video_calibrations
                    (id, project_id, video_id, segment_idx, time_ms,
                     points_pixel_json, homography_json, inverse_homography_json,
                     field_corners_json, correspondences_json, confidence, source, created_at)
                 VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'auto_track', ?11)
                 ON CONFLICT(project_id, video_id, time_ms) DO UPDATE SET
                     points_pixel_json = excluded.points_pixel_json,
                     homography_json = excluded.homography_json,
                     inverse_homography_json = excluded.inverse_homography_json,
                     field_corners_json = excluded.field_corners_json,
                     correspondences_json = excluded.correspondences_json,
                     confidence = excluded.confidence,
                     created_at = excluded.created_at
                 WHERE video_calibrations.source = 'auto_track'",
            )?;
            for r in &rows {
                stmt.execute(params![
                    r.id,
                    project_id,
                    video_id,
                    r.time_ms,
                    r.points_json,
                    r.homography_json,
                    r.inverse_json,
                    r.corners_json,
                    r.correspondences_json,
                    r.confidence,
                    r.created_at,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
}

/// After a per-frame pass finishes, replace the raw independently-solved corner
/// track with a Savitzky-Golay-smoothed version (see
/// [`crate::inference::smoother::smooth_corner_track`]) and re-derive each
/// frame's homography from the smoothed corners. This is the durable half of the
/// anti-jitter fix: every downstream reader (overlay, distance lines, the bulk
/// `calibration_track_series`) then sees a steady camera track without paying a
/// per-read smoothing cost. No-op when there are fewer than two dense frames.
fn smooth_persisted_track(
    sqlite: &SqliteDb,
    sqlite_path: &std::path::Path,
    project_id: &str,
    video_id: &str,
) -> AppResult<()> {
    // Pull the whole dense track (id + time + raw corner pixels), time-ordered.
    let rows: Vec<(String, i64, [[f64; 2]; 4])> = sqlite.with_conn_at(sqlite_path, |conn| {
        let mut stmt = conn.prepare(
            "SELECT id, time_ms, points_pixel_json FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
             ORDER BY time_ms ASC",
        )?;
        let mapped = stmt.query_map(params![project_id, video_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in mapped {
            let (id, t, j) = row.map_err(|e| AppError::Database(e.to_string()))?;
            let c: [[f64; 2]; 4] = serde_json::from_str(&j).map_err(AppError::from)?;
            out.push((id, t, c));
        }
        Ok(out)
    })?;
    if rows.len() < 2 {
        return Ok(());
    }

    let times: Vec<i64> = rows.iter().map(|r| r.1).collect();
    let mut corners: Vec<[[f64; 2]; 4]> = rows.iter().map(|r| r.2).collect();
    crate::inference::smoother::smooth_corner_track(&times, &mut corners);

    // Re-solve H / inverse from the smoothed corners. A frame that goes
    // degenerate keeps its prior row (skipped), never poisons the track.
    struct Upd {
        id: String,
        points_json: String,
        homography_json: String,
        inverse_json: String,
    }
    let mut updates: Vec<Upd> = Vec::with_capacity(rows.len());
    for (i, (id, _, _)) in rows.iter().enumerate() {
        let pts = corners[i];
        let Ok(h) = solve_homography(pts, FIFA_FIELD_CORNERS) else {
            continue;
        };
        let Ok(inv) = invert_3x3(h) else {
            continue;
        };
        updates.push(Upd {
            id: id.clone(),
            points_json: serde_json::to_string(&pts)?,
            homography_json: serde_json::to_string(&h)?,
            inverse_json: serde_json::to_string(&inv)?,
        });
    }

    sqlite.with_conn_at(sqlite_path, |conn| {
        let tx = conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare(
                "UPDATE video_calibrations
                 SET points_pixel_json = ?2, homography_json = ?3, inverse_homography_json = ?4
                 WHERE id = ?1 AND source = 'auto_track'",
            )?;
            for u in &updates {
                stmt.execute(params![
                    u.id,
                    u.points_json,
                    u.homography_json,
                    u.inverse_json
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
}

fn bounds_of(corners: &[[f64; 2]; 4]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for c in corners {
        min_x = min_x.min(c[0]);
        min_y = min_y.min(c[1]);
        max_x = max_x.max(c[0]);
        max_y = max_y.max(c[1]);
    }
    [min_x, min_y, max_x, max_y]
}

/// A calibration keyframe's identity + time (+ auto confidence), for the
/// timeline UI. `confidence` is `None` for manual keyframes; for auto ones it's
/// the calibrator's 0..1 score so the list can flag low-confidence frames.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationKeyframe {
    pub id: String,
    pub time_ms: i64,
    pub confidence: Option<f32>,
}

/// List every calibration keyframe for a clip, ordered by time. Drives the
/// timeline markers and lets the UI know whether interpolation is in play.
#[tauri::command]
#[specta]
pub async fn list_calibration_keyframes(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<Vec<CalibrationKeyframe>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        sqlite.with_conn(|conn| {
            // Only sparse user/auto keyframes belong in the timeline list — the
            // dense per-frame `auto_track` rows would flood it with hundreds of
            // entries, so they're excluded here (the overlay reads them directly).
            let mut stmt = conn.prepare(&format!(
                "SELECT id, time_ms, confidence FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND {SPARSE_KEYFRAME_SQL}
                 ORDER BY time_ms ASC"
            ))?;
            let rows = stmt
                .query_map(params![project_id, video_id], |r| {
                    Ok(CalibrationKeyframe {
                        id: r.get(0)?,
                        time_ms: r.get(1)?,
                        confidence: r.get(2)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(rows)
        })
    })
    .await
}

/// The stretches of a clip's Auto map track that need the analyst's attention
/// (no calibration, a held pose, or confidence well below the clip's own level),
/// minus what hand corrections already cover. See [`review`].
#[tauri::command]
#[specta]
pub async fn list_calibration_review_spans(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<review::ReviewReport> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        sqlite.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT time_ms, COALESCE(confidence, 0.0) FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
                 ORDER BY time_ms ASC",
            )?;
            let samples = stmt
                .query_map(params![project_id, video_id], |r| {
                    Ok(review::TrackSample {
                        time_ms: r.get(0)?,
                        confidence: r.get(1)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| AppError::Database(e.to_string()))?;
            let mut mstmt = conn.prepare(&format!(
                "SELECT time_ms FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND {MANUAL_KEYFRAME_SQL}
                 ORDER BY time_ms ASC"
            ))?;
            let manual_times: Vec<i64> = mstmt
                .query_map(params![project_id, video_id], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()
                .map_err(|e| AppError::Database(e.to_string()))?;
            Ok(review::review_spans(
                &samples,
                &manual_times,
                &review::ReviewParams::default(),
            ))
        })
    })
    .await
}

/// Delete one calibration keyframe (by exact time). No-op if none matches.
#[tauri::command]
#[specta]
pub async fn delete_calibration_keyframe(
    app: AppHandle,
    project_id: String,
    video_id: String,
    time_ms: i64,
) -> AppResult<()> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        sqlite.with_conn(|conn| {
            // Only keyframes. A manual save that landed on a time the dense
            // track already sampled converts that row in place
            // (`persist_calibration`'s ON CONFLICT), so deleting by time alone
            // would take the `auto_track` sample with it and punch a permanent
            // hole in the track — which `list_calibration_review_spans` would
            // then report back to the user as a gap they have to go and fix.
            conn.execute(
                &format!(
                    "DELETE FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2 AND time_ms = ?3
                       AND {SPARSE_KEYFRAME_SQL}"
                ),
                params![project_id, video_id, time_ms],
            )?;
            Ok(())
        })
    })
    .await
}

/// Linearly interpolate the four FIFA-corner pixel positions between the
/// keyframes bracketing `time_ms`. `keyframes` are `(time, corner_pixels)`
/// sorted ascending by time. Clamps to the nearest keyframe outside the range.
/// Interpolating the corner *pixels* (then re-solving H) is the correct way to
/// blend two homographies — averaging the 3×3 matrices directly is meaningless.
/// Per-corner arithmetic on the [TL, TR, BR, BL] pixel quads we interpolate.
fn sub_corners(a: [[f64; 2]; 4], b: [[f64; 2]; 4]) -> [[f64; 2]; 4] {
    let mut o = [[0.0_f64; 2]; 4];
    for i in 0..4 {
        o[i][0] = a[i][0] - b[i][0];
        o[i][1] = a[i][1] - b[i][1];
    }
    o
}

fn add_corners(a: [[f64; 2]; 4], b: [[f64; 2]; 4]) -> [[f64; 2]; 4] {
    let mut o = [[0.0_f64; 2]; 4];
    for i in 0..4 {
        o[i][0] = a[i][0] + b[i][0];
        o[i][1] = a[i][1] + b[i][1];
    }
    o
}

fn scale_corners(a: [[f64; 2]; 4], s: f64) -> [[f64; 2]; 4] {
    let mut o = [[0.0_f64; 2]; 4];
    for i in 0..4 {
        o[i][0] = a[i][0] * s;
        o[i][1] = a[i][1] * s;
    }
    o
}

fn lerp_corners(a: [[f64; 2]; 4], b: [[f64; 2]; 4], t: f64) -> [[f64; 2]; 4] {
    let mut o = [[0.0_f64; 2]; 4];
    for i in 0..4 {
        o[i][0] = a[i][0] * (1.0 - t) + b[i][0] * t;
        o[i][1] = a[i][1] * (1.0 - t) + b[i][1] * t;
    }
    o
}

/// Time window (ms) over which a manual correction influences the overlay (and,
/// symmetrically, is credited toward the clip's overall confidence). Shared by
/// `blend_corner_delta` (the visual delta) and `manual_influence_at` (the
/// confidence credit) so the two never drift apart.
const MANUAL_BLEND_MS: i64 = 2000;

/// Scalar in [0, 1]: how strongly the manual keyframes (sorted times) drive the
/// overlay at `time_ms`. Mirrors `blend_corner_delta`'s coverage exactly — 1.0
/// on a keyframe or anywhere bracketed by two corrections within `window_ms`
/// (the overlay is fully manual-driven there), a linear ramp toward 0 within
/// `window_ms` of an isolated correction, 0 beyond. Used to credit hand-fixed
/// stretches toward the overall confidence so fixing many frames actually moves
/// the number.
fn manual_influence_at(times: &[i64], time_ms: i64, window_ms: i64) -> f64 {
    if times.is_empty() || window_ms <= 0 {
        return 0.0;
    }
    let ramp = |dist: i64| -> f64 { (1.0 - dist.abs() as f64 / window_ms as f64).max(0.0) };
    if time_ms <= times[0] {
        return ramp(times[0] - time_ms);
    }
    let last = times[times.len() - 1];
    if time_ms >= last {
        return ramp(time_ms - last);
    }
    for w in times.windows(2) {
        let (a, b) = (w[0], w[1]);
        if time_ms >= a && time_ms <= b {
            if b - a <= window_ms {
                return 1.0; // bracketed by close corrections → fully covered
            }
            return ramp(time_ms - a).max(ramp(b - time_ms));
        }
    }
    0.0
}

/// Blend the per-keyframe manual correction deltas (corner-pixel offsets vs the
/// auto track, sorted by time) into a single delta at `time_ms`.
///
/// A delta has full effect at its own keyframe and ramps linearly to zero over
/// `window_ms`; two corrections closer than `window_ms` blend linearly between
/// them ("smooth transition between corrected frames"); beyond that each
/// correction is local and the overlay relaxes back to the bare auto track in
/// the gap ("the fix only takes effect near the corrected frame"). This is what
/// keeps a hand-corrected pose from being overridden by the dense track after a
/// few frames on a moving camera.
fn blend_corner_delta(
    deltas: &[(i64, [[f64; 2]; 4])],
    time_ms: i64,
    window_ms: i64,
) -> [[f64; 2]; 4] {
    let zero = [[0.0_f64; 2]; 4];
    if deltas.is_empty() || window_ms <= 0 {
        return zero;
    }
    let ramp = |dist: i64| -> f64 { (1.0 - dist.abs() as f64 / window_ms as f64).max(0.0) };

    let first = &deltas[0];
    if time_ms <= first.0 {
        return scale_corners(first.1, ramp(first.0 - time_ms));
    }
    let last = &deltas[deltas.len() - 1];
    if time_ms >= last.0 {
        return scale_corners(last.1, ramp(time_ms - last.0));
    }
    for w in deltas.windows(2) {
        let (ta, da) = w[0];
        let (tb, db) = w[1];
        if time_ms >= ta && time_ms <= tb {
            let gap = tb - ta;
            if gap <= window_ms {
                // Adjacent corrections within reach → straight blend.
                return lerp_corners(da, db, (time_ms - ta) as f64 / gap as f64);
            }
            // Far apart → each is a local bump that decays to the track between.
            let left = scale_corners(da, ramp(time_ms - ta));
            let right = scale_corners(db, ramp(tb - time_ms));
            return add_corners(left, right);
        }
    }
    zero
}

/// How far from a real `auto_track` sample the dense track is still considered
/// to *cover* a time. Beyond this the track says nothing about where the camera
/// is and the caller must fall back to the sparse manual keyframes.
///
/// The cap is what keeps the two regimes in [`calibration_at_time`] separable.
/// Without it a single stray `auto_track` row — a cancelled Auto map that
/// persisted three seconds of a 45-minute clip, say — answers for the whole
/// video, the sparse interpolation branch becomes unreachable, and hand-placed
/// keyframes silently stop interpolating between each other.
const MAX_TRACK_GAP_MS: i64 = 250;

/// Half-width of the centred smoothing window (see [`track_corners_at`]).
const SMOOTH_HALF_MS: i64 = 120;

/// Auto-track corner pixels ([TL, TR, BR, BL]) at `time_ms`, or `None` when the
/// dense track does not cover that time (nearest sample further than
/// [`MAX_TRACK_GAP_MS`]).
///
/// `samples` must be time-ordered `auto_track` corners; it may be the whole
/// clip's track or just a window around `time_ms`, as long as it contains every
/// sample within `MAX_TRACK_GAP_MS` of it.
///
/// Three tiers, in order:
///
///  1. The dense track is solved independently per frame, so even after the
///     One-Euro pass the corners still wobble a few px frame-to-frame — which
///     reads as the overlay "shaking" during playback. Smooth it with a
///     SYMMETRIC triangular-weighted moving average over `[t-W, t+W]`. Because
///     the window is centred on `t`, a locally-linear pan averages to ~the value
///     at `t` (no lag) while zero-mean per-frame jitter cancels; weights taper to
///     0 at the edges so frames entering/leaving the window don't pop.
///  2. Window empty (subsampled track) but two samples bracket `t` within
///     `MAX_TRACK_GAP_MS` → interpolate them, which removes the stair-stepping
///     without reintroducing lag.
///  3. Otherwise the single nearest sample, but only while it is within
///     `MAX_TRACK_GAP_MS`.
///
/// This is the one place the track's coverage policy lives. Every consumer —
/// the single-time command, the whole-clip series, the smoothing pass, and the
/// calibration benchmark (`inference/field_calib/bench.rs`) — goes through it,
/// so their answers cannot drift apart.
pub(crate) fn track_corners_at(
    samples: &[(i64, [[f64; 2]; 4])],
    time_ms: i64,
) -> Option<[[f64; 2]; 4]> {
    if samples.is_empty() {
        return None;
    }
    // 1. Centred triangular average.
    let start = samples.partition_point(|(t, _)| *t < time_ms - SMOOTH_HALF_MS);
    let mut acc = [[0.0_f64; 2]; 4];
    let mut weight_sum = 0.0_f64;
    for (t, corners) in &samples[start..] {
        if *t > time_ms + SMOOTH_HALF_MS {
            break;
        }
        let weight = 1.0 - (*t - time_ms).abs() as f64 / SMOOTH_HALF_MS as f64;
        if weight > 0.0 {
            acc = add_corners(acc, scale_corners(*corners, weight));
            weight_sum += weight;
        }
    }
    if weight_sum > 0.0 {
        return Some(scale_corners(acc, 1.0 / weight_sum));
    }
    // 2. Bracketing pair within reach.
    let lower = samples[..start].last();
    let upper = samples[start..].first();
    if let (Some((t0, c0)), Some((t1, c1))) = (lower, upper) {
        if t1 > t0 && (t1 - t0) <= MAX_TRACK_GAP_MS {
            let a = (time_ms - t0) as f64 / (t1 - t0) as f64;
            return Some(lerp_corners(*c0, *c1, a));
        }
    }
    // 3. Nearest sample, but only while the track still covers `time_ms`.
    let nearest = match (lower, upper) {
        (Some(lo), Some(up)) => {
            if (time_ms - lo.0).abs() <= (up.0 - time_ms).abs() {
                lo
            } else {
                up
            }
        }
        (Some(lo), None) => lo,
        (None, Some(up)) => up,
        (None, None) => return None,
    };
    if (nearest.0 - time_ms).abs() > MAX_TRACK_GAP_MS {
        return None;
    }
    Some(nearest.1)
}

/// [`track_corners_at`] against the persisted track, reading only the samples
/// within `MAX_TRACK_GAP_MS` of `time_ms` (a superset of every tier's input,
/// since the smoothing window is narrower than the cap).
fn auto_track_corners_at(
    conn: &rusqlite::Connection,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
) -> AppResult<Option<[[f64; 2]; 4]>> {
    const _: () = assert!(MAX_TRACK_GAP_MS >= SMOOTH_HALF_MS);
    let mut stmt = conn.prepare(
        "SELECT time_ms, points_pixel_json FROM video_calibrations
         WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
           AND time_ms BETWEEN ?3 AND ?4
         ORDER BY time_ms ASC",
    )?;
    let rows = stmt.query_map(
        params![
            project_id,
            video_id,
            time_ms - MAX_TRACK_GAP_MS,
            time_ms + MAX_TRACK_GAP_MS
        ],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
    )?;
    let mut samples: Vec<(i64, [[f64; 2]; 4])> = Vec::new();
    for row in rows {
        let (t, j) = row.map_err(|e| AppError::Database(e.to_string()))?;
        samples.push((t, serde_json::from_str(&j).map_err(AppError::from)?));
    }
    Ok(track_corners_at(&samples, time_ms))
}

/// Which sparse keyframes a caller wants: the user-verified ones (to layer on a
/// dense track) or all of them (to interpolate a track-less clip).
#[derive(Clone, Copy)]
enum KeyframeSet {
    Manual,
    Sparse,
}

/// Load keyframes' corner-pixel quads, sorted by time. `points_pixel_json` is
/// always the four pitch corners in pixels (both save paths reproject the FIFA
/// corners through the inverse-H), so this shares the basis the dense track
/// uses.
fn load_corner_keyframes(
    conn: &rusqlite::Connection,
    project_id: &str,
    video_id: &str,
    set: KeyframeSet,
) -> AppResult<Vec<(i64, [[f64; 2]; 4])>> {
    let filter = match set {
        KeyframeSet::Manual => MANUAL_KEYFRAME_SQL,
        KeyframeSet::Sparse => SPARSE_KEYFRAME_SQL,
    };
    let mut stmt = conn.prepare(&format!(
        "SELECT time_ms, points_pixel_json FROM video_calibrations
         WHERE project_id = ?1 AND video_id = ?2 AND {filter}
         ORDER BY time_ms ASC"
    ))?;
    let rows = stmt.query_map(params![project_id, video_id], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (t, j) = row.map_err(|e| AppError::Database(e.to_string()))?;
        let c: [[f64; 2]; 4] = serde_json::from_str(&j).map_err(AppError::from)?;
        out.push((t, c));
    }
    Ok(out)
}

fn interpolate_corner_pixels(
    keyframes: &[(i64, [[f64; 2]; 4])],
    time_ms: i64,
) -> Option<[[f64; 2]; 4]> {
    if keyframes.is_empty() {
        return None;
    }
    if time_ms <= keyframes[0].0 {
        return Some(keyframes[0].1);
    }
    let last = &keyframes[keyframes.len() - 1];
    if time_ms >= last.0 {
        return Some(last.1);
    }
    let i1 = keyframes.iter().position(|k| k.0 >= time_ms)?;
    let (t0, c0) = keyframes[i1 - 1];
    let (t1, c1) = keyframes[i1];
    if t1 == t0 {
        return Some(c0);
    }
    let a = (time_ms - t0) as f64 / (t1 - t0) as f64;
    let mut cp = [[0.0_f64; 2]; 4];
    for i in 0..4 {
        cp[i][0] = c0[i][0] * (1.0 - a) + c1[i][0] * a;
        cp[i][1] = c0[i][1] * (1.0 - a) + c1[i][1] * a;
    }
    Some(cp)
}

/// The interpolated calibration at an arbitrary clip time. With one keyframe
/// this is the static calibration (current behaviour); with several it blends
/// them so the pitch overlay / tracker follow a moving broadcast camera.
/// Returns `None` when the clip has no calibration yet.
///
/// The body lives in [`calibration_at_time_inner`] so the tests exercise the
/// command's real path instead of a copy that can drift away from it.
#[tauri::command]
#[specta]
pub async fn calibration_at_time(
    app: AppHandle,
    project_id: String,
    video_id: String,
    time_ms: i64,
) -> AppResult<Option<FieldCalibration>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        calibration_at_time_inner(sqlite, &project_id, &video_id, time_ms)
    })
    .await
}

fn calibration_at_time_inner(
    sqlite: &SqliteDb,
    project_id: &str,
    video_id: &str,
    time_ms: i64,
) -> AppResult<Option<FieldCalibration>> {
    // Two regimes:
    //
    //  • A dense per-frame `auto_track` exists → the track supplies the moving
    //    camera's pose every frame, and each manual keyframe is layered on as a
    //    *delta* (corner-pixel offset vs the track at that same time) that's
    //    blended across time by `blend_corner_delta`. A correction therefore
    //    holds for the frames around it and tweens smoothly between corrections,
    //    instead of being discarded a few frames later (the old hard 120 ms
    //    override window). Outside the corrected spans the delta decays to zero
    //    and the bare track shows through.
    //
    //  • No track → classic sparse interpolation across the manual keyframes.
    if let Some(result) = sqlite.with_conn(|conn| {
        let Some(base) = auto_track_corners_at(conn, project_id, video_id, time_ms)? else {
            return Ok(None); // no dense track → handled by the sparse path below
        };
        let manual = load_corner_keyframes(conn, project_id, video_id, KeyframeSet::Manual)?;
        let mut deltas: Vec<(i64, [[f64; 2]; 4])> = Vec::with_capacity(manual.len());
        for (mt, mc) in &manual {
            if let Some(track_at_kf) = auto_track_corners_at(conn, project_id, video_id, *mt)? {
                deltas.push((*mt, sub_corners(*mc, track_at_kf)));
            }
        }
        let points_pixel = add_corners(base, blend_corner_delta(&deltas, time_ms, MANUAL_BLEND_MS));
        let homography =
            solve_homography(points_pixel, FIFA_FIELD_CORNERS).map_err(map_calib_err)?;
        let inverse = invert_3x3(homography).map_err(map_calib_err)?;
        Ok(Some(FieldCalibration {
            id: format!("track+manual@{time_ms}"),
            project_id: project_id.to_string(),
            video_id: video_id.to_string(),
            segment_idx: 0,
            points_pixel,
            homography,
            inverse_homography: inverse,
            field_corners: FIFA_FIELD_CORNERS,
            correspondences: None,
            created_at: now_iso(),
        }))
    })? {
        return Ok(Some(result));
    }

    // Load (time, inverse-H) for every *keyframe* (excluding the dense track);
    // inverse-H is field → pixel, so projecting the FIFA corners through it gives
    // each keyframe's 4 corner pixels — the consistent basis we interpolate across.
    let keyframes: Vec<(i64, [[f64; 2]; 4])> = sqlite.with_conn(|conn| {
        let mut stmt = conn.prepare(&format!(
            "SELECT time_ms, inverse_homography_json FROM video_calibrations
         WHERE project_id = ?1 AND video_id = ?2 AND {SPARSE_KEYFRAME_SQL}
         ORDER BY time_ms ASC"
        ))?;
        let rows = stmt.query_map(params![project_id, video_id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (t, inv_json) = row.map_err(|e| AppError::Database(e.to_string()))?;
            let inv: [f64; 9] = serde_json::from_str(&inv_json).map_err(AppError::from)?;
            out.push((
                t,
                [
                    apply_homography(&inv, FIFA_FIELD_CORNERS[0]),
                    apply_homography(&inv, FIFA_FIELD_CORNERS[1]),
                    apply_homography(&inv, FIFA_FIELD_CORNERS[2]),
                    apply_homography(&inv, FIFA_FIELD_CORNERS[3]),
                ],
            ));
        }
        Ok(out)
    })?;

    let Some(points_pixel) = interpolate_corner_pixels(&keyframes, time_ms) else {
        return Ok(None);
    };
    let homography = solve_homography(points_pixel, FIFA_FIELD_CORNERS).map_err(map_calib_err)?;
    let inverse = invert_3x3(homography).map_err(map_calib_err)?;
    Ok(Some(FieldCalibration {
        id: format!("interp@{time_ms}"),
        project_id: project_id.to_string(),
        video_id: video_id.to_string(),
        segment_idx: 0,
        points_pixel,
        homography,
        inverse_homography: inverse,
        field_corners: FIFA_FIELD_CORNERS,
        // Interpolated between keyframes — there are no real reference points
        // here, so the inline editor falls back to the four synthesized corners.
        correspondences: None,
        created_at: now_iso(),
    }))
}

/// One sample of the dense, smoothed field-corner track: the four pitch-corner
/// pixels (with manual corrections already blended in) at a track frame's time.
/// The Telestration overlay fetches the whole series once per clip and
/// interpolates locally per displayed frame — no per-frame IPC, no throttle — so
/// the pitch lines track a moving broadcast camera smoothly. The single-time
/// equivalent is [`calibration_at_time`].
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationTrackSample {
    pub time_ms: i64,
    pub points_pixel: [[f64; 2]; 4],
}

/// The wire form of [`calibration_at_time`], evaluated over a whole clip.
///
/// Both regimes of the single-time command have to survive the trip through the
/// client, which only ever linearly interpolates between the samples it is
/// given (`calibrationMath.ts`). So wherever the dense track covers a time the
/// sample is `track + blended manual delta`, and wherever it does not the
/// sample is the sparse keyframe answer — the same two branches, in the same
/// order, as `calibration_at_time`.
///
/// Wide gaps get explicit knots just inside each edge. Without them the client
/// would draw one straight line from the last covered sample to the first
/// sample on the far side, smearing the dense pose across a stretch the track
/// knows nothing about and disagreeing with what `calibration_at_time` returns
/// for the same instant.
fn corrected_corner_series(
    base: &[(i64, [[f64; 2]; 4])],
    manual: &[(i64, [[f64; 2]; 4])],
) -> Vec<CalibrationTrackSample> {
    // A manual keyframe is a *delta* only where there is a track to correct;
    // in an uncovered stretch it is the absolute answer instead, and feeding it
    // in as a delta would double-count it. Same split as `calibration_at_time`.
    let deltas: Vec<(i64, [[f64; 2]; 4])> = manual
        .iter()
        .filter_map(|(t, corners)| {
            track_corners_at(base, *t).map(|at_kf| (*t, sub_corners(*corners, at_kf)))
        })
        .collect();
    let mut times: Vec<i64> = base.iter().map(|(t, _)| *t).collect();
    times.extend(manual.iter().map(|(t, _)| *t));
    // The correction returns to zero at these edges. Without explicit knots,
    // the client would interpolate a manual delta across a long sparse gap.
    let first_base = base[0].0;
    let last_base = base[base.len() - 1].0;
    for (t, _) in manual {
        let left = t.saturating_sub(MANUAL_BLEND_MS);
        let right = t.saturating_add(MANUAL_BLEND_MS);
        if (first_base..=last_base).contains(&left) {
            times.push(left);
        }
        if (first_base..=last_base).contains(&right) {
            times.push(right);
        }
    }
    // Knots just past each edge of a gap the track does not cover, so the
    // client switches to the sparse answer at the gap boundary instead of
    // sliding into it.
    for pair in base.windows(2) {
        let (t0, t1) = (pair[0].0, pair[1].0);
        if t1 - t0 > 2 * MAX_TRACK_GAP_MS {
            times.push(t0 + MAX_TRACK_GAP_MS + 1);
            times.push(t1 - MAX_TRACK_GAP_MS - 1);
        }
    }
    times.sort_unstable();
    times.dedup();
    times
        .into_iter()
        .map(|t| CalibrationTrackSample {
            time_ms: t,
            points_pixel: match track_corners_at(base, t) {
                Some(at_t) => add_corners(at_t, blend_corner_delta(&deltas, t, MANUAL_BLEND_MS)),
                // Uncovered: the sparse keyframes answer, exactly as the
                // command's second regime does. `manual` is non-empty here
                // whenever the caller had any keyframe at all; with none, hold
                // the nearest track pose rather than emit nothing, since the
                // wire format has no way to say "unknown".
                None => {
                    interpolate_corner_pixels(manual, t).unwrap_or_else(|| nearest_corners(base, t))
                }
            },
        })
        .collect()
}

/// The corners of the sample closest to `time_ms`. `base` must be non-empty.
fn nearest_corners(base: &[(i64, [[f64; 2]; 4])], time_ms: i64) -> [[f64; 2]; 4] {
    base.iter()
        .min_by_key(|(t, _)| (t - time_ms).abs())
        .map(|(_, c)| *c)
        .unwrap_or([[0.0; 2]; 4])
}

/// The full dense corner track for a clip, time-ordered, with manual keyframe
/// corrections blended in (same delta math as [`calibration_at_time`]). For a
/// manual-only clip the sparse manual keyframes are returned directly, allowing
/// preview and export to use the same immutable, locally interpolated series.
/// Dense corners are already SavGol-smoothed at write time
/// (`smooth_persisted_track`), so the client only has to interpolate between
/// samples and solve the homography locally.
#[tauri::command]
#[specta]
pub async fn calibration_track_series(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<Vec<CalibrationTrackSample>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        sqlite.with_conn(|conn| {
            // Persisted (already-smoothed) dense corners, time-ordered.
            let mut stmt = conn.prepare(
                "SELECT time_ms, points_pixel_json FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'
                 ORDER BY time_ms ASC",
            )?;
            let base: Vec<(i64, [[f64; 2]; 4])> = stmt
                .query_map(params![project_id, video_id], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })?
                .map(|row| {
                    let (t, j) = row.map_err(|e| AppError::Database(e.to_string()))?;
                    let c: [[f64; 2]; 4] = serde_json::from_str(&j).map_err(AppError::from)?;
                    Ok((t, c))
                })
                .collect::<AppResult<Vec<_>>>()?;
            // No dense track → the sparse keyframes themselves are the series.
            if base.is_empty() {
                let sparse =
                    load_corner_keyframes(conn, &project_id, &video_id, KeyframeSet::Sparse)?;
                return Ok(sparse
                    .into_iter()
                    .map(|(time_ms, points_pixel)| CalibrationTrackSample {
                        time_ms,
                        points_pixel,
                    })
                    .collect());
            }
            // Manual keyframe corner deltas vs the track at their time (same blend as
            // `calibration_at_time`), so hand corrections carry into the series.
            let manual = load_corner_keyframes(conn, &project_id, &video_id, KeyframeSet::Manual)?;
            Ok(corrected_corner_series(&base, &manual))
        })
    })
    .await
}

/// Overall calibration confidence for a clip, in [0, 1] — the signal the UI
/// uses to decide when to auto-start AI tracking. It's the mean per-frame score,
/// where each dense `auto_track` frame scores `max(track_confidence,
/// manual_influence)`. `manual_influence` mirrors the overlay's delta-blend
/// coverage (`manual_influence_at`, window `MANUAL_BLEND_MS`): full credit on/
/// between hand-corrections, ramping off over the window — so correcting many
/// frames raises the number by as much as the overlay actually improved (the
/// old ±120 ms credit lagged far behind the 2 s visual blend). Legacy
/// single-frame Auto map keyframes count as automatic measurements, not as
/// hand-checked ones. Manual-only clips (no automatic rows) score 1.0. Returns
/// `None` when the clip has no calibration.
#[tauri::command]
#[specta]
pub async fn calibration_overall_confidence(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<Option<f32>> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        compute_overall_confidence(sqlite, &project_id, &video_id)
    })
    .await
}

/// Whether a dense per-frame field track (`source = 'auto_track'`) exists for a
/// clip. AI tracking uses this to gate auto-start: a moving-camera clip should
/// be tracked on the dense per-frame homography, not on interpolated sparse
/// keyframes (which reintroduces the moving-camera projection jitter).
#[tauri::command]
#[specta]
pub async fn has_field_track_for_video(
    app: AppHandle,
    project_id: String,
    video_id: String,
) -> AppResult<bool> {
    blocking::with(app, move |sqlite: &SqliteDb| {
        sqlite.with_conn(|conn| {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'",
                params![project_id, video_id],
                |r| r.get(0),
            )?;
            Ok(count > 0)
        })
    })
    .await
}

fn compute_overall_confidence(
    sqlite: &SqliteDb,
    project_id: &str,
    video_id: &str,
) -> AppResult<Option<f32>> {
    sqlite.with_conn(|conn| {
        // User-verified keyframe times, ascending.
        let mut mstmt = conn.prepare(&format!(
            "SELECT time_ms FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2 AND {MANUAL_KEYFRAME_SQL}
             ORDER BY time_ms ASC"
        ))?;
        let manual_times: Vec<i64> = mstmt
            .query_map(params![project_id, video_id], |r| r.get::<_, i64>(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        // Automatic measurements: the dense per-frame track, plus any legacy
        // single-frame Auto map keyframes (sparse rows that carry a confidence).
        let mut tstmt = conn.prepare(
            "SELECT time_ms, COALESCE(confidence, 0.0) FROM video_calibrations
             WHERE project_id = ?1 AND video_id = ?2
               AND (source = 'auto_track' OR confidence IS NOT NULL)",
        )?;
        let frames: Vec<(i64, f64)> = tstmt
            .query_map(params![project_id, video_id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, f64>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<(i64, f64)>>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        let mut sum = 0.0_f64;
        let mut count = 0usize;
        for (t, conf) in &frames {
            // Credit by how much the manual corrections drive the overlay here
            // (same coverage the delta-blend applies), never below the track's
            // own confidence.
            let influence = manual_influence_at(&manual_times, *t, MANUAL_BLEND_MS);
            sum += conf.max(influence);
            count += 1;
        }
        // Only hand-checked keyframes (no automatic rows at all) → fully verified.
        if frames.is_empty() {
            return Ok(if manual_times.is_empty() {
                None
            } else {
                Some(1.0)
            });
        }
        Ok(Some((sum / count as f64) as f32))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Delete every dense per-frame `auto_track` row for a clip (manual keyframes
    /// untouched).
    fn clear_calibration_track(
        sqlite: &SqliteDb,
        project_id: &str,
        video_id: &str,
    ) -> AppResult<usize> {
        sqlite.with_conn(|conn| {
            let n = conn.execute(
                "DELETE FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'",
                params![project_id, video_id],
            )?;
            Ok(n)
        })
    }

    fn insert_calibration_track_frames(
        sqlite: &SqliteDb,
        project_id: &str,
        video_id: &str,
        frames: &[FieldTrackFrame],
    ) -> AppResult<()> {
        insert_calibration_track_frames_inner(
            sqlite,
            &db_path(sqlite),
            project_id,
            video_id,
            frames,
            false,
        )
    }

    /// Where a test database is connected, for the path-checked writers.
    fn db_path(sqlite: &SqliteDb) -> std::path::PathBuf {
        sqlite.connected_path().unwrap().unwrap()
    }
    use tempfile::tempdir;

    #[test]
    fn interpolate_corner_pixels_blends_and_clamps() {
        let a = [[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let b = [[100.0, 0.0], [110.0, 0.0], [110.0, 10.0], [100.0, 10.0]];
        let kf = [(0_i64, a), (1000_i64, b)];
        // clamp before first / after last
        assert_eq!(interpolate_corner_pixels(&kf, -50), Some(a));
        assert_eq!(interpolate_corner_pixels(&kf, 5000), Some(b));
        // midpoint = average
        let mid = interpolate_corner_pixels(&kf, 500).unwrap();
        assert!((mid[0][0] - 50.0).abs() < 1e-9 && (mid[1][0] - 60.0).abs() < 1e-9);
        // empty
        assert_eq!(interpolate_corner_pixels(&[], 0), None);
        // single keyframe is static at any time
        assert_eq!(interpolate_corner_pixels(&[(0, a)], 9999), Some(a));
    }

    #[test]
    fn track_writes_refuse_a_database_that_is_no_longer_open() {
        let (db, project_id, dir) = setup_db_with_project();
        let stale = dir.path().join("other-project").join("project.sqlite");
        let frame = FieldTrackFrame {
            time_ms: 0,
            points_pixel: good_quad(),
            correspondences: None,
            confidence: 0.9,
        };

        assert!(insert_calibration_track_frames_inner(
            &db,
            &stale,
            &project_id,
            "video-A",
            &[frame],
            true
        )
        .is_err());
        assert!(smooth_persisted_track(&db, &stale, &project_id, "video-A").is_err());
        let count: i64 = db
            .with_conn(|conn| {
                Ok(
                    conn.query_row("SELECT COUNT(*) FROM video_calibrations", [], |row| {
                        row.get(0)
                    })?,
                )
            })
            .unwrap();
        assert_eq!(count, 0);
    }

    fn setup_db_with_project() -> (SqliteDb, String, tempfile::TempDir) {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("project.sqlite");
        let db = SqliteDb::new();
        db.connect(&db_path).unwrap();
        db.init_schema().unwrap();
        let project_id = "proj-1".to_string();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO projects (id, name, video_path) VALUES (?1, ?2, ?3)",
                params![project_id, "Test", "/v.mp4"],
            )?;
            Ok(())
        })
        .unwrap();
        (db, project_id, dir)
    }

    fn good_quad() -> [[f64; 2]; 4] {
        // ~16:9 quad: TL, TR, BR, BL — aspect ratio ≈ 16/9 = 1.78.
        [
            [100.0, 80.0],
            [1820.0, 80.0],
            [1820.0, 1000.0],
            [100.0, 1000.0],
        ]
    }

    #[test]
    fn first_batch_failure_preserves_the_previous_auto_track() {
        let (db, project_id, _dir) = setup_db_with_project();
        let old = FieldTrackFrame {
            time_ms: 100,
            points_pixel: good_quad(),
            correspondences: None,
            confidence: 0.8,
        };
        insert_calibration_track_frames(&db, &project_id, "video-A", &[old]).unwrap();
        let invalid = FieldTrackFrame {
            time_ms: 200,
            points_pixel: [[0.0, 0.0]; 4],
            correspondences: None,
            confidence: 0.2,
        };
        assert!(insert_calibration_track_frames_inner(
            &db,
            &db_path(&db),
            &project_id,
            "video-A",
            &[invalid],
            true,
        )
        .is_err());

        // A failure after DELETE has run must roll the DELETE back as well.
        db.with_conn(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER reject_new_auto BEFORE INSERT ON video_calibrations
                 WHEN NEW.source = 'auto_track' BEGIN SELECT RAISE(ABORT, 'injected'); END;",
            )?;
            Ok(())
        })
        .unwrap();
        let valid = FieldTrackFrame {
            time_ms: 200,
            points_pixel: good_quad(),
            correspondences: None,
            confidence: 0.9,
        };
        assert!(insert_calibration_track_frames_inner(
            &db,
            &db_path(&db),
            &project_id,
            "video-A",
            &[valid],
            true,
        )
        .is_err());
        let times: Vec<i64> = db
            .with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT time_ms FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = 'video-A' AND source = 'auto_track'",
                )?;
                let rows = stmt.query_map([&project_id], |row| row.get(0))?;
                rows.collect::<rusqlite::Result<_>>()
                    .map_err(AppError::from)
            })
            .unwrap();
        assert_eq!(times, vec![100]);
    }

    #[test]
    fn corrected_series_matches_single_time_at_auto_and_manual_knots() {
        let (db, project_id, _dir) = setup_db_with_project();
        let base = vec![
            (0, good_quad()),
            (100, good_quad().map(|p| [p[0] + 20.0, p[1]])),
            (200, good_quad()),
        ];
        let frames: Vec<FieldTrackFrame> = base
            .iter()
            .map(|(time_ms, points_pixel)| FieldTrackFrame {
                time_ms: *time_ms,
                points_pixel: *points_pixel,
                correspondences: None,
                confidence: 0.9,
            })
            .collect();
        insert_calibration_track_frames(&db, &project_id, "video-A", &frames).unwrap();
        let manual = vec![(50, good_quad().map(|p| [p[0] + 40.0, p[1]]))];
        let series = corrected_corner_series(&base, &manual);
        assert_eq!(
            series.iter().map(|s| s.time_ms).collect::<Vec<_>>(),
            vec![0, 50, 100, 200]
        );
        assert_eq!(series[1].points_pixel, manual[0].1);
        for sample in &series {
            let smoothed = db
                .with_conn(|conn| {
                    auto_track_corners_at(conn, &project_id, "video-A", sample.time_ms)
                })
                .unwrap()
                .unwrap();
            let delta = sub_corners(
                manual[0].1,
                db.with_conn(|conn| auto_track_corners_at(conn, &project_id, "video-A", 50))
                    .unwrap()
                    .unwrap(),
            );
            let expected = add_corners(
                smoothed,
                blend_corner_delta(&[(50, delta)], sample.time_ms, MANUAL_BLEND_MS),
            );
            for (actual_corner, expected_corner) in sample.points_pixel.iter().zip(expected) {
                for (actual, expected_value) in actual_corner.iter().zip(expected_corner) {
                    assert!((actual - expected_value).abs() < 1e-9);
                }
            }
        }
    }

    /// Save a quad the way the app does: as four (pixel, field) reference
    /// points through `save_calibration_from_correspondences`. There is no
    /// four-corner command any more, so tests go in the same door as the UI.
    fn save_quad(
        db: &SqliteDb,
        project_id: &str,
        video_id: &str,
        time_ms: i64,
        quad: [[f64; 2]; 4],
    ) -> AppResult<FieldCalibration> {
        let pairs: Vec<CalibrationCorrespondence> = (0..4)
            .map(|i| CalibrationCorrespondence {
                pixel_xy: quad[i],
                field_xy: FIFA_FIELD_CORNERS[i],
            })
            .collect();
        save_from_correspondences_inner(db, project_id, video_id, time_ms, &pairs, None)
    }

    /// Corner comparison that tolerates the last-bit drift of the smoothing
    /// average and the homography round-trip.
    fn assert_corners_close(actual: [[f64; 2]; 4], expected: [[f64; 2]; 4], what: &str) {
        for i in 0..4 {
            for axis in 0..2 {
                assert!(
                    (actual[i][axis] - expected[i][axis]).abs() < 1e-6,
                    "{what}: corner {i} axis {axis}: {} vs {}",
                    actual[i][axis],
                    expected[i][axis]
                );
            }
        }
    }

    /// A dense track on either side of a three-second hole, with one hand-fixed
    /// keyframe inside it. Inside the hole the track says nothing, so the
    /// keyframe is the absolute answer (not a delta); the knots just past each
    /// edge stop the client sliding the dense pose into the hole.
    #[test]
    fn corrected_series_includes_manual_blend_edges_in_sparse_gaps() {
        let corners = good_quad();
        let dense = |from: i64, to: i64| {
            (from..=to)
                .step_by(100)
                .map(|t| (t, corners))
                .collect::<Vec<_>>()
        };
        let mut base = dense(0, 1000);
        base.extend(dense(4000, 5000));
        let corrected = corners.map(|p| [p[0] + 40.0, p[1]]);
        let series = corrected_corner_series(&base, &[(2500, corrected)]);
        let times: Vec<i64> = series.iter().map(|sample| sample.time_ms).collect();

        // Gap knots, one on each side, just outside the track's reach.
        assert!(times.contains(&(1000 + MAX_TRACK_GAP_MS + 1)));
        assert!(times.contains(&(4000 - MAX_TRACK_GAP_MS - 1)));
        // The manual keyframe and both of its blend edges are still knots.
        for t in [500, 2500, 4500] {
            assert!(times.contains(&t), "missing knot at {t}");
        }

        let at = |t: i64| {
            series
                .iter()
                .find(|sample| sample.time_ms == t)
                .expect("knot")
                .points_pixel
        };
        // Covered by the track → the track's pose. The keyframe three seconds
        // away is not a correction to it and must not leak in.
        assert_corners_close(at(500), corners, "covered, before the hole");
        assert_corners_close(at(4500), corners, "covered, after the hole");
        // Inside the hole → the hand-fixed pose.
        assert_corners_close(at(2500), corrected, "the keyframe itself");
        assert_corners_close(
            at(1000 + MAX_TRACK_GAP_MS + 1),
            corrected,
            "just past the track's reach",
        );
    }

    /// The regression this cap exists for: a cancelled Auto map leaves a few
    /// seconds of `auto_track` at the head of a long clip. Keyframes placed
    /// minutes later must still interpolate against each other — before the
    /// cap, that one stray stretch answered for the whole video and the sparse
    /// branch was unreachable, freezing the overlay on the head pose.
    #[test]
    fn a_partial_track_does_not_answer_for_the_whole_clip() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-A";
        let head: Vec<FieldTrackFrame> = (0..=10_000)
            .step_by(100)
            .map(|t| FieldTrackFrame {
                time_ms: t,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.9,
            })
            .collect();
        insert_calibration_track_frames(&db, &project_id, vid, &head).unwrap();

        // Two hand keyframes five minutes apart, far beyond the track.
        let left = good_quad();
        let right = left.map(|p| [p[0] + 100.0, p[1]]);
        save_quad(&db, &project_id, vid, 300_000, left).unwrap();
        save_quad(&db, &project_id, vid, 600_000, right).unwrap();

        // Inside the track: the track answers.
        let covered = calibration_at_time_inner(&db, &project_id, vid, 5_000)
            .unwrap()
            .expect("track covers the clip head");
        assert_corners_close(covered.points_pixel, good_quad(), "inside the track");

        // Halfway between the two keyframes: their interpolation, NOT the
        // track's last frame.
        let mid = calibration_at_time_inner(&db, &project_id, vid, 450_000)
            .unwrap()
            .expect("keyframes still interpolate");
        for i in 0..4 {
            assert!(
                (mid.points_pixel[i][0] - (left[i][0] + right[i][0]) / 2.0).abs() < 1e-6,
                "corner {i} should be the midpoint of the two keyframes"
            );
        }
        assert_ne!(
            mid.points_pixel,
            good_quad(),
            "must not freeze on the stray head-of-clip track"
        );
    }

    /// The series and the single-time command are two readers of one track;
    /// they have to agree inside a hole the track does not cover.
    #[test]
    fn series_and_single_time_agree_outside_the_track() {
        let corners = good_quad();
        let dense: Vec<(i64, [[f64; 2]; 4])> =
            (0..=1000).step_by(100).map(|t| (t, corners)).collect();
        let corrected = corners.map(|p| [p[0] + 40.0, p[1]]);
        let series = corrected_corner_series(&dense, &[(9000, corrected)]);
        // Every sample past the track's reach is the keyframe's pose, which is
        // what `calibration_at_time`'s sparse branch returns there too.
        for sample in series
            .iter()
            .filter(|s| s.time_ms > 1000 + MAX_TRACK_GAP_MS)
        {
            assert_corners_close(sample.points_pixel, corrected, "past the track");
        }
    }

    /// Saving over a time the dense track already sampled converts that row in
    /// place, so deleting the keyframe afterwards must put the sample back
    /// rather than take the track row with it.
    #[test]
    fn deleting_a_keyframe_leaves_the_dense_track_intact() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-A";
        let frames: Vec<FieldTrackFrame> = (0..=1000)
            .step_by(100)
            .map(|t| FieldTrackFrame {
                time_ms: t,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.9,
            })
            .collect();
        let track_rows = frames.len();
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();

        // Hand-fix a frame the track already owns, then delete that keyframe.
        let moved = good_quad().map(|p| [p[0] + 12.0, p[1]]);
        save_quad(&db, &project_id, vid, 500, moved).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                &format!(
                    "DELETE FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2 AND time_ms = ?3
                       AND {SPARSE_KEYFRAME_SQL}"
                ),
                params![project_id, vid, 500],
            )?;
            Ok(())
        })
        .unwrap();

        let remaining: i64 = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM video_calibrations
                     WHERE project_id = ?1 AND video_id = ?2 AND source = 'auto_track'",
                    params![project_id, vid],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(
            remaining as usize,
            track_rows - 1,
            "the converted row is gone, but only that one"
        );
        // And the track still covers the hole, so no review gap appears.
        assert!(
            db.with_conn(|conn| auto_track_corners_at(conn, &project_id, vid, 500))
                .unwrap()
                .is_some(),
            "neighbouring samples still cover the deleted time"
        );
    }

    /// A re-run that is cancelled part-way must not take the previous, complete
    /// track with it — each batch replaces only the span it re-measured.
    #[test]
    fn a_cancelled_rerun_keeps_the_track_beyond_where_it_reached() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-A";
        let frame = |t: i64, quad: [[f64; 2]; 4]| FieldTrackFrame {
            time_ms: t,
            points_pixel: quad,
            correspondences: None,
            confidence: 0.9,
        };
        let old: Vec<FieldTrackFrame> = (0..=10_000)
            .step_by(100)
            .map(|t| frame(t, good_quad()))
            .collect();
        insert_calibration_track_frames(&db, &project_id, vid, &old).unwrap();

        // A fresh pass delivers one batch covering 0..1000, then the user
        // cancels. `replace_existing` is set on every batch, as the runner does.
        let moved = good_quad().map(|p| [p[0] + 30.0, p[1]]);
        let batch: Vec<FieldTrackFrame> =
            (0..=1000).step_by(100).map(|t| frame(t, moved)).collect();
        insert_calibration_track_frames_inner(&db, &db_path(&db), &project_id, vid, &batch, true)
            .unwrap();

        let corners_at = |t: i64| {
            db.with_conn(|conn| auto_track_corners_at(conn, &project_id, vid, t))
                .unwrap()
                .expect("covered")
        };
        assert_corners_close(corners_at(500), moved, "re-measured span");
        assert_corners_close(corners_at(8_000), good_quad(), "untouched tail survives");
    }

    #[test]
    fn track_corners_stop_answering_past_the_coverage_cap() {
        let corners = good_quad();
        let samples = vec![(1000, corners)];
        assert!(track_corners_at(&samples, 1000).is_some());
        assert!(track_corners_at(&samples, 1000 + MAX_TRACK_GAP_MS).is_some());
        assert!(track_corners_at(&samples, 1000 + MAX_TRACK_GAP_MS + 1).is_none());
        assert!(track_corners_at(&samples, 1000 - MAX_TRACK_GAP_MS - 1).is_none());
        assert!(track_corners_at(&[], 0).is_none());
    }

    #[tokio::test]
    async fn save_then_load_roundtrip() {
        let (db, project_id, _dir) = setup_db_with_project();

        let calib = save_quad(&db, &project_id, "video-A", 0, good_quad()).unwrap();
        assert_eq!(calib.video_id, "video-A");
        assert_eq!(calib.field_corners, FIFA_FIELD_CORNERS);

        let loaded = load_calibration_internal(&db, &project_id, "video-A", 0)
            .unwrap()
            .unwrap();
        assert_eq!(loaded.id, calib.id);
        assert_eq!(loaded.homography, calib.homography);
    }

    /// The gate the shipping save path gained: an outline that folds over
    /// itself is not a view of a pitch, and the ROI polygon built from it would
    /// be meaningless. Before this, any four points were persisted.
    #[test]
    fn a_folded_outline_is_refused_and_nothing_is_written() {
        let (db, project_id, _dir) = setup_db_with_project();
        // Corner order swapped so the quad crosses itself.
        let bowtie = [
            [100.0, 80.0],
            [1820.0, 1000.0],
            [1820.0, 80.0],
            [100.0, 1000.0],
        ];
        let err = save_quad(&db, &project_id, "video-A", 0, bowtie)
            .expect_err("a bow-tie must not be persisted");
        assert!(matches!(err, AppError::Validation(_)), "got {err:?}");
        assert_eq!(count_calibrations(&db, &project_id, "video-A"), 0);
    }

    /// The other half of the same gate: it must not reintroduce the aspect and
    /// angle bounds that came out with the four-corner picker. Every quad here
    /// is an ordinary moving-camera pose whose corners fall outside the frame,
    /// and the old gate rejected all of them as `TooWide`.
    #[test]
    fn broadcast_outlines_off_the_frame_are_still_accepted() {
        let (db, project_id, _dir) = setup_db_with_project();
        let quads = [
            [
                [-800.0, 150.0],
                [2700.0, 150.0],
                [3400.0, 1050.0],
                [-1500.0, 1050.0],
            ],
            [
                [-5000.0, 220.0],
                [8000.0, 260.0],
                [9800.0, 1040.0],
                [-6600.0, 1010.0],
            ],
            [
                [-40000.0, 500.0],
                [52000.0, 505.0],
                [60000.0, 1070.0],
                [-46000.0, 1065.0],
            ],
        ];
        for (i, quad) in quads.iter().enumerate() {
            let time_ms = (i as i64 + 1) * 10_000;
            save_quad(&db, &project_id, "video-A", time_ms, *quad)
                .unwrap_or_else(|e| panic!("rejected a legitimate broadcast pose: {e:?}"));
        }
        assert_eq!(
            count_calibrations(&db, &project_id, "video-A"),
            quads.len() as i64
        );
    }

    #[test]
    fn collinear_reference_points_are_refused_and_nothing_is_written() {
        let (db, project_id, _dir) = setup_db_with_project();
        // Four points on one line: the solve is degenerate, so there is no
        // pitch pose to persist.
        let pairs: Vec<CalibrationCorrespondence> = (0..4)
            .map(|i| CalibrationCorrespondence {
                pixel_xy: [100.0 + i as f64 * 200.0, 500.0],
                field_xy: [-52.5 + i as f64 * 35.0, 0.0],
            })
            .collect();
        let err = save_from_correspondences_inner(&db, &project_id, "video-A", 0, &pairs, None)
            .expect_err("a degenerate point set must not be persisted");
        assert!(
            matches!(err, AppError::Validation(_) | AppError::Internal(_)),
            "got {err:?}"
        );
        assert_eq!(count_calibrations(&db, &project_id, "video-A"), 0);
    }

    fn count_calibrations(db: &SqliteDb, project_id: &str, video_id: &str) -> i64 {
        db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2",
                params![project_id, video_id],
                |r| r.get(0),
            )?)
        })
        .unwrap()
    }

    #[tokio::test]
    async fn four_corner_save_synthesizes_correspondences() {
        let (db, project_id, _dir) = setup_db_with_project();
        let calib = save_quad(&db, &project_id, "video-A", 0, good_quad()).unwrap();
        // 4-corner path persists the four pitch-corner pairs so the inline
        // editor has draggable points even for quad-sourced calibrations.
        let corr = calib
            .correspondences
            .clone()
            .expect("correspondences persisted");
        assert_eq!(corr.len(), 4);
        for (i, c) in corr.iter().enumerate() {
            assert_eq!(c.pixel_xy, good_quad()[i]);
            assert_eq!(c.field_xy, FIFA_FIELD_CORNERS[i]);
        }
    }

    #[tokio::test]
    async fn npoint_correspondences_round_trip() {
        let (db, project_id, _dir) = setup_db_with_project();
        // Five arbitrary reference points (corners + center spot) — the dense
        // path the inline schematic uses.
        let correspondences = vec![
            CalibrationCorrespondence {
                pixel_xy: [100.0, 80.0],
                field_xy: [0.0, 0.0],
            },
            CalibrationCorrespondence {
                pixel_xy: [1820.0, 80.0],
                field_xy: [105.0, 0.0],
            },
            CalibrationCorrespondence {
                pixel_xy: [1820.0, 1000.0],
                field_xy: [105.0, 68.0],
            },
            CalibrationCorrespondence {
                pixel_xy: [100.0, 1000.0],
                field_xy: [0.0, 68.0],
            },
            CalibrationCorrespondence {
                pixel_xy: [960.0, 540.0],
                field_xy: [52.5, 34.0],
            },
        ];
        let pairs: Vec<_> = correspondences
            .iter()
            .map(|c| (c.pixel_xy, c.field_xy))
            .collect();
        let homography = solve_homography_n(&pairs).unwrap();
        let inverse = invert_3x3(homography).unwrap();
        let id = Uuid::new_v4().to_string();
        let created_at = now_iso();
        let points_pixel: [[f64; 2]; 4] = [
            apply_homography(&inverse, FIFA_FIELD_CORNERS[0]),
            apply_homography(&inverse, FIFA_FIELD_CORNERS[1]),
            apply_homography(&inverse, FIFA_FIELD_CORNERS[2]),
            apply_homography(&inverse, FIFA_FIELD_CORNERS[3]),
        ];
        let correspondences_json = serde_json::to_string(&correspondences).unwrap();
        persist_calibration(
            &db,
            &id,
            &project_id,
            "video-A",
            0,
            &serde_json::to_string(&points_pixel).unwrap(),
            &serde_json::to_string(&homography).unwrap(),
            &serde_json::to_string(&inverse).unwrap(),
            &serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
            Some(&correspondences_json),
            &created_at,
        )
        .unwrap();

        let loaded = load_calibration_internal(&db, &project_id, "video-A", 0)
            .unwrap()
            .unwrap();
        assert_eq!(
            loaded.correspondences.as_deref(),
            Some(correspondences.as_slice())
        );
    }

    #[tokio::test]
    async fn save_upserts_on_conflict() {
        let (db, project_id, _dir) = setup_db_with_project();
        let first = save_quad(&db, &project_id, "video-A", 0, good_quad()).unwrap();

        // Pick a slightly different quad and re-save — same (project, video,
        // segment) ⇒ should overwrite, not duplicate.
        let mut moved = good_quad();
        moved[0][0] += 10.0;
        moved[3][0] += 10.0;
        let second = save_quad(&db, &project_id, "video-A", 0, moved).unwrap();

        assert_eq!(first.id, second.id, "id should stay stable across upsert");
        assert_ne!(first.homography, second.homography);

        let count: i64 = db
            .with_conn(|conn| {
                Ok(conn
                    .query_row("SELECT COUNT(*) FROM video_calibrations", [], |row| {
                        row.get(0)
                    })
                    .unwrap())
            })
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn snap_collapses_near_manual_keyframes_only() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-snap";
        let h = solve_homography(good_quad(), FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();
        persist_calibration(
            &db,
            &Uuid::new_v4().to_string(),
            &project_id,
            vid,
            1000,
            &serde_json::to_string(&good_quad()).unwrap(),
            &serde_json::to_string(&h).unwrap(),
            &serde_json::to_string(&inv).unwrap(),
            &serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
            None,
            &now_iso(),
        )
        .unwrap();

        // Within the snap window → collapses onto the existing keyframe.
        assert_eq!(
            snap_to_manual_keyframe(&db, &project_id, vid, 1037).unwrap(),
            1000
        );
        // Beyond the window → a distinct keyframe time is kept.
        assert_eq!(
            snap_to_manual_keyframe(&db, &project_id, vid, 1200).unwrap(),
            1200
        );

        // A dense auto_track row is NOT a snap target (every frame has one).
        let frames = vec![FieldTrackFrame {
            time_ms: 2000,
            points_pixel: good_quad(),
            correspondences: None,
            confidence: 0.9,
        }];
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();
        assert_eq!(
            snap_to_manual_keyframe(&db, &project_id, vid, 2010).unwrap(),
            2010
        );
    }

    #[test]
    fn field_track_rows_hidden_from_list_and_resolved_exactly() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-A";
        // A manual keyframe at t=0 (source NULL).
        let id = Uuid::new_v4().to_string();
        let h = solve_homography(good_quad(), FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();
        persist_calibration(
            &db,
            &id,
            &project_id,
            vid,
            0,
            &serde_json::to_string(&good_quad()).unwrap(),
            &serde_json::to_string(&h).unwrap(),
            &serde_json::to_string(&inv).unwrap(),
            &serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
            None,
            &now_iso(),
        )
        .unwrap();

        // Dense per-frame track at t=1000 and t=2000.
        let shifted = [
            [150.0, 80.0],
            [1870.0, 80.0],
            [1870.0, 1000.0],
            [150.0, 1000.0],
        ];
        let frames = vec![
            FieldTrackFrame {
                time_ms: 1000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 2000,
                points_pixel: shifted,
                correspondences: None,
                confidence: 0.8,
            },
        ];
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();

        // The keyframe list excludes the dense `auto_track` rows (only the manual
        // keyframe shows up).
        let list_count: i64 = db
            .with_conn(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT COUNT(*) FROM video_calibrations
                         WHERE project_id = ?1 AND video_id = ?2
                           AND (source IS NULL OR source != 'auto_track')",
                        params![project_id, vid],
                        |r| r.get(0),
                    )
                    .unwrap())
            })
            .unwrap();
        assert_eq!(list_count, 1, "only the manual keyframe should be listed");

        // Near a track frame (no manual within 120ms) → the exact track row.
        let near = nearest_track_calibration(&db, &project_id, vid, 1900, 120)
            .unwrap()
            .expect("track row resolved");
        assert_eq!(near.points_pixel, shifted);

        // Within the override window of the manual keyframe → manual wins.
        let manual = nearest_track_calibration(&db, &project_id, vid, 10, 120)
            .unwrap()
            .expect("manual override resolved");
        assert_eq!(manual.points_pixel, good_quad());

        // Clearing the track leaves the manual keyframe intact.
        let removed = clear_calibration_track(&db, &project_id, vid).unwrap();
        assert_eq!(removed, 2);
        assert!(nearest_track_calibration(&db, &project_id, vid, 1900, 120)
            .unwrap()
            .is_none());
    }

    #[test]
    fn overall_confidence_counts_manual_frames_as_full() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-C";
        // No calibration yet → None.
        assert_eq!(
            compute_overall_confidence(&db, &project_id, vid).unwrap(),
            None
        );

        // Dense track: two low (0.5) + two high (0.9) frames → raw mean 0.7.
        let frames = vec![
            FieldTrackFrame {
                time_ms: 1000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.5,
            },
            FieldTrackFrame {
                time_ms: 2000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.5,
            },
            FieldTrackFrame {
                time_ms: 3000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 4000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.9,
            },
        ];
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();
        let raw = compute_overall_confidence(&db, &project_id, vid)
            .unwrap()
            .unwrap();
        assert!((raw - 0.7).abs() < 1e-5, "raw mean = {raw}");

        // Hand-correct at t=1050: with the blend-coverage credit (window 2000ms),
        // each track frame scores max(track_conf, manual_influence). Influence
        // from the single keyframe at 1050: t=1000→ramp(50)=0.975, 2000→ramp(950)=
        // 0.525, 3000→ramp(1950)=0.025, 4000→0. Scores: 0.975, 0.525, 0.9, 0.9 →
        // mean 0.825. Use 1050 (not 1000) to avoid colliding with the auto_track
        // row on the (project, video, time_ms) unique key.
        let id = Uuid::new_v4().to_string();
        let h = solve_homography(good_quad(), FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();
        persist_calibration(
            &db,
            &id,
            &project_id,
            vid,
            1050,
            &serde_json::to_string(&good_quad()).unwrap(),
            &serde_json::to_string(&h).unwrap(),
            &serde_json::to_string(&inv).unwrap(),
            &serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
            None,
            &now_iso(),
        )
        .unwrap();
        let fixed = compute_overall_confidence(&db, &project_id, vid)
            .unwrap()
            .unwrap();
        assert!((fixed - 0.825).abs() < 1e-5, "manual-fixed mean = {fixed}");
    }

    /// A hand save through the real persist path, with `quad` as its corners.
    fn manual_save(db: &SqliteDb, project_id: &str, vid: &str, time_ms: i64, quad: [[f64; 2]; 4]) {
        let h = solve_homography(quad, FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();
        persist_calibration(
            db,
            &Uuid::new_v4().to_string(),
            project_id,
            vid,
            time_ms,
            &serde_json::to_string(&quad).unwrap(),
            &serde_json::to_string(&h).unwrap(),
            &serde_json::to_string(&inv).unwrap(),
            &serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
            None,
            &now_iso(),
        )
        .unwrap();
    }

    /// A row as the retired single-frame Auto map left it: sparse (source
    /// NULL) but with a confidence.
    fn legacy_auto_keyframe(
        db: &SqliteDb,
        project_id: &str,
        vid: &str,
        time_ms: i64,
        confidence: f64,
    ) {
        let h = solve_homography(good_quad(), FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO video_calibrations
                    (id, project_id, video_id, segment_idx, time_ms, points_pixel_json,
                     homography_json, inverse_homography_json, field_corners_json,
                     confidence, created_at)
                 VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    Uuid::new_v4().to_string(),
                    project_id,
                    vid,
                    time_ms,
                    serde_json::to_string(&good_quad()).unwrap(),
                    serde_json::to_string(&h).unwrap(),
                    serde_json::to_string(&inv).unwrap(),
                    serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
                    confidence,
                    now_iso(),
                ],
            )?;
            Ok(())
        })
        .unwrap();
    }

    fn source_and_confidence(
        db: &SqliteDb,
        project_id: &str,
        vid: &str,
        time_ms: i64,
    ) -> (Option<String>, Option<f64>) {
        db.with_conn(|conn| {
            Ok(conn.query_row(
                "SELECT source, confidence FROM video_calibrations
                 WHERE project_id = ?1 AND video_id = ?2 AND time_ms = ?3",
                params![project_id, vid, time_ms],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?)
        })
        .unwrap()
    }

    fn shifted_quad() -> [[f64; 2]; 4] {
        good_quad().map(|p| [p[0] + 40.0, p[1]])
    }

    #[test]
    fn manual_save_on_a_track_frame_becomes_a_manual_keyframe() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-collide";
        let track = |t: i64| FieldTrackFrame {
            time_ms: t,
            points_pixel: good_quad(),
            correspondences: None,
            confidence: 0.9,
        };
        insert_calibration_track_frames(&db, &project_id, vid, &[track(1000), track(2000)])
            .unwrap();

        // The user corrects the frame the playhead sits on — the exact ms of a
        // dense track row.
        manual_save(&db, &project_id, vid, 2000, shifted_quad());
        assert_eq!(
            source_and_confidence(&db, &project_id, vid, 2000),
            (None, None)
        );

        // It is a keyframe: listed, and it overrides the track there.
        let listed: i64 = db
            .with_conn(|conn| {
                Ok(conn.query_row(
                    &format!(
                        "SELECT COUNT(*) FROM video_calibrations
                         WHERE project_id = ?1 AND video_id = ?2 AND {SPARSE_KEYFRAME_SQL}"
                    ),
                    params![project_id, vid],
                    |r| r.get(0),
                )?)
            })
            .unwrap();
        assert_eq!(listed, 1);
        let at = nearest_track_calibration(&db, &project_id, vid, 2000, 120)
            .unwrap()
            .unwrap();
        assert_eq!(at.points_pixel, shifted_quad());

        // Re-running Auto map does not overwrite the correction.
        insert_calibration_track_frames(&db, &project_id, vid, &[track(2000)]).unwrap();
        let at = nearest_track_calibration(&db, &project_id, vid, 2000, 120)
            .unwrap()
            .unwrap();
        assert_eq!(at.points_pixel, shifted_quad());
    }

    #[test]
    fn re_editing_a_legacy_auto_keyframe_makes_it_manual() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-legacy-edit";
        legacy_auto_keyframe(&db, &project_id, vid, 3000, 0.47);
        manual_save(&db, &project_id, vid, 3000, shifted_quad());
        assert_eq!(
            source_and_confidence(&db, &project_id, vid, 3000),
            (None, None)
        );
    }

    #[test]
    fn legacy_auto_keyframes_are_automatic_not_hand_checked() {
        let (db, project_id, _dir) = setup_db_with_project();

        // Legacy-only clip: scored by its own confidences, not as verified 1.0.
        let vid = "video-legacy";
        legacy_auto_keyframe(&db, &project_id, vid, 0, 0.47);
        legacy_auto_keyframe(&db, &project_id, vid, 60_000, 0.59);
        let overall = compute_overall_confidence(&db, &project_id, vid)
            .unwrap()
            .unwrap();
        assert!((overall - 0.53).abs() < 1e-5, "legacy-only = {overall}");
        // …and it still interpolates across them (no dense track).
        let db_conn_series = db
            .with_conn(|conn| load_corner_keyframes(conn, &project_id, vid, KeyframeSet::Sparse))
            .unwrap();
        assert_eq!(db_conn_series.len(), 2);

        // With a dense track, a legacy keyframe does not override it.
        let vid = "video-legacy-track";
        insert_calibration_track_frames(
            &db,
            &project_id,
            vid,
            &[FieldTrackFrame {
                time_ms: 1000,
                points_pixel: shifted_quad(),
                correspondences: None,
                confidence: 0.9,
            }],
        )
        .unwrap();
        legacy_auto_keyframe(&db, &project_id, vid, 1010, 0.47);
        let at = nearest_track_calibration(&db, &project_id, vid, 1010, 120)
            .unwrap()
            .unwrap();
        assert_eq!(
            at.points_pixel,
            shifted_quad(),
            "the track, not the legacy row"
        );
        let manual = db
            .with_conn(|conn| load_corner_keyframes(conn, &project_id, vid, KeyframeSet::Manual))
            .unwrap();
        assert!(manual.is_empty(), "legacy rows are not manual corrections");
    }

    #[test]
    fn overall_confidence_credits_wide_blend_coverage() {
        // Correcting many frames should move the number by ~the area the overlay
        // actually improved — not just ±120ms per keyframe (the old behaviour).
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-cov";
        // A poor track: 5 frames @ conf 0.2, spaced 1000ms.
        let frames: Vec<FieldTrackFrame> = (0..5)
            .map(|i| FieldTrackFrame {
                time_ms: 1000 + i * 1000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.2,
            })
            .collect();
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();
        assert!(
            (compute_overall_confidence(&db, &project_id, vid)
                .unwrap()
                .unwrap()
                - 0.2)
                .abs()
                < 1e-5
        );

        // Two manual corrections 2000ms apart (at 1500 and 3500): the span
        // between them is bracketed (gap == window) → fully credited, and the
        // ends ramp off. This lifts the mean far above the old ±120ms credit
        // (which would have barely moved 0.2).
        let h = solve_homography(good_quad(), FIFA_FIELD_CORNERS).unwrap();
        let inv = invert_3x3(h).unwrap();
        for t in [1500_i64, 3500_i64] {
            persist_calibration(
                &db,
                &Uuid::new_v4().to_string(),
                &project_id,
                vid,
                t,
                &serde_json::to_string(&good_quad()).unwrap(),
                &serde_json::to_string(&h).unwrap(),
                &serde_json::to_string(&inv).unwrap(),
                &serde_json::to_string(&FIFA_FIELD_CORNERS).unwrap(),
                None,
                &now_iso(),
            )
            .unwrap();
        }
        let fixed = compute_overall_confidence(&db, &project_id, vid)
            .unwrap()
            .unwrap();
        // Scores: 0.75, 1.0, 1.0, 0.75, 0.25 → mean 0.75 (old ±120ms credit would
        // have left it at ~0.2).
        assert!(
            fixed > 0.7,
            "wide manual coverage should lift 0.2 well up, got {fixed}"
        );
    }

    #[test]
    fn dense_track_frames_are_time_interpolated() {
        let (db, project_id, _dir) = setup_db_with_project();
        let vid = "video-B";
        let shifted = [
            [200.0, 130.0],
            [1820.0, 130.0],
            [1820.0, 1050.0],
            [200.0, 1050.0],
        ];
        // Two adjacent dense frames 100 ms apart (< MAX_TRACK_GAP_MS).
        let frames = vec![
            FieldTrackFrame {
                time_ms: 1000,
                points_pixel: good_quad(),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 1100,
                points_pixel: shifted,
                correspondences: None,
                confidence: 0.9,
            },
        ];
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();

        // Midpoint → corners are the average of the two frames' corners.
        let mid = nearest_track_calibration(&db, &project_id, vid, 1050, 120)
            .unwrap()
            .expect("interpolated track row");
        assert!(mid.id.starts_with("track-interp@"));
        for (i, shift) in shifted.iter().enumerate() {
            assert!((mid.points_pixel[i][0] - (good_quad()[i][0] + shift[0]) / 2.0).abs() < 1e-6);
            assert!((mid.points_pixel[i][1] - (good_quad()[i][1] + shift[1]) / 2.0).abs() < 1e-6);
        }

        // Exactly on a frame → that frame's corners (a=0).
        let on = nearest_track_calibration(&db, &project_id, vid, 1000, 120)
            .unwrap()
            .expect("track row at frame");
        assert_eq!(on.points_pixel, good_quad());
    }

    #[test]
    fn auto_track_corners_smoothing_kills_jitter_no_lag() {
        let (db, project_id, _dir) = setup_db_with_project();

        // (a) Linear pan → the symmetric window returns the CENTRE value, i.e.
        // smoothing a steady motion introduces no lag.
        let vid = "video-ramp";
        let ramp = |dx: f64| {
            let mut q = good_quad();
            for c in q.iter_mut() {
                c[0] += dx;
            }
            q
        };
        let frames = vec![
            FieldTrackFrame {
                time_ms: 900,
                points_pixel: ramp(0.0),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 1000,
                points_pixel: ramp(10.0),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 1100,
                points_pixel: ramp(20.0),
                correspondences: None,
                confidence: 0.9,
            },
        ];
        insert_calibration_track_frames(&db, &project_id, vid, &frames).unwrap();
        let mid = db
            .with_conn(|conn| auto_track_corners_at(conn, &project_id, vid, 1000))
            .unwrap()
            .unwrap();
        assert!(
            (mid[0][0] - (good_quad()[0][0] + 10.0)).abs() < 1e-6,
            "linear pan → centre value (no lag), got {}",
            mid[0][0]
        );

        // (b) Zero-mean per-frame jitter (±10px) → strongly attenuated.
        let vid2 = "video-jitter";
        let noisy = |dx: f64| {
            let mut q = good_quad();
            q[0][0] += dx;
            q
        };
        let frames2 = vec![
            FieldTrackFrame {
                time_ms: 940,
                points_pixel: noisy(10.0),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 970,
                points_pixel: noisy(-10.0),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 1000,
                points_pixel: noisy(10.0),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 1030,
                points_pixel: noisy(-10.0),
                correspondences: None,
                confidence: 0.9,
            },
            FieldTrackFrame {
                time_ms: 1060,
                points_pixel: noisy(10.0),
                correspondences: None,
                confidence: 0.9,
            },
        ];
        insert_calibration_track_frames(&db, &project_id, vid2, &frames2).unwrap();
        let sm = db
            .with_conn(|conn| auto_track_corners_at(conn, &project_id, vid2, 1000))
            .unwrap()
            .unwrap();
        let resid = sm[0][0] - good_quad()[0][0];
        assert!(
            resid.abs() < 3.0,
            "±10px raw jitter attenuated to {resid}px"
        );
    }

    #[test]
    fn manual_delta_holds_near_keyframe_and_decays_away() {
        // One correction at t=1000 worth +10px on every corner's x.
        let d10 = [[10.0, 0.0], [10.0, 0.0], [10.0, 0.0], [10.0, 0.0]];
        let zero = [[0.0_f64; 2]; 4];
        let deltas = vec![(1000_i64, d10)];
        let w = 2000_i64;

        // At the keyframe → full delta.
        assert_eq!(blend_corner_delta(&deltas, 1000, w), d10);
        // Halfway out of the window → half the delta (ramp = 0.5).
        let half = blend_corner_delta(&deltas, 2000, w);
        assert!((half[0][0] - 5.0).abs() < 1e-9);
        // Past the window → fully decayed to the bare track.
        assert_eq!(blend_corner_delta(&deltas, 4000, w), zero);
        // 1000ms *before* the keyframe → half the delta (ramps in symmetrically).
        let before = blend_corner_delta(&deltas, 0, w);
        assert!((before[0][0] - 5.0).abs() < 1e-9);

        // Two corrections within the window blend linearly between them.
        let d20 = [[20.0, 0.0], [20.0, 0.0], [20.0, 0.0], [20.0, 0.0]];
        let pair = vec![(1000_i64, d10), (2000_i64, d20)];
        let mid = blend_corner_delta(&pair, 1500, w);
        assert!((mid[0][0] - 15.0).abs() < 1e-9, "midpoint blends 10→20");

        // No corrections → zero delta (bare track shows through).
        assert_eq!(blend_corner_delta(&[], 1234, w), zero);
    }

    #[tokio::test]
    async fn verify_passes_when_most_bboxes_land_inside_field() {
        let (db, project_id, _dir) = setup_db_with_project();
        let calib = save_quad(&db, &project_id, "video-A", 0, good_quad()).unwrap();

        // Build 5 bboxes whose bottom-center maps inside the field. Pick the
        // pixel centers of the picked quad — those map to field corners and
        // are inside the closed bounds.
        let q = good_quad();
        let cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4.0;
        let cy = (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4.0;
        let inside_bbox = BBox {
            x: cx - 10.0,
            y: cy - 40.0,
            width: 20.0,
            height: 40.0,
        };
        let outside_bbox = BBox {
            x: -500.0,
            y: -500.0,
            width: 20.0,
            height: 40.0,
        };
        let sample = vec![
            inside_bbox.clone(),
            inside_bbox.clone(),
            inside_bbox.clone(),
            inside_bbox.clone(),
            outside_bbox,
        ];

        let report = verify_calibration_inner(&db, &calib.id, &sample).unwrap();
        assert_eq!(report.total, 5);
        assert_eq!(report.inside, 4);
        assert!(report.passed, "4/5 ≥ 0.8 should pass");
    }
}

// ─── Native (Rust) auto-calibration ────────────────────────────────────────
//
// The strategy ladder runs in-process (`inference::field_calib`): seed chamfer
// refine → pitch-keypoint ML + chamfer refine → classical green-mask fallback.
// It is reached through the dense field-tracking pass below; there is no
// single-frame command for it.

/// Resolve `pitch_keypoints.onnx` via the shared model ladder. `None` =
/// weights unavailable — the ladder still runs its classical strategies.
fn resolve_pitch_model_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    super::model_paths::resolve_bundled_model(
        app,
        super::model_paths::PITCH_MODEL_ENV,
        super::model_paths::PITCH_MODEL_FILE,
    )
}

// ─── Per-frame field tracking (dense calibration pass) ──────────────────────

/// Progress event payload, emitted on `field-tracking-progress`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FieldTrackingProgress {
    job_id: String,
    current_frame: u64,
    total_frames: u64,
    written: u64,
}

/// Terminal event payload, emitted on `field-tracking-complete`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FieldTrackingComplete {
    job_id: String,
    total_frames: u64,
    written: u64,
    /// Mean per-frame confidence over the written track (0..1). The UI shows
    /// this instead of a hardcoded 100% and flags low-confidence passes.
    mean_confidence: f32,
    /// How many written frames fell below `FIELD_TRACK_LOW_CONF` — the count the
    /// UI uses to decide whether to prompt for manual review.
    low_conf_count: u64,
}

/// Per-frame confidence below this is "shaky" — matches the keyframe-list review
/// flag so the overall prompt and the per-keyframe markers agree.
const FIELD_TRACK_LOW_CONF: f32 = 0.55;

/// Error event payload, emitted on `field-tracking-error`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FieldTrackingError {
    job_id: String,
    message: String,
}

struct FieldTrackingGuards {
    sqlite_path: std::path::PathBuf,
    _database_lease: DuckDbWriteLease,
    field_reservation: Option<FieldJobReservation>,
}

/// Start a dense per-frame calibration pass over the clip. Streams a
/// calibration for every `frame_step`-th frame (default
/// [`AUTO_MAP_FRAME_STEP`]) into the `auto_track` rows so
/// the overlay tracks a moving camera exactly (no interpolation lag). Returns a
/// `job_id` immediately; progress/completion arrive as `field-tracking-*`
/// events. Cancel via `cancel_field_tracking(job_id)`.
#[tauri::command]
#[specta]
pub async fn start_field_tracking(
    window: Window,
    manager: State<'_, SidecarManager>,
    project_id: String,
    video_id: String,
    video_path: String,
    frame_step: Option<u32>,
) -> AppResult<String> {
    let video_path = validate_path(&video_path)?;
    let app = window.app_handle().clone();
    // Taking the write lease and checking the project exists both touch DuckDB
    // and SQLite, and `SqliteDb::with_conn_at` holds a std Mutex for the whole
    // closure. Doing that in the command body parks a tokio worker for however
    // long another writer holds the lock — `smooth_persisted_track` runs a
    // single UPDATE transaction over tens of thousands of rows — and every
    // other command and `emit` queues behind it. Hand it to the blocking pool.
    let (database_lease, sqlite_path) = {
        let project_id = project_id.clone();
        blocking::run(app.clone(), move |app| {
            let duckdb = app.state::<DuckDb>();
            let duckdb_path = duckdb
                .connected_path()?
                .ok_or_else(|| AppError::Database("Database not initialized".into()))?;
            let database_lease = duckdb.begin_write_session_at(&duckdb_path)?;
            let sqlite_path = duckdb_path.with_file_name("project.sqlite");
            app.state::<SqliteDb>().with_conn_at(&sqlite_path, |conn| {
                let exists: bool = conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?1)",
                    [&project_id],
                    |row| row.get(0),
                )?;
                if exists {
                    Ok(())
                } else {
                    Err(AppError::Validation(
                        "Field tracking project is not active".into(),
                    ))
                }
            })?;
            Ok((database_lease, sqlite_path))
        })
        .await?
    };
    let job_id = Uuid::new_v4().to_string();
    let field_reservation = match manager.reserve_field_job(&project_id, &video_id, &job_id) {
        Ok(reservation) => reservation,
        Err(FieldJobReservationError::Active(existing)) => return Ok(existing),
        Err(FieldJobReservationError::Unavailable) => {
            return Err(AppError::Internal("Field job registry unavailable".into()));
        }
    };
    let ffmpeg = super::video::get_ffmpeg_path()?;
    let guards = FieldTrackingGuards {
        sqlite_path,
        _database_lease: database_lease,
        field_reservation: Some(field_reservation),
    };
    let (sender, events) = manager.job_channel();

    let job = crate::inference::field_calib::track::FieldTrackJob {
        job_id: job_id.clone(),
        video_path,
        project_dir: guards
            .sqlite_path
            .parent()
            .map(std::path::Path::to_path_buf)
            .unwrap_or_default(),
        frame_step: frame_step.unwrap_or(AUTO_MAP_FRAME_STEP).max(1),
    };
    let keypoint_model = resolve_pitch_model_path(&app);
    let cancel_flag = manager.register_native_job(&job_id);
    let consumer_app = app.clone();
    let consumer_job_id = job_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        consume_field_track_events(
            consumer_app,
            events,
            consumer_job_id,
            project_id,
            video_id,
            guards,
        );
    });

    let app_for_cleanup = app.clone();
    let job_for_cleanup = job_id.clone();
    let send_cancel_flag = cancel_flag.clone();
    tauri::async_runtime::spawn_blocking(move || {
        log::info!(
            "field tracking job {} running on the native engine",
            job.job_id
        );
        crate::inference::field_calib::track::run_field_tracking(
            &job,
            keypoint_model.as_deref(),
            &ffmpeg,
            &cancel_flag,
            &|message| {
                if sender.blocking_send(message).is_err() {
                    send_cancel_flag.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            },
        );
        if let Some(manager) = app_for_cleanup.try_state::<SidecarManager>() {
            manager.unregister_native_job(&job_for_cleanup);
        }
    });

    Ok(job_id)
}

/// Cancel a running per-frame pass. Idempotent — cancelling a finished or
/// unknown job is a no-op (the runner checks the flag between frames).
#[tauri::command]
#[specta]
pub async fn cancel_field_tracking(
    manager: State<'_, SidecarManager>,
    job_id: String,
) -> AppResult<()> {
    manager.cancel_native_job(&job_id);
    Ok(())
}

/// Per-job consumer: persists each streamed batch as `auto_track` rows (clearing
/// the prior track lazily on the first batch so a crash mid-warmup leaves the
/// old track intact) and forwards progress / completion / errors to the UI.
fn consume_field_track_events(
    app: AppHandle,
    mut events: tokio::sync::mpsc::Receiver<SidecarMessage>,
    job_id: String,
    project_id: String,
    video_id: String,
    mut guards: FieldTrackingGuards,
) {
    let mut written: u64 = 0;
    let mut conf_sum: f64 = 0.0;
    let mut low_conf_count: u64 = 0;
    while let Some(message) = events.blocking_recv() {
        match message {
            SidecarMessage::FieldTrackBatch { frames, .. } => {
                // Path-checked write: a project switch mid-run fails the batch
                // instead of writing into the new project's database.
                match insert_calibration_track_frames_inner(
                    &app.state::<SqliteDb>(),
                    &guards.sqlite_path,
                    &project_id,
                    &video_id,
                    &frames,
                    true,
                ) {
                    Ok(()) => {
                        written += frames.len() as u64;
                        for f in &frames {
                            conf_sum += f.confidence as f64;
                            if f.confidence < FIELD_TRACK_LOW_CONF {
                                low_conf_count += 1;
                            }
                        }
                    }
                    Err(error) => {
                        emit_field_tracking_failure(&app, &mut guards, &job_id, error.to_string());
                        return;
                    }
                }
            }
            SidecarMessage::FieldTrackProgress {
                current_frame,
                total_frames,
                ..
            } => {
                let _ = app.emit(
                    "field-tracking-progress",
                    FieldTrackingProgress {
                        job_id: job_id.clone(),
                        current_frame,
                        total_frames,
                        written,
                    },
                );
            }
            SidecarMessage::FieldTrackComplete { total_frames, .. } => {
                // Durable anti-jitter: SavGol-smooth the freshly written corner
                // track so playback stops shaking (raw per-frame solves wobble a
                // few px). Runs once, now that the whole track is on disk.
                if let Err(error) = smooth_persisted_track(
                    &app.state::<SqliteDb>(),
                    &guards.sqlite_path,
                    &project_id,
                    &video_id,
                ) {
                    emit_field_tracking_failure(&app, &mut guards, &job_id, error.to_string());
                    return;
                }
                let mean_confidence = if written > 0 {
                    (conf_sum / written as f64) as f32
                } else {
                    0.0
                };
                // The task is no longer attachable once persistence is done:
                // release it before publishing the final event so a new panel
                // cannot receive an already-emitted job ID and wait forever.
                drop(guards.field_reservation.take());
                let _ = app.emit(
                    "field-tracking-complete",
                    FieldTrackingComplete {
                        job_id: job_id.clone(),
                        total_frames,
                        written,
                        mean_confidence,
                        low_conf_count,
                    },
                );
                return;
            }
            SidecarMessage::Error { message, .. } => {
                emit_field_tracking_failure(&app, &mut guards, &job_id, message);
                return;
            }
            _ => {}
        }
    }
    emit_field_tracking_failure(
        &app,
        &mut guards,
        &job_id,
        "Field tracking job channel closed without a terminal acknowledgement".into(),
    );
}

fn emit_field_tracking_failure(
    app: &AppHandle,
    guards: &mut FieldTrackingGuards,
    job_id: &str,
    message: String,
) {
    if let Some(manager) = app.try_state::<SidecarManager>() {
        manager.cancel_native_job(job_id);
    }
    drop(guards.field_reservation.take());
    let _ = app.emit(
        "field-tracking-error",
        FieldTrackingError {
            job_id: job_id.to_string(),
            message,
        },
    );
}
