import { defineProjectionSchema, type ProjectionSchema } from "./sheets-values.js";

/**
 * Versioned projection schemas for the tabs phase one reads (Operations OS 05 registry).
 *
 * Only read projections that Core can already state are registered. Every other
 * registry tab stays roadmap until its owner reconciles the existing workbook.
 * A schema change must bump `schemaVersion`; readers never guess across versions.
 */
export const SHEETS_PIPELINE_SCHEMA = defineProjectionSchema({
  view: "sales.pipeline",
  tab: "Pipeline",
  schemaVersion: 1,
  businessColumns: ["lead_id", "stage", "owner", "next_action"],
});

export const SHEETS_ORDERS_SCHEMA = defineProjectionSchema({
  view: "sales.orders",
  tab: "Orders",
  schemaVersion: 1,
  businessColumns: ["order_id", "channel", "order_status", "payment_status", "total"],
  integerColumns: ["total"],
});

export const SHEETS_PROJECTION_SCHEMAS: readonly ProjectionSchema[] = [SHEETS_PIPELINE_SCHEMA, SHEETS_ORDERS_SCHEMA];

export function findProjectionSchema(view: string): ProjectionSchema | null {
  return SHEETS_PROJECTION_SCHEMAS.find((schema) => schema.view === view) ?? null;
}
