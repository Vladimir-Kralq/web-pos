import "server-only";
import { type Register, type Till } from "@/lib/terminal";
import { expired, Failure, message, request } from "./erp";
import { cashAmount, ownEntryShifts, registerEntries } from "./entry-opening";

type Profile = Register & {
  disabled: number;
  currency: string;
  applicable_for_users: { user: string }[];
  payments: { mode_of_payment: string }[];
};
type Entry = {
  name: string;
  docstatus: number;
  status: string;
  user: string;
  pos_profile: string;
  period_start_date: string;
  balance_details: {
    mode_of_payment: string;
    opening_amount: number | string;
  }[];
};
const configError = () =>
  new Failure(503, "Настройките на касата изискват проверка.");

function reader(sid: string) {
  return async function read<T>(
    method: string,
    params: Record<string, string>,
  ) {
    return message<T>(
      await request("frappe.client." + method, { sid, params }),
    );
  };
}

export async function operatorRoles(sid: string, user: string) {
  const operator = await reader(sid)<{ roles?: { role: string }[] }>("get", {
    doctype: "User",
    name: user,
  });
  if (!Array.isArray(operator.roles))
    throw new Failure(503, "ERPNext не предостави ролите на оператора.");
  return operator.roles.map(({ role }) => role).filter(Boolean).sort();
}

// The register to restore automatically. With shifts on several registers the operator chooses.
export async function ownOpenRegister(sid: string, user: string) {
  const profiles = new Set((await ownEntryShifts(sid, user)).map(({ pos_profile }) => pos_profile));
  return profiles.size === 1 ? [...profiles][0] : undefined;
}

export async function nativeContext(sid: string) {
  const user = await message<string>(
    await request("frappe.auth.get_logged_user", { sid }),
  );
  if (!user || user === "Guest") throw expired();
  const read = reader(sid);
  const [operator, ...rights] = await Promise.all([
    read<{ full_name: string; enabled: number }>("get_value", {
      doctype: "User",
      filters: JSON.stringify({ name: user }),
      fieldname: '["full_name","enabled"]',
    }),
    ...["read", "create", "submit"].map((perm_type) =>
      read<{ has_permission: boolean }>("has_permission", {
        doctype: "POS Opening Entry",
        docname: "",
        perm_type,
      }),
    ),
  ] as const);
  const registers: Register[] = [];
  if (!operator.enabled || !operator.full_name) throw expired();
  if (rights.every((r) => r.has_permission)) {
    for (let start = 0; ; start += 50) {
      const rows = await read<{ name: string }[]>("get_list", {
        doctype: "POS Profile",
        filters: '{"disabled":0}',
        fields: '["name"]',
        order_by: "name asc",
        limit_page_length: "50",
        limit_start: String(start),
      });
      for (const row of rows) {
        const p = await read<Profile>("get", {
          doctype: "POS Profile",
          name: row.name,
        });
        if (
          !p.disabled &&
          Array.isArray(p.applicable_for_users) &&
          (!p.applicable_for_users.length ||
            p.applicable_for_users.some((r) => r.user === user))
        )
          registers.push({ name: p.name, company: p.company });
      }
      if (rows.length < 50) break;
    }
  }
  return { user, name: operator.full_name, registers, csrf: "" };
}

export async function nativeTill(
  sid: string,
  user: string,
  name: string,
): Promise<Till> {
  const read = reader(sid);
  const p = await read<Profile>("get", { doctype: "POS Profile", name });
  if (
    p.disabled ||
    !Array.isArray(p.applicable_for_users) ||
    (p.applicable_for_users.length &&
      !p.applicable_for_users.some((r) => r.user === user))
  )
    throw new Failure(403, "Нямате достъп до тази каса.");
  const values = <T>(doctype: string, filters: object, fields: string[]) =>
    read<T>("get_value", {
      doctype,
      filters: JSON.stringify(filters),
      fieldname: JSON.stringify(fields),
    });
  const company = await values<{ default_currency: string }>(
    "Company",
    { name: p.company },
    ["default_currency"],
  );
  const response = await request("frappe.desk.form.load.getdoctype", {
    sid,
    params: { doctype: "POS Opening Entry", with_parent: "1" },
  });
  if (!response.ok) throw configError();
  type Meta = {
    name: string;
    fields: {
      fieldname: string;
      fieldtype: string;
      precision?: string;
      options?: string;
    }[];
  };
  const meta = (await response.json()).docs as Meta[] | undefined;
  const amount = meta
    ?.find((d) => d.name === "POS Opening Entry Detail")
    ?.fields.find((f) => f.fieldname === "opening_amount");
  const currencyName =
    amount?.options === "company:company_currency"
      ? company.default_currency
      : p.currency || company.default_currency;
  const currency = await values<{ symbol: string; number_format: string }>(
    "Currency",
    { name: currencyName },
    ["symbol", "number_format"],
  );
  if (amount?.fieldtype !== "Currency" || !currency.symbol) throw configError();
  let precision = amount.precision;
  if (!precision) {
    const settings = await values<{
      currency_precision?: string;
      number_format?: string;
      use_number_format_from_currency?: number;
    }>("System Settings", {}, [
      "currency_precision",
      "number_format",
      "use_number_format_from_currency",
    ]);
    precision = settings.currency_precision;
    if (!precision) {
      const format =
        (settings.use_number_format_from_currency && currency.number_format) ||
        settings.number_format;
      const digits = format?.match(/[.,](#+)$/)?.[1];
      if (!digits) throw configError();
      precision = /^#[.,]###$/.test(format!) ? "0" : String(digits.length);
    }
  }
  if (!/^\d$/.test(String(precision))) throw configError();
  const till = { name, precision: Number(precision), symbol: currency.symbol };
  const own = await ownEntryShifts(sid, user);
  const ownHere = own.filter((row) => row.pos_profile === name);
  // Two open shifts on one register cannot be resolved here. Never pick one silently.
  if (ownHere.length > 1) return { ...till, shift: null, blocked: true };
  const readable = Boolean((await read<{ has_permission: boolean | number }>("has_permission", {
    doctype: "POS Opening Entry", docname: "", perm_type: "read",
  })).has_permission);
  // Another operator's opening occupies the register.
  const foreign = readable && (await registerEntries(sid, name)).some((row) => row.user !== user);
  // A shift of this operator on another register blocks a second one here.
  if (!ownHere.length)
    return { ...till, shift: null, blocked: foreign || own.length > 0 };
  if (!readable || foreign) return { ...till, shift: null, blocked: true };
  const entry = await read<Entry>("get", {
    doctype: "POS Opening Entry",
    name: ownHere[0].name,
  });
  if (
    entry.name !== ownHere[0].name ||
    entry.docstatus !== 1 ||
    entry.status !== "Open" ||
    entry.user !== user ||
    entry.pos_profile !== name
  )
    throw new Failure(409, "Смяната е променена. Изберете касата отново.");
  const cash = await cashAmount(sid, entry.balance_details.map((row) => ({
    mode: row.mode_of_payment, amount: row.opening_amount,
  })), till.precision);
  return {
    ...till,
    blocked: false,
    shift: { id: entry.name, started: entry.period_start_date, amount: cash },
  };
}
