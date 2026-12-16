export type Operator = { id: string; name: string };
export type Register = { name: string; company: string };
export type Shift = { id: string; started: string; amount: string };
export type Till = {
  name: string;
  symbol: string;
  precision: number;
  shift: Shift | null;
  blocked: boolean;
};
export type Flow = {
  user: string;
  name: string;
  registers: Register[];
  till: Till | null;
  presets: string[];
};
export function money(input: string, precision: number): string | null {
  const value = input.trim().replace(",", ".");
  if (
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 9 ||
    !/^\d{1,12}(?:\.\d+)?$/.test(value)
  )
    return null;
  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > precision) return null;
  const units = whole.replace(/^0+(?=\d)/, "");
  return precision ? units + "." + fraction.padEnd(precision, "0") : units;
}
