// Compatibility facade: the DDL body is split under core/storage/schema/ by
// domain. Keep this file as the import point for existing callers.

export { SCHEMA_STATEMENTS } from "./schema/index.js";
