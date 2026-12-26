const COST_FIELDS = new Set([
  'manufacturingPrice',
  'unitManufacturingPrice',
  'lineManufacturingTotal',
  'manufacturingTotal',
  'lineProfit',
  'profit',
]);

/** Copies a response without cost prices or profit. */
export function withoutCosts(value) {
  if (Array.isArray(value)) return value.map(withoutCosts);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !COST_FIELDS.has(key))
        .map(([key, entry]) => [key, withoutCosts(entry)])
    );
  }
  return value;
}

/** Applied to every staff response, so a new endpoint cannot leak costs by accident. */
export function hideCosts(res) {
  const sendJson = res.json.bind(res);
  res.json = (body) => sendJson(withoutCosts(JSON.parse(JSON.stringify(body ?? null))));
}
