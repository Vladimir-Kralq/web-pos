import { locale, t, type MessageKey } from "@/lib/i18n";

export type Role = "cashier" | "manager";

export type Operator = {
  id: string;
  name: string;
  role: Role;
  roles: string[];
};

export const roleLabels: Record<Role, MessageKey> = {
  manager: "role.manager",
  cashier: "role.cashier",
};

export const actions = {
  fiscal: "nav.fiscal",
  shift: "nav.shift",
  closeShift: "closing.submit",
  openShifts: "nav.openShifts",
  report: "report.title",
  settings: "nav.settings",
} as const satisfies Record<string, MessageKey>;

export type OperatorAction = keyof typeof actions;

export const roleActions: Record<Role, readonly OperatorAction[]> = {
  cashier: ["shift", "closeShift", "openShifts", "fiscal", "report", "settings"],
  manager: ["shift", "closeShift", "openShifts", "fiscal", "report", "settings"],
};

export type Product = {
  code: string;
  barcode: string;
  name: string;
  unit: string;
  fractional: boolean;
  priceCents: number;
};

export type CatalogProduct = Omit<Product, "priceCents"> & { priceCents: number | null };

export function lineKey({ code, unit }: Product) {
  return JSON.stringify([code, unit]);
}

export const MAX_QUANTITY = 99999;
export const MAX_BARCODE_LENGTH = 768;
export const INTERNAL_BARCODE_PREFIX = "POP1-";

export type CartLine = { product: Product; quantity: number; scannedBarcode?: string };

export function unitLabel(unit: string) {
  return unit === "Nos" ? t("unit.pieces") : unit;
}

export interface PosGateway {
  findByBarcode(barcode: string, signal?: AbortSignal): Promise<Product | null>;
  searchProducts(query: string, signal?: AbortSignal): Promise<readonly CatalogProduct[]>;
}

const formats = new Map<string, Intl.NumberFormat>();
export function money(cents: number) {
  const code = locale();
  let format = formats.get(code);
  if (!format) formats.set(code, format = new Intl.NumberFormat(code, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  return format.format(cents / 100);
}

export function lineTotal(line: CartLine) {
  return Math.round(line.product.priceCents * Math.round(line.quantity * 1000) / 1000);
}
