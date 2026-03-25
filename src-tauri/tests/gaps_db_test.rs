use research_lib::db::DuckDb; // Adjust based on lib name
use research_lib::models::{GapInterval, GapType};

#[test]
fn test_gaps_persistence() {
    // 1. Setup in-memory DB
    let db = DuckDb::new();
    db.connect(":memory:").expect("Failed to connect");
    db.init_schema().expect("Failed to init schema");

    let project_id = "test_proj";

    // 2. Insert Gaps
    let gaps = vec![
        GapInterval {
            start: 10.0,
            end: 12.0,
            gap_type: GapType::Minor,
        },
        GapInterval {
            start: 20.0,
            end: 25.0,
            gap_type: GapType::Macro,
        },
    ];

    db.insert_data_gaps(project_id, &gaps)
        .expect("Failed to insert gaps");

    // 3. Verify retrieval (Manual query to check storage)
    db.with_conn(|conn| {
        let mut stmt = conn
            .prepare("SELECT start_ts, end_ts, gap_type FROM data_gaps ORDER BY start_ts")
            .unwrap();
        let rows = stmt
            .query_map([], |row| {
                let t: String = row.get(2)?;
                Ok((row.get::<_, f64>(0)?, row.get::<_, f64>(1)?, t))
            })
            .unwrap();

        let results: Vec<(f64, f64, String)> = rows.map(|r| r.unwrap()).collect();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0], (10.0, 12.0, "Minor".to_string()));
        assert_eq!(results[1], (20.0, 25.0, "Macro".to_string()));
        Ok(())
    })
    .expect("Query failed");
}
