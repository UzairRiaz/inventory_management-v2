import React, { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { ErrorNote, Loaded, LoadMore } from '../components/Feedback';
import { Field, MoneyInput, TextInput } from '../components/Form';
import { Page } from '../components/Layout';
import { Facts, List, Row } from '../components/List';
import { Sheet } from '../components/Sheet';
import { useGet, usePages, useSave } from '../data';
import { formatDateTime } from '../utils/dates';
import { formatMoney, money } from '../utils/format';

function differenceText(difference) {
  if (difference === 0) return <span className="good-text">Matches</span>;
  return <span className="warn-text">{formatMoney(Math.abs(difference))} {difference < 0 ? 'short' : 'extra'}</span>;
}

function ClosingSheet({ closing, onClose }) {
  const { previous, expected } = closing;
  const isFirst = expected === undefined || expected === null;
  return (
    <Sheet title="Closing" onClose={onClose}>
      <Facts
        items={[
          ['When', formatDateTime(closing.countedAt)],
          ['Counted by', closing.countedBy],
          ['In the drawer before', !isFirst && formatMoney(previous?.left)],
          ['Cash received', !isFirst && formatMoney(closing.cashIn)],
          ['Cash paid out', !isFirst && formatMoney(closing.cashOut)],
          ['Should have been', !isFirst && formatMoney(expected)],
          ['Counted', formatMoney(closing.counted)],
          ['Difference', isFirst ? 'First count' : differenceText(closing.difference)],
          ['Taken out', formatMoney(closing.takenOut)],
          ['Left in the drawer', formatMoney(closing.left)],
          ['Note', closing.note],
        ]}
      />
    </Sheet>
  );
}

function CancelledNote({ amount }) {
  if (!amount) return null;
  return (
    <p className="note">
      {amount > 0
        ? `Payments of ${formatMoney(amount)} that were in an earlier count have been cancelled since. If you gave that money back, the drawer will be short by it.`
        : `Expenses of ${formatMoney(-amount)} that were in an earlier count have been cancelled since. If that money came back, the drawer will have it extra.`}
    </p>
  );
}

export default function Closing() {
  const { api } = useAuth();
  const { busy, error, save } = useSave();
  const [checked, setChecked] = useState(false);
  const [counted, setCounted] = useState('');
  const [takenOut, setTakenOut] = useState('');
  const [note, setNote] = useState('');
  const [open, setOpen] = useState(null);
  const current = useGet('/closings/current');
  const history = usePages('/closings');

  const left = money(Number(counted || 0) - Number(takenOut || 0));
  const problem = () => {
    if (counted === '') return 'Enter the cash you counted';
    return left < 0 ? 'You cannot take out more than you counted' : '';
  };

  const submit = async () => {
    setChecked(true);
    if (problem()) return;
    const saved = await save(
      { counted: Number(counted), takenOut: Number(takenOut || 0), note },
      (body) => api.post('/closings', body),
      'Day closed'
    );
    if (!saved) return;
    setChecked(false);
    setCounted('');
    setTakenOut('');
    setNote('');
    // A sale may have been saved while counting, so show what was compared in the end.
    setOpen(saved);
  };

  return (
    <Page
      title="Daily closing"
      back="/org/menu"
      footer={
        <>
          <ErrorNote message={(checked && problem()) || error} />
          <div className="footer-total"><span>Stays in the drawer</span><strong>{formatMoney(Math.max(0, left))}</strong></div>
          <button type="button" className="btn primary" onClick={submit} disabled={busy || !current.data}>{busy ? 'Saving…' : 'Close the day'}</button>
        </>
      }
    >
      <Loaded query={current}>
        {({ last, cashIn, cashOut, expected, people, cancelled }) => (
          <div className="form">
            {last ? (
              <>
                <Facts
                  items={[
                    [`Left on ${formatDateTime(last.countedAt)}`, formatMoney(last.left)],
                    ['Cash received since', formatMoney(cashIn)],
                    ['Cash paid out since', `− ${formatMoney(cashOut)}`],
                    ['Should be in the drawer', <strong key="expected">{formatMoney(expected)}</strong>],
                  ]}
                />
                <CancelledNote amount={cancelled} />
              </>
            ) : (
              <p className="note">This is your first count. Enter the cash in the drawer now. From the next closing, the app tells you how much should be there.</p>
            )}
            <Field label="Cash you counted" hint={last && counted !== '' ? differenceText(money(Number(counted) - expected)) : undefined}>
              <MoneyInput className="input big" value={counted} onChange={setCounted} />
            </Field>
            <Field label="Taken out" hint="To the bank, or home"><MoneyInput value={takenOut} onChange={setTakenOut} /></Field>
            <Field label="Note" hint="Optional"><TextInput value={note} onChange={setNote} maxLength={500} /></Field>
            {people.some((row) => row.cashIn > 0) ? (
              <List title="Who received the cash">
                {people.filter((row) => row.cashIn > 0).map((row) => <Row key={row.name} title={row.name} end={formatMoney(row.cashIn)} />)}
              </List>
            ) : null}
          </div>
        )}
      </Loaded>
      {history.data?.length > 0 ? (
        <List title="Earlier closings">
          {history.data.map((row) => (
            <Row
              key={row._id}
              title={formatDateTime(row.countedAt)}
              sub={row.countedBy}
              end={formatMoney(row.counted)}
              endSub={row.previous ? differenceText(row.difference) : 'First count'}
              onClick={() => setOpen(row)}
            />
          ))}
        </List>
      ) : null}
      <LoadMore query={history} />
      {open ? <ClosingSheet closing={open} onClose={() => setOpen(null)} /> : null}
    </Page>
  );
}
