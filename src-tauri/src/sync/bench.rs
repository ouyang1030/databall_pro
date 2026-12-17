//! Opt-in benchmark of the trajectory synchronizer on real imported projects.
//!
//! For every project it reads the active provider dataset read-only, runs
//! [`align_period`](super::align_period) on each playing period, and prints
//! next to the legacy result already stored in `provider_events.frame_id`
//! (links an earlier import of this module published are not legacy and are
//! left out of that side):
//!
//! * the fitted clock, status counts per event type and the run time;
//! * a **proxy**: the actor's distance to the ball at the linked frame. A link
//!   far from the ball is wrong, but a link near it is not thereby right —
//!   the proxy cannot grade timing;
//! * with labels, the real thing: `Acc@40/80/200/500 ms` over every labelled
//!   event (an event the method did not link counts as a miss), plus the
//!   error of the ones it did link and how often any kept candidate sat
//!   within 80 ms of the label.
//!
//! Labels are a CSV, `source_event_id,endpoint,frame_id[,frame_id_max]`, of
//! provider frame ids placed blind to both methods; `endpoint` is `start`
//! here. A range marks a touch the annotator could not pin to one frame, and
//! any frame inside it has zero error. Match data and labels are licensed and
//! stay outside the repository.
//!
//! ```bash
//! cd src-tauri
//! DBP_SYNC_BENCH=/path/projectA:/path/projectB \
//!   cargo test --release --lib sync_benchmark -- --ignored --nocapture
//! ```
//!
//! `DBP_SYNC_LABELS=<csv>[:<csv>]` pairs label files with the projects in
//! order; `DBP_SYNC_BENCH_OUT=<dir>` writes one `<project>.csv` per project
//! with every event's status, frame and evidence.
//!
//! `sync_benchmark_bundle` does the same for raw provider bundles that are
//! not imported anywhere (`DBP_SYNC_BUNDLE=<bundle dir>[:...]`), parsing each
//! into an in-memory database first.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use duckdb::{AccessMode, Config, Connection};

use super::align_period;
use super::store::{load_period, period_ids, SYNC_METHOD};
use super::types::{EventResult, PeriodInput, Profile, SyncStatus};

struct Label {
    from: i64,
    to: i64,
}

fn open(project: &Path) -> Connection {
    let config = Config::default()
        .access_mode(AccessMode::ReadOnly)
        .expect("read-only config");
    let conn = Connection::open_with_flags(project.join("project-tracking.duckdb"), config)
        .expect("open project-tracking.duckdb read-only (is the app holding it?)");
    let keyed_by_event_id: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM information_schema.columns
              WHERE table_name = 'provider_events' AND column_name = 'event_id'",
            [],
            |row| row.get(0),
        )
        .expect("provider_events columns");
    assert!(
        keyed_by_event_id,
        "{} predates `event_id`: open the project once in the application, or run \
         sync_apply_to_copy on a copy, so its schema is migrated",
        project.display()
    );
    conn
}

fn load_labels(path: &Path) -> HashMap<String, Label> {
    let text = std::fs::read_to_string(path).expect("label file");
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split(',').map(str::trim).collect();
            if fields.len() < 3 || fields[1] != "start" {
                return None;
            }
            let from: i64 = fields[2].parse().ok()?;
            let to = fields
                .get(3)
                .and_then(|field| field.parse().ok())
                .unwrap_or(from);
            Some((fields[0].to_string(), Label { from, to }))
        })
        .collect()
}

fn percentile(sorted: &[f64], share: f64) -> f64 {
    if sorted.is_empty() {
        return f64::NAN;
    }
    sorted[((sorted.len() - 1) as f64 * share).round() as usize]
}

/// Actor-to-ball distance at a frame, the proxy both methods are read by.
fn actor_distance(
    input: &PeriodInput,
    index_of: &HashMap<i64, usize>,
    actor: &str,
    frame_id: i64,
) -> Option<f64> {
    let index = *index_of.get(&frame_id)?;
    let ball = input.frames[index].ball?;
    let player = input.players.get(actor)?[index]?;
    Some((ball.x - player.0).hypot(ball.y - player.1))
}

fn proxy_line(name: &str, distances: &mut [f64]) -> String {
    if distances.is_empty() {
        return format!("    {name:<8} none linked");
    }
    distances.sort_by(f64::total_cmp);
    let share = |limit: f64, above: bool| {
        let hits = distances.iter().filter(|d| (**d > limit) == above).count();
        100.0 * hits as f64 / distances.len() as f64
    };
    format!(
        "    {name:<8} n={:<5} median {:.2} m   <=2 m {:5.1}%   >5 m {:4.1}%",
        distances.len(),
        percentile(distances, 0.5),
        share(2.0, false),
        share(5.0, true),
    )
}

/// Timing accuracy of one method against labels: `errors` are the linked
/// events' errors in ms, `labelled` every labelled event it was asked about.
fn accuracy_line(name: &str, errors: &mut [f64], labelled: usize) -> String {
    errors.sort_by(f64::total_cmp);
    let within = |limit: f64| {
        100.0 * errors.iter().filter(|e| **e <= limit).count() as f64 / labelled.max(1) as f64
    };
    format!(
        "    {name:<8} linked {}/{labelled}   Acc@40 {:5.1}%  @80 {:5.1}%  @200 {:5.1}%  @500 {:5.1}%   median {:.0} ms  p95 {:.0} ms",
        errors.len(),
        within(40.0),
        within(80.0),
        within(200.0),
        within(500.0),
        percentile(errors, 0.5),
        percentile(errors, 0.95),
    )
}

#[derive(Default)]
struct TypeTally {
    total: usize,
    statuses: BTreeMap<String, usize>,
    legacy_linked: usize,
    new_distance: Vec<f64>,
    legacy_distance: Vec<f64>,
    /// New minus legacy link time, where both linked the event.
    shift_ms: Vec<f64>,
    new_error: Vec<f64>,
    legacy_error: Vec<f64>,
    labelled: usize,
    /// Labelled events with any kept candidate within 80 ms of the label:
    /// the ceiling no alignment over those candidates can exceed.
    recalled: usize,
}

fn label_error(label: &Label, frame_id: i64, time_of: impl Fn(i64) -> Option<i64>) -> Option<f64> {
    if (label.from..=label.to).contains(&frame_id) {
        return Some(0.0);
    }
    let nearest = if frame_id < label.from {
        label.from
    } else {
        label.to
    };
    Some((time_of(frame_id)? - time_of(nearest)?).abs() as f64)
}

/// Align every period of one stored dataset and print the comparison with
/// the links already stored on its events.
fn report(
    conn: &Connection,
    name: &str,
    (project_id, dataset): (&str, &str),
    labels: Option<&HashMap<String, Label>>,
    out_dir: Option<&Path>,
    profile: &Profile,
) {
    let periods = period_ids(conn, project_id, dataset).expect("periods");

    let mut tallies: BTreeMap<String, TypeTally> = BTreeMap::new();
    let mut csv = String::from(
        "source_event_id,event_type,period_id,event_time_ms,status,frame_id,legacy_frame_id,score,motion,clock_residual_ms,actor_distance_m,delta_v,alternatives\n",
    );
    for period_id in periods {
        let (input, meta) = load_period(conn, project_id, dataset, period_id).expect("period");
        let index_of: HashMap<i64, usize> = input
            .frames
            .iter()
            .enumerate()
            .map(|(index, frame)| (frame.frame_id, index))
            .collect();
        let time_of = |frame_id: i64| index_of.get(&frame_id).map(|i| input.frames[*i].time_ms);
        let started = Instant::now();
        let outcome = match align_period(&input, profile, &AtomicBool::new(false)) {
            Ok(outcome) => outcome,
            Err(aborted) => {
                eprintln!("  period {period_id}: aborted, {aborted:?}");
                continue;
            }
        };
        let live = input
            .frames
            .iter()
            .filter(|f| f.alive == Some(true))
            .count();
        eprintln!(
            "  period {period_id}: {} frames ({:.0}% live), {} events, clock offset {:+} ms \
             ({} of {} anchors within band, MAD {} ms, resolved {}), {} fallback searches, {} wide searches, \
             {} candidates pruned, {:.0} ms",
            input.frames.len(),
            100.0 * live as f64 / input.frames.len().max(1) as f64,
            input.events.len(),
            outcome.clock.offset_ms,
            outcome.clock.inliers,
            outcome.clock.anchors,
            outcome.clock.mad_ms,
            outcome.clock.resolved,
            outcome.fallback_searches,
            outcome.wide_searches,
            outcome.pruned_candidates,
            started.elapsed().as_secs_f64() * 1_000.0,
        );

        for ((event, meta), result) in input.events.iter().zip(&meta).zip(&outcome.results) {
            let legacy_frame = meta
                .frame_id
                .filter(|_| meta.sync_method.as_deref() != Some(SYNC_METHOD));
            let EventResult {
                status,
                frame_id,
                best,
                alternatives,
                ..
            } = result;
            let tally = tallies.entry(meta.event_type.clone()).or_default();
            tally.total += 1;
            *tally.statuses.entry(format!("{status:?}")).or_default() += 1;
            tally.legacy_linked += usize::from(legacy_frame.is_some());
            let actor = event.actor.as_deref().unwrap_or_default();
            if let Some(d) = frame_id.and_then(|f| actor_distance(&input, &index_of, actor, f)) {
                tally.new_distance.push(d);
            }
            if let Some(d) = legacy_frame.and_then(|f| actor_distance(&input, &index_of, actor, f))
            {
                tally.legacy_distance.push(d);
            }
            if let Some((new, legacy)) = frame_id
                .and_then(time_of)
                .zip(legacy_frame.and_then(time_of))
            {
                tally.shift_ms.push((new - legacy) as f64);
            }
            if let Some(label) = labels
                .zip(meta.source_event_id.as_ref())
                .and_then(|(l, id)| l.get(id))
            {
                tally.labelled += 1;
                let near = |evidence: &super::types::Evidence| {
                    label_error(label, evidence.frame_id, time_of).is_some_and(|e| e <= 80.0)
                };
                tally.recalled += usize::from(best.iter().chain(alternatives).any(near));
                if let Some(error) = frame_id.and_then(|f| label_error(label, f, time_of)) {
                    tally.new_error.push(error);
                }
                if let Some(error) = legacy_frame.and_then(|f| label_error(label, f, time_of)) {
                    tally.legacy_error.push(error);
                }
            }
            let _ = writeln!(
                csv,
                "{},{},{period_id},{},{status:?},{},{},{},{},{},{},{},{}",
                meta.source_event_id.as_deref().unwrap_or_default(),
                meta.event_type,
                event.time_ms,
                frame_id.map_or(String::new(), |f| f.to_string()),
                legacy_frame.map_or(String::new(), |f| f.to_string()),
                best.map_or(String::new(), |b| format!("{:.3}", b.score)),
                best.map_or(String::new(), |b| format!("{:.3}", b.motion)),
                best.map_or(String::new(), |b| b.clock_residual_ms.to_string()),
                best.map_or(String::new(), |b| format!("{:.2}", b.actor_distance_m)),
                best.map_or(String::new(), |b| format!("{:.1}", b.delta_v)),
                alternatives
                    .iter()
                    .map(|a| format!("{}@{:.3}", a.frame_id, a.score))
                    .collect::<Vec<_>>()
                    .join(" "),
            );
        }
    }

    for (event_type, mut tally) in tallies {
        if tally
            .statuses
            .keys()
            .all(|status| status == &format!("{:?}", SyncStatus::Unsupported))
        {
            eprintln!("  {event_type}: {} unsupported", tally.total);
            continue;
        }
        let statuses = tally
            .statuses
            .iter()
            .map(|(status, count)| format!("{status} {count}"))
            .collect::<Vec<_>>()
            .join(", ");
        eprintln!(
            "  {event_type}: {} events — new: {statuses} — legacy linked {}",
            tally.total, tally.legacy_linked
        );
        eprintln!("{}", proxy_line("new", &mut tally.new_distance));
        eprintln!("{}", proxy_line("legacy", &mut tally.legacy_distance));
        if !tally.shift_ms.is_empty() {
            let mut absolute: Vec<f64> = tally.shift_ms.iter().map(|s| s.abs()).collect();
            absolute.sort_by(f64::total_cmp);
            tally.shift_ms.sort_by(f64::total_cmp);
            let share = |limit: f64| {
                100.0 * absolute.iter().filter(|s| **s <= limit).count() as f64
                    / absolute.len() as f64
            };
            eprintln!(
                "    new − legacy on {} shared links: median {:+.0} ms, within 80 ms {:.1}%, within 200 ms {:.1}%, beyond 1 s {:.1}%",
                absolute.len(),
                percentile(&tally.shift_ms, 0.5),
                share(80.0),
                share(200.0),
                100.0 - share(1_000.0),
            );
        }
        if tally.labelled > 0 {
            eprintln!(
                "{}",
                accuracy_line("new", &mut tally.new_error, tally.labelled)
            );
            eprintln!(
                "{}",
                accuracy_line("legacy", &mut tally.legacy_error, tally.labelled)
            );
            eprintln!(
                "    candidate recall@80 ms: {}/{}",
                tally.recalled, tally.labelled
            );
        }
    }
    if let Some(dir) = out_dir {
        std::fs::create_dir_all(dir).expect("output dir");
        let path = dir.join(format!("{name}.csv"));
        std::fs::write(&path, csv).expect("write results");
        eprintln!("  wrote {}", path.display());
    }
}

#[test]
#[ignore = "needs DBP_SYNC_BENCH=<project dir>[:...]; run with --release --ignored --nocapture"]
fn sync_benchmark() {
    let Some(projects) = std::env::var_os("DBP_SYNC_BENCH") else {
        return;
    };
    let label_files: Vec<PathBuf> = std::env::var_os("DBP_SYNC_LABELS")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    let out_dir = std::env::var_os("DBP_SYNC_BENCH_OUT").map(PathBuf::from);
    let profile = Profile::f24_tracab_25();
    eprintln!("profile {} v{}", profile.name, profile.version);

    for (project_index, project) in std::env::split_paths(&projects).enumerate() {
        let name = display_name(&project);
        let conn = open(&project);
        let (project_id, dataset, format): (String, String, String) = conn
            .query_row(
                "SELECT project_id, dataset_id, format FROM provider_datasets WHERE is_active LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("active provider dataset");
        let labels = label_files.get(project_index).map(|path| load_labels(path));
        eprintln!(
            "\n== {name} ({format}){}",
            labels
                .as_ref()
                .map_or(String::new(), |l| format!(", {} start labels", l.len()))
        );
        report(
            &conn,
            &name,
            (&project_id, &dataset),
            labels.as_ref(),
            out_dir.as_deref(),
            &profile,
        );
    }
}

/// The same comparison for provider bundles that are not imported anywhere:
/// each directory is parsed into an in-memory database, linked by the method
/// its import uses today, and then aligned.
#[test]
#[ignore = "needs DBP_SYNC_BUNDLE=<provider bundle dir>[:...]; run with --release --ignored --nocapture"]
fn sync_benchmark_bundle() {
    use crate::db::{DuckDb, NewProviderDataset};
    use crate::models::ProviderBundleKind;
    use crate::parsers::provider::{
        detect_provider_bundle, merge_provider_game_identities, parse_provider_events,
        parse_provider_metadata, stream_provider_tracking,
    };

    let Some(bundles) = std::env::var_os("DBP_SYNC_BUNDLE") else {
        return;
    };
    let out_dir = std::env::var_os("DBP_SYNC_BENCH_OUT").map(PathBuf::from);
    let profile = Profile::f24_tracab_25();
    eprintln!("profile {} v{}", profile.name, profile.version);

    for directory in std::env::split_paths(&bundles) {
        let name = display_name(&directory);
        let bundle = detect_provider_bundle(&[directory]).expect("provider bundle");
        let mut events = parse_provider_events(&bundle).expect("events");
        let db = DuckDb::new();
        db.connect(":memory:").expect("in-memory database");
        db.init_schema().expect("schema");
        db.begin_provider_dataset(NewProviderDataset {
            project_id: "project",
            dataset_id: "dataset",
            kind: bundle.kind,
            match_id: bundle.preflight.match_id.as_deref(),
            frame_rate: bundle.preflight.frame_rate,
            archive_path: "sources.zip",
            manifest_json: "{}",
        })
        .expect("dataset");
        let metadata = parse_provider_metadata(&bundle).expect("metadata");
        merge_provider_game_identities(&metadata, &mut events);
        db.insert_provider_metadata("project", "dataset", &metadata.teams, &metadata.players)
            .expect("teams and players");
        db.insert_provider_game_structure(
            "project",
            "dataset",
            &metadata.periods,
            &metadata.roster,
            &metadata.identity_links,
            &metadata.transforms,
        )
        .expect("game structure");
        db.insert_provider_events("project", "dataset", &events.raw, &events.canonical)
            .expect("stored events");
        stream_provider_tracking(&bundle, |batch| {
            db.append_provider_frames("project", "dataset", batch)
        })
        .expect("tracking");
        match bundle.kind {
            ProviderBundleKind::OptaMatchTgv10 | ProviderBundleKind::OptaMatchTgv25 => db
                .synchronize_tgv_events_by_period_clock("project", "dataset")
                .expect("direct clock links"),
            ProviderBundleKind::OptaF24Tracab25 => db
                .synchronize_f24_tracab_events_needleman_wunsch("project", "dataset")
                .expect("DataBallPy links"),
            ProviderBundleKind::Fifa => {
                db.synchronize_fifa_events_by_latency("project", "dataset")
                    .expect("latency links");
            }
            ProviderBundleKind::CanonicalCsv => {}
        }
        eprintln!(
            "\n== {name} ({:?}, {} Hz)",
            bundle.kind, bundle.preflight.frame_rate
        );
        db.with_conn(|conn| {
            report(
                conn,
                &name,
                ("project", "dataset"),
                None,
                out_dir.as_deref(),
                &profile,
            );
            Ok(())
        })
        .expect("report");
    }
}

fn display_name(path: &Path) -> String {
    path.file_name().map_or_else(
        || path.display().to_string(),
        |name| name.to_string_lossy().into(),
    )
}

/// Runs the import step against a *copy* of a project database and prints
/// what it linked, to check the stored result against the benchmark's.
#[test]
#[ignore = "needs DBP_SYNC_APPLY=<copy of project-tracking.duckdb>; the file is written to"]
fn sync_apply_to_copy() {
    let Some(path) = std::env::var_os("DBP_SYNC_APPLY") else {
        return;
    };
    let path = PathBuf::from(path);
    assert!(
        !path.with_file_name("project.sqlite").exists(),
        "{} sits in a project folder; point DBP_SYNC_APPLY at a copy elsewhere",
        path.display()
    );
    let db = crate::db::DuckDb::new();
    db.connect(path).expect("open copy");
    db.init_schema()
        .expect("bring the copy's schema up to date");
    let count_links = |db: &crate::db::DuckDb| -> Vec<(String, String, i64)> {
        db.with_conn(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT event_type, COALESCE(sync_method, '-'), COUNT(*)
                       FROM provider_events GROUP BY ALL ORDER BY ALL",
                )
                .expect("links query");
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .expect("links")
                .collect::<Result<Vec<_>, _>>()
                .expect("link rows");
            Ok(rows)
        })
        .expect("links")
    };
    let (project_id, dataset): (String, String) = db
        .with_conn(|conn| {
            Ok(conn
                .query_row(
                    "SELECT project_id, dataset_id FROM provider_datasets WHERE is_active LIMIT 1",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .expect("active provider dataset"))
        })
        .expect("dataset");
    eprintln!("before: {:?}", count_links(&db));
    let started = Instant::now();
    let linked = db
        .synchronize_f24_tracab_uncovered_events(&project_id, &dataset, &AtomicBool::new(false))
        .expect("sync");
    eprintln!(
        "linked {} events in {:.0} ms; periods over budget: {:?}",
        linked.linked,
        started.elapsed().as_secs_f64() * 1_000.0,
        linked.skipped_periods
    );
    eprintln!("after:  {:?}", count_links(&db));
}
