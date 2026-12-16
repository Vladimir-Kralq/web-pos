import "server-only";
import { Failure, request } from "./erp";

type Rule = { role: string; permlevel?: number; read?: number; create?: number; submit?: number };
type Profile = { name: string; company: string; warehouse: string; disabled: number; applicable_for_users: { user: string }[] };
type User = { enabled: number; full_name: string; roles: { role: string }[] };

export async function nativeDirectory() {
  const directory = process.env.NOTA_DIRECTORY_TOKEN;
  if (!directory) throw new Failure(503, "Списъкът с оператори не е настроен. Използвайте „Друг потребител“.");
  async function read<T>(method: string, params: Record<string, string>) {
    const response = await request(method, { directory, params });
    if (!response.ok) {
      // Only the operation and status are logged. Credentials and response bodies stay private.
      console.error("Operator directory read failed", params.doctype ?? method, response.status);
      throw new Failure(503, "Списъкът с оператори е недостъпен. Свържете се с отговорника.");
    }
    return response.json() as Promise<T>;
  }
  async function rules(doctype: string) {
    const data = await read<{ docs: { name: string; permissions: Rule[] }[] }>(
      "frappe.desk.form.load.getdoctype", { doctype });
    const permissions = data.docs.find(d => d.name === doctype)?.permissions;
    if (!permissions) throw new Failure(503, "Правата за работа с касите изискват проверка.");
    return permissions.filter(p => !p.permlevel);
  }
  const [profileRules, openingRules] = await Promise.all([rules("POS Profile"), rules("POS Opening Entry")]);
  const assigned = new Set<string>();
  const assignments = new Map<string, Profile[]>();
  for (let start = 0; ; start += 50) {
    const { message: profiles } = await read<{ message: { name: string }[] }>("frappe.client.get_list", {
      doctype: "POS Profile", filters: '{"disabled":0}', fields: '["name"]',
      order_by: "name asc", limit_start: String(start), limit_page_length: "50",
    });
    for (const row of profiles) {
      const { message: profile } = await read<{ message: Profile }>("frappe.client.get", { doctype: "POS Profile", name: row.name });
      if (!profile.disabled) for (const assignment of profile.applicable_for_users ?? []) {
        if (assignment.user) {
          assigned.add(assignment.user);
          assignments.set(assignment.user, [...(assignments.get(assignment.user) ?? []), profile]);
        }
      }
    }
    if (profiles.length < 50) break;
  }
  const result: { login: string; name: string }[] = [];
  for (const login of assigned) {
    const response = await request("frappe.client.get", { directory, params: { doctype: "User", name: login } });
    if (response.status === 403) continue;
    if (!response.ok) throw new Failure(503, "Списъкът с оператори временно е недостъпен.");
    const { message: user } = await response.json() as { message: User };
    if (!user.enabled || !user.full_name) continue;
    const { message: restrictions } = await read<{ message: { allow: string; for_value: string; applicable_for?: string; apply_to_all_doctypes?: number }[] }>("frappe.client.get_list", {
      doctype: "User Permission", filters: JSON.stringify({ user: login }), fields: '["allow","for_value","applicable_for","apply_to_all_doctypes"]', limit_page_length: "1000",
    });
    const relevant = restrictions.filter(r => r.apply_to_all_doctypes || !r.applicable_for || ["POS Profile", "POS Opening Entry"].includes(r.applicable_for));
    const permittedProfile = assignments.get(login)?.some(p => {
      const links: Record<string,string> = { "POS Profile": p.name, Company: p.company, Warehouse: p.warehouse, User: login };
      return [...new Set(relevant.map(r => r.allow))].every(type =>
        relevant.some(r => r.allow === type && r.for_value === links[type]));
    });
    if (restrictions.length === 1000 || !permittedProfile) continue;
    const roles = new Set(user.roles.map(r => r.role));
    const allowed = (rules: Rule[], right: "read" | "create" | "submit") => rules.some(r => roles.has(r.role) && r[right]);
    if (allowed(profileRules, "read") && ["read", "create", "submit"].every(right => allowed(openingRules, right as "read" | "create" | "submit"))) {
      result.push({ login, name: user.full_name });
    }
  }
  if (!result.length) throw new Failure(503, "Няма активни оператори с разрешена каса. Използвайте „Друг потребител“.");
  return result.sort((a, b) => a.name.localeCompare(b.name, "bg") || a.login.localeCompare(b.login)).slice(0, 5);
}
