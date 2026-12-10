function field(value) {
  if (value == null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^\s*[=@+-]/u.test(text)) text = "'" + text;
  return /[,\r\n"]/u.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function csv(head, rows) {
  return [head, ...rows].map(row => row.map(field).join(',')).join('\r\n') + '\r\n';
}

export function movementExport(report) {
  return csv(['县域', '年度', '编号', '门店', '时间 UTC', '变动', '涉及分', '变动后可用分',
    '变动后预留分', '变动后确认分'], report.rows.map(row => [
    report.title, report.year, row.id, row.merchant, row.at, row.status, row.amount, row.available,
    row.reserved, row.confirmed,
  ]));
}
