export class Fault extends Error {
  constructor(code, message, status = 400, detail) {
    super(message);
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export function must(ok, code, message, status, detail) {
  if (!ok) throw new Fault(code, message, status, detail);
}

export function int(value, min, max, label) {
  must(Number.isSafeInteger(value) && value >= min && value <= max, 'integer', label + '超出范围');
  return value;
}

export function label(value, length, name) {
  must(typeof value === 'string' && value.trim() && value.length <= length &&
    !/[\u0000-\u001f\u007f]/u.test(value), 'text', name + '为空、过长或含有控制字符');
  return value.trim().normalize('NFC');
}

export function month(value) {
  must(typeof value === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(value), 'month', '月份格式无效');
  return value;
}

export function moveMonth(value, count) {
  const [year, part] = month(value).split('-').map(Number);
  const next = year * 12 + part - 1 + count;
  return Math.floor(next / 12) + '-' + String(next % 12 + 1).padStart(2, '0');
}

export function rounded(amount, numerator, denominator) {
  const value = BigInt(amount) * BigInt(numerator);
  const divisor = BigInt(denominator);
  return Number((value * 2n + divisor) / (2n * divisor));
}

export function normalized(value) {
  if (Array.isArray(value)) return value.map(normalized);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalized(value[key])]));
  }
  return value;
}
