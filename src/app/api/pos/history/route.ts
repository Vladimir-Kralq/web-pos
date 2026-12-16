import { historyMethods, type HistoryMethod } from "@/lib/pos/sales-history";
import { Failure } from "@/server/erp";
import { listSalesHistory, readSalesHistoryDetail } from "@/server/sales-history";
import { current } from "@/server/session";

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function GET(req: Request) {
  try {
    const session = await current();
    const params = new URL(req.url).searchParams;
    const document = params.get("document");
    if (document !== null) {
      if (!document.trim() || document.length > 140 || /[\x00-\x1f]/.test(document))
        throw new Failure(400, "Невалиден номер на документ.");
      return json(await readSalesHistoryDetail(session, document));
    }
    const q = params.get("q")?.trim() ?? "";
    const from = params.get("from") ?? "";
    const to = params.get("to") ?? "";
    const method = params.get("method") ?? "";
    const start = params.get("offset") ?? "0";
    if (q.length > 140 || /[\x00-\x1f]/.test(q) ||
        (from && !validDate(from)) || (to && !validDate(to)) || (from && to && from > to) ||
        (method && !historyMethods.includes(method as HistoryMethod)) ||
        !/^\d{1,7}$/.test(start))
      throw new Failure(400, "Проверете номера на документа, датите и начина на плащане.");
    return json(await listSalesHistory(session, { q, from, to, method: method as HistoryMethod | "", offset: Number(start) }));
  } catch (error) {
    if (error instanceof Failure && [400, 401, 404].includes(error.status)) return json({ error: error.message }, error.status);
    if (error instanceof Failure && error.status === 403)
      return json({ error: "ERPNext отказа достъп за четене до историята. Проверете правата на оператора за фактури и плащания." }, 403);
    return json({ error: "Историята на продажбите временно е недостъпна." }, 503);
  }
}
