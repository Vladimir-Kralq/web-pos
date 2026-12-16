// This test owns both loopback servers. No live write path is exercised.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { money } from "../src/lib/terminal.ts";

for (const [s, p, v] of [
  ["0", 2, "0.00"],
  ["75,20", 2, "75.20"],
  ["00135.5", 2, "135.50"],
  ["280", 0, "280"],
  ["0.001", 3, "0.001"],
  ["1.001", 2, null],
  ["-1", 2, null],
  ["1e2", 2, null],
  ["", 2, null],
  ["NaN", 2, null],
])
  assert.equal(money(s, p), v);
const operator = randomUUID(),
  password = randomUUID(),
  sid = randomUUID(),
  register = randomUUID(),
  company = randomUUID();
const native = true; // Native is the only supported transport; --native remains accepted.
const enableOpening = native && process.argv.includes("--opening");
const currency = randomUUID(),
  profileCurrency = "EUR",
  payment = randomUUID();
const itemCode = randomUUID();
const noBarcodeCode = "Код-é-" + randomUUID().slice(0, 5);
const variantCode = noBarcodeCode + "-XL";
const legacyBarcode = "POP1-" + Buffer.from(noBarcodeCode).toString("base64url");
const preferredBarcode = randomUUID();
const barcode = randomUUID();
const csrfToken = randomUUID();
let active = null,
  blocked = false,
  foreignOperator = false,
  foreignProfile = false,
  permitted = true,
  multiple = false,
  writes = 0,
  logouts = 0;
let loginStatus = 0;
let loginRequests = 0;
let openingRejected = false;
let openings = 0;
let generatedItemVisible = true;
let erpOwnedBarcode = "";
let reservedCandidate = "";
let sellByBox = false;
const secondRegister = randomUUID();
const erp = createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  let result;
  const url = new URL(req.url, "http://localhost");
  const method = url.pathname.split("/").pop();
  const doctype = url.searchParams.get("doctype");
  if (method === "login") {
    loginRequests++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const b = JSON.parse(Buffer.concat(chunks));
    if (loginStatus === -1) return res.destroy();
    if (loginStatus) {
      res.statusCode = loginStatus;
    } else if (b.usr === operator && b.pwd === password) {
      res.setHeader("Set-Cookie", "sid=" + sid + "; HttpOnly");
      result = "Logged In";
    } else {
      res.statusCode = 401;
      res.end(JSON.stringify({
        exc_type: "AuthenticationError",
        message: "Invalid login credentials",
      }));
      return;
    }
  } else if (req.headers.cookie !== "sid=" + sid) res.statusCode = 401;
  else if (url.pathname === "/desk") {
    res.setHeader("Content-Type", "text/html");
    res.end(`<script>\nfrappe.csrf_token = "${csrfToken}";\n</script>`);
    return;
  }
  else if (method === "erpnext.selling.page.point_of_sale.point_of_sale.check_opening_entry")
    result = active ? [{ name: active.id, pos_profile: register }]
      : foreignProfile ? [{ name: randomUUID(), pos_profile: secondRegister }] : [];
  else if (method === "erpnext.selling.page.point_of_sale.point_of_sale.create_opening_voucher") {
    assert.equal(enableOpening, true);
    assert.equal(req.method, "POST");
    assert.equal(req.headers["x-frappe-csrf-token"], csrfToken);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    assert.deepEqual(body, {
      pos_profile: register,
      company,
      balance_details: [{ mode_of_payment: payment, opening_amount: "75.20" }],
    });
    if (openingRejected) {
      res.statusCode = 417;
      res.end(JSON.stringify({
        exc_type: "ValidationError",
        _server_messages: JSON.stringify([JSON.stringify({ message: "Missing default account" })]),
      }));
      return;
    }
    openings++;
    active = { id: randomUUID(), started: new Date().toISOString(), amount: "75.20" };
    result = { name: active.id, status: "Open", docstatus: 1, pos_profile: register };
  }
  else if (method === "frappe.client.get_time_zone") result = { time_zone: "Europe/Sofia" };
  else if (method === "erpnext.selling.page.point_of_sale.point_of_sale.get_items") {
    assert.equal(url.searchParams.get("pos_profile"), register);
    const term = url.searchParams.get("search_term");
    if (term === "no-barcode" || term === noBarcodeCode)
      result = { items: generatedItemVisible ? [{ item_code: noBarcodeCode }] : [] };
    else if (term === "variant" || term === variantCode)
      result = { items: [{ item_code: variantCode }] };
    else if (/^(POP1-|0?49)/.test(term) && term !== erpOwnedBarcode)
      result = { items: [] };
    else result = { items: [{ item_code: itemCode }] };
  }
  else if (method === "erpnext.selling.page.point_of_sale.point_of_sale.search_for_serial_or_batch_or_barcode_number") {
    const candidate = url.searchParams.get("search_value");
    if (!reservedCandidate) reservedCandidate = candidate.padStart(13, "0");
    result = candidate.padStart(13, "0") === reservedCandidate ? { barcode: candidate } : {};
  }
  else if (method === "frappe.client.get" && doctype === "User")
    result = { roles: [{ role: "Sales User" }] };
  else if (method === "frappe.client.get" && doctype === "Price List")
    result = { enabled: 1, selling: 1, currency: profileCurrency };
  else if (method === "frappe.client.get" && doctype === "Item") {
    const code = url.searchParams.get("name");
    result = {
      item_code: code,
      item_name: code === itemCode ? "ERP артикул" : "Артикул без код",
      stock_uom: "Nos",
      sales_uom: code === itemCode || (code === noBarcodeCode && sellByBox) ? "Box" : "Nos",
      uoms: [{ uom: "Box", conversion_factor: 2 }],
      disabled: 0,
      is_sales_item: 1,
      barcodes: code === itemCode ? [
        { barcode: preferredBarcode },
        { barcode, uom: "Nos" },
        ...(erpOwnedBarcode ? [{ barcode: erpOwnedBarcode, uom: "Nos" }] : []),
      ] : [],
    };
  }
  else if (method === "frappe.client.get_list" && doctype === "Item Price")
    result = [itemCode, noBarcodeCode, variantCode].map(item_code => ({ item_code, uom: "Nos", currency: profileCurrency, price_list_rate: 12.5 }));
  else if (method === "frappe.client.get_list" && doctype === "UOM")
    result = [{ name: "Nos", must_be_whole_number: 1 }];
  else if (native && method === "frappe.auth.get_logged_user")
    result = operator;
  else if (native && method === "frappe.client.has_permission")
    result = { has_permission: permitted };
  else if (native && method === "frappe.client.get_value") {
    result = {
      User: { enabled: 1, full_name: "Оператор" },
      Company: { default_currency: currency },
      Currency: { symbol: JSON.parse(url.searchParams.get("filters"))?.name === profileCurrency ? "лв" : "¤" },
      "System Settings": { currency_precision: "2" },
      "Mode of Payment": { type: "Cash" },
    }[doctype];
  } else if (
    native &&
    method === "frappe.client.get_list" &&
    doctype === "POS Profile"
  )
    result = [
      { name: register },
      ...(multiple ? [{ name: secondRegister }] : []),
    ];
  else if (
    method === "frappe.client.get" &&
    doctype === "POS Profile"
  )
    result = {
      name: url.searchParams.get("name"),
      company,
      currency: profileCurrency,
      selling_price_list: "Scoped list",
      disabled: 0,
      applicable_for_users: [{ user: operator }],
      payments: [{ mode_of_payment: payment }],
    };
  else if (native && method === "frappe.desk.form.load.getdoctype") {
    res.end(
      JSON.stringify({
        docs: [
          {
            name: "POS Opening Entry Detail",
            fields: [{ fieldname: "opening_amount", fieldtype: "Currency", options: "currency" }],
          },
        ],
      }),
    );
    return;
  } else if (
    native &&
    method === "frappe.client.get_list" &&
    doctype === "POS Opening Entry"
  )
    result =
      active || blocked || foreignOperator || foreignProfile
        ? [
            {
              name: active?.id ?? randomUUID(),
              pos_profile: foreignProfile ? secondRegister : register,
              user: blocked || foreignOperator ? randomUUID() : operator,
            },
          ]
        : [];
  else if (
    native &&
    method === "frappe.client.get" &&
    doctype === "POS Opening Entry"
  )
    result = {
      name: active.id,
      user: operator,
      pos_profile: register,
      status: "Open",
      docstatus: 1,
      period_start_date: active.started,
      balance_details: [
        { mode_of_payment: payment, opening_amount: active.amount },
      ],
    };
  else if (method === "logout") {
    logouts++;
    result = true;
  } else {
    writes++;
    res.statusCode = 405;
  }
  res.end(JSON.stringify({ message: result }));
});
erp.listen(0, "127.0.0.1");
await once(erp, "listening");
const portProbe = createServer();
portProbe.listen(0, "127.0.0.1");
await once(portProbe, "listening");
const port = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
const origin = "http://127.0.0.1:" + port;
const barcodeDb = ".next/barcode-check/" + randomUUID() + ".sqlite";
await mkdir(".next", { recursive: true });
await writeFile(
  ".next/check-tsconfig.json",
  JSON.stringify({ extends: "../tsconfig.json" }),
);
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "dev",
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  {
    env: {
      ...process.env,
      NODE_ENV: "development",
      ERPNEXT_BASE_URL: "http://127.0.0.1:" + erp.address().port,
      NOTA_APP_ORIGIN: native ? "" : origin,
      NOTA_DIRECTORY_TOKEN: randomUUID(),
      NOTA_BARCODE_DB: barcodeDb,
      NOTA_ENABLE_SHIFT_OPENING: String(enableOpening),
      NOTA_ENABLE_SHIFT_CLOSING: "false",
      NOTA_INSPECTION_TOKEN: "",
      NEXT_TELEMETRY_DISABLED: "1",
      NOTA_ISOLATED_CHECK: "1",
    },
    stdio: ["ignore", "ignore", "inherit"],
    windowsHide: true,
  },
);
let cookie = "";
const get = (path) =>
  fetch(origin + path, { headers: { Cookie: cookie }, redirect: "manual" });
const post = (data, extra = {}) =>
  fetch(origin + "/api/terminal", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-Nota-Request": "1",
      Cookie: cookie,
      ...extra,
    },
    body: JSON.stringify(data),
  });
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error("Local Next server stopped");
    try {
      if ((await get("/")).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(300);
  }
  assert.ok(ready);
  assert.equal((await get("/api/terminal")).status, 401);
  assert.equal((await get("/api/terminal?q=erp")).status, 401);
  const credentials = { action: "login", user: operator, password };
  assert.equal(
    (await post(credentials, { Origin: "https://invalid.example" })).status,
    403,
  );
  assert.equal(
    (await post(credentials, { "X-Nota-Request": "" })).status,
    403,
  );
  assert.equal((await post({ ...credentials, password: "" })).status, 400);
  assert.equal(
    (await post({ ...credentials, password: randomUUID() })).status,
    401,
  );
  for (const status of [-1, 500, 401, 403, 429, 503, 500]) {
    loginStatus = status;
    const response = await post(credentials);
    assert.equal(response.status, status === 429 ? 429 : 503);
    if (status === 429)
      assert.equal((await response.json()).error, "Твърде много опити. Изчакайте и опитайте отново.");
  }
  loginStatus = 0;
  permitted = false;
  for (let i = 0; i < 7; i++)
    assert.equal((await post(credentials)).status, 403);
  permitted = true;
  const auth = await post(credentials);
  assert.equal(auth.status, 200);
  const header = auth.headers
    .getSetCookie()
    .find((v) => v.startsWith("nota-pos=") && !v.startsWith("nota-pos=;"));
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=strict/i);
  assert.ok(!header.includes(sid));
  cookie = header.split(";")[0];
  const flow = await auth.json();
  assert.equal(flow.till.name, register);
  if (native) assert.equal(flow.till.symbol, "лв");
  assert.equal(flow.till.shift, null);
  assert.equal(flow.presets.join(","), "0.00,50.00,100.00,200.00");
  assert.equal(
    (await post({ action: "open", confirm: "yes", register, amount: "1.001" })).status,
    400,
  );
  assert.equal((await get("/api/terminal?q=erp")).status, 409);
  if (enableOpening) {
    openingRejected = true;
    const rejected = await post({ action: "open", confirm: "yes", register, amount: "75.20" });
    assert.equal(rejected.status, 422);
    assert.equal((await rejected.json()).error, "Записът не е приет. Проверете сумите и задължителните полета.");
    assert.ok(!(await (await get("/pos")).text()).includes('aria-label="Баркод"'));
    openingRejected = false;
  } else {
    assert.equal((await post({ action: "open", confirm: "yes", register, amount: "75.20" })).status, 503);
  }
  {
    blocked = true;
    assert.equal(
      (await post({ action: "open", confirm: "yes", register, amount: "0" })).status,
      409,
    );
    blocked = false;
    foreignOperator = true;
    assert.equal((await (await get("/api/terminal")).json()).till.blocked, true);
    assert.equal((await post({ action: "open", confirm: "yes", register, amount: "50.00" })).status, 409);
    foreignOperator = false;
  }
  foreignProfile = true;
  assert.equal((await (await get("/api/terminal")).json()).till.blocked, true);
  assert.equal((await post({ action: "open", confirm: "yes", register, amount: "100.00" })).status, 409);
  foreignProfile = false;
  if (enableOpening) {
    const opened = await post({ action: "open", confirm: "yes", register, amount: "75.20" });
    assert.equal(opened.status, 200);
    assert.deepEqual((await opened.json()).till.shift, active);
    assert.equal((await post({ action: "open", confirm: "yes", register, amount: "75.20" })).status, 200);
    assert.equal(openings, 1);
  } else {
    active = { id: randomUUID(), started: new Date().toISOString(), amount: "75.20" };
  }
  assert.deepEqual(
    (await (await get("/api/terminal")).json()).till.shift,
    active,
  );
  const shell = await (await get("/pos")).text();
  assert.ok(shell.includes('aria-label="Баркод"'));
  assert.ok(shell.includes(active.id) && shell.includes(native ? "Касиер" : "Управител"));
  assert.ok(/Sales User|Sales Manager|Stock User/.test(shell), "Actual ERPNext roles are displayed");
  assert.equal((await get("/api/terminal?view=history&register=unauthorized")).status, 403);
  assert.equal((await post({action:"close", register, opening_id:active.id, amounts:"{}"})).status,400);
  assert.equal((await get("/api/terminal?q=erp&shift=expired")).status, 409);
  const lookup = await get("/api/terminal?barcode=" + barcode + "&shift=" + active.id);
  assert.equal(lookup.status, 200);
  const scanned = (await lookup.json()).item;
  assert.equal(scanned.priceCents, 1250);
  assert.equal(scanned.barcode, barcode);
  assert.equal(scanned.unit, "Nos");
  const draftLines = [{product:scanned,quantity:1}];
  assert.equal((await post({action:'draft',register,shift:active.id,lines:JSON.stringify(draftLines)})).status,200);
  const restoredDraft = await (await get('/api/terminal?'+new URLSearchParams({view:'draft',register,shift:active.id}))).json();
  assert.deepEqual(restoredDraft.lines,draftLines);
  assert.equal((await get('/api/terminal?'+new URLSearchParams({view:'draft',register,shift:'foreign-shift'}))).status,409);
  assert.equal((await post({action:'draft',register,shift:active.id,lines:JSON.stringify([{product:scanned,quantity:-1}])})).status,400);
  assert.equal((await post({action:'draft',register,shift:active.id,lines:'[]'})).status,200);
  assert.deepEqual((await (await get('/api/terminal?'+new URLSearchParams({view:'draft',register,shift:active.id}))).json()).lines,[]);
  const draftRevision=Date.now()+1000;
  assert.equal((await post({action:'draft',register,shift:active.id,lines:JSON.stringify(draftLines),revision:String(draftRevision)})).status,200);
  assert.equal((await post({action:'draft',register,shift:active.id,lines:'[]',revision:String(draftRevision+1)})).status,200);
  assert.equal((await post({action:'draft',register,shift:active.id,lines:JSON.stringify(draftLines),revision:String(draftRevision)})).status,200);
  assert.deepEqual((await (await get('/api/terminal?'+new URLSearchParams({view:'draft',register,shift:active.id}))).json()).lines,[]);


  const manual = (await (await get("/api/terminal?q=erp&shift=" + active.id)).json()).items[0];
  assert.equal(manual.code, itemCode);
  assert.equal(manual.barcode, preferredBarcode);
  assert.equal(manual.unit, "Nos");
  const [noBarcode, repeat] = await Promise.all(Array.from({ length: 2 }, async () =>
    (await (await get("/api/terminal?q=no-barcode&shift=" + active.id)).json()).items[0],
  ));
  const generatedBarcode = noBarcode.barcode;
  assert.equal(repeat.barcode, generatedBarcode);
  assert.match(generatedBarcode, /^049\d{10}$/);
  assert.equal([...generatedBarcode].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10, 0);
  assert.notEqual(generatedBarcode, reservedCandidate);
  const db = new DatabaseSync(barcodeDb, { readOnly: true });
  try {
    //noinspection SqlNoDataSourceInspection
    assert.equal(db.prepare("SELECT barcode FROM internal_barcodes WHERE itemCode = ? AND unit = ?").get(noBarcodeCode, "Nos").barcode, generatedBarcode);
  } finally {
    db.close();
  }
  const generatedScan = "/api/terminal?barcode=" + generatedBarcode + "&shift=" + active.id;
  assert.deepEqual((await (await get(generatedScan)).json()).item, noBarcode);
  assert.deepEqual((await (await get(generatedScan.replace(generatedBarcode, generatedBarcode.slice(1)))).json()).item, noBarcode);
  assert.equal((await (await get(generatedScan.replace(generatedBarcode, generatedBarcode.slice(0, -1) + ((Number(generatedBarcode.at(-1)) + 1) % 10)))).json()).item, null);
  assert.deepEqual((await (await get("/api/terminal?q=" + generatedBarcode + "&shift=" + active.id)).json()).items, [noBarcode]);
  const legacy = (await (await get("/api/terminal?barcode=" + legacyBarcode + "&shift=" + active.id)).json()).item;
  assert.equal(legacy.code, noBarcodeCode);
  assert.equal(legacy.barcode, legacyBarcode);
  const variant = (await (await get("/api/terminal?q=variant&shift=" + active.id)).json()).items[0];
  assert.equal(variant.code, variantCode);
  sellByBox = true;
  const box = (await (await get("/api/terminal?q=no-barcode&shift=" + active.id)).json()).items[0];
  assert.equal(box.unit, "Box");
  assert.equal(box.priceCents, 2500);
  assert.equal(new Set([generatedBarcode, variant.barcode, box.barcode]).size, 3);
  assert.equal((await (await get(generatedScan)).json()).item.unit, "Nos");
  sellByBox = false;
  generatedItemVisible = false;
  assert.equal((await (await get(generatedScan)).json()).item, null);
  generatedItemVisible = true;
  erpOwnedBarcode = generatedBarcode;
  assert.equal((await (await get(generatedScan)).json()).item.code, itemCode);
  erpOwnedBarcode = "";
  assert.equal((await post({ action: "logout" })).status, 200);
  assert.equal((await get("/api/terminal")).status, 401);
  assert.ok(!(await (await get("/pos")).text()).includes('aria-label="Баркод"'));
  multiple = true;
  const restored = await post({ action: "login", user: operator, password });
  assert.equal(restored.status, 200);
  assert.deepEqual((await restored.json()).till.shift, active);
  cookie = restored.headers
    .getSetCookie()
    .find((v) => v.startsWith("nota-pos=") && !v.startsWith("nota-pos=;"))
    .split(";")[0];
  assert.equal(
    (await post({ action: "select", register: randomUUID() })).status,
    403,
  );
  assert.deepEqual(
    (await (await post({ action: "select", register })).json()).till.shift,
    active,
  );
  const before = loginRequests;
  const failures = await Promise.all(Array.from({ length: 7 }, () =>
    post({ ...credentials, password: randomUUID() }),
  ));
  assert.deepEqual(failures.map((response) => response.status).sort(), [
    401, 401, 401, 401, 401, 401, 429,
  ]);
  const limited = await post(credentials);
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error, "Твърде много опити. Изчакайте и опитайте отново.");
  assert.equal(loginRequests - before, 6);
  assert.equal(writes, 0);
  assert.ok(logouts >= 2);
  console.log(
    "Passed decimal, CSRF, permission, operator/profile scoping, currency, session, conflict, write gate, protected route, logout and restoration checks.",
  );
} finally {
  child.kill();
  erp.closeAllConnections();
  erp.close();
}
