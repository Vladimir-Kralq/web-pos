import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { erpOrigin, expired, Failure, request } from "./erp";

export type Session = {
  sid: string;
  origin: string;
  user: string;
  upstreamCsrf: string;
  selected?: string;
  shift?: string;
  expires: number;
  idle: number;
};
type Store = {
  sessions: Map<string, Session>;
  salt: string;
};
type LoginBucket = { failures: number; pending: number; until: number };
const globalStore = globalThis as typeof globalThis & {
  notaTerminal?: Store;
  notaLoginLimits?: Map<string, LoginBucket>;
};
export const store = (globalStore.notaTerminal ??= {
  sessions: new Map(),
  salt: randomBytes(32).toString("hex"),
});
const loginLimits = (globalStore.notaLoginLimits ??= new Map());
const loginWindow = 15 * 60_000;
const secure = process.env.NODE_ENV === "production";
const cookie = secure ? "__Host-nota-pos" : "nota-pos";
const options = {
  httpOnly: true,
  secure,
  sameSite: "strict" as const,
  path: "/",
};
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function reserveLogin(login: string) {
  const now = Date.now();
  for (const [key, bucket] of loginLimits) {
    if (bucket.until <= now) {
      bucket.failures = 0;
      if (!bucket.pending) loginLimits.delete(key);
    }
  }
  for (const [key, s] of store.sessions)
    if (Math.min(s.expires, s.idle) <= now) store.sessions.delete(key);
  const userKey = digest(login.toLowerCase());
  const limits = [
    { key: "terminal", max: 180 },
    { key: userKey, max: 6 },
  ].map(({ key, max }) => {
    const bucket = loginLimits.get(key) ?? { failures: 0, pending: 0, until: 0 };
    if (bucket.failures + bucket.pending >= max) {
      console.warn("POS login rate limited", key === userKey ? "operator" : "terminal");
      throw new Failure(429, "Твърде много опити. Опитайте след 15 минути.");
    }
    return { key, bucket };
  });
  for (const { key, bucket } of limits) {
    bucket.pending++;
    loginLimits.set(key, bucket);
  }
  return (outcome: "accepted" | "invalid" | "unavailable") => {
    const finished = Date.now();
    for (const { key, bucket } of limits) {
      bucket.pending--;
      if (bucket.until <= finished || (outcome === "accepted" && key === userKey))
        bucket.failures = 0;
      if (outcome === "invalid") {
        if (!bucket.failures) bucket.until = finished + loginWindow;
        bucket.failures++;
      }
      if (!bucket.pending && !bucket.failures) loginLimits.delete(key);
    }
  };
}
export async function current() {
  const token = (await cookies()).get(cookie)?.value;
  const key = token && digest(token);
  const s = key && store.sessions.get(key);
  if (
    !s ||
    Math.min(s.expires, s.idle) <= Date.now() ||
    s.origin !== erpOrigin()
  ) {
    if (key) store.sessions.delete(key);
    throw expired();
  }
  s.idle = Date.now() + 30 * 60000;
  return s;
}
export async function logout() {
  const jar = await cookies();
  const key = digest(jar.get(cookie)?.value ?? "");
  const s = store.sessions.get(key);
  store.sessions.delete(key);
  jar.set(cookie, "", { ...options, maxAge: 0 });
  if (s && s.origin === erpOrigin())
    await request("logout", {
      sid: s.sid,
      csrf: s.upstreamCsrf,
      body: {},
    }).catch(() => {});
}
export async function establish(s: Session) {
  await logout();
  const token = randomBytes(32).toString("hex");
  store.sessions.set(digest(token), s);
  (await cookies()).set(cookie, token, { ...options, maxAge: 8 * 3600 });
}
