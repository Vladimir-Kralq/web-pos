type Amount = string | number;
// Convert decimal strings directly to integer minor units; never sum binary floats.
export function minor(value: Amount | undefined, precision: number): bigint {
    let input = String(value ?? "0");
    if (/e/i.test(input)) {
        const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(input);
        if (!match || Math.abs(Number(match[4])) > 100)
            throw new Error("Invalid monetary amount");
        const digits = match[2] + (match[3] || "");
        const point = match[2].length + Number(match[4]);
        input = match[1] + (point <= 0 ? "0." + "0".repeat(-point) + digits : point >= digits.length ? digits + "0".repeat(point - digits.length) : digits.slice(0, point) + "." + digits.slice(point));
    }
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(input);
    if (!match)
        throw new Error("Invalid monetary amount");
    const fraction = match[3] || "";
    let result = BigInt(match[2]) * BigInt(10) ** BigInt(precision) + BigInt(fraction.slice(0, precision).padEnd(precision, "0") || "0");
    if (Number(fraction[precision] || "0") >= 5)
        result += BigInt(1);
    return match[1] ? -result : result;
}
export function decimal(value: bigint, precision: number): string {
    const sign = value < BigInt(0) ? "-" : "";
    const digits = (value < BigInt(0) ? -value : value).toString().padStart(precision + 1, "0");
    return sign + (precision ? digits.slice(0, -precision) + "." + digits.slice(-precision) : digits);
}
