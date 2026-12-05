import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, Db, resetDatabase } from "./helpers";

let db: Db;
let admin: string, op1: string, op2: string, customer: string, stranger: string;
let reportId: string;
let reportableIds: string[] = [];

const rpcSave = (uid: string, entries: unknown[]) =>
  db.as(uid, "select public.save_draft_entries($1, $2::jsonb) as r", [reportId, JSON.stringify(entries)]).then((r) => r[0].r);

beforeAll(async () => {
  await resetDatabase();
  db = await Db.connect();
  // Keep stock entry open around the clock during tests (hourly updates, migration 0009).
  await db.super("update app_settings set value = case key when 'entry_open_hour' then '0' when 'entry_close_hour' then '24' else '1' end where key in ('entry_open_hour','entry_close_hour','entry_interval_hours')");
  admin = await createUser(db, "manager@apt.test", "Factory Manager", "admin", null);
  op1 = await createUser(db, "op1@apt.test", "Operator One", "operator", 1);
  op2 = await createUser(db, "op2@apt.test", "Operator Two", "operator", 2);
  customer = await createUser(db, "buyer@customer.test", "Customer Buyer", "customer", null);
  // auth user with no profile (e.g. someone who signed up on their own)
  [{ id: stranger }] = await db.super("insert into auth.users(email) values ('nobody@x.test') returning id");

  // A previous day's published report (fixture created by the owner, as history).
  const [y] = await db.super(
    `insert into daily_reports(report_date, status, created_by) values (factory_today() - 1, 'draft', $1) returning id`, [op1]);
  await db.super(
    `insert into daily_stock_entries(report_id, zoho_item_id, available_quantity, unit_snapshot, updated_by)
     select $1, zoho_item_id, 111, unit, $2 from zoho_items where unit is not null limit 5`, [y.id, op1]);
  await db.super(`update daily_reports set status = 'published', published_item_count = 5 where id = $1`, [y.id]);
}, 60_000);

afterAll(async () => db?.close());

describe("1. authentication & identity", () => {
  it("an operator can sign in and is identified as STOCK_OPERATOR_1", async () => {
    const [p] = await db.as(op1, "select * from public.my_profile()");
    expect(p.role_label).toBe("STOCK_OPERATOR_1");
    const [p2] = await db.as(op2, "select * from public.my_profile()");
    expect(p2.role_label).toBe("STOCK_OPERATOR_2");
  });
  it("anonymous visitors cannot call any portal function or read tables", async () => {
    await expect(db.anon("select public.portal_summary()")).rejects.toThrow(/permission denied/);
    await expect(db.anon("select public.get_or_create_today_report()")).rejects.toThrow(/permission denied/);
    await expect(db.anon("select * from zoho_items")).rejects.toThrow(/permission denied/);
    await expect(db.anon("select * from daily_reports")).rejects.toThrow(/permission denied/);
  });
  it("a signed-in user without a portal profile has no access", async () => {
    await expect(db.as(stranger, "select public.portal_summary()")).rejects.toThrow(/permission/);
    expect(await db.as(stranger, "select * from zoho_items")).toHaveLength(0);
  });
  it("only two active operator slots can exist", async () => {
    const [u] = await db.super("insert into auth.users(email) values ('op3@apt.test') returning id");
    await expect(db.as(admin, "select public.admin_upsert_profile($1,'Third Op','operator',1::smallint,true)", [u.id]))
      .rejects.toThrow(/slot 1 is already assigned/);
  });
});

describe("2–4. draft entry & validation", () => {
  beforeAll(async () => {
    const [r] = await db.as(op1, "select * from public.get_or_create_today_report()");
    reportId = r.id;
    reportableIds = (await db.as(op1, "select zoho_item_id from zoho_items where unit is not null order by zoho_item_id"))
      .map((x: any) => x.zoho_item_id);
  });

  it("both operators get the same single report for today (no duplicate reports)", async () => {
    const [r2] = await db.as(op2, "select * from public.get_or_create_today_report()");
    expect(r2.id).toBe(reportId);
    expect(r2.status).toBe("draft");
  });

  it("2. an operator can enter and update quantities; revision increments", async () => {
    const id = reportableIds[0];
    let res = await rpcSave(op1, [{ zoho_item_id: id, quantity: 40, expected_revision: 0 }]);
    expect(res.saved).toBe(1);
    res = await rpcSave(op1, [{ zoho_item_id: id, quantity: "42.5", expected_revision: 1 }]);
    expect(res.saved).toBe(1);
    const [e] = await db.as(op1, "select available_quantity, revision from daily_stock_entries where report_id=$1 and zoho_item_id=$2", [reportId, id]);
    expect(Number(e.available_quantity)).toBe(42.5);
    expect(e.revision).toBe(2);
  });

  it("3. zero stock is accepted", async () => {
    const res = await rpcSave(op1, [{ zoho_item_id: reportableIds[1], quantity: 0, expected_revision: 0 }]);
    expect(res.saved).toBe(1);
    expect(res.errors).toEqual([]);
  });

  it("4. negative, non-numeric, over-precise and blank quantities are rejected", async () => {
    const res = await rpcSave(op1, [
      { zoho_item_id: reportableIds[2], quantity: -1, expected_revision: 0 },
      { zoho_item_id: reportableIds[3], quantity: "abc", expected_revision: 0 },
      { zoho_item_id: reportableIds[4], quantity: 1.2345, expected_revision: 0 },
      { zoho_item_id: reportableIds[5], quantity: null, expected_revision: 0 },
      { zoho_item_id: reportableIds[6], quantity: "1e5", expected_revision: 0 },
    ]);
    expect(res.saved).toBe(0);
    expect(res.errors.map((e: any) => e.error)).toEqual([
      "Quantity cannot be negative",
      "Quantity must be a valid number",
      "Quantity can have at most 3 decimal places",
      "A quantity is required (enter 0 for no stock)",
      "Quantity must be a valid number",
    ]);
    // and the table constraint is a second line of defence
    await expect(db.super(
      "insert into daily_stock_entries(report_id, zoho_item_id, available_quantity, unit_snapshot, updated_by) values ($1,$2,-5,'pcs',$3)",
      [reportId, reportableIds[2], op1])).rejects.toThrow(/check constraint/);
  });

  it("items without a configured unit cannot receive quantities", async () => {
    const [noUnit] = await db.as(op1, "select zoho_item_id from zoho_items where unit is null limit 1");
    const res = await rpcSave(op1, [{ zoho_item_id: noUnit.zoho_item_id, quantity: 5, expected_revision: 0 }]);
    expect(res.saved).toBe(0);
    expect(res.errors[0].error).toMatch(/Unit not configured/);
  });

  it("operators cannot write to tables directly, only through validated functions", async () => {
    await expect(db.as(op1,
      "insert into daily_stock_entries(report_id, zoho_item_id, available_quantity, unit_snapshot, updated_by) values ($1,$2,5,'pcs',$3)",
      [reportId, reportableIds[7], op1])).rejects.toThrow(/permission denied|row-level security/);
    await expect(db.as(op1, "update daily_stock_entries set available_quantity = 999 where report_id=$1 returning id", [reportId]))
      .rejects.toThrow(/permission denied/);
    await expect(db.as(op1, "insert into daily_reports(report_date, created_by) values (current_date + 5, $1)", [op1]))
      .rejects.toThrow(/permission denied|row-level security/);
  });
});

describe("12. concurrent edits do not silently overwrite", () => {
  it("a stale save by the second operator is returned as a conflict and not written", async () => {
    const id = reportableIds[10];
    await rpcSave(op1, [{ zoho_item_id: id, quantity: 100, expected_revision: 0 }]); // both now see rev 1
    const a = await rpcSave(op1, [{ zoho_item_id: id, quantity: 120, expected_revision: 1 }]);
    expect(a.saved).toBe(1);
    const b = await rpcSave(op2, [{ zoho_item_id: id, quantity: 90, expected_revision: 1 }]);
    expect(b.saved).toBe(0);
    expect(b.conflicts).toHaveLength(1);
    expect(Number(b.conflicts[0].current_quantity)).toBe(120);
    expect(b.conflicts[0].updated_by_name).toBe("Operator One");
    const [e] = await db.super("select available_quantity from daily_stock_entries where report_id=$1 and zoho_item_id=$2", [reportId, id]);
    expect(Number(e.available_quantity)).toBe(120);
  });
  it("two operators inserting the same new item: second insert becomes a conflict", async () => {
    const id = reportableIds[11];
    expect((await rpcSave(op1, [{ zoho_item_id: id, quantity: 7, expected_revision: 0 }])).saved).toBe(1);
    const b = await rpcSave(op2, [{ zoho_item_id: id, quantity: 8, expected_revision: 0 }]);
    expect(b.conflicts).toHaveLength(1);
  });
  it("submitting with a stale report version is rejected", async () => {
    const [r] = await db.super("select version from daily_reports where id=$1", [reportId]);
    await rpcSave(op2, [{ zoho_item_id: reportableIds[12], quantity: 3, expected_revision: 0 }]);
    await expect(db.as(op1, "select public.submit_report($1, $2)", [reportId, r.version]))
      .rejects.toThrow(/changed by another user/);
  });
});

describe("5–6. submission & publication", () => {
  const version = async () => (await db.super("select version from daily_reports where id=$1", [reportId]))[0].version;

  it("admin configures missing units (audited); operators cannot", async () => {
    const missing = await db.as(admin, "select zoho_item_id from zoho_items where unit_needs_review order by zoho_item_id");
    expect(missing.length).toBe(60);
    await expect(db.as(op1, "select public.admin_set_item_unit($1,'pcs')", [missing[0].zoho_item_id]))
      .rejects.toThrow(/permission/);
    for (const m of missing) await db.as(admin, "select public.admin_set_item_unit($1,'pcs')", [m.zoho_item_id]);
    const [a] = await db.super("select count(*)::int n from audit_logs where operation='unit_configured'");
    expect(a.n).toBe(60);
    reportableIds = (await db.super("select zoho_item_id from zoho_items order by zoho_item_id")).map((x: any) => x.zoho_item_id);
  });

  it("5. an empty report (no quantities) cannot be submitted", async () => {
    const [d] = await db.super(
      "insert into daily_reports(report_date, status, created_by) values (factory_today() + 40, 'draft', $1) returning id, version", [admin]);
    await expect(db.as(admin, "select public.submit_report($1, $2)", [d.id, d.version]))
      .rejects.toThrow(/empty report/);
  });

  it("5b. a partial report publishes; customers see only the parts that were filled in", async () => {
    const [d] = await db.super(
      "insert into daily_reports(report_date, status, created_by) values (factory_today() + 41, 'draft', $1) returning id", [admin]);
    await db.super(
      `insert into daily_stock_entries(report_id, zoho_item_id, available_quantity, unit_snapshot, updated_by)
       select $1, zoho_item_id, 9, unit, $2 from zoho_items where unit is not null order by zoho_item_id limit 3`, [d.id, op1]);
    const [v] = await db.super("select version from daily_reports where id=$1", [d.id]);
    const [pub] = await db.as(admin, "select * from public.submit_report($1, $2)", [d.id, v.version]);
    expect(pub.status).toBe("published");
    expect(pub.published_item_count).toBe(3);
    const rows = await db.as(customer, "select * from public.published_report_stock(factory_today() + 41)");
    expect(rows).toHaveLength(3);
    const [log] = await db.as(admin, "select details from audit_logs where operation='report_published' and report_id=$1", [d.id]);
    expect(log.details.item_count).toBe(3);
    expect(log.details.left_empty).toBeGreaterThan(0);
  });

  it("8a. customers cannot see the draft while it is being prepared", async () => {
    const reports = await db.as(customer, "select * from public.published_reports()");
    expect(reports.map((r: any) => r.report_id)).not.toContain(reportId);
    expect(await db.as(customer, "select * from public.published_report_stock(factory_today())")).toHaveLength(0);
    expect(await db.as(customer, "select * from daily_reports")).toHaveLength(0);
    expect(await db.as(customer, "select * from daily_stock_entries")).toHaveLength(0);
  });

  it("6. a complete report is published once; re-submission is rejected", async () => {
    const existing = new Map<string, number>(
      (await db.super("select zoho_item_id, revision from daily_stock_entries where report_id=$1", [reportId]))
        .map((e: any) => [e.zoho_item_id, e.revision]));
    // operator 2 fills everything still missing (split across both operators)
    const todo = reportableIds.filter((id) => !existing.has(id));
    const half = Math.floor(todo.length / 2);
    const r1 = await rpcSave(op1, todo.slice(0, half).map((id, i) => ({ zoho_item_id: id, quantity: i % 7, expected_revision: 0 })));
    const r2 = await rpcSave(op2, todo.slice(half).map((id, i) => ({ zoho_item_id: id, quantity: i * 2, expected_revision: 0 })));
    expect(r1.errors).toEqual([]);
    expect(r2.errors).toEqual([]);
    expect(r1.saved + r2.saved).toBe(todo.length);

    const [pub] = await db.as(op2, "select * from public.submit_report($1, $2)", [reportId, await version()]);
    expect(pub.status).toBe("published");
    expect(pub.submitted_by).toBe(op2);
    expect(pub.published_item_count).toBe(235);
    await expect(db.as(op1, "select public.submit_report($1, $2)", [reportId, pub.version]))
      .rejects.toThrow(/already been published/);
  });

  it("6b. published reports are locked: drafts edits, deletes and date changes are refused", async () => {
    await expect(rpcSave(op1, [{ zoho_item_id: reportableIds[0], quantity: 1, expected_revision: 2 }]))
      .rejects.toThrow(/already been published/);
    await expect(db.super("delete from daily_reports where id=$1", [reportId])).rejects.toThrow(/cannot be deleted/);
    await expect(db.super("delete from daily_stock_entries where report_id=$1", [reportId])).rejects.toThrow(/cannot be deleted/);
    await expect(db.super("update daily_stock_entries set available_quantity=1 where report_id=$1", [reportId]))
      .rejects.toThrow(/amendment process/);
    await expect(db.super("update daily_reports set status='draft' where id=$1", [reportId])).rejects.toThrow(/returned to draft/);
  });
});

describe("7–9. customer access", () => {
  it("7. the customer can see the published stock", async () => {
    const rows = await db.as(customer, "select * from public.published_report_stock(factory_today())");
    expect(rows).toHaveLength(235);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ["available_quantity", "description", "item_name", "part_code", "sku", "unit", "updated_at", "zoho_item_id"]);
    const [s] = await db.as(customer, "select public.portal_summary() s");
    expect(s.s.reportable_items).toBe(235);
  });

  it("8b. customers cannot read audit logs, amendments, other profiles or sync data", async () => {
    expect(await db.as(customer, "select * from audit_logs")).toHaveLength(0);
    expect(await db.as(customer, "select * from report_amendments")).toHaveLength(0);
    expect(await db.as(customer, "select * from zoho_sync_runs")).toHaveLength(0);
    expect((await db.as(customer, "select id from profiles")).map((p: any) => p.id)).toEqual([customer]);
    await expect(db.as(customer, "select * from zoho_oauth_tokens")).rejects.toThrow(/permission denied/);
  });

  it("9. the customer cannot edit stock in any way", async () => {
    await expect(db.as(customer, "select public.get_or_create_today_report()")).rejects.toThrow(/permission/);
    await expect(rpcSave(customer, [{ zoho_item_id: reportableIds[0], quantity: 1, expected_revision: 0 }])).rejects.toThrow(/permission/);
    await expect(db.as(customer, "select public.submit_report($1, 1)", [reportId])).rejects.toThrow(/permission/);
    await expect(db.as(customer, "select public.amend_entry($1, $2, 5, 'customer tries')", [reportId, reportableIds[0]])).rejects.toThrow(/permission/);
    await expect(db.as(customer, "update daily_stock_entries set available_quantity=0 returning id")).rejects.toThrow(/permission denied/);
    await expect(db.as(customer, "update zoho_items set unit='x' returning zoho_item_id")).rejects.toThrow(/permission denied/);
    await expect(db.as(customer, "select public.zoho_upsert_items('[]'::jsonb)")).rejects.toThrow(/permission denied/);
  });
});

describe("10–11. manager timestamps, amendments & audit", () => {
  it("10. the manager sees server-generated creation/modification timestamps and the user per entry", async () => {
    const rows = await db.as(admin,
      "select created_at, updated_at, created_by_name, updated_by_name, report_date, unit_snapshot from daily_stock_entries where report_id=$1", [reportId]);
    expect(rows).toHaveLength(235);
    for (const r of rows) {
      expect(r.created_at).toBeInstanceOf(Date);
      expect(r.updated_at.getTime()).toBeGreaterThanOrEqual(r.created_at.getTime());
      expect(["Operator One", "Operator Two"]).toContain(r.updated_by_name);
      expect(r.unit_snapshot).toBeTruthy();
    }
    // operators can see the register, but not the audit log
    expect(await db.as(op1, "select * from audit_logs")).toHaveLength(0);
  });

  it("10b. client-supplied timestamps and identities are overridden by the database", async () => {
    const [d] = await db.super(
      "insert into daily_reports(report_date, status, created_by) values (factory_today() + 30, 'draft', $1) returning id", [admin]);
    const [e] = await db.super(
      `insert into daily_stock_entries(report_id, zoho_item_id, available_quantity, unit_snapshot, updated_by, updated_at, created_at, revision)
       values ($1, $2, 5, 'pcs', $3, '2001-01-01', '2001-01-01', 99) returning created_at, updated_at, revision, updated_by_name`,
      [d.id, reportableIds[0], op2]);
    expect(e.created_at.getUTCFullYear()).toBeGreaterThan(2020);
    expect(e.updated_at.getUTCFullYear()).toBeGreaterThan(2020);
    expect(e.revision).toBe(1);
    expect(e.updated_by_name).toBe("Operator Two");
  });

  it("11. an admin correction creates an amendment record and audit entry with old/new values", async () => {
    const id = reportableIds[20];
    const [before] = await db.super("select available_quantity from daily_stock_entries where report_id=$1 and zoho_item_id=$2", [reportId, id]);
    await expect(db.as(op1, "select public.amend_entry($1,$2,77,'operator tries to amend')", [reportId, id])).rejects.toThrow(/permission/);
    await expect(db.as(admin, "select public.amend_entry($1,$2,77,'no')", [reportId, id])).rejects.toThrow(/reason/);
    await db.as(admin, "select public.amend_entry($1,$2,77,'Recount after shift handover')", [reportId, id]);

    const [am] = await db.as(admin, "select * from report_amendments where report_id=$1 and zoho_item_id=$2", [reportId, id]);
    expect(Number(am.previous_quantity)).toBe(Number(before.available_quantity));
    expect(Number(am.new_quantity)).toBe(77);
    expect(am.amended_by_name).toBe("Factory Manager");

    const [log] = await db.as(admin,
      "select * from audit_logs where operation='amendment' and zoho_item_id=$1 order by id desc limit 1", [id]);
    expect(Number(log.old_quantity)).toBe(Number(before.available_quantity));
    expect(Number(log.new_quantity)).toBe(77);
    expect(log.actor_name).toBe("Factory Manager");
    expect(log.details.reason).toBe("Recount after shift handover");
    expect(log.created_at).toBeInstanceOf(Date);

    const [r] = await db.super("select status, amendment_count from daily_reports where id=$1", [reportId]);
    expect(r).toEqual({ status: "amended", amendment_count: 1 });
    // customer sees the corrected figure, but not who corrected it
    const [c] = await db.as(customer, "select * from public.published_report_stock(factory_today()) where zoho_item_id=$1", [id]);
    expect(Number(c.available_quantity)).toBe(77);
  });

  it("11b. every draft change is in the audit log, and the audit log is append-only", async () => {
    const ops = await db.as(admin, "select operation, count(*)::int n from audit_logs group by 1");
    const byOp = Object.fromEntries(ops.map((o: any) => [o.operation, o.n]));
    expect(byOp.draft_entry).toBeGreaterThanOrEqual(235);
    expect(byOp.draft_update).toBeGreaterThanOrEqual(2);
    expect(byOp.report_published).toBe(2);
    expect(byOp.report_created).toBe(1);
    await expect(db.super("update audit_logs set new_quantity = 0")).rejects.toThrow(/append-only/);
    await expect(db.super("delete from audit_logs")).rejects.toThrow(/append-only/);
    await expect(db.super("truncate audit_logs")).rejects.toThrow(/append-only/);
    await expect(db.super("delete from report_amendments")).rejects.toThrow(/append-only/);
  });
});

describe("13. history", () => {
  it("a previous report remains accessible and is never shown as today's", async () => {
    const reports = await db.as(customer, "select report_date::text d, item_count from public.published_reports() where report_date <= factory_today()");
    expect(reports).toHaveLength(2);
    const [today] = await db.as(customer, "select factory_today()::text d");
    expect(reports[0].d).toBe(today.d);
    expect(reports[1].item_count).toBe(5);
    const yesterday = await db.as(customer, "select * from public.published_report_stock(factory_today() - 1)");
    expect(yesterday).toHaveLength(5);
    expect(yesterday.every((r: any) => Number(r.available_quantity) === 111)).toBe(true);
    const hist = await db.as(customer, "select * from public.published_item_history($1) where report_date <= factory_today()", [yesterday[0].zoho_item_id]);
    expect(hist.length).toBe(2);
  });
});

describe("Zoho catalogue sync", () => {
  it("upserts by item_id, keeps admin-configured units when Zoho has none, adds services excluded from stock", async () => {
    const [noUnitItem] = await db.super("select zoho_item_id, item_name from zoho_items where unit_source='admin' limit 1");
    await db.super("begin");
    await db.super("set local role service_role");
    const res = await db.super(`select public.zoho_upsert_items($1::jsonb) r`, [JSON.stringify([
      { zoho_item_id: noUnitItem.zoho_item_id, name: "RENAMED IN ZOHO", description: "CODE-1\nnote", unit: "", status: "active", product_type: "goods" },
      { zoho_item_id: "SVC-1", name: "Mould repair service", unit: "", status: "active", product_type: "service" },
    ])]);
    await db.super("commit");
    expect(res[0].r).toEqual({ seen: 2, created: 1, updated: 1 });
    const [it] = await db.super("select * from zoho_items where zoho_item_id=$1", [noUnitItem.zoho_item_id]);
    expect(it.item_name).toBe("RENAMED IN ZOHO");
    expect(it.part_code).toBe("CODE-1");
    expect(it.unit).toBe("pcs");
    const [svc] = await db.super("select include_in_stock, product_type from zoho_items where zoho_item_id='SVC-1'");
    expect(svc).toEqual({ include_in_stock: false, product_type: "service" });
    const [s] = await db.as(customer, "select public.portal_summary() s");
    expect(s.s.reportable_items).toBe(235);
    // published history keeps the name it was published with
    const [snap] = await db.as(customer, "select item_name from public.published_report_stock(factory_today()) where zoho_item_id=$1", [noUnitItem.zoho_item_id]);
    expect(snap.item_name).toBe(noUnitItem.item_name);
  });
});

describe("Manually added items", () => {
  let draftId: string;
  const add = (uid: string, name: string, code: string | null, unit: string, qty: string) =>
    db.as(uid, "select public.add_manual_item($1,$2,$3,$4,$5) r", [draftId, name, code, unit, qty]).then((x) => x[0].r);

  beforeAll(async () => {
    [{ id: draftId }] = await db.super(
      "insert into daily_reports(report_date, status, created_by) values (factory_today() + 42, 'draft', $1) returning id", [admin]);
  });

  it("adds a new part with its quantity, flagged as manual and audited", async () => {
    const r = await add(admin, "NEW TEST BRACKET", "TST-NEW-001", "pcs", "12");
    expect(r.item.zoho_item_id).toMatch(/^MANUAL-[0-9A-F]{10}$/);
    expect(Number(r.entry.available_quantity)).toBe(12);
    const [it] = await db.super("select item_source, include_in_stock, created_by_name, unit from zoho_items where zoho_item_id=$1", [r.item.zoho_item_id]);
    expect(it).toEqual({ item_source: "manual", include_in_stock: true, created_by_name: "Factory Manager", unit: "pcs" });
    const [log] = await db.as(admin, "select operation, new_quantity from audit_logs where zoho_item_id=$1 and operation='manual_item'", [r.item.zoho_item_id]);
    expect(Number(log.new_quantity)).toBe(12);
  });

  it("refuses duplicates of existing catalogue parts (by name or part code)", async () => {
    const [existing] = await db.super("select item_name, part_code from zoho_items where part_code is not null and item_source='zoho' limit 1");
    await expect(add(admin, existing.item_name.toLowerCase(), null, "pcs", "1")).rejects.toThrow(/already exists/);
    await expect(add(admin, "Something else", existing.part_code, "pcs", "1")).rejects.toThrow(/already exists/);
  });

  it("validates name, unit and quantity", async () => {
    await expect(add(admin, "X", null, "pcs", "1")).rejects.toThrow(/part name/);
    await expect(add(admin, "Valid name", null, "", "1")).rejects.toThrow(/unit/);
    await expect(add(admin, "Valid name", null, "pcs", "-3")).rejects.toThrow(/negative/);
  });

  it("customers cannot add items; operators only on today's draft", async () => {
    await expect(add(customer, "Customer item", null, "pcs", "1")).rejects.toThrow(/permission/);
    await expect(add(op1, "Operator item", null, "pcs", "1")).rejects.toThrow(/only edit the current update/);
  });
});

describe("Admin permanent delete", () => {
  it("deletes a single line from a published report; customer no longer sees it; one audit line kept", async () => {
    const [d] = await db.super("select id, published_item_count from daily_reports where report_date = factory_today() + 41");
    const [line] = await db.super("select zoho_item_id, available_quantity from daily_stock_entries where report_id=$1 limit 1", [d.id]);
    await expect(db.as(op1, "select public.admin_delete_entry($1,$2,'operator tries')", [d.id, line.zoho_item_id])).rejects.toThrow(/permission/);
    await expect(db.as(admin, "select public.admin_delete_entry($1,$2,'no')", [d.id, line.zoho_item_id])).rejects.toThrow(/reason/);
    await db.as(admin, "select public.admin_delete_entry($1,$2,'Entered by mistake')", [d.id, line.zoho_item_id]);
    const rows = await db.as(customer, "select zoho_item_id from public.published_report_stock(factory_today() + 41)");
    expect(rows.map((r: any) => r.zoho_item_id)).not.toContain(line.zoho_item_id);
    const [after] = await db.super("select published_item_count from daily_reports where id=$1", [d.id]);
    expect(after.published_item_count).toBe(d.published_item_count - 1);
    const [log] = await db.as(admin, "select * from audit_logs where action='entry_deleted' and zoho_item_id=$1", [line.zoho_item_id]);
    expect(Number(log.old_quantity)).toBe(Number(line.available_quantity));
    expect(log.details.reason).toBe("Entered by mistake");
    expect(log.actor_name).toBe("Factory Manager");
  });

  it("deletes a whole published report (lines + amendments); audit history survives; today can be restarted", async () => {
    const [t] = await db.super("select id from daily_reports where report_date = factory_today()");
    const before = await db.super("select count(*)::int n from audit_logs where report_id=$1", [t.id]);
    await expect(db.as(customer, "select public.admin_delete_report($1,'customer tries')", [t.id])).rejects.toThrow(/permission/);
    const [res] = await db.as(admin, "select public.admin_delete_report($1,'Test report before go-live') r", [t.id]);
    expect(res.r.lines_deleted).toBe(235);
    expect(await db.super("select 1 from daily_reports where id=$1", [t.id])).toHaveLength(0);
    expect(await db.super("select 1 from daily_stock_entries where report_id=$1", [t.id])).toHaveLength(0);
    expect(await db.super("select 1 from report_amendments where report_id=$1", [t.id])).toHaveLength(0);
    const afterLogs = await db.super("select count(*)::int n from audit_logs where report_id=$1", [t.id]);
    expect(afterLogs[0].n).toBe(before[0].n + 1);
    expect(await db.as(customer, "select * from public.published_report_stock(factory_today())")).toHaveLength(0);
    const [fresh] = await db.as(op1, "select * from public.get_or_create_today_report()");
    expect(fresh.status).toBe("draft");
    expect(fresh.id).not.toBe(t.id);
  });

  it("deletes a manually added part with its lines; Zoho parts cannot be deleted", async () => {
    const [m] = await db.super("select zoho_item_id from zoho_items where item_source='manual' limit 1");
    const [usage] = await db.as(admin, "select public.manual_item_usage($1) n", [m.zoho_item_id]);
    expect(usage.n).toBe(1);
    const [res] = await db.as(admin, "select public.admin_delete_manual_item($1,'Duplicate of a Zoho part') r", [m.zoho_item_id]);
    expect(res.r.lines_deleted).toBe(1);
    expect(await db.super("select 1 from zoho_items where zoho_item_id=$1", [m.zoho_item_id])).toHaveLength(0);
    const [z] = await db.super("select zoho_item_id from zoho_items where item_source='zoho' limit 1");
    await expect(db.as(admin, "select public.admin_delete_manual_item($1,'trying zoho item')", [z.zoho_item_id])).rejects.toThrow(/Only manually added/);
  });

  it("outside these functions everything stays protected, and the audit log can never be deleted", async () => {
    const [d] = await db.super("select id from daily_reports where report_date = factory_today() + 41");
    const [line] = await db.super("select zoho_item_id from daily_stock_entries where report_id=$1 limit 1", [d.id]);
    await db.as(admin, "select public.amend_entry($1,$2,4,'recount for protection test')", [d.id, line.zoho_item_id]);
    expect((await db.super("select count(*)::int n from report_amendments"))[0].n).toBeGreaterThan(0);
    await expect(db.super("delete from daily_stock_entries")).rejects.toThrow(/cannot be deleted/);
    await expect(db.super("delete from daily_reports where status <> 'draft'")).rejects.toThrow(/cannot be deleted/);
    await expect(db.super("delete from report_amendments")).rejects.toThrow(/append-only/);
    await expect(db.super("delete from audit_logs")).rejects.toThrow(/append-only/);
    await expect(db.as(admin, "delete from daily_reports returning id")).rejects.toThrow(/permission denied/);
  });
});

describe("Admin deletes users", () => {
  it("refuses users with stock history, self-deletion and non-admins", async () => {
    await expect(db.as(admin, "select public.admin_delete_profile($1)", [op1])).rejects.toThrow(/stock history/);
    await expect(db.as(admin, "select public.admin_delete_profile($1)", [admin])).rejects.toThrow(/your own account/);
    await expect(db.as(op2, "select public.admin_delete_profile($1)", [customer])).rejects.toThrow(/permission/);
  });

  it("deletes a user without stock history; their audit lines survive with their name", async () => {
    const tmp = await createUser(db, "temp@apt.test", "Temp Viewer", "customer", null);
    await db.super("insert into audit_logs(actor_id, actor_name, action, entity_type) values ($1,'Temp Viewer','test','x')", [tmp]);
    const [h] = await db.as(admin, "select public.admin_user_history($1) h", [tmp]);
    expect(h.h.can_delete).toBe(true);
    await db.as(admin, "select public.admin_delete_profile($1)", [tmp]);
    expect(await db.super("select 1 from profiles where id=$1", [tmp])).toHaveLength(0);
    const [kept] = await db.super("select actor_name from audit_logs where actor_id=$1 and action='test'", [tmp]);
    expect(kept.actor_name).toBe("Temp Viewer");
    const [log] = await db.as(admin, "select details from audit_logs where action='user_deleted' and entity_id=$1", [tmp]);
    expect(log.details.email).toBe("temp@apt.test");
  });
});

describe("Fresh-start reset script", () => {
  it("wipes reports, lines, amendments and audit log; keeps catalogue and users", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const [before] = await db.super("select (select count(*) from zoho_items)::int items, (select count(*) from profiles)::int users");
    await db.super(readFileSync(join(__dirname, "..", "..", "supabase", "reset_fresh_start.sql"), "utf8"));
    const [after] = await db.super(`select (select count(*) from daily_reports)::int reports, (select count(*) from daily_stock_entries)::int lines,
      (select count(*) from report_amendments)::int amendments, (select count(*) from audit_logs)::int audit,
      (select count(*) from zoho_items)::int items, (select count(*) from profiles)::int users`);
    expect(after).toEqual({ reports: 0, lines: 0, amendments: 0, audit: 1, items: before.items, users: before.users });
    // protections are back on afterwards
    await expect(db.super("delete from audit_logs")).rejects.toThrow(/append-only/);
    // and now former operators can be deleted
    const [h] = await db.as(admin, "select public.admin_user_history($1) h", [op2]);
    expect(h.h.can_delete).toBe(true);
  });
});

describe("Hourly updates (0009)", () => {
  const D = "factory_today() + 60";
  let src: any, next: any;

  it("entry is closed outside the admin-set hours; admin can change hours, operators cannot", async () => {
    const [{ h }] = await db.super("select extract(hour from now() at time zone factory_timezone())::int h");
    // close entry for the current hour
    const open = h < 23 ? h + 1 : 0, close = h < 23 ? 24 : h;
    await db.as(admin, "select public.admin_set_entry_hours($1,$2,1)", [open, close]);
    await expect(db.as(op1, "select * from public.get_or_create_today_report()")).rejects.toThrow(/entry is closed/i);
    await expect(db.as(op1, "select public.admin_set_entry_hours(0,24,1)")).rejects.toThrow(/permission/);
    await expect(db.as(admin, "select public.admin_set_entry_hours(10,9,1)")).rejects.toThrow(/Invalid hours/);
    await db.as(admin, "select public.admin_set_entry_hours(0,24,1)");
    const [s] = await db.as(op1, "select public.portal_summary() s");
    expect(s.s.current_slot_hour).toBe(h);
    const [log] = await db.as(admin, "select details from audit_logs where action='settings_changed' order by id desc limit 1");
    expect(log.details.new).toEqual({ open: 0, close: 24, interval: 1 });
  });

  it("a new update carries forward the latest published update of the same day, keeping original times, without audit noise", async () => {
    [src] = await db.super(`select * from public.ensure_update(${D}, 9::smallint, $1)`, [op1]);
    await db.super(`insert into daily_stock_entries(report_id, zoho_item_id, available_quantity, unit_snapshot, updated_by)
                    select $1, zoho_item_id, 50, unit, $2 from zoho_items where unit is not null and item_source='zoho' order by zoho_item_id limit 4`, [src.id, op1]);
    const [v] = await db.super("select version from daily_reports where id=$1", [src.id]);
    await db.as(admin, "select * from public.submit_report($1,$2)", [src.id, v.version]);
    const srcEntries = await db.super("select zoho_item_id, value_updated_at from daily_stock_entries where report_id=$1 order by zoho_item_id", [src.id]);

    await new Promise((r) => setTimeout(r, 20));
    [next] = await db.super(`select * from public.ensure_update(${D}, 10::smallint, $1)`, [op2]);
    const carried = await db.super("select zoho_item_id, value_updated_at, carried_from_report_id, available_quantity from daily_stock_entries where report_id=$1 order by zoho_item_id", [next.id]);
    expect(carried).toHaveLength(4);
    carried.forEach((c: any, i: number) => {
      expect(c.carried_from_report_id).toBe(src.id);
      expect(c.value_updated_at.getTime()).toBe(srcEntries[i].value_updated_at.getTime());
      expect(Number(c.available_quantity)).toBe(50);
    });
    const [noise] = await db.super("select count(*)::int n from audit_logs where report_id=$1 and operation='draft_entry'", [next.id]);
    expect(noise.n).toBe(0);
    const [created] = await db.super("select details from audit_logs where report_id=$1 and action='report_created'", [next.id]);
    expect(created.details.carried_forward).toBe(4);
  });

  it("changing a carried quantity marks it as changed now; untouched parts keep their old time for the customer", async () => {
    const rows = await db.super("select zoho_item_id, revision from daily_stock_entries where report_id=$1 order by zoho_item_id", [next.id]);
    reportId = next.id;
    const res = await rpcSave(admin, [{ zoho_item_id: rows[0].zoho_item_id, quantity: "45", expected_revision: rows[0].revision }]);
    expect(res.saved).toBe(1);
    const changed = res.entries.find((e: any) => e.zoho_item_id === rows[0].zoho_item_id);
    expect(changed.carried).toBe(false);
    expect(res.entries.filter((e: any) => e.carried)).toHaveLength(3);
    const [v] = await db.super("select version from daily_reports where id=$1", [next.id]);
    await db.as(admin, "select * from public.submit_report($1,$2)", [next.id, v.version]);
    const stock = await db.as(customer, "select * from public.published_update_stock($1) order by zoho_item_id", [next.id]);
    const [srcTime] = await db.super("select value_updated_at from daily_stock_entries where report_id=$1 and zoho_item_id=$2", [src.id, rows[1].zoho_item_id]);
    expect(Number(stock[0].available_quantity)).toBe(45);
    expect(stock[0].updated_at.getTime()).toBeGreaterThan(srcTime.value_updated_at.getTime());
    expect(stock[1].updated_at.getTime()).toBe(srcTime.value_updated_at.getTime());
    // latest-of-date helper returns the 10:00 update; history lists both hours
    const [byDate] = await db.as(customer, `select available_quantity from public.published_report_stock(${D}) where zoho_item_id=$1`, [rows[0].zoho_item_id]);
    expect(Number(byDate.available_quantity)).toBe(45);
    const list = await db.as(customer, `select slot_hour from public.published_reports() where report_date = ${D}`);
    expect(list.map((r: any) => r.slot_hour)).toEqual([10, 9]);
    const hist = await db.as(customer, `select slot_hour, available_quantity from public.published_item_history($1) where report_date = ${D}`, [rows[0].zoho_item_id]);
    expect(hist.map((x: any) => [x.slot_hour, Number(x.available_quantity)])).toEqual([[10, 45], [9, 50]]);
  });

  it("the first update of a new day starts empty (no carry-over from yesterday)", async () => {
    const [first] = await db.super(`select * from public.ensure_update(${D} + 1, 8::smallint, $1)`, [op1]);
    expect(await db.super("select 1 from daily_stock_entries where report_id=$1", [first.id])).toHaveLength(0);
  });

  it("operators cannot edit an update whose hour is not open now", async () => {
    const [old] = await db.super(`select * from public.ensure_update(${D}, 11::smallint, $1)`, [op1]);
    reportId = old.id;
    await expect(rpcSave(op1, [{ zoho_item_id: "x", quantity: "1", expected_revision: 0 }])).rejects.toThrow(/only edit the current update/);
    await expect(db.as(op1, "select ensure_update(current_date, 1::smallint, $1)", [op1])).rejects.toThrow(/permission denied/);
  });
});

describe("Quick entry — live stock counts (0010)", () => {
  let part: string, part2: string;
  const rec = (uid: string, item: string, qty: string, seen: number | null = null, force = false) =>
    db.as(uid, "select public.record_count($1,$2,$3,$4) r", [item, qty, seen, force]).then((x) => x[0].r);
  const asMaint = async (sql: string, params: unknown[] = []) => {
    await db.super("begin"); await db.super("select set_config('app.operation','maintenance',true)");
    await db.super(sql, params); await db.super("commit");
  };

  beforeAll(async () => {
    const rows = await db.super("select zoho_item_id from zoho_items where unit is not null and item_source='zoho' and include_in_stock order by zoho_item_id limit 2");
    part = rows[0].zoho_item_id; part2 = rows[1].zoho_item_id;
  });

  it("an operator's count is visible to the customer immediately, without staff identities", async () => {
    const r = await rec(op1, part, "1240");
    expect(r.status).toBe("saved");
    const rows = await db.as(customer, "select * from public.customer_stock() where zoho_item_id=$1", [part]);
    expect(Number(rows[0].quantity)).toBe(1240);
    expect(rows[0].counted_today).toBe(true);
    expect(Object.keys(rows[0]).some((k) => /by|user|name_by/.test(k))).toBe(false);
    const [board] = await db.as(op2, "select * from public.stock_board() where zoho_item_id=$1", [part]);
    expect(board.counted_by_name).toBe("Operator One");
    const [log] = await db.as(admin, "select * from audit_logs where operation='stock_count' and zoho_item_id=$1 order by id desc limit 1", [part]);
    expect(Number(log.new_quantity)).toBe(1240);
    expect(log.actor_name).toBe("Operator One");
  });

  it("validates quantities and parts; zero is accepted", async () => {
    expect((await rec(op1, part2, "0")).status).toBe("saved");
    await expect(rec(op1, part2, "-1")).rejects.toThrow(/negative/);
    await expect(rec(op1, part2, "abc")).rejects.toThrow(/valid number/);
    await db.super("insert into zoho_items(zoho_item_id,item_name,unit,unit_needs_review,product_type,zoho_status) values ('NOUNIT-1','No unit part',null,true,'goods','Active')");
    await expect(rec(op1, "NOUNIT-1", "5")).rejects.toThrow(/no unit/);
    await expect(rec(op1, "SVC-1", "5")).rejects.toThrow(/not in the stock catalogue/);
  });

  it("asks for confirmation if someone else counted the same part in the last 10 minutes", async () => {
    const first = await rec(op2, part, "1250");
    expect(first.status).toBe("confirm");
    expect(first.latest.counted_by_name).toBe("Operator One");
    expect(Number(first.latest.quantity)).toBe(1240);
    const seen = await rec(op2, part, "1250", first.latest.id);
    expect(seen.status).toBe("saved");
    const forced = await rec(op1, part, "1260", null, true);
    expect(forced.status).toBe("saved");
    const [cur] = await db.as(customer, "select quantity from public.customer_stock() where zoho_item_id=$1", [part]);
    expect(Number(cur.quantity)).toBe(1260);
  });

  it("operators correct their own entry within 10 minutes only; admin amends with a reason", async () => {
    const r = await rec(op1, part2, "15", null, true);
    const id = r.count.id;
    await expect(db.as(op2, "select public.correct_count($1,'16')", [id])).rejects.toThrow(/own entry within 10 minutes/);
    await db.as(op1, "select public.correct_count($1,'16')", [id]);
    const [c1] = await db.super("select quantity, correction_count from stock_counts where id=$1", [id]);
    expect([Number(c1.quantity), c1.correction_count]).toEqual([16, 1]);
    await asMaint("update stock_counts set created_at = now() - interval '11 minutes' where id=$1", [id]);
    await expect(db.as(op1, "select public.correct_count($1,'17')", [id])).rejects.toThrow(/own entry within 10 minutes/);
    await expect(db.as(admin, "select public.correct_count($1,'17')", [id])).rejects.toThrow(/reason/);
    await db.as(admin, "select public.correct_count($1,'17','Recount by supervisor')", [id]);
    const ops = await db.as(admin, "select operation, old_quantity, new_quantity, details from audit_logs where entity_type='stock_count' and entity_id=$1 order by id", [String(id)]);
    expect(ops.map((o: any) => o.operation)).toEqual(["stock_count", "count_correction", "amendment"]);
    expect(Number(ops[2].old_quantity)).toBe(16);
    expect(ops[2].details.reason).toBe("Recount by supervisor");
  });

  it("customers cannot write or read raw counts; nobody can edit counts outside the functions", async () => {
    await expect(rec(customer, part, "1")).rejects.toThrow(/permission/);
    expect(await db.as(customer, "select * from stock_counts")).toHaveLength(0);
    await expect(db.as(customer, "select public.counts_on_day()")).rejects.toThrow(/permission/);
    await expect(db.as(op1, "update stock_counts set quantity = 1")).rejects.toThrow(/permission denied/);
    await expect(db.super("update stock_counts set quantity = 1")).rejects.toThrow(/only be changed through the portal/);
    await expect(db.super("delete from stock_counts")).rejects.toThrow(/only be changed through the portal/);
  });

  it("stock 'as of' a time uses the count valid then; old counts are flagged as not today", async () => {
    const [old] = await db.super("select id from stock_counts where zoho_item_id=$1 order by counted_at, id limit 1", [part]);
    await asMaint("update stock_counts set counted_at = now() - interval '2 days' where id=$1", [old.id]);
    const [then] = await db.as(customer, "select quantity, counted_today from public.customer_stock(now() - interval '1 day') where zoho_item_id=$1", [part]);
    expect(Number(then.quantity)).toBe(1240);
    expect(then.counted_today).toBe(false);
    const [only] = await db.super("select id from stock_counts where zoho_item_id=$1 order by id desc limit 1", [part2]);
    await asMaint("update stock_counts set counted_at = now() - interval '1 day' where zoho_item_id=$1", [part2]);
    const [stale] = await db.as(customer, "select counted_today from public.customer_stock() where zoho_item_id=$1", [part2]);
    expect(stale.counted_today).toBe(false);
    expect(only.id).toBeDefined();
    const hist = await db.as(customer, "select * from public.count_history($1)", [part]);
    expect(hist.length).toBeGreaterThanOrEqual(3);
    expect(Object.keys(hist[0]).sort()).toEqual(["corrected", "counted_at", "quantity", "unit"]);
  });

  it("admin can delete a count (audited); a new part can be added with its count", async () => {
    const r = await rec(admin, part2, "99", null, true);
    await db.as(admin, "select public.admin_delete_count($1,'Typed into wrong part')", [r.count.id]);
    expect(await db.super("select 1 from stock_counts where id=$1", [r.count.id])).toHaveLength(0);
    const [del] = await db.as(admin, "select details from audit_logs where action='count_deleted' and entity_id=$1", [String(r.count.id)]);
    expect(del.details.reason).toBe("Typed into wrong part");

    const [m] = await db.as(op1, "select public.add_manual_item_count('QUICK NEW PART','QN-001','pcs','30') r");
    expect(m.r.status).toBe("saved");
    const [vis] = await db.as(customer, "select quantity from public.customer_stock() where zoho_item_id=$1", [m.r.zoho_item_id]);
    expect(Number(vis.quantity)).toBe(30);
    await expect(db.as(op1, "select public.add_manual_item_count('quick new part',null,'pcs','1')")).rejects.toThrow(/already exists/);
    const [del2] = await db.as(admin, "select public.admin_delete_manual_item($1,'Test part only') r", [m.r.zoho_item_id]);
    expect(del2.r.lines_deleted).toBe(1);
  });

  it("summary counts today's coverage; users with counts cannot be deleted", async () => {
    const [s] = await db.as(op1, "select public.portal_summary() s");
    expect(s.s.parts_counted_today).toBeGreaterThanOrEqual(1);
    expect(s.s.entry_open_hour).toBeDefined();
    const [h] = await db.as(admin, "select public.admin_user_history($1) h", [op1]);
    expect(h.h.can_delete).toBe(false);
  });
});

describe("Packing & dispatch (0011)", () => {
  let part: string, part2: string, dispatchId: number, codes: string[] = [];
  let pOp1: string, pOp2: string, pAdmin: string;
  const pack = (uid: string, item: string, qtys: unknown[], who = [pOp1, pOp2, pAdmin]) =>
    db.as(uid, "select * from public.create_packets($1,$2::jsonb,$3,$4,$5,$6,$7)", [item, JSON.stringify(qtys), "B4", "2", who[0], who[1], who[2]]);

  beforeAll(async () => {
    const rows = await db.super("select zoho_item_id from zoho_items where unit is not null and item_source='zoho' and include_in_stock order by zoho_item_id offset 5 limit 2");
    part = rows[0].zoho_item_id; part2 = rows[1].zoho_item_id;
    const people = await db.super("select id, profile_id from packing_people");
    const pid = (u: string) => people.find((x: any) => x.profile_id === u).id;
    pOp1 = pid(op1); pOp2 = pid(op2); pAdmin = pid(admin);
  });

  it("staff list holds logins automatically (not customers)", async () => {
    const staff = await db.as(op1, "select * from public.packing_staff()");
    expect(staff.map((s: any) => s.id)).toEqual(expect.arrayContaining([pOp1, pOp2, pAdmin]));
    expect(staff.map((s: any) => s.display_name)).not.toContain("Customer Buyer");
    expect(staff.find((s: any) => s.id === pOp1).has_login).toBe(true);
    await expect(db.as(customer, "select * from public.packing_staff()")).rejects.toThrow(/permission/);
  });

  it("packs packets with codes, people and a short last packet; audited", async () => {
    const pk = await pack(op1, part, [1000, 1000, 1000, "770"]);
    expect(pk).toHaveLength(4);
    codes = pk.map((p: any) => p.code);
    codes.forEach((c) => expect(c).toMatch(/^PKT-\d{6}$/));
    expect(pk.map((p: any) => Number(p.quantity))).toEqual([1000, 1000, 1000, 770]);
    expect(pk[0]).toMatchObject({ packer_name: "Operator One", qc_checker_name: "Operator Two", qc_inspector_name: "Factory Manager", batch_no: "B4", cavity: "2", status: "in_stock", recorded_by_name: "Operator One" });
    const [log] = await db.as(admin, "select * from audit_logs where action='packets_packed' order by id desc limit 1");
    expect(Number(log.new_quantity)).toBe(3770);
    expect(log.details.codes).toEqual(codes);
    const [sum] = await db.as(op2, "select * from public.packed_stock_summary() where zoho_item_id=$1", [part]);
    expect([Number(sum.packets), Number(sum.quantity)]).toEqual([4, 3770]);
  });

  it("validates packing input and permissions", async () => {
    await expect(pack(op1, part, [])).rejects.toThrow(/between 1 and 500/);
    await expect(pack(op1, part, [0])).rejects.toThrow(/more than 0/);
    await expect(pack(op1, part, [-5])).rejects.toThrow(/negative/);
    await expect(pack(op1, part, [10], [customer, pOp2, pAdmin])).rejects.toThrow(/who packed/);
    await expect(pack(op1, "SVC-1", [10])).rejects.toThrow(/not in the stock catalogue/);
    await expect(pack(customer, part, [10])).rejects.toThrow(/permission/);
    expect(await db.as(customer, "select * from packets")).toHaveLength(0);
    await expect(db.super("update packets set quantity = 1")).rejects.toThrow(/only be changed through the portal/);
  });

  it("scanning builds a dispatch; wrong scans are refused with a clear reason", async () => {
    const [d] = await db.as(op2, "select * from public.save_dispatch(null,'M/s. SUPRAJIT ENGINEERING LTD','103200009',null,null,null)");
    dispatchId = d.id;
    expect(d.code).toMatch(/^DSP-\d{5}$/);
    const qrText = `https://apt-stock.netlify.app/p/${codes[0]}\nAPT | X | Y\nQTY 1000 | PKD 28.11.2026\nQC A/B`;
    const [r1] = await db.as(op2, "select public.dispatch_add_packet($1,$2) r", [dispatchId, qrText]);
    expect(r1.r.code).toBe(codes[0]);
    await db.as(op2, "select public.dispatch_add_packet($1,$2)", [dispatchId, codes[1].toLowerCase()]);
    await expect(db.as(op2, "select public.dispatch_add_packet($1,$2)", [dispatchId, codes[0]])).rejects.toThrow(/already in this dispatch/);
    await expect(db.as(op2, "select public.dispatch_add_packet($1,'hello')", [dispatchId])).rejects.toThrow(/Not a packet code/);
    await expect(db.as(op2, "select public.dispatch_add_packet($1,'PKT-999999')", [dispatchId])).rejects.toThrow(/does not exist/);
    const [d2] = await db.as(op1, "select * from public.save_dispatch(null,'Other Customer',null,null,null,null)");
    await expect(db.as(op1, "select public.dispatch_add_packet($1,$2)", [d2.id, codes[1]])).rejects.toThrow(/another open dispatch/);
    await db.as(op1, "select public.void_packet($1,'Damaged packet')", [codes[3]]);
    await expect(db.as(op2, "select public.dispatch_add_packet($1,$2)", [dispatchId, codes[3]])).rejects.toThrow(/voided/);
    await db.as(op2, "select public.dispatch_add_packet($1,$2)", [dispatchId, codes[2]]);
    await db.as(op2, "select public.dispatch_remove_packet($1,$2)", [dispatchId, codes[2]]);
    const inD = await db.super("select code from packets where dispatch_id=$1 order by id", [dispatchId]);
    expect(inD.map((x: any) => x.code)).toEqual([codes[0], codes[1]]);
  });

  it("invoice number can be added later; finishing moves packets out of stock", async () => {
    await expect(db.as(op1, "select public.finish_dispatch($1)", [(await db.super("select id from dispatches where customer_name='Other Customer'"))[0].id])).rejects.toThrow(/at least one packet/);
    await db.as(op2, "select * from public.save_dispatch($1,'M/s. SUPRAJIT ENGINEERING LTD','103200009','2425 / 0187','2026-11-29',null)", [dispatchId]);
    const [fin] = await db.as(op2, "select * from public.finish_dispatch($1)", [dispatchId]);
    expect(fin).toMatchObject({ status: "dispatched", invoice_number: "2425 / 0187", dispatched_by_name: "Operator Two" });
    const st = await db.super("select code, status from packets where code = any($1) order by id", [codes]);
    expect(st.map((x: any) => x.status)).toEqual(["dispatched", "dispatched", "in_stock", "void"]);
    const [sum] = await db.as(op2, "select * from public.packed_stock_summary() where zoho_item_id=$1", [part]);
    expect([Number(sum.packets), Number(sum.quantity)]).toEqual([1, 1000]);
    await expect(db.as(op2, "select public.dispatch_add_packet($1,$2)", [dispatchId, codes[2]])).rejects.toThrow(/already finished/);
    await expect(db.as(op2, "select * from public.save_dispatch($1,'Some Customer','1','2',null,null)", [dispatchId])).rejects.toThrow(/only the administrator/);
    await db.as(admin, "select * from public.save_dispatch($1,'M/s. SUPRAJIT ENGINEERING LTD','103200009','2425 / 0188','2026-11-29',null)", [dispatchId]);
    const [log] = await db.as(admin, "select details from audit_logs where action='dispatch_updated' order by id desc limit 1");
    expect(log.details.previous.invoice).toBe("2425 / 0187");
    expect(log.details.new.invoice).toBe("2425 / 0188");
  });

  it("admin can delete a dispatch (packets back to stock); label settings are admin-only", async () => {
    await expect(db.as(op1, "select public.admin_delete_dispatch($1,'trying it')", [dispatchId])).rejects.toThrow(/permission/);
    const [r] = await db.as(admin, "select public.admin_delete_dispatch($1,'Wrong invoice batch') r", [dispatchId]);
    expect(r.r.packets_returned).toBe(2);
    const back = await db.super("select status, dispatch_id from packets where code = any($1) order by id limit 2", [codes]);
    expect(back.every((b: any) => b.status === "in_stock" && b.dispatch_id === null)).toBe(true);
    await expect(db.as(op1, "select public.admin_set_label_settings('{\"label_site_url\":\"x\"}')")).rejects.toThrow(/permission/);
    await db.as(admin, "select public.admin_set_label_settings('{\"label_site_url\":\"https://apt-stock.netlify.app\"}')");
    const [ls] = await db.as(op1, "select public.label_settings() s");
    expect(ls.s.label_site_url).toBe("https://apt-stock.netlify.app");
    expect(ls.s.label_company_name).toBe("M/s. AXIS PLASTICS TRANSITION");
  });
});

describe("Packing & QC people, more operator logins (0012)", () => {
  it("admin adds people without logins; duplicates skipped; operators cannot", async () => {
    const [r] = await db.as(admin, "select public.admin_add_packing_people($1::jsonb) r", [JSON.stringify(["Ravi Kiran", "  suma   prakash ", "Ravi kiran", "", "Operator One"])]);
    expect(r.r.added).toEqual(["Ravi Kiran", "suma prakash"]);
    expect(r.r.skipped).toEqual(["Ravi kiran", "Operator One"]);
    await expect(db.as(op1, "select public.admin_add_packing_people('[\"X Y\"]')")).rejects.toThrow(/permission/);
    const staff = await db.as(op2, "select * from public.packing_staff()");
    const ravi = staff.find((s: any) => s.display_name === "Ravi Kiran");
    expect(ravi).toMatchObject({ has_login: false, has_photo: false });
  });

  it("people from the list can pack and check; deactivated people disappear and are refused", async () => {
    const [ravi] = await db.super("select id from packing_people where display_name='Ravi Kiran'");
    const [suma] = await db.super("select id from packing_people where display_name='suma prakash'");
    const [item] = await db.super("select zoho_item_id from zoho_items where unit is not null and item_source='zoho' and include_in_stock order by zoho_item_id offset 7 limit 1");
    const [pk] = await db.as(op1, "select * from public.create_packets($1,'[50]'::jsonb,null,null,$2,$3,$2)", [item.zoho_item_id, ravi.id, suma.id]);
    expect(pk).toMatchObject({ packer_name: "Ravi Kiran", qc_checker_name: "suma prakash" });
    const [u] = await db.as(admin, "select * from public.admin_update_packing_person($1,'Suma Prakash','QC Inspector',false,10)", [suma.id]);
    expect(u).toMatchObject({ display_name: "Suma Prakash", designation: "QC Inspector", is_active: false });
    expect((await db.as(op1, "select * from public.packing_staff()")).map((s: any) => s.id)).not.toContain(suma.id);
    await expect(db.as(op1, "select * from public.create_packets($1,'[50]'::jsonb,null,null,$2,$3,$2)", [item.zoho_item_id, ravi.id, suma.id])).rejects.toThrow(/QC checker/);
    await expect(db.as(admin, "select * from public.admin_update_packing_person($1,'Ravi Kiran',null,true,1)", [suma.id])).rejects.toThrow(/already on the list/);
  });

  it("photos are admin-set, staff-readable, validated", async () => {
    const [ravi] = await db.super("select id from packing_people where display_name='Ravi Kiran'");
    await db.as(admin, "select public.admin_set_packing_person_photo($1,'image/jpeg','QUJD')", [ravi.id]);
    const [ph] = await db.as(op1, "select * from public.packing_person_photo($1)", [ravi.id]);
    expect(ph).toMatchObject({ content_type: "image/jpeg", data_base64: "QUJD" });
    await expect(db.as(customer, "select * from public.packing_person_photo($1)", [ravi.id])).rejects.toThrow(/permission/);
    await expect(db.as(admin, "select public.admin_set_packing_person_photo($1,'image/gif','QUJD')", [ravi.id])).rejects.toThrow(/JPEG/);
    await expect(db.as(op1, "select public.admin_set_packing_person_photo($1,'image/jpeg','QUJD')", [ravi.id])).rejects.toThrow(/permission/);
    await expect(db.as(customer, "select * from packing_people")).resolves.toHaveLength(0);
  });

  it("up to 9 stock-operator logins with automatic slots", async () => {
    const ids: string[] = [];
    for (const n of ["Darshan", "Eshwar", "Vishnu Sai Jagadesan"]) {
      const [u] = await db.super("insert into auth.users(id, email) values (gen_random_uuid(), $1) returning id", [`${n.split(" ")[0].toLowerCase()}@apt.test`]);
      const [p] = await db.as(admin, "select * from public.admin_upsert_profile($1,$2,'operator',null,true)", [u.id, n]);
      ids.push(p.id);
      expect(p.operator_slot).toBeGreaterThanOrEqual(3);
    }
    const slots = (await db.super("select operator_slot from profiles where role='operator' and is_active order by operator_slot")).map((r: any) => r.operator_slot);
    expect(new Set(slots).size).toBe(slots.length);
    const names = (await db.super("select display_name from packing_people where profile_id = any($1)", [ids])).map((r: any) => r.display_name);
    expect(names.sort()).toEqual(["Darshan", "Eshwar", "Vishnu Sai Jagadesan"]);
  });
});

describe("Paper records — historical counts (0013)", () => {
  let a: string, b: string;
  beforeAll(async () => {
    const rows = await db.super("select zoho_item_id from zoho_items where unit is not null and item_source='zoho' and include_in_stock order by zoho_item_id offset 20 limit 2");
    a = rows[0].zoho_item_id; b = rows[1].zoho_item_id;
  });
  const paper = (uid: string, at: string, entries: unknown[], note: string | null = "Register p.12") =>
    db.as(uid, "select public.record_paper_counts($1::timestamptz, $2::jsonb, $3) r", [at, JSON.stringify(entries), note]);

  it("records old counts with the paper date; a newer live count stays the current stock", async () => {
    await db.as(op1, "select public.record_count($1,'500',null,false)", [a]);
    const [r] = await paper(op2, "2026-10-01T18:00:00+05:30", [{ zoho_item_id: a, quantity: "1200" }, { zoho_item_id: b, quantity: 75 }]);
    expect(r.r.saved).toBe(2);
    expect(r.r.newer_count_exists).toHaveLength(1);
    const [live] = await db.as(customer, "select * from public.customer_stock() where zoho_item_id=$1", [a]);
    expect(Number(live.quantity)).toBe(500);
    const [old] = await db.as(customer, "select * from public.customer_stock('2026-10-02T00:00:00+05:30') where zoho_item_id=$1", [a]);
    expect(Number(old.quantity)).toBe(1200);
    const day = await db.as(op1, "select * from public.counts_on_day('2026-10-01') where zoho_item_id=$1", [b]);
    expect(day[0]).toMatchObject({ source: "paper", paper_note: "Register p.12", counted_by_name: "Operator Two" });
    const [log] = await db.as(admin, "select * from audit_logs where action='paper_count_recorded' order by id desc limit 1");
    expect(log.details.note).toBe("Register p.12");
  });

  it("refuses future dates, duplicates, bad quantities and customers; nothing partial is saved", async () => {
    const before = (await db.super("select count(*)::int n from stock_counts"))[0].n;
    await expect(paper(op1, "2099-01-01T10:00:00Z", [{ zoho_item_id: a, quantity: 1 }])).rejects.toThrow(/future/);
    await expect(paper(op1, "2026-10-02T10:00:00Z", [{ zoho_item_id: a, quantity: 1 }, { zoho_item_id: a, quantity: 2 }])).rejects.toThrow(/twice/);
    await expect(paper(op1, "2026-10-02T10:00:00Z", [{ zoho_item_id: b, quantity: 3 }, { zoho_item_id: a, quantity: -1 }])).rejects.toThrow(/negative/);
    await expect(paper(op1, "2026-10-02T10:00:00Z", [])).rejects.toThrow(/at least one/);
    await expect(paper(customer, "2026-10-02T10:00:00Z", [{ zoho_item_id: a, quantity: 1 }])).rejects.toThrow(/permission/);
    expect((await db.super("select count(*)::int n from stock_counts"))[0].n).toBe(before);
  });
});
