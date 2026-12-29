import React, { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { DownloadButton } from '../components/Download';
import { Loaded } from '../components/Feedback';
import { Page } from '../components/Layout';
import { SavedLines } from '../components/Lines';
import { Facts } from '../components/List';
import { VoidSheet } from '../components/Sheet';
import { useGet } from '../data';
import { formatDate, formatDateTime } from '../utils/dates';
import { billNumber, formatMoney } from '../utils/format';
import { isExpired } from './Quotations';

function QuotationView({ quotation }) {
  const { api, user, canManage } = useAuth();
  const [cancelling, setCancelling] = useState(false);
  const isVoid = quotation.status === 'void';
  const isOpen = !isVoid && !quotation.sale;
  const customerId = quotation.customer?._id;
  const customerName = quotation.customer?.name || quotation.customerName;

  const statusText = () => {
    if (isVoid) return 'Cancelled';
    if (quotation.sale) return 'Sold';
    if (isExpired(quotation)) return `Expired on ${formatDate(quotation.validUntil)}`;
    return quotation.validUntil ? `Valid until ${formatDate(quotation.validUntil)}` : 'Open';
  };

  const make = async () => {
    // Loaded on the first PDF, so that opening the app stays fast.
    const [{ createQuotation }, shop] = await Promise.all([import('../bill'), api.get('/shop')]);
    const file = await createQuotation({ quotation, shop: { ...shop, name: shop.name || user.organizationName || 'Quotation' } });
    return { file, name: `Quotation ${billNumber(quotation)} ${customerName}.pdf` };
  };

  return (
    <>
      <div className={`balance ${isVoid ? 'void' : ''} ${quotation.sale ? 'settled' : ''}`}>
        <div className="balance-label">{customerName}</div>
        <div className="balance-amount">{formatMoney(quotation.sellingTotal)}</div>
        <div className="balance-sub">{statusText()}</div>
      </div>

      {isOpen ? <Link className="btn primary" to={`/org/sales/new?quotation=${quotation._id}`}>Make sale</Link> : null}
      {quotation.sale ? <Link className="btn primary" to={`/org/sales/${quotation.sale}`}>Open sale</Link> : null}
      {isVoid ? null : <DownloadButton label="Download quotation" make={make} />}

      <SavedLines record={quotation} />

      <Facts
        items={[
          ['Quotation no.', billNumber(quotation)],
          ['Date', formatDateTime(quotation.quotedAt)],
          ['Valid until', quotation.validUntil && formatDate(quotation.validUntil)],
          ['Made by', quotation.quotedBy],
          ['Customer', customerId ? <Link className="link-btn" to={`/org/customers/${customerId}`}>Open account</Link> : 'Not saved'],
          ['Cancelled', isVoid && `${formatDate(quotation.voidedAt)} by ${quotation.voidedBy}`],
          ['Reason', quotation.voidReason],
        ]}
      />

      {canManage && isOpen ? (
        <div className="actions">
          <Link className="btn" to={`/org/quotations/${quotation._id}/edit`}>Edit</Link>
          <button type="button" className="btn danger-text" onClick={() => setCancelling(true)}>Cancel quotation</button>
        </div>
      ) : null}

      {cancelling ? (
        <VoidSheet
          title="Cancel quotation"
          path={`/quotations/${quotation._id}/void`}
          send={api.post}
          effect="No sale can be made from it any more."
          message="Quotation cancelled"
          onClose={() => setCancelling(false)}
        />
      ) : null}
    </>
  );
}

export default function QuotationDetail() {
  const { id } = useParams();
  const query = useGet(`/quotations/${id}`);
  return (
    <Page title="Quotation" back="/org/quotations">
      <Loaded query={query}>{(quotation) => <QuotationView quotation={quotation} />}</Loaded>
    </Page>
  );
}
