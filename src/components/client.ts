import type { Flow } from "@/lib/terminal";
import { serverMessage, t } from "@/lib/i18n";

export class ClientError extends Error {
  constructor(
    public status: number,
    text: string,
  ) {
    super(text);
  }
}
export async function api<T = Flow>(
  data?: Record<string, string>,
  query = "",
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch("/api/terminal" + query, {
    method: data ? "POST" : "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal,
    ...(data && {
      headers: { "Content-Type": "application/json", "X-Nota-Request": "1" },
      body: JSON.stringify(data),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new ClientError(response.status, result.error);
  return result;
}
export const feedback = (e: unknown) =>
  e instanceof ClientError
    ? serverMessage(e.message)
    : t("common.notConfirmed");
