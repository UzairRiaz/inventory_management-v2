import React, { useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { useKeyboardInset, useScrollMemory } from '../utils/hooks';
import { OfflineBanner, UpdateBanner } from './Feedback';
import { Icon } from './Icon';
import { List, Row } from './List';
import { Sheet } from './Sheet';

const CUSTOMERS = { to: '/org/customers', label: 'Customers', icon: 'customers' };

/** The bottom bar. Staff must not see profit, so they have the customers in place of the accounts. */
const mainFor = (canManage) => [
  { to: '/org/home', label: 'Home', icon: 'home' },
  { to: '/org/sales', label: 'Sales', icon: 'sales' },
  { to: '/org/stock', label: 'Stock', icon: 'stock' },
  canManage ? { to: '/org/accounts', label: 'Accounts', icon: 'report' } : CUSTOMERS,
];

const ACCOUNT_TABS = [
  ['/org/accounts', 'Overview'],
  ['/org/customers', 'Customers'],
  ['/org/suppliers', 'Suppliers'],
];

/** The three screens behind Accounts. */
export function AccountTabs() {
  const { canManage } = useAuth();
  if (!canManage) return null;
  return (
    <nav className="choice" aria-label="Accounts">
      {ACCOUNT_TABS.map(([to, label]) => <NavLink key={to} to={to} replace>{label}</NavLink>)}
    </nav>
  );
}

/** Everything outside the bottom bar. Staff only see what they can use. */
export function menuFor({ canManage, isAdmin }) {
  const groups = [
    {
      title: 'Selling',
      items: [{ to: '/org/quotations', label: 'Quotations', icon: 'note' }, canManage && CUSTOMERS],
    },
    {
      title: 'Money',
      items: [
        { to: '/org/payments', label: 'Payments received', icon: 'payment' },
        canManage && { to: '/org/cashbook', label: 'Cash book', icon: 'book' },
        canManage && { to: '/org/closing', label: 'Daily closing', icon: 'check' },
        { to: '/org/notes', label: 'Credit and debit notes', icon: 'note' },
      ],
    },
    {
      title: 'Buying',
      items: [
        canManage && { to: '/org/purchases', label: 'Purchases', icon: 'purchase' },
        canManage && { to: '/org/suppliers', label: 'Suppliers', icon: 'supplier' },
      ],
    },
    {
      title: 'Setup',
      items: [
        isAdmin && { to: '/org/shop', label: 'Shop details', icon: 'edit' },
        { to: '/org/warehouses', label: 'Warehouses', icon: 'warehouse' },
        canManage && { to: '/org/users', label: 'Users', icon: 'customers' },
        canManage && { to: '/org/activity', label: 'Activity', icon: 'history' },
        canManage && { to: '/org/deleted', label: 'Deleted', icon: 'trash' },
        { to: '/org/account', label: 'My account', icon: 'user' },
      ],
    },
  ];
  return groups
    .map((group) => ({ ...group, items: group.items.filter(Boolean) }))
    .filter((group) => group.items.length > 0);
}

function NewSheet({ onClose }) {
  const navigate = useNavigate();
  const { canManage } = useAuth();
  // Replaces the sheet's own history entry, so Back returns to the page underneath.
  const go = (path) => navigate(path, { replace: true });
  const actions = [
    ['/org/sales/new', 'New sale', 'sales'],
    ['/org/quotations/new', 'New quotation', 'note'],
    ['/org/payments/new', 'Receive payment', 'payment'],
    canManage && ['/org/entries/new', 'Debit or credit entry', 'book'],
    canManage && ['/org/purchases/new', 'New purchase', 'purchase'],
    canManage && ['/org/closing', 'Close the day', 'check'],
    ['/org/stock/adjust', canManage ? 'Adjust stock' : 'Request stock change', 'stock'],
  ].filter(Boolean);

  return (
    <Sheet title="New" onClose={onClose}>
      <List>
        {actions.map(([path, label, icon]) => (
          <Row
            key={path}
            title={label}
            leading={<span className="row-icon"><Icon name={icon} /></span>}
            onClick={() => {
              go(path);
              onClose();
            }}
          />
        ))}
      </List>
    </Sheet>
  );
}

const NavItem = ({ to, label, icon, active }) => (
  <NavLink to={to} className={({ isActive }) => (isActive || active ? 'active' : undefined)}><Icon name={icon} /><span>{label}</span></NavLink>
);

export default function Layout() {
  const { user, canManage, isAdmin } = useAuth();
  const { pathname } = useLocation();
  const [creating, setCreating] = useState(false);
  useScrollMemory();
  useKeyboardInset();

  // Forms have their own Save bar, and a stray tap here would lose what was typed.
  const isForm = /\/(new|edit|adjust|closing)$/.test(pathname);
  const main = mainFor(canManage);
  const inAccounts = canManage && ACCOUNT_TABS.some(([path]) => pathname.startsWith(path));
  const tab = (item) => <NavItem key={item.to} {...item} active={inAccounts && item.to === '/org/accounts'} />;

  return (
    <div className="app">
      <nav className="side-nav" aria-label="Main menu">
        <div className="side-name">{user.organizationName || 'Inventory'}</div>
        <button type="button" className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={18} />New</button>
        {main.map((item) => <NavItem key={item.to} {...item} />)}
        {menuFor({ canManage, isAdmin }).map((group) => (
          <React.Fragment key={group.title}>
            <div className="side-title">{group.title}</div>
            {group.items.map((item) => <NavItem key={item.to} {...item} />)}
          </React.Fragment>
        ))}
      </nav>

      <div className="page-area">
        <OfflineBanner />
        <UpdateBanner />
        <Outlet />
      </div>

      {isForm ? null : (
        <nav className="tab-bar" aria-label="Main">
          {main.slice(0, 2).map(tab)}
          <button type="button" className="tab-new" onClick={() => setCreating(true)} aria-label="New">
            <span><Icon name="plus" size={26} /></span>
          </button>
          {main.slice(2).map(tab)}
        </nav>
      )}
      {creating ? <NewSheet onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/** Goes back, or to `fallback` when the page was opened directly from a link. */
export function useGoBack(fallback) {
  const navigate = useNavigate();
  return () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(fallback, { replace: true }));
}

/**
 * One screen: a title bar, the content, and optionally a bar that stays at the bottom.
 * `back` is where the arrow goes when the page was opened directly from a link.
 */
export function Page({ title, back, action, footer, children }) {
  const goBack = useGoBack(back);

  return (
    <div className={`page${footer ? ' with-footer' : ''}`}>
      <header className="page-header">
        {back ? <button type="button" className="icon-btn" onClick={goBack} aria-label="Back"><Icon name="back" /></button> : null}
        <h1>{title}</h1>
        {action}
        {back ? null : (
          <NavLink to="/org/menu" className="icon-btn menu-btn" aria-label="Menu"><Icon name="menu" /></NavLink>
        )}
      </header>
      <main className="page-body">{children}</main>
      {footer ? <footer className="page-footer"><div>{footer}</div></footer> : null}
    </div>
  );
}
