# Invoice Generator

A self-hosted invoicing app: **login-protected multi-page UI**, invoice CRUD with PDF generation, delivery via **email (SMTP)** and **WhatsApp** (PDF attached, payment link printed inside), **payment status tracking**, customer management, and **MongoDB** storage.

## Quick start

Requires MongoDB running locally (`brew services start mongodb-community`) or a MongoDB Atlas URI.

```bash
npm install
cp .env.example .env   # set MONGODB_URI, SMTP_*, WHATSAPP_* etc.
npm start              # or: npm run dev
```

Open http://localhost:3000 — sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD` from `.env` (defaults: admin@invoice.local / admin123).

## Pages

- **Dashboard** — revenue stats, 6-month chart, recent invoices, integration status
- **Invoices** — search + status filter, one-click ⚡ Send per row
- **New/Edit Invoice** — 32 currencies, customer picker (saved customers autofill), save-as-customer, "Save & Send" one-click
- **Invoice detail** — PDF, send email/WhatsApp/both, mark paid, duplicate, delete, payment link, activity log
- **Customers** — CRUD address book reused in invoice form
- **Settings** — business profile, change password, integration status

## Features

- Invoice CRUD with auto-numbering (`INV-YYYY-0001`), line items, tax %, discount, multi-currency
- Branded PDF invoice generation (view/print/download per invoice)
- **Email delivery** via SMTP (Gmail app password supported) with PDF attached
- **WhatsApp delivery** — two modes:
  - *Cloud API (Meta)*: automatically sends the invoice summary text **plus the PDF as a document** with the payment link in the caption (see setup below)
  - *wa.me fallback*: generates a click-to-send link when API keys aren't configured (PDF can't be attached via wa.me — the payment link is included in the message instead)
- **Login & users** — session auth (7-day cookies), admin seed account, password change
- **Payment tracking**: mark invoices paid with method + date; overdue auto-flagged by due date; activity log per invoice
- **Payment links**: per-invoice UPI/Razorpay/Stripe link, printed on the PDF and included in messages
- Dashboard stats: totals, paid, pending, overdue
- REST API for every action (usable by scripts/other apps)

## Configuration (.env)

| Variable | Purpose |
|---|---|
| `MONGODB_URI` / `MONGODB_DB` | MongoDB connection (default `mongodb://localhost:27017`, db `invoicer`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | First-run admin login |
| `BUSINESS_*` | Fallback business details (overridable in Settings UI) |
| `SMTP_HOST/PORT/USER/PASS/FROM` | Email sending. For Gmail: enable 2FA → create an [App Password](https://myaccount.google.com/apppasswords) |
| `WHATSAPP_PHONE_NUMBER_ID` + `WHATSAPP_ACCESS_TOKEN` | Meta WhatsApp Cloud API — enables automatic **PDF document** sending. Leave empty to use wa.me links |
| `WHATSAPP_FROM_NUMBER` | Your WhatsApp Business number (digits + country code) |
| `WHATSAPP_FALLBACK_LINK` | `false` disables WhatsApp entirely |
| `DEFAULT_PAYMENT_LINK`, `DEFAULT_CURRENCY` | Defaults for new invoices |

### WhatsApp Cloud API setup (for automatic PDF sending)

1. Go to https://developers.facebook.com → **My Apps** → **Create App** → type *Business*.
2. Add the **WhatsApp** product. Meta gives you a free **test phone number** immediately.
3. In WhatsApp → API Setup, copy the **Phone number ID** and a temporary **access token** (24h) — or create a permanent **System User token** in Business Settings for production.
4. Put them in `.env` as `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN`, then restart.
5. With the test number you can only message **recipient numbers you add** under "To" → "Manage phone number list". For real customers, verify your own business number instead.

Once configured, clicking **WhatsApp** / **Send Both** delivers the PDF file + payment link automatically — no extra clicks.

## API

| Method | Route | Description |
|---|---|---|
| GET | `/api/invoices` | List invoices + stats |
| POST | `/api/invoices` | Create invoice `{customer, business, items[], due_date, payment_link, ...}` |
| GET/PATCH | `/api/invoices/:id` | Read / update invoice |
| GET | `/api/invoices/:id/pdf` | Download PDF |
| PATCH | `/api/invoices/:id/status` | `{status, payment_method, payment_date}` |
| PATCH | `/api/invoices/:id/payment-link` | Set payment link |
| POST | `/api/invoices/:id/send` | `{channel: "email"\|"whatsapp"\|"both"}` |
| GET | `/api/config` | Integration status + business defaults |

Data is stored in MongoDB (database `invoicer`: `invoices`, `activity`, `users`, `sessions`, `customers`, `settings`, `counters`).
