import assert from "node:assert/strict";
import { test } from "node:test";
import { loadTypeScript, mockSalesModules } from "./mock-sales-modules.mjs";

class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let reads = 0;
mockSalesModules(id => {
  if (id === "@/server/erp") return { Failure };
  if (id === "@/server/session") return { current: async () => ({ user: "operator" }) };
  if (id === "@/server/sales") return {
    readPendingSale() {
      reads++;
      return { pending: null };
    },
  };
});
const { POST } = loadTypeScript("../../src/app/api/pos/sales/route.ts");

function recoveryRequest(origin) {
  return new Request("https://pos.example.invalid/api/pos/sales", {
    method: "POST",
    headers: {
      host: "pos.example.invalid",
      origin,
      "Content-Type": "application/json",
      "X-Nota-Request": "1",
      "X-Nota-Sale-Mode": "live",
      "X-Nota-Sale-Action": "recover",
    },
  });
}

test("production checkout requires exact HTTPS origin before recovery", async () => {
  process.env.NODE_ENV = "production";
  delete process.env.NOTA_APP_ORIGIN;
  const missing = await POST(recoveryRequest("https://pos.example.invalid"));
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /NOTA_APP_ORIGIN/);

  process.env.NOTA_APP_ORIGIN = "http://pos.example.invalid";
  assert.equal((await POST(recoveryRequest("http://pos.example.invalid"))).status, 503);

  process.env.NOTA_APP_ORIGIN = "https://pos.example.invalid";
  assert.equal((await POST(recoveryRequest("https://other.example.invalid"))).status, 403);
  assert.equal(reads, 0);
  const allowed = await POST(recoveryRequest("https://pos.example.invalid"));
  assert.equal(allowed.status, 200);
  assert.match(allowed.headers.get("Cache-Control"), /no-store/);
  assert.equal(reads, 1);
});
