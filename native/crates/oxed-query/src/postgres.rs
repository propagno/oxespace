//! Native async PostgreSQL query execution & schema introspection (`tokio-postgres`, Wave G2).

use oxed_protocol::PgQueryResult;
use std::time::{Duration, Instant};
use tokio_postgres::types::Type;
use tokio_postgres::NoTls;

fn cell_to_json(row: &tokio_postgres::Row, idx: usize, ty: &Type) -> serde_json::Value {
    match *ty {
        Type::BOOL => row
            .try_get::<_, Option<bool>>(idx)
            .ok()
            .flatten()
            .map(serde_json::Value::Bool)
            .unwrap_or(serde_json::Value::Null),
        Type::INT2 => row
            .try_get::<_, Option<i16>>(idx)
            .ok()
            .flatten()
            .map(|v| serde_json::Value::from(v))
            .unwrap_or(serde_json::Value::Null),
        Type::INT4 => row
            .try_get::<_, Option<i32>>(idx)
            .ok()
            .flatten()
            .map(|v| serde_json::Value::from(v))
            .unwrap_or(serde_json::Value::Null),
        Type::INT8 => row
            .try_get::<_, Option<i64>>(idx)
            .ok()
            .flatten()
            .map(|v| serde_json::Value::from(v))
            .unwrap_or(serde_json::Value::Null),
        Type::FLOAT4 => row
            .try_get::<_, Option<f32>>(idx)
            .ok()
            .flatten()
            .map(|v| serde_json::Value::from(v))
            .unwrap_or(serde_json::Value::Null),
        Type::FLOAT8 => row
            .try_get::<_, Option<f64>>(idx)
            .ok()
            .flatten()
            .map(|v| serde_json::Value::from(v))
            .unwrap_or(serde_json::Value::Null),
        Type::TEXT | Type::VARCHAR | Type::BPCHAR | Type::NAME | Type::UNKNOWN => row
            .try_get::<_, Option<String>>(idx)
            .ok()
            .flatten()
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null),
        _ => row
            .try_get::<_, Option<String>>(idx)
            .ok()
            .flatten()
            .map(serde_json::Value::String)
            .unwrap_or(serde_json::Value::Null),
    }
}

/// Executes a bounded PostgreSQL query natively via `tokio-postgres` (no `pg` / Node worker needed).
pub async fn execute_pg_query(
    connection_url: &str,
    sql: &str,
    max_rows: usize,
    timeout_ms: u64,
) -> PgQueryResult {
    let started = Instant::now();
    let cap = max_rows.clamp(1, 10_000);
    let dur = Duration::from_millis(timeout_ms.clamp(500, 60_000));

    let connect_res = tokio::time::timeout(dur, tokio_postgres::connect(connection_url, NoTls)).await;
    let (client, connection) = match connect_res {
        Ok(Ok(pair)) => pair,
        Ok(Err(e)) => {
            return PgQueryResult {
                ok: false,
                columns: Vec::new(),
                rows: Vec::new(),
                row_count: 0,
                truncated: false,
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: Some(format!("PostgreSQL connect failed: {e}")),
            };
        }
        Err(_) => {
            return PgQueryResult {
                ok: false,
                columns: Vec::new(),
                rows: Vec::new(),
                row_count: 0,
                truncated: false,
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: Some("PostgreSQL connection timed out".into()),
            };
        }
    };

    tokio::spawn(async move {
        let _ = connection.await;
    });

    let query_res = tokio::time::timeout(dur, client.query(sql, &[])).await;
    match query_res {
        Ok(Ok(raw_rows)) => {
            let columns: Vec<String> = raw_rows
                .first()
                .map(|r| r.columns().iter().map(|c| c.name().to_string()).collect())
                .unwrap_or_default();
            let truncated = raw_rows.len() > cap;
            let mut rows = Vec::with_capacity(raw_rows.len().min(cap));
            for r in raw_rows.iter().take(cap) {
                let mut vals = Vec::with_capacity(r.len());
                for (i, col) in r.columns().iter().enumerate() {
                    vals.push(cell_to_json(r, i, col.type_()));
                }
                rows.push(vals);
            }
            let row_count = rows.len();
            PgQueryResult {
                ok: true,
                columns,
                rows,
                row_count,
                truncated,
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: None,
            }
        }
        Ok(Err(e)) => PgQueryResult {
            ok: false,
            columns: Vec::new(),
            rows: Vec::new(),
            row_count: 0,
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some(e.to_string()),
        },
        Err(_) => PgQueryResult {
            ok: false,
            columns: Vec::new(),
            rows: Vec::new(),
            row_count: 0,
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("PostgreSQL query timed out".into()),
        },
    }
}
