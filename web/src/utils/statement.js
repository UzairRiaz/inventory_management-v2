import { money } from './format';

/** Shows money taken with a sale on the sale's own line. */
export function joinPaymentsAtSale(lines) {
  const joined = [];
  for (const line of lines) {
    const last = joined[joined.length - 1];
    if (line.kind === 'payment' && last?.kind === 'sale' && last.id === line.sale && last.date === line.date) {
      joined[joined.length - 1] = { ...last, paid: last.paid + line.paid, balance: line.balance };
    } else {
      joined.push(line);
    }
  }
  return joined;
}

/** What the customer owed just before and just after a sale, and what they paid with it. */
export function balancesAtSale(statement, saleId) {
  const lines = joinPaymentsAtSale(statement.lines);
  const line = lines.find((row) => row.kind === 'sale' && row.id === saleId);
  if (!line) return null;
  return { before: money(line.balance - line.charge + line.paid), paid: money(line.paid), after: money(line.balance) };
}
