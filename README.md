# Multi-tenant Ledger + Inventory App

Stock, sales of goods and services, customer balances and a cash book for many shops, built for phones.

- `backend`: Express and MongoDB (Mongoose), deployed on AWS Lambda
- `web`: the app customers use (React, installable on phones)
- `frontend`: an earlier Expo app, no longer supported

## How it works

- **Cancel, never delete.** Sales, purchases, payments and cash book entries are marked `void`. They stay in the database but leave every total.
- **Delete only hides.** Items, customers, suppliers and warehouses get a `deletedAt` date, leave the lists and can be brought back from Menu → Deleted (`/api/deleted`). Deleting is refused while stock or a balance is left, and a record that gets stock or a balance again comes back by itself.
- **Services**, such as repair or delivery, are items with `itemType: 'service'`. They are sold like goods but never have stock, so a sale of only services has no warehouse. An item cannot change between service and goods once it was used.
- **Quotations** offer prices without changing stock, balances or any total. A sale made from one (`quotationId` in `POST /api/sales`) closes it, and cancelling that sale opens it again. Stock is checked when the sale is made, not before.
- **Customer payments** clear the oldest balance first, and the split can be changed. Money above what is owed is kept as an advance, which the next credit sale uses. Using an advance adds nothing to the cash book, because the money was recorded when it arrived.
- **Debits and credits** (`AccountEntry`) change what a customer owes without a sale. A debit is paid off like a credit sale, and is money out in the cash book only when money was given. A credit is added to the customer's advance, which clears what they owe, and adds nothing to the cash book. Neither counts as a sale or as profit. Suppliers have the same (`SupplierEntry`) the other way round: a credit means the shop owes more, and a debit, such as a payment for several purchases, clears the oldest first.
- **Discount** is taken off the whole sale. `sellingTotal` is the amount after it.
- **Way of payment** is `cash`, `bank` or `wallet` (Easypaisa or JazzCash). Older records have none.
- **Daily closing** compares the cash counted with what the last count left, plus cash in, minus cash out.
- **Accounts** shows profit after expenses. An expense is money out that someone typed into the cash book. Purchases and other automatic entries are not expenses, because goods count as cost when they are sold, and neither is an entry of the kind "Owner took money". Days follow `BUSINESS_UTC_OFFSET`.
- **Bills and quotations** are PDFs made on the phone (`web/src/bill.js`). They never show cost or profit.
- **Activity logs** are deleted after 90 days once `expire-activity-logs.js --apply` has been run.

## Backend setup

```bash
cd backend
cp .env.example .env
npm install
npm run dev
```

Required environment variables (`backend/.env`):
- `MONGODB_URI`
- `JWT_SECRET`
- `JWT_EXPIRES_IN`
- `SUPERADMIN_EMAIL`
- `SUPERADMIN_PASSWORD`
- `SUPERADMIN_NAME`

At startup, backend auto-creates default superadmin if it does not exist.

## Backend deployment (AWS Lambda with SAM)

From the backend folder:

```bash
cd backend
sam build
sam deploy --guided \
	--parameter-overrides \
		MongoDbUri='<your-mongodb-uri>' \
		JwtSecret='<your-jwt-secret>' \
		JwtExpiresIn='7d' \
		SuperadminEmail='<optional>' \
		SuperadminPassword='<optional>' \
		SuperadminName='Super Admin' \
		ClientOrigin='*'
```

Local SAM testing:

```bash
cd backend
sam local start-api --parameter-overrides \
	MongoDbUri='<your-mongodb-uri>' \
	JwtSecret='<your-jwt-secret>'
```

## Web app setup

```bash
cd web
cp .env.example .env
npm install
npm run start
```

Set API URL:
- `REACT_APP_API_URL=http://localhost:5000`

## Authentication APIs
- `POST /api/auth/superadmin/login`
- `POST /api/auth/organization/login` (organizationCode + email + password)

All protected APIs require:
- `Authorization: Bearer <token>`

## Superadmin APIs
- `GET /api/organizations`
- `POST /api/superadmin/organizations`
- `POST /api/superadmin/admins`
- `POST /api/superadmin/organizations/with-admin`

## Organization APIs
- Users: `/api/users` (admin and manager)
- Stock: `/api/warehouses`, `/api/items`, `/api/stock`
- Sales: `/api/sales`, `/api/sales/profit/summary`
- Quotations: `/api/quotations` (everyone makes, edits and cancels them)
- Customers and their payments: `/api/customers`, `/api/receipts`
- Debits and credits without a sale or purchase: `/api/entries` for customers, `/api/supplier-entries` for suppliers (admin and manager)
- Buying: `/api/purchases`, `/api/vendors` (admin and manager)
- Accounts: `/api/accounts/now`, `/api/accounts/period` (admin and manager)
- Cash book: `/api/ledger`, `/api/ledger/profit/summary` (admin and manager)
- Daily closing: `/api/closings`, `/api/closings/current` (admin and manager)
- Shop details for the bill: `/api/shop` (everyone reads, admin changes)
- Other: `/api/dashboard`, `/api/notes`, `/api/activity`

## Roles
- **Super admin** creates shops and their admins, and cannot open a shop's records.
- **Admin** can do everything in the shop.
- **Manager** can do everything except add or change users, change shop details and cancel cash book entries.
- **Staff** sell, make quotations, receive payments and request stock changes. They never see cost, profit, purchases or the cash book.

## Tests

```bash
cd backend
npm test
```

The tests start their own temporary MongoDB.

## Maintenance scripts

They are in `backend/scripts`. Each one explains itself at the top, refuses a database that is not local unless `--remote` is given, and changes nothing without `--apply`. Back up first.

| Script | What it does |
|---|---|
| `verify-totals.js` | Prints the totals to compare before and after a release. Never writes. |
| `scrub-activity-passwords.js` | Removes passwords that old versions wrote to the activity log |
| `start-stock-history.js` | Gives existing stock a first line of history |
| `backfill-ledger.js` | Adds cash book entries for old payments that had none |
| `expire-activity-logs.js` | Deletes activity older than 90 days, from then on. Run it after the scrub script. |
