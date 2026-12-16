import type { NextRequest } from "next/server";
import { SALE_KEY, parseSaleRequest, type SaleQuote, type SaleRecovery, type SaleResult } from "@/lib/pos/sales";
import { Failure } from "@/server/erp";
import { acknowledgeSale, processCheckout, readPendingSale } from "@/server/sales";
import { current } from "@/server/session";

function json(data: SaleResult | SaleQuote | SaleRecovery, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function trustedRequest(req: NextRequest) {
  const production = process.env.NODE_ENV === "production";
  const host = req.headers.get("host") ?? "";
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host);
  const expected = process.env.NOTA_APP_ORIGIN ||
    (!production && loopback ? URL.parse(req.nextUrl.protocol + "//" + host)?.origin : "");
  return expected && (!production || expected.startsWith("https://")) &&
    req.headers.get("origin") === expected &&
    req.headers.get("x-nota-request") === "1" &&
    req.headers.get("content-type")?.split(";")[0] === "application/json";
}

async function readBody(req: NextRequest) {
  const reader = req.body?.getReader();
  if (!reader) throw new Failure(400, "Липсват данни за продажбата.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > 128 * 1024) {
      await reader.cancel();
      throw new Failure(413, "Данните за продажбата са твърде големи.");
    }
    chunks.push(part.value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
  } catch {
    throw new Failure(400, "Невалидни данни за продажбата.");
  }
}

export async function POST(req: NextRequest) {
  try {
    const configured = process.env.NOTA_APP_ORIGIN;
    if (process.env.NODE_ENV === "production" &&
        (!configured?.startsWith("https://") || URL.parse(configured)?.origin !== configured))
      throw new Failure(503, "Задайте точния HTTPS адрес на Nota POS в NOTA_APP_ORIGIN, без път или наклонена черта.");
    if (!trustedRequest(req))
      throw new Failure(403, "Презаредете страницата и опитайте отново.");
    if (req.headers.get("x-nota-sale-mode") !== "live")
      throw new Failure(409, "Заредете касата отново за запис на реална продажба.");
    const action = req.headers.get("x-nota-sale-action");
    if (action === "recover") return json(await readPendingSale(await current()));
    if (action === "acknowledge") {
      const session = await current();
      const body = await readBody(req);
      if (typeof body !== "object" || !body || !("key" in body) ||
          typeof body.key !== "string" || !SALE_KEY.test(body.key))
        throw new Failure(422, "Невалиден ключ на продажбата.");
      await acknowledgeSale(session, body.key);
      return json({ pending: null });
    }
    if (action !== "status" && action !== "submit" && action !== "quote" && action !== "abandon")
      throw new Failure(409, "Заредете касата отново, за да проверите продажбата безопасно.");
    const session = await current();
    const sale = parseSaleRequest(await readBody(req), action !== "quote");
    if (!sale)
      throw new Failure(422, "Проверете артикулите, цените и сумите за плащане.");
    const result = await processCheckout(session, sale, action);
    const status = "document" in result || "lines" in result ? 200 : result.state === "rejected" ? 422 : result.state === "review" ? 409 : 503;
    return json(result, status);
  } catch (error) {
    return json({
      error: error instanceof Failure ? error.message : "Услугата временно е недостъпна.",
      state: "not_sent",
    }, error instanceof Failure ? error.status : 503);
  }
}
