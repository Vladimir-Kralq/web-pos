import "server-only";

export class Failure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
// An answer from ERPNext itself (validation, permission or missing DocType), kept
// apart from application errors so the operator sees what the server rejected.
export class ErpRejection extends Failure {
  constructor(
    status: number,
    public exception: string,
    public detail: string,
    // Application-written explanation shown before the server's own text.
    public context = "",
  ) {
    super(status, "ERPNext " + exception + ": " + detail);
  }
}
// Exception class and validation text only: never tracebacks, arguments or HTML.
export async function erpRejection(response: Response) {
  const body = await response.clone().json().catch(() => null);
  const exception = /^[A-Za-z]+$/.test(body?.exc_type ?? "") ? body.exc_type : "HTTP" + response.status;
  let text = "";
  try {
    text = (JSON.parse(body?._server_messages ?? "[]") as string[])
      .map(entry => { try { return String(JSON.parse(entry).message ?? ""); } catch { return String(entry); } })
      .join(" ");
  } catch { /* No server messages. */ }
  if (!text && typeof body?.exception === "string")
    text = body.exception.split("\n")[0].replace(/^[\w.]+(?:Error|Exception):\s*/, "");
  const detail = text.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 300) || "HTTP " + response.status;
  return new ErpRejection(response.status >= 500 ? 502 : response.status === 403 ? 403 : 422, exception, detail);
}
export const expired = () => new Failure(401, "Сесията изтече. Влезте отново.");
const unavailable = () =>
  new Failure(503, "Услугата временно е недостъпна. Опитайте отново.");
export function erpOrigin() {
  const raw = process.env.ERPNEXT_BASE_URL;
  if (!raw) throw unavailable();
  const url = new URL(raw);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const privateLan =
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname) &&
    /^\d+(?:\.\d+){3}$/.test(url.hostname);
  const developmentHttp =
    process.env.NODE_ENV !== "production" &&
    (local ||
      (privateLan && process.env.NOTA_ALLOW_PRIVATE_HTTP_ERP === "true"));
  if (
    url.username ||
    url.password ||
    url.origin !== raw.replace(/\/$/, "") ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && developmentHttp))
  )
    throw unavailable();
  return url.origin;
}
type RequestOptions = {
  sid?: string;
  csrf?: string;
  directory?: string;
  body?: object;
  params?: Record<string, string>;
};

export function request(method: string, options: RequestOptions = {}) {
  return erpFetch("/api/method/" + method, options, "application/json").then(async response => {
    if(!response.ok) {
      const detail = await response.clone().json().catch(()=>null);
      // Log classification only: never request arguments, cookies, tokens or raw exceptions.
      const exception = /^[A-Za-z]+$/.test(detail?.exc_type ?? '') ? detail.exc_type : undefined;
      const schemaField = /Field ([a-z_]+) does not exist/.exec(String(detail?._server_messages ?? ''))?.[1];
      console.warn('Upstream method rejected',{method,status:response.status,exception,schemaField});
    }
    return response;
  });
}

async function erpFetch(
  path: string,
  options: RequestOptions,
  accept: string,
) {
  const url = new URL(path, erpOrigin());
  url.search = new URLSearchParams(options.params).toString();
  try {
    return await fetch(url, {
      method: options.body ? "POST" : "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
      headers: {
        Accept: accept,
        "Content-Type": "application/json",
        ...(options.sid && { Cookie: "sid=" + options.sid }),
        ...(options.csrf && { "X-Frappe-CSRF-Token": options.csrf }),
        ...(options.directory && {
          Authorization: "token " + options.directory,
        }),
      },
      ...(options.body && { body: JSON.stringify(options.body) }),
    });
  } catch {
    throw unavailable();
  }
}

export async function deskCsrf(sid: string) {
  const response = await erpFetch("/desk", { sid }, "text/html");
  const failure = () => new Failure(503, "ERPNext не предостави защита за запис. Проверете дали операторът има достъп до ERPNext Desk.");
  if (!response.ok) throw failure();
  // Extract only Frappe's token. The Desk HTML and all session data stay server-side.
  const csrf = /^\s*frappe\.csrf_token\s*=\s*["']([\w-]+)["']\s*;/m.exec(await response.text())?.[1];
  if (!csrf) throw failure();
  return csrf;
}
export async function message<T>(response: Response): Promise<T> {
  if (response.status === 401) throw expired();
  if (response.status === 403)
    throw new Failure(403, "Нямате достъп до тази каса.");
  if (response.status === 429)
    throw new Failure(429, "Твърде много опити. Опитайте по-късно.");
  if (!response.ok) throw unavailable();
  const data = await response.json();
  if (data.message == null) throw unavailable();
  return data.message as T;
}

