export function keypadAmount(current: string, key: string, precision: number): string {
  if (!Number.isInteger(precision) || precision < 0 || precision > 9) return current;
  let next = key === 'C' ? '' : key === '⌫' ? current.slice(0, -1) : current + key;
  if (key === '.' && !current) next = '0.';
  const pattern = new RegExp('^\\d{0,12}' + (precision ? '(?:\\.\\d{0,' + precision + '})?' : '') + '$');
  return pattern.test(next) ? next : current;
}
