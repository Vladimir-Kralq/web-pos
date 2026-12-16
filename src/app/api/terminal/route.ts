import { readDraft, saveDraft } from "@/server/drafts";
import { publicError } from "@/server/public-error";
import { closeShift, closingStatus, management } from "@/server/register-management";
import type { NextRequest } from "next/server";
import { current, logout } from "@/server/session";
import { activeTill, login, open, workflow } from "@/server/terminal";
import { Failure } from "@/server/erp";
import { readCatalog } from "@/server/catalog";
import { INTERNAL_BARCODE_PREFIX, MAX_BARCODE_LENGTH } from "@/lib/pos/model";

const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
function error(e: unknown) {
  const result = publicError(e);
  return json({error:result.error,...(result.erp&&{erp:result.erp})},result.status);
}
export async function GET(req: NextRequest) {
  try {
    const session = await current();
    const params = req.nextUrl.searchParams;
    if (params.get("view")==="draft") return json(await readDraft(session,params.get("register")??"",params.get("shift")??""));
    if (params.get("view")==="closingStatus") return json(await closingStatus(session,params.get("register")??"",params.get("shift")??""));
    if (params.has("view")) return json(await management(session, params));
    const barcode = params.get("barcode");
    const search = params.get("q");
    if (barcode === null && search === null) return json(await workflow(session));
    const query = (barcode ?? search ?? "").trim();
    const limit = barcode !== null || query.startsWith(INTERNAL_BARCODE_PREFIX) ? MAX_BARCODE_LENGTH : 128;
    if (!query || query.length > limit)
      return json({ error: `Въведете от 1 до ${limit} знака.` }, 400);
    const { till } = await activeTill(session);
    if (params.get("shift") !== till.shift.id)
      return json({ error: "Активната смяна е променена. Заредете касата отново." }, 409);
    return json(await readCatalog(session.sid, till.name, query, barcode !== null));
  } catch (e) {
    return error(e);
  }
}
async function payload(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) throw new Failure(400, "Липсват данни.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.length;
    if (bytes > 262144) {
      await reader.cancel();
      throw new Failure(413, "Твърде дълги данни.");
    }
    chunks.push(part.value);
  }
  let data: unknown;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new Failure(400, "Невалидни данни.");
  }
  if (
    !data ||
    Array.isArray(data) ||
    typeof data !== "object" ||
    Object.values(data).some((v) => typeof v !== "string")
  )
    throw new Failure(400, "Невалидни данни.");
  if (bytes > 8192 && (data as Record<string,string>).action!=="draft") throw new Failure(413,"Данните са твърде големи.");
  return data as Record<string, string>;
}

function localOrigin(req: NextRequest) {
  // Next may normalize the loopback hostname in nextUrl to localhost.
  // The Host header preserves the authority used by the browser.
  const host = req.headers.get("host");
  if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1])(?::\d{1,5})?$/i.test(host))
    return "";
  return URL.parse(req.nextUrl.protocol + "//" + host)?.origin ?? "";
}

export async function POST(req: NextRequest) {
  try {
    const production = process.env.NODE_ENV === "production";
    const configuredOrigin = process.env.NOTA_APP_ORIGIN;
    const origin = configuredOrigin || (production ? "" : localOrigin(req));
    const originConfigured = Boolean(origin) && (!production || origin.startsWith("https://"));
    const originMatches = req.headers.get("origin") === origin;
    const requestMarkerMatches = req.headers.get("x-nota-request") === "1";
    const contentTypeMatches =
      req.headers.get("content-type")?.split(";")[0] === "application/json";
    if (!originConfigured || !originMatches || !requestMarkerMatches || !contentTypeMatches) {
      console.warn("POS rejected POST before ERPNext", JSON.stringify({
        originMode: configuredOrigin ? "configured" : "loopback",
        originConfigured,
        originMatches,
        requestMarkerMatches,
        contentTypeMatches,
      }));
      return json({ error: "Презаредете страницата и опитайте отново." }, 403);
    }
    const b = await payload(req);
    switch (b.action) {
      case "login":
        return json(await login(b.user ?? "", b.id ?? "", b.password ?? ""));
      case "logout":
        await logout();
        return json({ ok: true });
      case "draft":
        return json(await saveDraft(await current(),b.register,b.shift,b.lines,b.revision));
      case "select":
        return json(await workflow(await current(), b.register));
      case "close":
        if(b.confirm!=="yes") throw new Failure(400,"Изисква се потвърждение.");
        return json(await closeShift(await current(),b.register,b.amounts,b.opening_id,b.confirm_discrepancy));
      case "open":
        if(b.confirm!=="yes") throw new Failure(400,"Изисква се потвърждение.");
        return json(await open(await current(), b.register, b.amount ?? ""));
      default:
        return json({ error: "Невалидно действие." }, 400);
    }
  } catch (e) {
    return error(e);
  }
}
