import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { useAuth } from '../auth/AuthContext';
import { Badge, ErrorBanner, formatDateTime } from './ui';

const STATUS_VARIANT = { pending: 'warning', approved: 'success', rejected: 'danger' };

/** Waiting stock requests for admins and managers; staff see their own recent ones. */
export default function StockRequests({ onDecided }) {
  const { token, user } = useAuth();
  const canDecide = user?.role !== 'staff';
  const [requests, setRequests] = useState([]);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await api.getStockRequests(token, canDecide ? 'pending' : undefined);
      setRequests(canDecide ? data : data.slice(0, 5));
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [token, canDecide]);

  useEffect(() => {
    load();
  }, [load]);

  const decide = async (request, decision) => {
    setBusyId(request._id);
    try {
      await api.decideStockRequest(token, request._id, decision);
      await Promise.all([load(), onDecided?.()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  if (requests.length === 0 && !error) return null;

  return (
    <div className="list-wrapper">
      <div className="list-title">{canDecide ? 'Waiting for approval' : 'My requests'}</div>
      <ErrorBanner message={error} onRetry={load} />
      {requests.map((request) => (
        <div key={request._id} className="card">
          <div className="record-card-title">
            {request.type === 'IN' ? 'Add' : 'Remove'} {request.quantity} × {request.item?.name}
          </div>
          <div className="meta-text">
            {request.warehouse?.name} · {request.requestedByName} · {formatDateTime(request.createdAt)}
          </div>
          {request.reason ? <div className="meta-text">Reason: {request.reason}</div> : null}
          {canDecide ? (
            <div className="actions-row">
              <button type="button" className="btn success" disabled={busyId === request._id} onClick={() => decide(request, 'approve')}>Approve</button>
              <button type="button" className="btn ghost" disabled={busyId === request._id} onClick={() => decide(request, 'reject')}>Reject</button>
            </div>
          ) : (
            <Badge variant={STATUS_VARIANT[request.status]}>{request.status}</Badge>
          )}
        </div>
      ))}
    </div>
  );
}
