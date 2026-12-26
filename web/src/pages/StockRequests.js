import React from 'react';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote } from '../components/Feedback';
import { Badge, List, Row } from '../components/List';
import { useGet, useSave } from '../data';
import { formatDateTime } from '../utils/dates';
import { formatNumber } from '../utils/format';

const TONES = { pending: 'warn', approved: 'good', rejected: 'bad' };
const NAMES = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected' };

/** Requests to approve, for managers. Staff see what happened to their own. */
export default function StockRequests() {
  const { api, canManage } = useAuth();
  const query = useGet(canManage ? '/stock/requests?status=pending' : '/stock/requests');
  const { busy, error, save } = useSave();
  const requests = canManage ? query.data : query.data?.slice(0, 3);

  if (!requests?.length) return <ErrorNote message={error || query.error?.message} onRetry={error ? undefined : query.refetch} />;

  const decide = (request, decision) =>
    save(
      { id: request._id, decision },
      () => api.post(`/stock/requests/${request._id}/${decision}`),
      decision === 'approve' ? 'Approved. Stock is updated.' : 'Request rejected'
    );

  return (
    <>
      <List title={canManage ? 'Waiting for your approval' : 'My requests'}>
        {requests.map((request) => (
          <div className="row-block" key={request._id}>
            <Row
              title={`${request.type === 'IN' ? 'Add' : 'Remove'} ${formatNumber(request.quantity)} × ${request.item?.name}`}
              sub={[request.warehouse?.name, canManage && request.requestedByName, formatDateTime(request.createdAt), request.reason]
                .filter(Boolean)
                .join(' · ')}
              endSub={canManage ? undefined : <Badge tone={TONES[request.status]}>{NAMES[request.status]}</Badge>}
            />
            {canManage ? (
              <div className="actions" style={{ marginTop: 10 }}>
                <button type="button" className="btn small" disabled={busy} onClick={() => decide(request, 'reject')}>Reject</button>
                <button type="button" className="btn primary small" disabled={busy} onClick={() => decide(request, 'approve')}>Approve</button>
              </div>
            ) : null}
          </div>
        ))}
      </List>
      <ErrorNote message={error} />
    </>
  );
}
