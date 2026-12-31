import React from 'react';
import { useAuth } from '../auth/AuthContext';
import { Icon } from '../components/Icon';
import { List, Row } from '../components/List';
import { Sheet } from '../components/Sheet';
import { useRemembered } from '../utils/hooks';

const icon = (name) => <span className="row-icon"><Icon name={name} /></span>;

const EVERYONE = [
  ['plus', 'Tap ＋ to start', 'New sales and payments are one tap away, at the bottom of the screen.'],
  ['payment', 'One payment for many bills', 'Enter what the customer gave you. It clears the oldest bills first.'],
  ['download', 'PDF bills', 'Open any sale and tap Download bill.'],
  ['note', 'Quotations', 'Tap ＋ and New quotation to offer prices. When the customer agrees, tap Make sale.'],
];
const MANAGERS = [
  ['report', 'Accounts', 'See your profit after expenses and your money in and out. Customers, suppliers and reports are there too.'],
  ['book', 'Change a balance without a sale', 'Tap ＋ and Debit or credit entry, for a loan, an extra charge or returned goods. It works for customers and suppliers.'],
  ['supplier', 'One payment for many purchases', 'Open a supplier and tap Pay supplier. It pays the oldest purchases first.'],
  ['sales', 'Sell services too', 'Open Stock, tap Add item and choose Service, for work such as repair or delivery. It needs no stock.'],
  ['close', 'Delete is now Cancel', 'A cancelled sale, payment or purchase stays visible, but no longer counts in any total.'],
  ['trash', 'Remove what you do not need', 'Delete old items, customers, suppliers and warehouses. Bring them back from Menu → Deleted.'],
  ['book', 'Cash book totals may look different', 'Purchases, supplier payments and part payments were missing before. Older ones are being added too.'],
];
const STAFF = [['stock', 'Stock changes need approval', 'Send a request, and a manager approves it. Cost prices are now only for managers.']];

/** Shown once to each person on a device, because every screen moved. */
export default function WhatsNew() {
  const { user, canManage } = useAuth();
  const [seen, setSeen] = useRemembered(`inventory.whatsNew.${user.id}`);
  if (seen) return null;
  const close = () => setSeen('1');
  return (
    <Sheet title="The app has a new look" onClose={close} footer={<button type="button" className="btn primary" onClick={close}>Start</button>}>
      <p>All your records are here. This is what changed:</p>
      <List>
        {[...EVERYONE, ...(canManage ? MANAGERS : STAFF)].map(([name, title, text]) => <Row key={title} leading={icon(name)} title={title} sub={text} />)}
      </List>
    </Sheet>
  );
}
