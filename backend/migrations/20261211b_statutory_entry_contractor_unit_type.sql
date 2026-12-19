-- Statutory audit entry: allow the Contractor checklist type.
-- The first migration listed the unit types of the original workbook
-- (Factory Vendor, Shops Vendor, Warehouse Vendor). Contractor audits are
-- recorded as CONTRACTOR, so the list is widened. The older values stay
-- allowed; no existing row is changed. Safe to run more than once.
ALTER TABLE audit_entry_sessions
  DROP CONSTRAINT IF EXISTS audit_entry_sessions_unit_type_check;
ALTER TABLE audit_entry_sessions
  ADD CONSTRAINT audit_entry_sessions_unit_type_check
  CHECK (unit_type IN (
    'FACTORY','FACTORY_VENDOR','SHOPS_ESTABLISHMENT','SHOPS_VENDOR',
    'WAREHOUSE','WAREHOUSE_VENDOR','CONTRACTOR'
  ));
