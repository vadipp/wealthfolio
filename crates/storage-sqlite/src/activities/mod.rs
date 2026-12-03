//! SQLite storage implementation for activities.

mod model;
mod repository;

pub use model::{
    ActivityDB, ActivityDetailsDB, ImportAccountTemplateDB, ImportTemplateDB, IncomeDataDB,
};
pub use repository::ActivityRepository;

// ActivityDB column order, with text/provenance omitted on calculation reads.
// Callers select only the metadata required by their accounting contract.
macro_rules! calculation_columns {
    ($metadata:expr) => {
        (
            $crate::schema::activities::id,
            $crate::schema::activities::account_id,
            $crate::schema::activities::asset_id,
            $crate::schema::activities::activity_type,
            $crate::schema::activities::activity_type_override,
            $crate::schema::activities::source_type,
            $crate::schema::activities::subtype,
            $crate::schema::activities::status,
            $crate::schema::activities::activity_date,
            $crate::schema::activities::settlement_date,
            $crate::schema::activities::quantity,
            $crate::schema::activities::unit_price,
            $crate::schema::activities::amount,
            $crate::schema::activities::fee,
            $crate::schema::activities::tax,
            $crate::schema::activities::currency,
            $crate::schema::activities::fx_rate,
            diesel::dsl::sql::<diesel::sql_types::Nullable<diesel::sql_types::Text>>("NULL"),
            $metadata,
            $crate::schema::activities::source_system,
            $crate::schema::activities::source_record_id,
            $crate::schema::activities::source_group_id,
            $crate::schema::activities::idempotency_key,
            $crate::schema::activities::import_run_id,
            $crate::schema::activities::is_user_modified,
            $crate::schema::activities::needs_review,
            $crate::schema::activities::created_at,
            $crate::schema::activities::updated_at,
        )
    };
}
pub(crate) use calculation_columns;
