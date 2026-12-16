import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      operator: { type: "string" },
      profile: { type: "string" },
      key: { type: "string" },
      "confirm-no-document": { type: "string" },
      reason: { type: "string" },
      native: { type: "boolean" },
      "confirm-writers-stopped": { type: "boolean" },
      "confirm-no-effective-documents": { type: "string" },
      "payment-resolution": { type: "string" },
      step: { type: "string" },
      "confirm-missing-step": { type: "string" },
      "confirm-draft": { type: "string" },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["list", "release", "list-posting", "release-posting", "retry-step"].includes(command))
    throw new Error("Use list, release, list-posting, release-posting or retry-step. See the sales reconciliation section in README.md.");

  const origin = new URL(process.env.ERPNEXT_BASE_URL ?? "").origin;
  if (origin !== process.env.NOTA_LIVE_SALES_ERP_ORIGIN)
    throw new Error("ERPNEXT_BASE_URL must match NOTA_LIVE_SALES_ERP_ORIGIN.");
  const path = resolve(process.env.NOTA_SALES_DB || ".nota-data/sales.sqlite");
  if (!existsSync(path)) throw new Error("The sales registry does not exist. Check the pending sale from the register first.");

  const db = new DatabaseSync(path, { readOnly: command.startsWith("list") });
  const excludePosting = () => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sale_posting'").get()
    ? `AND NOT EXISTS (SELECT 1 FROM sale_posting p
        WHERE p.origin = sale_attempts.origin AND p.operator = sale_attempts.operator AND p.key = sale_attempts.key)`
    : "";
  try {
    if (command === "list-posting") {
      const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sale_posting_steps'").get();
      const migrated = db.prepare("SELECT 1 FROM pragma_table_info('sale_attempts') WHERE name = 'holds_register'").get();
      const rows = exists ? db.prepare(`
        SELECT a.operator, a.profile, a.key, s.step, s.state, s.document,
          ${migrated ? "a.holds_register" : "1"} AS holdsRegister,
          json_extract(p.plan, '$.phase') AS phase,
          json_extract(p.plan, '$.cardTerminal') AS cardTerminal,
          CASE WHEN json_extract(p.plan, '$.phase') = 'payment' THEN json_extract(p.plan, '$.request.payment') END AS tender
        FROM sale_attempts a JOIN sale_posting_steps s USING (origin, operator, key)
        JOIN sale_posting p USING (origin, operator, key)
        WHERE a.origin = ? AND a.state = 'pending' ORDER BY a.profile, a.key, s.step
      `).all(origin) : [];
      console.log(JSON.stringify(rows.map(({ tender, ...row }) => ({
        ...row, remarksPrefix: remarksPrefix(origin, row), tender: tender ? JSON.parse(tender) : undefined,
      })), null, 2));
      return;
    }
    if (command === "list") {
      const rows = db.prepare(`
        SELECT operator, profile, key, document, doctype FROM sale_attempts
        WHERE origin = ? AND state = 'pending'
          AND ((? = 1 AND doctype IN ('POS Invoice', 'Sales Invoice')) OR (? = 0 AND doctype = 'legacy'))
          ${excludePosting()}
        ORDER BY profile, operator
      `).all(origin, Number(Boolean(values.native)), Number(Boolean(values.native)));
      console.log(JSON.stringify(rows.map(row => values.native ? {
        ...row,
        remarksPrefix: remarksPrefix(origin, row),
      } : row), null, 2));
      return;
    }

    const { operator, profile, key, reason } = values;
    const posting = command === "release-posting";
    const retry = command === "retry-step";
    const confirmation = values[posting ? "confirm-no-effective-documents" : "confirm-no-document"];
    const paymentResolution = values["payment-resolution"];
    if (posting && (!values["confirm-writers-stopped"] || !paymentResolution?.trim() || paymentResolution.length > 1000))
      throw new Error("Confirm all Nota POS writers are stopped and provide the refund or no-payment reconciliation reference.");
    if (!operator?.trim() || !profile?.trim() || !key?.match(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/) ||
        (!retry && confirmation !== key) || !reason?.trim() || reason.length > 1000)
      throw new Error("Specify the operator, profile, full key, matching --confirm-no-document and the ERP reconciliation reference.");

    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL; BEGIN IMMEDIATE");
    try {
      if (retry) {
        const step = values.step;
        const missing = values["confirm-missing-step"];
        const draft = values["confirm-draft"];
        if (!values["confirm-writers-stopped"] || !["invoice", "cash", "card"].includes(step) ||
            (missing !== undefined && missing !== `${key}/${step}`) || Boolean(missing) === Boolean(draft))
          throw new Error("Specify the step, confirm that all writers are stopped, and supply UUID/STEP for a missing document or the exact draft name.");
        const rearmed = db.prepare(`
          UPDATE sale_posting_steps SET state = ?
          WHERE origin = ? AND operator = ? AND key = ? AND step = ? AND state = ? AND document IS ?
            AND EXISTS (SELECT 1 FROM sale_attempts a WHERE a.origin = sale_posting_steps.origin
              AND a.operator = sale_posting_steps.operator AND a.key = sale_posting_steps.key
              AND a.profile = ? AND a.state = 'pending')
        `).run(missing ? "ready" : "draft", origin, operator, key, step,
          missing ? "creating" : "submitting", draft ?? null, profile);
        if (rearmed.changes !== 1) throw new Error("The step has changed or does not match the confirmed ERP outcome.");
        db.prepare(`INSERT INTO sale_resolution_audit (origin, operator, key, profile, actor, reason, action)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(origin, operator, key, profile, userInfo().username,
          `${step} ${draft ?? missing} | ${reason.trim()}`, missing ? "confirmed_missing_step" : "confirmed_draft_step");
        db.exec("COMMIT");
        console.log("Step reconciled and recorded in the audit journal. The operator can continue the original attempt.");
        return;
      }
      const released = posting ? db.prepare(`
        UPDATE sale_attempts SET state = 'rejected'
        WHERE origin = ? AND operator = ? AND key = ? AND profile = ? AND state = 'pending'
          AND EXISTS (SELECT 1 FROM sale_posting_steps s WHERE s.origin = sale_attempts.origin
            AND s.operator = sale_attempts.operator AND s.key = sale_attempts.key AND s.step = 'invoice')
          AND NOT EXISTS (SELECT 1 FROM sale_posting_steps s WHERE s.origin = sale_attempts.origin
            AND s.operator = sale_attempts.operator AND s.key = sale_attempts.key AND s.state = 'submitted')
      `).run(origin, operator, key, profile) : db.prepare(`
        UPDATE sale_attempts SET state = 'rejected'
        WHERE origin = ? AND operator = ? AND key = ? AND profile = ?
          AND ((? = 1 AND doctype IN ('POS Invoice', 'Sales Invoice')) OR (? = 0 AND doctype = 'legacy'))
          ${excludePosting()}
          AND state = 'pending' AND document IS NULL
      `).run(origin, operator, key, profile, Number(Boolean(values.native)), Number(Boolean(values.native)));
      if (released.changes !== 1)
        throw new Error("No eligible matching pending attempt. Submitted steps cannot be released.");
      db.prepare(`
        INSERT INTO sale_resolution_audit (origin, operator, key, profile, actor, reason, action)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(origin, operator, key, profile, userInfo().username, posting ? reason.trim() + " | Payment reconciliation: " + paymentResolution.trim() : reason.trim(),
        posting ? "posting_manually_reconciled" : values.native ? "native_no_document_confirmed" : "legacy_no_document_confirmed");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    console.log("Attempt released and recorded in the audit journal. No ERP document was created.");
  } finally {
    db.close();
  }
}

function remarksPrefix(origin, row) {
  return "Nota POS " + createHash("sha256").update(JSON.stringify([origin, row.operator, row.key])).digest("hex");
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
