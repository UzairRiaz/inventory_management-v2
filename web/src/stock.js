import { useMemo } from 'react';
import { useGet } from './data';

export const isRaw = (item) => item?.itemType === 'raw_material';
/** Repair, delivery and so on: sold like any item, but there is no stock to run out of. */
export const isService = (item) => item?.itemType === 'service';

/** The warehouse to start with: the last one used here, or else the best stocked. */
export function startingWarehouse({ warehouses, items }, remembered) {
  if (warehouses.some((row) => row._id === remembered)) return remembered;
  const stocked = (warehouse) => items.filter((item) => item.places[warehouse._id] > 0).length;
  return [...warehouses].sort((a, b) => stocked(b) - stocked(a))[0]?._id || '';
}

/** Items joined with their stock: total quantity and quantity per warehouse. */
export function useStock() {
  const items = useGet('/items');
  const stock = useGet('/stock');
  const warehouses = useGet('/warehouses');

  const data = useMemo(() => {
    if (!items.data || !stock.data || !warehouses.data) return undefined;
    const byItem = new Map();
    for (const row of stock.data) {
      const id = row.item?._id;
      if (!byItem.has(id)) byItem.set(id, {});
      byItem.get(id)[row.warehouse?._id] = row.quantity;
    }
    const rows = items.data.map((item) => {
      const places = byItem.get(item._id) || {};
      const quantity = Object.values(places).reduce((sum, value) => sum + value, 0);
      return { ...item, places, quantity, isLow: item.reorderLevel != null && quantity <= item.reorderLevel };
    });
    return { items: rows, byId: new Map(rows.map((row) => [row._id, row])), warehouses: warehouses.data };
  }, [items.data, stock.data, warehouses.data]);

  const failed = [items, stock, warehouses].find((query) => query.isError);
  return {
    data,
    isError: Boolean(failed),
    error: failed?.error,
    refetch: () => [items, stock, warehouses].forEach((query) => query.refetch()),
  };
}
