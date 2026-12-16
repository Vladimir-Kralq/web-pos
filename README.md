# Web POS

> A real company project I worked on during my internship. This copy runs on a demo ERP with invented data.

A touchscreen point of sale with operator login, shift opening and closing, barcode scanning, sales and sales history. The interface is available in Bulgarian and English.

![Register](docs/screenshots/register.png)

## Run the demo

You need Node.js 22.18 or newer. No ERP, VPN, scanner or account is required.

```bash
npm install
npm run demo
```

Open http://localhost:3030, choose **Друг потребител** (Other user) and sign in with `demo@example.com` / `demo`.

The demo data lives in memory, so every restart begins with the same products and sales.

## What to try

1. Choose a register and open a shift.
2. Type a barcode and press Enter, for example `2000000010014`, `2000000020020` or `2000000040028`. You can also search by name.
3. Pay in cash, by card or with both. For a card, enter a date and any 12 digits, such as `2026-12-16/100000000001`.
4. Open the sales history, then close the shift.

| Payment | Closing a shift |
|---|---|
| ![Payment](docs/screenshots/payment.png) | ![Closing a shift](docs/screenshots/close-shift.png) |

## Tech stack

- **Frontend:** Next.js 16, React 19, TypeScript, Tailwind CSS 4, JsBarcode
- **Backend:** Next.js Route Handlers, ERPNext REST API, SQLite for barcodes and sales recovery
- **Testing:** Node.js test runner and Playwright

## My contribution

This was a team project. I worked on operator login, opening and closing shifts, register management, the interface redesign, and the Bulgarian and English versions. A teammate built the sales posting and payment recovery.

The demo ERP in `demo/` was added for this public copy and is not part of the original project.

## How it works

```
Browser  →  Next.js server  →  ERPNext API
                               └─ in the demo: demo/erp-server.mjs
```

- The browser never talks to the ERP. The server keeps the operator's ERP session and checks every request.
- Prices, taxes and totals come from the ERP and are confirmed before payment.
- Each step of a sale is recorded locally. If the connection drops, the same sale is checked and continued instead of being repeated.

## Limits

- Sales are posted as standard invoices, while closing a shift counts only ERPNext POS invoices. Sales made in the demo therefore appear in the history but not in the closing totals.
- There is no real card terminal or fiscal device.
- The demo ERP covers only the requests this app makes and is not meant for real use.

## Tests

```bash
npm test
npm run lint
npm run demo:check   # needs Google Chrome and a running demo
```

## Note

All companies, people, barcodes and amounts are fictional. The original company name, customer data, access keys and internal addresses are not included.
