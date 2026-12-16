const prefix = "049";

export function ean13CheckDigit(body: string) {
  const sum = [...body].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return String((10 - sum % 10) % 10);
}

export function internalEan13(serial: number) {
  const body = prefix + String(serial).padStart(9, "0");
  return body + ean13CheckDigit(body);
}

export function isInternalEan13(value: string) {
  return value.startsWith(prefix) && /^\d{13}$/.test(value) &&
    value[12] === ean13CheckDigit(value.slice(0, 12));
}

export function normalizeInternalEan13(value: string) {
  const full = /^\d{12}$/.test(value) ? "0" + value : value;
  return isInternalEan13(full) ? full : null;
}
