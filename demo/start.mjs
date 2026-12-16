// npm run demo: starts the demo ERP and the POS together.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createErp } from './erp-server.mjs';
import { operators, registers } from './data.mjs';

const port = process.env.PORT || '3030';
const erp = createErp().listen(Number(process.env.DEMO_ERP_PORT || 8098), '127.0.0.1');
await once(erp, 'listening');
const origin = `http://127.0.0.1:${erp.address().port}`;
// The demo ERP forgets its documents, so the register's own records must be fresh as well.
const state = await mkdtemp(path.join(os.tmpdir(), 'nota-pos-demo-'));
// Explicit values win over .env.local, so the demo can never reach a real ERP.
const env = { ...process.env, NODE_ENV: 'development', NEXT_PUBLIC_DEMO: 'true', ERPNEXT_BASE_URL: origin, NOTA_APP_ORIGIN: '', NOTA_LIVE_SALES_ERP_ORIGIN: origin,
  NOTA_ENABLE_SHIFT_OPENING: 'true', NOTA_ENABLE_SHIFT_CLOSING: 'true', NOTA_ENABLE_LIVE_SALES: 'true', NOTA_CARD_MODE_OF_PAYMENT: 'Card', NOTA_OPENING_PRESETS: '0,50,100,200',
  NOTA_CARD_TERMINALS: JSON.stringify(Object.fromEntries(registers.map((name, i) => [name, `DEMO/MERCHANT01/TERMINAL0${i + 1}`]))),
  NOTA_DIRECTORY_TOKEN: '', NOTA_INSPECTION_TOKEN: '', NOTA_SALES_DB: path.join(state, 'sales.sqlite'), NOTA_BARCODE_DB: path.join(state, 'barcodes.sqlite') };
const app = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--port', port], { stdio: 'inherit', env });
console.log(`\nDemo: http://localhost:${port}  user: ${operators[0].name}  password: ${operators[0].password}\n`);
async function stop(code) { app.kill(); erp.close(); erp.closeAllConnections(); await rm(state, { recursive: true, force: true }).catch(() => {}); process.exit(code); }
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop(0));
app.on('exit', code => void stop(code ?? 1));
