import "server-only";
import { type Flow, type Register, type Till, money } from "@/lib/terminal";
import { deskCsrf, erpOrigin, expired, Failure, message, request } from "./erp";
import { establish, reserveLogin, type Session } from "./session";
import { nativeContext, nativeTill, ownOpenRegister } from "./native";
import { openEntry } from "./entry-opening";



type Context = {
  user: string;
  name: string;
  roles?: string[];
  registers: Register[];
  csrf: string;
};
async function context(sid: string): Promise<Context> {
  return nativeContext(sid);
}
async function authenticate(user: string, password: string) {
  const finish = reserveLogin(user);
  let outcome: Parameters<typeof finish>[0] = "unavailable";
  try {
    const response = await request("login", {
      body: { usr: user, pwd: password },
    }).catch((error: unknown) => {
      console.warn("ERPNext login unavailable");
      throw error;
    });
    if (response.status === 401 || response.status === 403) {
      const data = await response.json().catch(() => null);
      if (
        data?.exc_type === "AuthenticationError" &&
        data?.message === "Invalid login credentials"
      ) {
        outcome = "invalid";
        throw new Failure(401, "Невалидно потребителско име или парола.");
      }
      console.warn("ERPNext login rejected", response.status);
      throw new Failure(503, "Входът през ERPNext временно е недостъпен.");
    }
    if (!response.ok) console.warn("ERPNext login failed", response.status);
    await message(response);
    const sid = response.headers
      .getSetCookie()
      .map((v) => /^sid=([\w-]+);/.exec(v)?.[1])
      .find(Boolean);
    if (!sid || sid === "Guest")
      throw new Failure(403, "Входът не е завършен.");
    outcome = "accepted";
    return sid;
  } finally {
    finish(outcome);
  }
}
function validateLoginContext(ctx: Context, user: string, id: string) {
  if (!ctx.user || ctx.user === "Guest" || (id && ctx.user !== user))
    throw expired();
  if (!ctx.registers.length) throw new Failure(403, "Нямате разрешена каса.");
}

export async function login(identifier: string, id: string, password: string) {
  const user = identifier.trim();
  if (!user || user.length > 254 || !password || password.length > 1024)
    throw new Failure(400, "Въведете потребител и парола.");
  const sid = await authenticate(user, password);
  let csrf = "";
  try {
    const ctx = await context(sid);
    csrf = ctx.csrf;
    validateLoginContext(ctx, user, id);
    const s: Session = {
      sid,
      upstreamCsrf: csrf,
      user: ctx.user,
      origin: erpOrigin(),
      expires: Date.now() + 28800000,
      idle: Date.now() + 1800000,
    };
    const result = await workflow(s, undefined, ctx);
    await establish(s);
    return result;
  } catch (error) {
    await request("logout", { sid, csrf, body: {} }).catch(() => {});
    throw error;
  }
}
export async function workflow(
  s: Session,
  selected?: string,
  ctx?: Context,
): Promise<Flow> {
  ctx ??= await context(s.sid);
  if (ctx.user !== s.user) throw expired();
  if (ctx.csrf) s.upstreamCsrf = ctx.csrf;
  const registers = ctx.registers;
  if (!registers.length) throw new Failure(403, "Нямате разрешена каса.");
  const active = !selected && !s.shift && registers.length > 1
    ? await ownOpenRegister(s.sid, s.user)
    : undefined;
  const name = selected ?? active ?? s.selected ??
    (registers.length === 1 ? registers[0].name : undefined);
  let till: Till | null = null;
  if (name) {
    if (!registers.some((r) => r.name === name))
      throw new Failure(403, "Нямате достъп до тази каса.");
    till = await nativeTill(s.sid,s.user,name);
    if (till.name !== name) throw expired();
  }
  s.selected = till?.name;
  s.shift = till?.shift?.id;
  const presets = (process.env.NOTA_OPENING_PRESETS ?? "0,50,100,200")
    .split(",")
    .flatMap((v) => {
      const formatted = money(v, till?.precision ?? 2);
      return formatted === null ? [] : [formatted];
    });
  return { user: ctx.user, name: ctx.name, registers, till, presets };
}
export async function activeTill(s: Session) {
  const ctx = await context(s.sid);
  const flow = await workflow(s, s.selected, ctx);
  const till = flow.till;
  if (!till?.shift || till.blocked)
    throw new Failure(409, "За достъп до касата е необходима активна смяна.");
  return { flow, roles: ctx.roles, till: { ...till, shift: till.shift } };
}

const pendingOpenings = new Set<string>();

export async function open(s: Session, register: string, amount: string) {
  if (!register || s.selected !== register)
    throw new Failure(409, "Изберете касата отново.");
  const operatorKey = "operator:" + s.user;
  const registerKey = "register:" + register;
  if (pendingOpenings.has(operatorKey) || pendingOpenings.has(registerKey))
    throw new Failure(409, "Вече се обработва отваряне на смяна. Изчакайте потвърждение от ERPNext.");
  pendingOpenings.add(operatorKey);
  pendingOpenings.add(registerKey);
  try {
    return await openSelected(s, register, amount);
  } finally {
    pendingOpenings.delete(operatorKey);
    pendingOpenings.delete(registerKey);
  }
}

async function openSelected(s: Session, register: string, amount: string) {
  const flow = await workflow(s, register);
  const till = flow.till!;
  if (till.blocked) throw new Failure(409, "Има друга активна смяна.");
  if (till.shift) return flow;
  const value = money(amount, till.precision);
  if (value === null)
    throw new Failure(400, "Въведете валидна начална наличност.");
  if (process.env.NOTA_ENABLE_SHIFT_OPENING !== "true")
    throw new Failure(503, "Записът на смени е изключен в настройките на Nota POS.");

  const profile = flow.registers.find(({ name }) => name === register);
  if (!profile) throw new Failure(403, "Нямате достъп до тази каса.");
  s.upstreamCsrf = await deskCsrf(s.sid);
  const id = await openEntry(s.sid,s.upstreamCsrf,profile,value);
  const confirmed = await workflow(s, register);
  if (!id || confirmed.till?.shift?.id !== id)
    throw new Failure(409, "Смяната не е потвърдена. Проверете отново.");
  return confirmed;
}
