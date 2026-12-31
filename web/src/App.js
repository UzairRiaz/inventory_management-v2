import React, { useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { ToastProvider } from './components/Feedback';
import Layout from './components/Layout';
import { createQueryClient } from './data';
import Accounts from './pages/Accounts';
import AdjustStock from './pages/AdjustStock';
import CashBook from './pages/CashBook';
import Closing from './pages/Closing';
import CustomerAccount, { UnsavedCustomer } from './pages/CustomerAccount';
import Customers from './pages/Customers';
import Deleted from './pages/Deleted';
import EntryForm from './pages/EntryForm';
import Home from './pages/Home';
import ItemDetail from './pages/ItemDetail';
import { OrganizationLogin, SuperAdminLogin } from './pages/Login';
import Payments from './pages/Payments';
import PurchaseDetail from './pages/PurchaseDetail';
import NewPurchase from './pages/PurchaseForm';
import Purchases from './pages/Purchases';
import QuotationDetail from './pages/QuotationDetail';
import { EditQuotation, NewQuotation } from './pages/QuotationForm';
import Quotations from './pages/Quotations';
import ReceivePayment from './pages/ReceivePayment';
import SaleDetail from './pages/SaleDetail';
import { EditSale, NewSale } from './pages/SaleForm';
import Sales from './pages/Sales';
import { Account, Activity, Menu, Notes, SuperAdmin, Users, Warehouses } from './pages/Setup';
import ShopDetails from './pages/ShopDetails';
import Stock from './pages/Stock';
import Suppliers, { SupplierAccount } from './pages/Suppliers';

const homeOf = (user) => (user?.role === 'superadmin' ? '/superadmin' : '/org/home');

function RequireLogin({ superadmin, children }) {
  const { user, sessionEnded } = useAuth();
  const location = useLocation();
  if (!user) {
    // After an expired login, return to the same page.
    const from = sessionEnded ? `${location.pathname}${location.search}` : undefined;
    return <Navigate to={superadmin ? '/login/superadmin' : '/login'} replace state={{ from }} />;
  }
  if ((user.role === 'superadmin') !== Boolean(superadmin)) return <Navigate to={homeOf(user)} replace />;
  return children;
}

function LoginOnly({ children }) {
  const { user } = useAuth();
  const location = useLocation();
  return user ? <Navigate to={location.state?.from || homeOf(user)} replace /> : children;
}

/** Pages that staff cannot use. The API refuses them too. */
function ManagerOnly({ children }) {
  const { canManage } = useAuth();
  return canManage ? children : <Navigate to="/org/home" replace />;
}

function AdminOnly({ children }) {
  const { isAdmin } = useAuth();
  return isAdmin ? children : <Navigate to="/org/home" replace />;
}

const manager = (page) => <ManagerOnly>{page}</ManagerOnly>;

/** Addresses used by earlier versions, which people may have saved. */
const OLD_ADDRESSES = {
  inventory: 'stock',
  'inventory/new': 'stock/adjust',
  purchase: 'purchases',
  ledger: 'cashbook',
  'ledger/new': 'cashbook',
  'customer-sales': 'customers',
  setup: 'menu',
  'setup/sales': 'sales',
  'setup/sales/new': 'sales/new',
  'setup/payments': 'payments',
  'setup/payments/new': 'payments/new',
  'setup/warehouses': 'warehouses',
  'setup/items': 'stock',
  'setup/notes': 'notes',
  'setup/users': 'users',
  'setup/customers': 'customers',
  'setup/vendors': 'suppliers',
  'setup/profit': 'accounts',
  reports: 'accounts',
  'setup/activity': 'activity',
};

function AppRoutes() {
  const { user } = useAuth();
  return (
    <Routes>
      <Route path="/login" element={<LoginOnly><OrganizationLogin /></LoginOnly>} />
      <Route path="/login/org" element={<Navigate to="/login" replace />} />
      <Route path="/login/superadmin" element={<LoginOnly><SuperAdminLogin /></LoginOnly>} />
      <Route path="/superadmin" element={<RequireLogin superadmin><SuperAdmin /></RequireLogin>} />

      <Route path="/org" element={<RequireLogin><Layout /></RequireLogin>}>
        <Route path="home" element={<Home />} />
        <Route path="menu" element={<Menu />} />
        <Route path="sales" element={<Sales />} />
        <Route path="sales/new" element={<NewSale />} />
        <Route path="sales/:id" element={<SaleDetail />} />
        <Route path="sales/:id/edit" element={manager(<EditSale />)} />
        <Route path="quotations" element={<Quotations />} />
        <Route path="quotations/new" element={<NewQuotation />} />
        <Route path="quotations/:id" element={<QuotationDetail />} />
        <Route path="quotations/:id/edit" element={<EditQuotation />} />
        <Route path="accounts" element={manager(<Accounts />)} />
        <Route path="customers" element={<Customers />} />
        <Route path="customers/unsaved" element={<UnsavedCustomer />} />
        <Route path="customers/:id" element={<CustomerAccount />} />
        <Route path="entries/new" element={manager(<EntryForm />)} />
        <Route path="payments" element={<Payments />} />
        <Route path="payments/new" element={<ReceivePayment />} />
        <Route path="stock" element={<Stock />} />
        <Route path="stock/adjust" element={<AdjustStock />} />
        <Route path="stock/:id" element={<ItemDetail />} />
        <Route path="purchases" element={manager(<Purchases />)} />
        <Route path="purchases/new" element={manager(<NewPurchase />)} />
        <Route path="purchases/:id" element={manager(<PurchaseDetail />)} />
        <Route path="suppliers" element={manager(<Suppliers />)} />
        <Route path="suppliers/account" element={manager(<SupplierAccount />)} />
        <Route path="cashbook" element={manager(<CashBook />)} />
        <Route path="closing" element={manager(<Closing />)} />
        <Route path="shop" element={<AdminOnly><ShopDetails /></AdminOnly>} />
        <Route path="notes" element={<Notes />} />
        <Route path="warehouses" element={<Warehouses />} />
        <Route path="users" element={manager(<Users />)} />
        <Route path="activity" element={manager(<Activity />)} />
        <Route path="deleted" element={manager(<Deleted />)} />
        <Route path="account" element={<Account />} />
        {Object.entries(OLD_ADDRESSES).map(([from, to]) => (
          <Route key={from} path={from} element={<Navigate to={`/org/${to}`} replace />} />
        ))}
      </Route>

      <Route path="*" element={<Navigate to={user ? homeOf(user) : '/login'} replace />} />
    </Routes>
  );
}

export default function App() {
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ToastProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </ToastProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
