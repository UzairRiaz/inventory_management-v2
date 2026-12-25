import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { useAuth } from '../../auth/AuthContext';
import { ErrorBanner, Screen, Section, Select, Tabs } from '../../components/ui';
import { useSubmit } from '../../utils/useSubmit';

export default function InventoryCreate() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const [warehouses, setWarehouses] = useState([]);
  const [items, setItems] = useState([]);
  const [warehouseId, setWarehouseId] = useState('');
  const [itemId, setItemId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [adjustType, setAdjustType] = useState('IN');
  const [manufacturingPrice, setManufacturingPrice] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const { busy, submit } = useSubmit();

  const loadOptions = async () => {
    try {
      const [warehouseData, itemData] = await Promise.all([api.getWarehouses(token), api.getItems(token)]);
      setWarehouses(warehouseData);
      setItems(itemData);
      if (!warehouseId && warehouseData[0]?._id) setWarehouseId(warehouseData[0]._id);
      if (!itemId && itemData[0]?._id) setItemId(itemData[0]._id);
    } catch (err) {
      setError(err.message);
    }
  };

  const onSubmit = async (event) => {
    event.preventDefault();
    try {
      if (!warehouseId || !itemId) {
        setError('Please select warehouse and item');
        return;
      }

      if (user.role === 'staff') {
        const request = { warehouseId, itemId, quantity: Number(quantity || 0), type: adjustType, reason };
        if (await submit(request, (body) => api.createStockRequest(token, body))) navigate('/org/inventory');
        return;
      }

      const saved = await submit({
        warehouseId,
        itemId,
        quantity: Number(quantity || 0),
        type: adjustType,
        ...(adjustType === 'IN' && manufacturingPrice !== '' ? { manufacturingPrice: Number(manufacturingPrice) } : {}),
      }, (body) => api.adjustStock(token, body));

      if (saved) navigate('/org/inventory');
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    loadOptions();
  }, []);

  return (
    <Screen>
      <Section title={user.role === 'staff' ? 'Request Inventory Adjustment' : 'Adjust Inventory'} icon="NEW">
        <form onSubmit={onSubmit}>
          <div className="field-label">Warehouse</div>
          <Select
            value={warehouseId}
            onChange={setWarehouseId}
            placeholder="Select warehouse"
            items={warehouses.map((warehouse) => ({ label: warehouse.name, value: warehouse._id }))}
          />

          <div className="field-label">Item</div>
          <Select
            value={itemId}
            onChange={setItemId}
            placeholder="Select item"
            items={items.map((item) => ({ label: item.name, value: item._id }))}
          />

          <label className="field-label">Quantity</label>
          <input className="input" value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="Quantity" type="number" inputMode="decimal" min="0" step="any" />

          <div className="field-label">What is changing?</div>
          <Tabs
            tabs={[{ id: 'IN', label: 'Add stock' }, { id: 'OUT', label: 'Remove stock' }]}
            active={adjustType}
            onChange={setAdjustType}
          />

          {user.role === 'staff' ? (
            <>
              <label className="field-label">Reason</label>
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged, counted again" />
              <div className="meta-text">An admin or manager must approve this before stock changes.</div>
            </>
          ) : null}

          {adjustType === 'IN' && user.role !== 'staff' && (
            <>
              <label className="field-label">Manufacturing Cost (optional — updates item)</label>
              <input
                className="input"
                value={manufacturingPrice}
                onChange={(e) => setManufacturingPrice(e.target.value)}
                placeholder="Leave blank to keep existing price"
              />
            </>
          )}

          <ErrorBanner message={error} />

          <div className="actions-row">
            <button className="btn" type="submit" disabled={busy}>
              {busy ? 'Saving…' : user.role === 'staff' ? 'Request Adjustment' : 'Adjust Stock'}
            </button>
          </div>
        </form>
      </Section>
    </Screen>
  );
}
