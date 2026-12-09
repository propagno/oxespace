//! Deterministic relational schema differ and multi-dialect SQL migration
//! generator (`oxed-query`).
//!
//! Compares two [`SchemaSnapshot`] values across tables, columns, indexes, and
//! foreign keys, classifies each migration step's operational risk
//! ([`MigrationRisk::Safe`], [`MigrationRisk::LockRisk`], or
//! [`MigrationRisk::DataLoss`]), and renders ordered migration SQL for
//! PostgreSQL, MySQL, and SQLite with dialect-appropriate identifier quoting.

use crate::query_planner::SqlDialect;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Column definition within a relational table snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnDef {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub default_expr: Option<String>,
    pub primary_key: bool,
}

impl ColumnDef {
    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "dataType": self.data_type,
            "nullable": self.nullable,
            "defaultExpr": self.default_expr,
            "primaryKey": self.primary_key,
        })
    }
}

/// Index definition attached to a relational table snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexDef {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub method: Option<String>,
    pub where_clause: Option<String>,
}

impl IndexDef {
    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "columns": self.columns,
            "unique": self.unique,
            "method": self.method,
            "whereClause": self.where_clause,
        })
    }

    fn normalized_eq(&self, other: &Self) -> bool {
        self.name == other.name
            && self.columns == other.columns
            && self.unique == other.unique
            && normalize_opt_lower(&self.method) == normalize_opt_lower(&other.method)
            && normalize_opt_expr(&self.where_clause) == normalize_opt_expr(&other.where_clause)
    }
}

/// Foreign key constraint definition attached to a relational table snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForeignKeyDef {
    pub name: String,
    pub columns: Vec<String>,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

impl ForeignKeyDef {
    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "columns": self.columns,
            "refTable": self.ref_table,
            "refColumns": self.ref_columns,
            "onDelete": self.on_delete,
            "onUpdate": self.on_update,
        })
    }

    fn normalized_eq(&self, other: &Self) -> bool {
        self.name == other.name
            && self.columns == other.columns
            && self.ref_table == other.ref_table
            && self.ref_columns == other.ref_columns
            && normalize_opt_upper(&self.on_delete) == normalize_opt_upper(&other.on_delete)
            && normalize_opt_upper(&self.on_update) == normalize_opt_upper(&other.on_update)
    }
}

/// Table definition within a [`SchemaSnapshot`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableDef {
    pub schema: Option<String>,
    pub name: String,
    pub columns: Vec<ColumnDef>,
    pub indexes: Vec<IndexDef>,
    pub foreign_keys: Vec<ForeignKeyDef>,
}

impl TableDef {
    /// Returns the deterministic lookup key (`schema.name` or `name`).
    pub fn qualified_name(&self) -> String {
        match self.schema.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => format!("{}.{}", s, self.name),
            _ => self.name.clone(),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "schema": self.schema,
            "name": self.name,
            "qualifiedName": self.qualified_name(),
            "columns": self.columns.iter().map(ColumnDef::to_json).collect::<Vec<_>>(),
            "indexes": self.indexes.iter().map(IndexDef::to_json).collect::<Vec<_>>(),
            "foreignKeys": self.foreign_keys.iter().map(ForeignKeyDef::to_json).collect::<Vec<_>>(),
        })
    }
}

/// Point-in-time snapshot of a relational schema.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SchemaSnapshot {
    pub tables: Vec<TableDef>,
}

impl SchemaSnapshot {
    pub fn to_json(&self) -> Value {
        json!({
            "tables": self.tables.iter().map(TableDef::to_json).collect::<Vec<_>>(),
        })
    }
}

/// Operational risk classification for a schema migration step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum MigrationRisk {
    /// Metadata-only or additive operation with minimal lock/data impact.
    Safe,
    /// May acquire heavyweight table locks, scan/rewrite rows, or fail on existing data.
    LockRisk,
    /// Destructive change that drops data or may truncate/reject existing values.
    DataLoss,
}

impl MigrationRisk {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Safe => "safe",
            Self::LockRisk => "lockRisk",
            Self::DataLoss => "dataLoss",
        }
    }
}

/// Atomic schema change produced by [`diff_schemas`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SchemaChange {
    CreateTable {
        table: TableDef,
    },
    DropTable {
        schema: Option<String>,
        table: String,
    },
    AddColumn {
        schema: Option<String>,
        table: String,
        column: ColumnDef,
    },
    DropColumn {
        schema: Option<String>,
        table: String,
        column_name: String,
    },
    AlterColumnType {
        schema: Option<String>,
        table: String,
        column_name: String,
        from_type: String,
        to_type: String,
        nullable: bool,
        default_expr: Option<String>,
    },
    AlterColumnNullability {
        schema: Option<String>,
        table: String,
        column_name: String,
        data_type: String,
        from_nullable: bool,
        to_nullable: bool,
        default_expr: Option<String>,
    },
    AlterColumnDefault {
        schema: Option<String>,
        table: String,
        column_name: String,
        data_type: String,
        nullable: bool,
        from_default: Option<String>,
        to_default: Option<String>,
    },
    CreateIndex {
        schema: Option<String>,
        table: String,
        index: IndexDef,
    },
    DropIndex {
        schema: Option<String>,
        table: String,
        index_name: String,
    },
    AddForeignKey {
        schema: Option<String>,
        table: String,
        foreign_key: ForeignKeyDef,
    },
    DropForeignKey {
        schema: Option<String>,
        table: String,
        foreign_key_name: String,
    },
}

impl SchemaChange {
    pub fn kind_str(&self) -> &'static str {
        match self {
            Self::CreateTable { .. } => "createTable",
            Self::DropTable { .. } => "dropTable",
            Self::AddColumn { .. } => "addColumn",
            Self::DropColumn { .. } => "dropColumn",
            Self::AlterColumnType { .. } => "alterColumnType",
            Self::AlterColumnNullability { .. } => "alterColumnNullability",
            Self::AlterColumnDefault { .. } => "alterColumnDefault",
            Self::CreateIndex { .. } => "createIndex",
            Self::DropIndex { .. } => "dropIndex",
            Self::AddForeignKey { .. } => "addForeignKey",
            Self::DropForeignKey { .. } => "dropForeignKey",
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Self::CreateTable { table } => json!({
                "kind": self.kind_str(),
                "table": table.to_json(),
            }),
            Self::DropTable { schema, table } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
            }),
            Self::AddColumn {
                schema,
                table,
                column,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "column": column.to_json(),
            }),
            Self::DropColumn {
                schema,
                table,
                column_name,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "columnName": column_name,
            }),
            Self::AlterColumnType {
                schema,
                table,
                column_name,
                from_type,
                to_type,
                nullable,
                default_expr,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "columnName": column_name,
                "fromType": from_type,
                "toType": to_type,
                "nullable": nullable,
                "defaultExpr": default_expr,
            }),
            Self::AlterColumnNullability {
                schema,
                table,
                column_name,
                data_type,
                from_nullable,
                to_nullable,
                default_expr,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "columnName": column_name,
                "dataType": data_type,
                "fromNullable": from_nullable,
                "toNullable": to_nullable,
                "defaultExpr": default_expr,
            }),
            Self::AlterColumnDefault {
                schema,
                table,
                column_name,
                data_type,
                nullable,
                from_default,
                to_default,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "columnName": column_name,
                "dataType": data_type,
                "nullable": nullable,
                "fromDefault": from_default,
                "toDefault": to_default,
            }),
            Self::CreateIndex {
                schema,
                table,
                index,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "index": index.to_json(),
            }),
            Self::DropIndex {
                schema,
                table,
                index_name,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "indexName": index_name,
            }),
            Self::AddForeignKey {
                schema,
                table,
                foreign_key,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "foreignKey": foreign_key.to_json(),
            }),
            Self::DropForeignKey {
                schema,
                table,
                foreign_key_name,
            } => json!({
                "kind": self.kind_str(),
                "schema": schema,
                "table": table,
                "foreignKeyName": foreign_key_name,
            }),
        }
    }
}

/// A single ordered migration step with risk metadata.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationStep {
    pub change: SchemaChange,
    pub risk: MigrationRisk,
    pub reason: String,
}

impl MigrationStep {
    pub fn to_json(&self) -> Value {
        json!({
            "change": self.change.to_json(),
            "risk": self.risk.as_str(),
            "reason": self.reason,
        })
    }
}

/// Summary counters for a [`SchemaDiff`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SchemaDiffSummary {
    pub tables_added: usize,
    pub tables_dropped: usize,
    pub columns_added: usize,
    pub columns_dropped: usize,
    pub columns_altered: usize,
    pub indexes_added: usize,
    pub indexes_dropped: usize,
    pub foreign_keys_added: usize,
    pub foreign_keys_dropped: usize,
    pub safe_steps: usize,
    pub lock_risk_steps: usize,
    pub data_loss_steps: usize,
}

impl SchemaDiffSummary {
    pub fn to_json(&self) -> Value {
        json!({
            "tablesAdded": self.tables_added,
            "tablesDropped": self.tables_dropped,
            "columnsAdded": self.columns_added,
            "columnsDropped": self.columns_dropped,
            "columnsAltered": self.columns_altered,
            "indexesAdded": self.indexes_added,
            "indexesDropped": self.indexes_dropped,
            "foreignKeysAdded": self.foreign_keys_added,
            "foreignKeysDropped": self.foreign_keys_dropped,
            "safeSteps": self.safe_steps,
            "lockRiskSteps": self.lock_risk_steps,
            "dataLossSteps": self.data_loss_steps,
        })
    }
}

/// Complete deterministic diff between two [`SchemaSnapshot`]s.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SchemaDiff {
    pub steps: Vec<MigrationStep>,
    pub highest_risk: Option<MigrationRisk>,
    pub has_destructive_changes: bool,
    pub summary: SchemaDiffSummary,
}

impl SchemaDiff {
    pub fn is_empty(&self) -> bool {
        self.steps.is_empty()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "isEmpty": self.is_empty(),
            "highestRisk": self.highest_risk.map(|r| r.as_str()),
            "hasDestructiveChanges": self.has_destructive_changes,
            "summary": self.summary.to_json(),
            "steps": self.steps.iter().map(MigrationStep::to_json).collect::<Vec<_>>(),
        })
    }
}

/// Rendered SQL statement for one migration step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationStatement {
    pub sql: String,
    pub risk: MigrationRisk,
    pub reason: String,
    pub requires_table_rebuild: bool,
}

impl MigrationStatement {
    pub fn to_json(&self) -> Value {
        json!({
            "sql": self.sql,
            "risk": self.risk.as_str(),
            "reason": self.reason,
            "requiresTableRebuild": self.requires_table_rebuild,
        })
    }
}

/// Ordered SQL migration script rendered for a target [`SqlDialect`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationScript {
    pub dialect: SqlDialect,
    pub statements: Vec<MigrationStatement>,
    pub highest_risk: Option<MigrationRisk>,
    pub sql: String,
}

impl MigrationScript {
    pub fn to_json(&self) -> Value {
        json!({
            "dialect": self.dialect.as_str(),
            "highestRisk": self.highest_risk.map(|r| r.as_str()),
            "statements": self.statements.iter().map(MigrationStatement::to_json).collect::<Vec<_>>(),
            "sql": self.sql,
        })
    }
}

/// Computes a deterministic, dependency-ordered [`SchemaDiff`] transforming
/// `current` into `target`.
pub fn diff_schemas(current: &SchemaSnapshot, target: &SchemaSnapshot) -> SchemaDiff {
    let current_tables: BTreeMap<String, &TableDef> = current
        .tables
        .iter()
        .map(|t| (t.qualified_name(), t))
        .collect();
    let target_tables: BTreeMap<String, &TableDef> = target
        .tables
        .iter()
        .map(|t| (t.qualified_name(), t))
        .collect();

    let mut drop_fk_steps = Vec::new();
    let mut drop_idx_steps = Vec::new();
    let mut create_table_defs: Vec<&TableDef> = Vec::new();
    let mut column_steps = Vec::new();
    let mut create_idx_steps = Vec::new();
    let mut add_fk_steps = Vec::new();
    let mut drop_table_defs: Vec<&TableDef> = Vec::new();

    // 1. Identify added tables and compare shared tables.
    for (table_key, target_table) in &target_tables {
        match current_tables.get(table_key) {
            None => {
                create_table_defs.push(target_table);
            }
            Some(current_table) => {
                diff_table(
                    current_table,
                    target_table,
                    &mut drop_fk_steps,
                    &mut drop_idx_steps,
                    &mut column_steps,
                    &mut create_idx_steps,
                    &mut add_fk_steps,
                );
            }
        }
    }

    // 2. Identify dropped tables.
    for (table_key, current_table) in &current_tables {
        if !target_tables.contains_key(table_key) {
            drop_table_defs.push(current_table);
        }
    }

    // 3. Order created tables so referenced tables come before referencing tables.
    let ordered_creates = sort_tables_by_fk_dependency(&create_table_defs, false);
    let mut create_table_steps = Vec::with_capacity(ordered_creates.len());
    for table in ordered_creates {
        create_table_steps.push(MigrationStep {
            change: SchemaChange::CreateTable {
                table: (*table).clone(),
            },
            risk: MigrationRisk::Safe,
            reason: format!("Create new table '{}'", table.qualified_name()),
        });
        let mut sorted_indexes: Vec<&IndexDef> = table.indexes.iter().collect();
        sorted_indexes.sort_by(|a, b| a.name.cmp(&b.name));
        for index in sorted_indexes {
            create_idx_steps.push(MigrationStep {
                change: SchemaChange::CreateIndex {
                    schema: table.schema.clone(),
                    table: table.name.clone(),
                    index: (*index).clone(),
                },
                risk: MigrationRisk::Safe,
                reason: format!(
                    "Create index '{}' on new table '{}'",
                    index.name,
                    table.qualified_name()
                ),
            });
        }
    }

    // 4. Order dropped tables so referencing tables are dropped before referenced tables.
    let ordered_drops = sort_tables_by_fk_dependency(&drop_table_defs, true);
    let mut drop_table_steps = Vec::with_capacity(ordered_drops.len());
    for table in ordered_drops {
        drop_table_steps.push(MigrationStep {
            change: SchemaChange::DropTable {
                schema: table.schema.clone(),
                table: table.name.clone(),
            },
            risk: MigrationRisk::DataLoss,
            reason: format!(
                "Dropping table '{}' permanently deletes all rows in the table",
                table.qualified_name()
            ),
        });
    }

    let mut steps = Vec::with_capacity(
        drop_fk_steps.len()
            + drop_idx_steps.len()
            + create_table_steps.len()
            + column_steps.len()
            + create_idx_steps.len()
            + add_fk_steps.len()
            + drop_table_steps.len(),
    );
    steps.extend(drop_fk_steps);
    steps.extend(drop_idx_steps);
    steps.extend(create_table_steps);
    steps.extend(column_steps);
    steps.extend(create_idx_steps);
    steps.extend(add_fk_steps);
    steps.extend(drop_table_steps);

    let mut summary = SchemaDiffSummary::default();
    let mut highest_risk: Option<MigrationRisk> = None;

    for step in &steps {
        highest_risk = Some(match highest_risk {
            Some(prev) if prev >= step.risk => prev,
            _ => step.risk,
        });
        match step.risk {
            MigrationRisk::Safe => summary.safe_steps += 1,
            MigrationRisk::LockRisk => summary.lock_risk_steps += 1,
            MigrationRisk::DataLoss => summary.data_loss_steps += 1,
        }
        match &step.change {
            SchemaChange::CreateTable { .. } => summary.tables_added += 1,
            SchemaChange::DropTable { .. } => summary.tables_dropped += 1,
            SchemaChange::AddColumn { .. } => summary.columns_added += 1,
            SchemaChange::DropColumn { .. } => summary.columns_dropped += 1,
            SchemaChange::AlterColumnType { .. }
            | SchemaChange::AlterColumnNullability { .. }
            | SchemaChange::AlterColumnDefault { .. } => summary.columns_altered += 1,
            SchemaChange::CreateIndex { .. } => summary.indexes_added += 1,
            SchemaChange::DropIndex { .. } => summary.indexes_dropped += 1,
            SchemaChange::AddForeignKey { .. } => summary.foreign_keys_added += 1,
            SchemaChange::DropForeignKey { .. } => summary.foreign_keys_dropped += 1,
        }
    }

    SchemaDiff {
        has_destructive_changes: highest_risk == Some(MigrationRisk::DataLoss),
        highest_risk,
        summary,
        steps,
    }
}

fn diff_table(
    current: &TableDef,
    target: &TableDef,
    drop_fk_steps: &mut Vec<MigrationStep>,
    drop_idx_steps: &mut Vec<MigrationStep>,
    column_steps: &mut Vec<MigrationStep>,
    create_idx_steps: &mut Vec<MigrationStep>,
    add_fk_steps: &mut Vec<MigrationStep>,
) {
    let qname = target.qualified_name();

    // Columns
    let cur_cols: BTreeMap<&str, &ColumnDef> = current
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c))
        .collect();
    let tgt_cols: BTreeMap<&str, &ColumnDef> = target
        .columns
        .iter()
        .map(|c| (c.name.as_str(), c))
        .collect();

    for (col_name, tgt_col) in &tgt_cols {
        match cur_cols.get(col_name) {
            None => {
                let (risk, reason) = if tgt_col.nullable || tgt_col.default_expr.is_some() {
                    (
                        MigrationRisk::Safe,
                        format!("Add column '{}.{}'", qname, col_name),
                    )
                } else {
                    (
                        MigrationRisk::LockRisk,
                        format!(
                            "Adding NOT NULL column '{}.{}' without a DEFAULT fails on non-empty tables",
                            qname, col_name
                        ),
                    )
                };
                column_steps.push(MigrationStep {
                    change: SchemaChange::AddColumn {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        column: (*tgt_col).clone(),
                    },
                    risk,
                    reason,
                });
            }
            Some(cur_col) => {
                if normalize_type(&cur_col.data_type) != normalize_type(&tgt_col.data_type) {
                    let (risk, reason) =
                        classify_type_change(&qname, col_name, &cur_col.data_type, &tgt_col.data_type);
                    column_steps.push(MigrationStep {
                        change: SchemaChange::AlterColumnType {
                            schema: target.schema.clone(),
                            table: target.name.clone(),
                            column_name: (*col_name).to_string(),
                            from_type: cur_col.data_type.clone(),
                            to_type: tgt_col.data_type.clone(),
                            nullable: tgt_col.nullable,
                            default_expr: tgt_col.default_expr.clone(),
                        },
                        risk,
                        reason,
                    });
                }

                if cur_col.nullable != tgt_col.nullable {
                    let (risk, reason) = if tgt_col.nullable {
                        (
                            MigrationRisk::Safe,
                            format!("Relax NOT NULL constraint on '{}.{}'", qname, col_name),
                        )
                    } else {
                        (
                            MigrationRisk::LockRisk,
                            format!(
                                "Setting NOT NULL on '{}.{}' scans the table and fails if NULL rows exist",
                                qname, col_name
                            ),
                        )
                    };
                    column_steps.push(MigrationStep {
                        change: SchemaChange::AlterColumnNullability {
                            schema: target.schema.clone(),
                            table: target.name.clone(),
                            column_name: (*col_name).to_string(),
                            data_type: tgt_col.data_type.clone(),
                            from_nullable: cur_col.nullable,
                            to_nullable: tgt_col.nullable,
                            default_expr: tgt_col.default_expr.clone(),
                        },
                        risk,
                        reason,
                    });
                }

                if normalize_opt_expr(&cur_col.default_expr)
                    != normalize_opt_expr(&tgt_col.default_expr)
                {
                    column_steps.push(MigrationStep {
                        change: SchemaChange::AlterColumnDefault {
                            schema: target.schema.clone(),
                            table: target.name.clone(),
                            column_name: (*col_name).to_string(),
                            data_type: tgt_col.data_type.clone(),
                            nullable: tgt_col.nullable,
                            from_default: cur_col.default_expr.clone(),
                            to_default: tgt_col.default_expr.clone(),
                        },
                        risk: MigrationRisk::Safe,
                        reason: format!("Update DEFAULT expression on '{}.{}'", qname, col_name),
                    });
                }
            }
        }
    }

    for col_name in cur_cols.keys() {
        if !tgt_cols.contains_key(col_name) {
            column_steps.push(MigrationStep {
                change: SchemaChange::DropColumn {
                    schema: target.schema.clone(),
                    table: target.name.clone(),
                    column_name: (*col_name).to_string(),
                },
                risk: MigrationRisk::DataLoss,
                reason: format!(
                    "Dropping column '{}.{}' permanently deletes its stored values",
                    qname, col_name
                ),
            });
        }
    }

    // Indexes
    let cur_idxs: BTreeMap<&str, &IndexDef> = current
        .indexes
        .iter()
        .map(|i| (i.name.as_str(), i))
        .collect();
    let tgt_idxs: BTreeMap<&str, &IndexDef> = target
        .indexes
        .iter()
        .map(|i| (i.name.as_str(), i))
        .collect();

    for (idx_name, cur_idx) in &cur_idxs {
        match tgt_idxs.get(idx_name) {
            None => {
                drop_idx_steps.push(MigrationStep {
                    change: SchemaChange::DropIndex {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        index_name: (*idx_name).to_string(),
                    },
                    risk: MigrationRisk::Safe,
                    reason: format!("Drop index '{}' from '{}'", idx_name, qname),
                });
            }
            Some(tgt_idx) if !cur_idx.normalized_eq(tgt_idx) => {
                drop_idx_steps.push(MigrationStep {
                    change: SchemaChange::DropIndex {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        index_name: (*idx_name).to_string(),
                    },
                    risk: MigrationRisk::Safe,
                    reason: format!("Drop modified index '{}' on '{}' before recreating", idx_name, qname),
                });
                create_idx_steps.push(MigrationStep {
                    change: SchemaChange::CreateIndex {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        index: (*tgt_idx).clone(),
                    },
                    risk: MigrationRisk::LockRisk,
                    reason: format!(
                        "Recreating index '{}' on '{}' may lock writes during build",
                        idx_name, qname
                    ),
                });
            }
            _ => {}
        }
    }

    for (idx_name, tgt_idx) in &tgt_idxs {
        if !cur_idxs.contains_key(idx_name) {
            create_idx_steps.push(MigrationStep {
                change: SchemaChange::CreateIndex {
                    schema: target.schema.clone(),
                    table: target.name.clone(),
                    index: (*tgt_idx).clone(),
                },
                risk: MigrationRisk::LockRisk,
                reason: format!(
                    "Creating index '{}' on existing table '{}' may lock writes during build",
                    idx_name, qname
                ),
            });
        }
    }

    // Foreign keys
    let cur_fks: BTreeMap<&str, &ForeignKeyDef> = current
        .foreign_keys
        .iter()
        .map(|fk| (fk.name.as_str(), fk))
        .collect();
    let tgt_fks: BTreeMap<&str, &ForeignKeyDef> = target
        .foreign_keys
        .iter()
        .map(|fk| (fk.name.as_str(), fk))
        .collect();

    for (fk_name, cur_fk) in &cur_fks {
        match tgt_fks.get(fk_name) {
            None => {
                drop_fk_steps.push(MigrationStep {
                    change: SchemaChange::DropForeignKey {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        foreign_key_name: (*fk_name).to_string(),
                    },
                    risk: MigrationRisk::Safe,
                    reason: format!("Drop foreign key '{}' from '{}'", fk_name, qname),
                });
            }
            Some(tgt_fk) if !cur_fk.normalized_eq(tgt_fk) => {
                drop_fk_steps.push(MigrationStep {
                    change: SchemaChange::DropForeignKey {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        foreign_key_name: (*fk_name).to_string(),
                    },
                    risk: MigrationRisk::Safe,
                    reason: format!(
                        "Drop modified foreign key '{}' on '{}' before recreating",
                        fk_name, qname
                    ),
                });
                add_fk_steps.push(MigrationStep {
                    change: SchemaChange::AddForeignKey {
                        schema: target.schema.clone(),
                        table: target.name.clone(),
                        foreign_key: (*tgt_fk).clone(),
                    },
                    risk: MigrationRisk::LockRisk,
                    reason: format!(
                        "Adding foreign key '{}' on '{}' validates existing rows and locks referenced tables",
                        fk_name, qname
                    ),
                });
            }
            _ => {}
        }
    }

    for (fk_name, tgt_fk) in &tgt_fks {
        if !cur_fks.contains_key(fk_name) {
            add_fk_steps.push(MigrationStep {
                change: SchemaChange::AddForeignKey {
                    schema: target.schema.clone(),
                    table: target.name.clone(),
                    foreign_key: (*tgt_fk).clone(),
                },
                risk: MigrationRisk::LockRisk,
                reason: format!(
                    "Adding foreign key '{}' on '{}' validates existing rows and locks referenced tables",
                    fk_name, qname
                ),
            });
        }
    }
}

/// Generates an ordered SQL migration script for the given [`SchemaDiff`] and [`SqlDialect`].
pub fn generate_migration_sql(diff: &SchemaDiff, dialect: SqlDialect) -> MigrationScript {
    let mut statements = Vec::with_capacity(diff.steps.len());

    for step in &diff.steps {
        let (sql, requires_table_rebuild) = render_change_sql(&step.change, dialect);
        statements.push(MigrationStatement {
            sql,
            risk: step.risk,
            reason: step.reason.clone(),
            requires_table_rebuild,
        });
    }

    let sql = statements
        .iter()
        .map(|s| s.sql.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");

    MigrationScript {
        dialect,
        statements,
        highest_risk: diff.highest_risk,
        sql,
    }
}

fn render_change_sql(change: &SchemaChange, dialect: SqlDialect) -> (String, bool) {
    match change {
        SchemaChange::CreateTable { table } => (render_create_table(table, dialect), false),
        SchemaChange::DropTable { schema, table } => (
            format!("DROP TABLE {};", quote_table(schema.as_deref(), table, dialect)),
            false,
        ),
        SchemaChange::AddColumn {
            schema,
            table,
            column,
        } => (
            format!(
                "ALTER TABLE {} ADD COLUMN {};",
                quote_table(schema.as_deref(), table, dialect),
                render_column_def(column, dialect)
            ),
            false,
        ),
        SchemaChange::DropColumn {
            schema,
            table,
            column_name,
        } => (
            format!(
                "ALTER TABLE {} DROP COLUMN {};",
                quote_table(schema.as_deref(), table, dialect),
                quote_ident(column_name, dialect)
            ),
            false,
        ),
        SchemaChange::AlterColumnType {
            schema,
            table,
            column_name,
            from_type,
            to_type,
            nullable,
            default_expr,
        } => match dialect {
            SqlDialect::MySql => (
                format!(
                    "ALTER TABLE {} MODIFY COLUMN {};",
                    quote_table(schema.as_deref(), table, dialect),
                    render_column_spec(column_name, to_type, *nullable, default_expr.as_deref(), dialect)
                ),
                false,
            ),
            SqlDialect::Sqlite => (
                format!(
                    "-- SQLite requires table rebuild to alter column type on {}.{} ({} -> {});",
                    table, column_name, from_type, to_type
                ),
                true,
            ),
            SqlDialect::Postgres | SqlDialect::Generic => (
                format!(
                    "ALTER TABLE {} ALTER COLUMN {} TYPE {};",
                    quote_table(schema.as_deref(), table, dialect),
                    quote_ident(column_name, dialect),
                    to_type.trim()
                ),
                false,
            ),
        },
        SchemaChange::AlterColumnNullability {
            schema,
            table,
            column_name,
            data_type,
            from_nullable: _,
            to_nullable,
            default_expr,
        } => match dialect {
            SqlDialect::MySql => (
                format!(
                    "ALTER TABLE {} MODIFY COLUMN {};",
                    quote_table(schema.as_deref(), table, dialect),
                    render_column_spec(
                        column_name,
                        data_type,
                        *to_nullable,
                        default_expr.as_deref(),
                        dialect
                    )
                ),
                false,
            ),
            SqlDialect::Sqlite => (
                format!(
                    "-- SQLite requires table rebuild to alter nullability on {}.{} (nullable -> {});",
                    table, column_name, to_nullable
                ),
                true,
            ),
            SqlDialect::Postgres | SqlDialect::Generic => {
                let action = if *to_nullable {
                    "DROP NOT NULL"
                } else {
                    "SET NOT NULL"
                };
                (
                    format!(
                        "ALTER TABLE {} ALTER COLUMN {} {};",
                        quote_table(schema.as_deref(), table, dialect),
                        quote_ident(column_name, dialect),
                        action
                    ),
                    false,
                )
            }
        },
        SchemaChange::AlterColumnDefault {
            schema,
            table,
            column_name,
            data_type: _,
            nullable: _,
            from_default: _,
            to_default,
        } => match dialect {
            SqlDialect::Sqlite => (
                format!(
                    "-- SQLite requires table rebuild to alter default on {}.{};",
                    table, column_name
                ),
                true,
            ),
            SqlDialect::Postgres | SqlDialect::MySql | SqlDialect::Generic => {
                let action = match to_default.as_deref().map(str::trim) {
                    Some(expr) if !expr.is_empty() => format!("SET DEFAULT {}", expr),
                    _ => "DROP DEFAULT".to_string(),
                };
                (
                    format!(
                        "ALTER TABLE {} ALTER COLUMN {} {};",
                        quote_table(schema.as_deref(), table, dialect),
                        quote_ident(column_name, dialect),
                        action
                    ),
                    false,
                )
            }
        },
        SchemaChange::CreateIndex {
            schema,
            table,
            index,
        } => (render_create_index(schema.as_deref(), table, index, dialect), false),
        SchemaChange::DropIndex {
            schema,
            table,
            index_name,
        } => match dialect {
            SqlDialect::MySql => (
                format!(
                    "DROP INDEX {} ON {};",
                    quote_ident(index_name, dialect),
                    quote_table(schema.as_deref(), table, dialect)
                ),
                false,
            ),
            SqlDialect::Postgres | SqlDialect::Sqlite | SqlDialect::Generic => (
                format!(
                    "DROP INDEX {};",
                    quote_table(schema.as_deref(), index_name, dialect)
                ),
                false,
            ),
        },
        SchemaChange::AddForeignKey {
            schema,
            table,
            foreign_key,
        } => match dialect {
            SqlDialect::Sqlite => (
                format!(
                    "-- SQLite requires table rebuild to add foreign key {} on {};",
                    foreign_key.name, table
                ),
                true,
            ),
            SqlDialect::Postgres | SqlDialect::MySql | SqlDialect::Generic => (
                format!(
                    "ALTER TABLE {} ADD {};",
                    quote_table(schema.as_deref(), table, dialect),
                    render_fk_constraint(foreign_key, dialect)
                ),
                false,
            ),
        },
        SchemaChange::DropForeignKey {
            schema,
            table,
            foreign_key_name,
        } => match dialect {
            SqlDialect::MySql => (
                format!(
                    "ALTER TABLE {} DROP FOREIGN KEY {};",
                    quote_table(schema.as_deref(), table, dialect),
                    quote_ident(foreign_key_name, dialect)
                ),
                false,
            ),
            SqlDialect::Sqlite => (
                format!(
                    "-- SQLite requires table rebuild to drop foreign key {} on {};",
                    foreign_key_name, table
                ),
                true,
            ),
            SqlDialect::Postgres | SqlDialect::Generic => (
                format!(
                    "ALTER TABLE {} DROP CONSTRAINT {};",
                    quote_table(schema.as_deref(), table, dialect),
                    quote_ident(foreign_key_name, dialect)
                ),
                false,
            ),
        },
    }
}

fn render_create_table(table: &TableDef, dialect: SqlDialect) -> String {
    let mut items: Vec<String> = table
        .columns
        .iter()
        .map(|col| format!("  {}", render_column_def(col, dialect)))
        .collect();

    let pk_cols: Vec<String> = table
        .columns
        .iter()
        .filter(|c| c.primary_key)
        .map(|c| quote_ident(&c.name, dialect))
        .collect();
    if !pk_cols.is_empty() {
        items.push(format!("  PRIMARY KEY ({})", pk_cols.join(", ")));
    }

    let mut sorted_fks: Vec<&ForeignKeyDef> = table.foreign_keys.iter().collect();
    sorted_fks.sort_by(|a, b| a.name.cmp(&b.name));
    for fk in sorted_fks {
        items.push(format!("  {}", render_fk_constraint(fk, dialect)));
    }

    format!(
        "CREATE TABLE {} (\n{}\n);",
        quote_table(table.schema.as_deref(), &table.name, dialect),
        items.join(",\n")
    )
}

fn render_column_def(col: &ColumnDef, dialect: SqlDialect) -> String {
    render_column_spec(
        &col.name,
        &col.data_type,
        col.nullable,
        col.default_expr.as_deref(),
        dialect,
    )
}

fn render_column_spec(
    name: &str,
    data_type: &str,
    nullable: bool,
    default_expr: Option<&str>,
    dialect: SqlDialect,
) -> String {
    let mut out = format!("{} {}", quote_ident(name, dialect), data_type.trim());
    if !nullable {
        out.push_str(" NOT NULL");
    } else if dialect == SqlDialect::MySql {
        out.push_str(" NULL");
    }
    if let Some(expr) = default_expr.map(str::trim).filter(|e| !e.is_empty()) {
        out.push_str(" DEFAULT ");
        out.push_str(expr);
    }
    out
}

fn render_create_index(
    schema: Option<&str>,
    table: &str,
    index: &IndexDef,
    dialect: SqlDialect,
) -> String {
    let unique = if index.unique { "UNIQUE " } else { "" };
    let cols = index
        .columns
        .iter()
        .map(|c| quote_ident(c, dialect))
        .collect::<Vec<_>>()
        .join(", ");

    let mut sql = format!(
        "CREATE {}INDEX {} ON {}",
        unique,
        quote_ident(&index.name, dialect),
        quote_table(schema, table, dialect)
    );

    if let Some(method) = index.method.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
        match dialect {
            SqlDialect::Postgres | SqlDialect::Generic => {
                sql.push_str(" USING ");
                sql.push_str(method);
                sql.push_str(&format!(" ({})", cols));
            }
            SqlDialect::MySql => {
                sql.push_str(&format!(" ({}) USING {}", cols, method));
            }
            SqlDialect::Sqlite => {
                sql.push_str(&format!(" ({})", cols));
            }
        }
    } else {
        sql.push_str(&format!(" ({})", cols));
    }

    if let Some(predicate) = index
        .where_clause
        .as_deref()
        .map(str::trim)
        .filter(|w| !w.is_empty())
    {
        if dialect != SqlDialect::MySql {
            sql.push_str(" WHERE ");
            sql.push_str(predicate);
        }
    }

    sql.push(';');
    sql
}

fn render_fk_constraint(fk: &ForeignKeyDef, dialect: SqlDialect) -> String {
    let cols = fk
        .columns
        .iter()
        .map(|c| quote_ident(c, dialect))
        .collect::<Vec<_>>()
        .join(", ");
    let ref_cols = fk
        .ref_columns
        .iter()
        .map(|c| quote_ident(c, dialect))
        .collect::<Vec<_>>()
        .join(", ");

    let mut sql = format!(
        "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
        quote_ident(&fk.name, dialect),
        cols,
        quote_qualified_name(&fk.ref_table, dialect),
        ref_cols
    );

    if let Some(on_delete) = fk
        .on_delete
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" ON DELETE ");
        sql.push_str(&on_delete.to_ascii_uppercase());
    }
    if let Some(on_update) = fk
        .on_update
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql.push_str(" ON UPDATE ");
        sql.push_str(&on_update.to_ascii_uppercase());
    }
    sql
}

/// Quotes a single SQL identifier for the target dialect.
pub fn quote_ident(ident: &str, dialect: SqlDialect) -> String {
    match dialect {
        SqlDialect::MySql => format!("`{}`", ident.replace('`', "``")),
        SqlDialect::Postgres | SqlDialect::Sqlite | SqlDialect::Generic => {
            format!("\"{}\"", ident.replace('"', "\"\""))
        }
    }
}

fn quote_table(schema: Option<&str>, table: &str, dialect: SqlDialect) -> String {
    match schema.map(str::trim) {
        Some(s) if !s.is_empty() => {
            format!("{}.{}", quote_ident(s, dialect), quote_ident(table, dialect))
        }
        _ => quote_ident(table, dialect),
    }
}

fn quote_qualified_name(name: &str, dialect: SqlDialect) -> String {
    if let Some((schema, table)) = name.split_once('.') {
        quote_table(Some(schema), table, dialect)
    } else {
        quote_ident(name, dialect)
    }
}

fn normalize_type(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn normalize_opt_lower(val: &Option<String>) -> Option<String> {
    val.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
}

fn normalize_opt_upper(val: &Option<String>) -> Option<String> {
    val.as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_uppercase)
}

fn normalize_opt_expr(val: &Option<String>) -> Option<String> {
    val.as_deref()
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
}

fn classify_type_change(
    table: &str,
    col: &str,
    from_type: &str,
    to_type: &str,
) -> (MigrationRisk, String) {
    if is_safe_widening_type_change(from_type, to_type) {
        (
            MigrationRisk::LockRisk,
            format!(
                "Widening type of '{}.{}' from {} to {} may rewrite the table and hold locks",
                table, col, from_type, to_type
            ),
        )
    } else {
        (
            MigrationRisk::DataLoss,
            format!(
                "Changing type of '{}.{}' from {} to {} may truncate or reject existing values",
                table, col, from_type, to_type
            ),
        )
    }
}

fn is_safe_widening_type_change(from_type: &str, to_type: &str) -> bool {
    let from = normalize_type(from_type);
    let to = normalize_type(to_type);

    if let (Some(f_rank), Some(t_rank)) = (integer_width_rank(&from), integer_width_rank(&to)) {
        return t_rank >= f_rank;
    }

    if let (Some(f_rank), Some(t_rank)) = (float_width_rank(&from), float_width_rank(&to)) {
        return t_rank >= f_rank;
    }

    if let Some(from_len) = varchar_len(&from) {
        if to == "text" {
            return true;
        }
        if let Some(to_len) = varchar_len(&to) {
            return to_len >= from_len;
        }
    }

    false
}

fn integer_width_rank(ty: &str) -> Option<u8> {
    match ty {
        "smallint" | "int2" | "smallserial" => Some(1),
        "int" | "integer" | "int4" | "serial" => Some(2),
        "bigint" | "int8" | "bigserial" => Some(3),
        _ => None,
    }
}

fn float_width_rank(ty: &str) -> Option<u8> {
    match ty {
        "real" | "float4" | "float" => Some(1),
        "double precision" | "float8" | "double" => Some(2),
        _ => None,
    }
}

fn varchar_len(ty: &str) -> Option<usize> {
    let inner = ty
        .strip_prefix("varchar(")
        .or_else(|| ty.strip_prefix("character varying("))?
        .strip_suffix(')')?;
    inner.trim().parse::<usize>().ok()
}

/// Topologically orders tables using foreign-key references among the given set,
/// breaking ties alphabetically by qualified table name.
fn sort_tables_by_fk_dependency<'a>(
    tables: &[&'a TableDef],
    reverse: bool,
) -> Vec<&'a TableDef> {
    let mut by_key: BTreeMap<String, &'a TableDef> = BTreeMap::new();
    let mut bare_to_keys: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for t in tables {
        let key = t.qualified_name();
        by_key.insert(key.clone(), *t);
        bare_to_keys.entry(t.name.clone()).or_default().push(key);
    }

    let mut deps: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (key, t) in &by_key {
        let entry = deps.entry(key.clone()).or_default();
        for fk in &t.foreign_keys {
            let ref_key = if by_key.contains_key(&fk.ref_table) {
                Some(fk.ref_table.clone())
            } else if let Some(candidates) = bare_to_keys.get(&fk.ref_table) {
                if candidates.len() == 1 {
                    Some(candidates[0].clone())
                } else {
                    None
                }
            } else {
                None
            };
            if let Some(rk) = ref_key {
                if rk != *key {
                    entry.insert(rk);
                }
            }
        }
    }

    let mut ordered_keys = Vec::with_capacity(by_key.len());
    let mut remaining: BTreeSet<String> = by_key.keys().cloned().collect();

    while !remaining.is_empty() {
        let next = remaining
            .iter()
            .find(|k| {
                deps.get(*k)
                    .map(|ds| ds.iter().all(|d| !remaining.contains(d)))
                    .unwrap_or(true)
            })
            .cloned()
            // Break cycles deterministically with the lexicographically smallest key.
            .unwrap_or_else(|| remaining.iter().next().cloned().unwrap_or_default());

        remaining.remove(&next);
        ordered_keys.push(next);
    }

    if reverse {
        ordered_keys.reverse();
    }

    ordered_keys
        .into_iter()
        .filter_map(|k| by_key.get(&k).copied())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(name: &str, data_type: &str, nullable: bool, default_expr: Option<&str>, pk: bool) -> ColumnDef {
        ColumnDef {
            name: name.to_string(),
            data_type: data_type.to_string(),
            nullable,
            default_expr: default_expr.map(str::to_string),
            primary_key: pk,
        }
    }

    fn base_users_table() -> TableDef {
        TableDef {
            schema: Some("public".to_string()),
            name: "users".to_string(),
            columns: vec![
                col("id", "integer", false, None, true),
                col("email", "varchar(120)", false, None, false),
                col("bio", "text", true, None, false),
            ],
            indexes: vec![IndexDef {
                name: "idx_users_email".to_string(),
                columns: vec!["email".to_string()],
                unique: true,
                method: Some("btree".to_string()),
                where_clause: None,
            }],
            foreign_keys: vec![],
        }
    }

    #[test]
    fn identical_schemas_produce_empty_diff() {
        let snap = SchemaSnapshot {
            tables: vec![base_users_table()],
        };
        let diff = diff_schemas(&snap, &snap);
        assert!(diff.is_empty());
        assert_eq!(diff.highest_risk, None);
        assert!(!diff.has_destructive_changes);
    }

    #[test]
    fn detects_added_and_dropped_tables_with_fk_ordering() {
        let current = SchemaSnapshot {
            tables: vec![TableDef {
                schema: None,
                name: "legacy_logs".to_string(),
                columns: vec![col("id", "bigint", false, None, true)],
                indexes: vec![],
                foreign_keys: vec![],
            }],
        };

        let orders = TableDef {
            schema: Some("public".to_string()),
            name: "orders".to_string(),
            columns: vec![
                col("id", "bigint", false, None, true),
                col("user_id", "integer", false, None, false),
            ],
            indexes: vec![IndexDef {
                name: "idx_orders_user".to_string(),
                columns: vec!["user_id".to_string()],
                unique: false,
                method: None,
                where_clause: None,
            }],
            foreign_keys: vec![ForeignKeyDef {
                name: "fk_orders_user".to_string(),
                columns: vec!["user_id".to_string()],
                ref_table: "public.users".to_string(),
                ref_columns: vec!["id".to_string()],
                on_delete: Some("CASCADE".to_string()),
                on_update: None,
            }],
        };

        // Intentionally pass `orders` before `users` to verify deterministic FK topo ordering.
        let target = SchemaSnapshot {
            tables: vec![orders, base_users_table()],
        };

        let diff = diff_schemas(&current, &target);
        assert_eq!(diff.summary.tables_added, 2);
        assert_eq!(diff.summary.tables_dropped, 1);
        assert_eq!(diff.highest_risk, Some(MigrationRisk::DataLoss));
        assert!(diff.has_destructive_changes);

        let create_names: Vec<&str> = diff
            .steps
            .iter()
            .filter_map(|s| match &s.change {
                SchemaChange::CreateTable { table } => Some(table.name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(create_names, vec!["users", "orders"]);

        // DropTable must come after creates and be DataLoss.
        let last = diff.steps.last().expect("drop step");
        assert_eq!(last.risk, MigrationRisk::DataLoss);
        assert!(matches!(last.change, SchemaChange::DropTable { ref table, .. } if table == "legacy_logs"));
    }

    #[test]
    fn classifies_column_type_nullability_default_and_drop_risks() {
        let current = SchemaSnapshot {
            tables: vec![TableDef {
                schema: Some("public".to_string()),
                name: "accounts".to_string(),
                columns: vec![
                    col("id", "integer", false, None, true),
                    col("balance", "bigint", false, Some("0"), false),
                    col("nickname", "varchar(50)", true, None, false),
                    col("status", "varchar(20)", false, Some("'active'"), false),
                    col("legacy_flag", "boolean", true, None, false),
                ],
                indexes: vec![],
                foreign_keys: vec![],
            }],
        };

        let target = SchemaSnapshot {
            tables: vec![TableDef {
                schema: Some("public".to_string()),
                name: "accounts".to_string(),
                columns: vec![
                    // Widening int -> bigint: LockRisk
                    col("id", "bigint", false, None, true),
                    // Narrowing bigint -> integer: DataLoss
                    col("balance", "integer", false, Some("0"), false),
                    // Widening varchar(50) -> text (LockRisk) + making NOT NULL (LockRisk)
                    col("nickname", "text", false, None, false),
                    // Changing default only: Safe
                    col("status", "varchar(20)", false, Some("'pending'"), false),
                    // Added NOT NULL without default: LockRisk
                    col("tenant_id", "uuid", false, None, false),
                    // Added nullable column: Safe
                    col("notes", "text", true, None, false),
                    // legacy_flag dropped: DataLoss
                ],
                indexes: vec![],
                foreign_keys: vec![],
            }],
        };

        let diff = diff_schemas(&current, &target);
        assert_eq!(diff.highest_risk, Some(MigrationRisk::DataLoss));
        assert_eq!(diff.summary.columns_added, 2);
        assert_eq!(diff.summary.columns_dropped, 1);
        assert_eq!(diff.summary.columns_altered, 5);

        let risk_of = |pred: &dyn Fn(&SchemaChange) -> bool| -> MigrationRisk {
            diff.steps
                .iter()
                .find(|s| pred(&s.change))
                .expect("expected step")
                .risk
        };

        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::AlterColumnType { column_name, .. } if column_name == "id")),
            MigrationRisk::LockRisk
        );
        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::AlterColumnType { column_name, .. } if column_name == "balance")),
            MigrationRisk::DataLoss
        );
        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::AlterColumnNullability { column_name, .. } if column_name == "nickname")),
            MigrationRisk::LockRisk
        );
        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::AlterColumnDefault { column_name, .. } if column_name == "status")),
            MigrationRisk::Safe
        );
        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::AddColumn { column, .. } if column.name == "tenant_id")),
            MigrationRisk::LockRisk
        );
        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::AddColumn { column, .. } if column.name == "notes")),
            MigrationRisk::Safe
        );
        assert_eq!(
            risk_of(&|c| matches!(c, SchemaChange::DropColumn { column_name, .. } if column_name == "legacy_flag")),
            MigrationRisk::DataLoss
        );
    }

    #[test]
    fn diffs_indexes_and_foreign_keys_and_renders_postgres_mysql_sqlite_sql() {
        let mut cur_users = base_users_table();
        cur_users.foreign_keys.push(ForeignKeyDef {
            name: "fk_users_org".to_string(),
            columns: vec!["id".to_string()],
            ref_table: "public.orgs".to_string(),
            ref_columns: vec!["id".to_string()],
            on_delete: Some("RESTRICT".to_string()),
            on_update: None,
        });

        let mut tgt_users = base_users_table();
        // Modify index to partial unique index
        tgt_users.indexes[0].where_clause = Some("email IS NOT NULL".to_string());
        // Add second index
        tgt_users.indexes.push(IndexDef {
            name: "idx_users_bio".to_string(),
            columns: vec!["bio".to_string()],
            unique: false,
            method: None,
            where_clause: None,
        });
        // Modify FK on_delete -> CASCADE
        tgt_users.foreign_keys.push(ForeignKeyDef {
            name: "fk_users_org".to_string(),
            columns: vec!["id".to_string()],
            ref_table: "public.orgs".to_string(),
            ref_columns: vec!["id".to_string()],
            on_delete: Some("CASCADE".to_string()),
            on_update: None,
        });
        // Change column type for dialect rendering check
        tgt_users.columns[1].data_type = "varchar(255)".to_string();

        let diff = diff_schemas(
            &SchemaSnapshot {
                tables: vec![cur_users],
            },
            &SchemaSnapshot {
                tables: vec![tgt_users],
            },
        );

        assert_eq!(diff.summary.indexes_dropped, 1);
        assert_eq!(diff.summary.indexes_added, 2);
        assert_eq!(diff.summary.foreign_keys_dropped, 1);
        assert_eq!(diff.summary.foreign_keys_added, 1);

        let pg = generate_migration_sql(&diff, SqlDialect::Postgres);
        assert!(pg.sql.contains("ALTER TABLE \"public\".\"users\" DROP CONSTRAINT \"fk_users_org\";"));
        assert!(pg.sql.contains("DROP INDEX \"public\".\"idx_users_email\";"));
        assert!(pg.sql.contains("ALTER TABLE \"public\".\"users\" ALTER COLUMN \"email\" TYPE varchar(255);"));
        assert!(pg.sql.contains("CREATE UNIQUE INDEX \"idx_users_email\" ON \"public\".\"users\" USING btree (\"email\") WHERE email IS NOT NULL;"));
        assert!(pg.sql.contains("ALTER TABLE \"public\".\"users\" ADD CONSTRAINT \"fk_users_org\" FOREIGN KEY (\"id\") REFERENCES \"public\".\"orgs\" (\"id\") ON DELETE CASCADE;"));
        assert!(pg.statements.iter().all(|s| !s.requires_table_rebuild));

        let mysql = generate_migration_sql(&diff, SqlDialect::MySql);
        assert!(mysql.sql.contains("ALTER TABLE `public`.`users` DROP FOREIGN KEY `fk_users_org`;"));
        assert!(mysql.sql.contains("DROP INDEX `idx_users_email` ON `public`.`users`;"));
        assert!(mysql.sql.contains("ALTER TABLE `public`.`users` MODIFY COLUMN `email` varchar(255) NOT NULL;"));
        assert!(mysql.sql.contains("CREATE UNIQUE INDEX `idx_users_email` ON `public`.`users` (`email`) USING btree;"));

        let sqlite = generate_migration_sql(&diff, SqlDialect::Sqlite);
        assert!(sqlite.statements.iter().any(|s| s.requires_table_rebuild));
        assert!(sqlite.sql.contains("-- SQLite requires table rebuild to alter column type on users.email"));
        assert!(sqlite.sql.contains("CREATE UNIQUE INDEX \"idx_users_email\" ON \"public\".\"users\" (\"email\") WHERE email IS NOT NULL;"));

        // Verify JSON serialization produces camelCase keys.
        let json_val = diff.to_json();
        assert!(json_val.get("highestRisk").is_some());
        assert!(json_val.get("hasDestructiveChanges").is_some());
        assert!(pg.to_json().get("statements").is_some());
    }

    #[test]
    fn quotes_identifiers_with_embedded_quote_chars() {
        assert_eq!(quote_ident("weird\"col", SqlDialect::Postgres), "\"weird\"\"col\"");
        assert_eq!(quote_ident("weird`col", SqlDialect::MySql), "`weird``col`");
        assert_eq!(quote_ident("order", SqlDialect::Sqlite), "\"order\"");
    }
}
