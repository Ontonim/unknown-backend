/**
 * Test provider diye NOKOL deposit: cholonto local server-e signed webhook pathay. Website diye wallet test-er jonno.
 *
 *   npm run wallet:test-deposit -- <deposit-address> <asset> <network> <amount> [pending|confirmed]
 *
 * Age app-er Deposit screen theke address nao. Server-e CRYPTO_PROVIDER=test ar CRYPTO_WEBHOOK_SECRET lage.
 * Asol coin-er sathe kono somporko nai.
 */
import 'dotenv/config';
import { createHmac, randomBytes } from 'node:crypto';

const [address, asset, network, amount, status = 'confirmed'] = process.argv.slice(2);
const secret = process.env.CRYPTO_WEBHOOK_SECRET;
const base = process.env.API_PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`;

if (!address || !asset || !network || !amount) {
  console.error('Usage: npm run wallet:test-deposit -- <address> <USDT|USDC> <TRC20|ERC20|BEP20> <amount> [pending|confirmed]');
  process.exit(1);
}
if (!secret || process.env.CRYPTO_PROVIDER !== 'test' || !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) {
  console.error('Shudhu local server-e: .env-e CRYPTO_PROVIDER=test, CRYPTO_WEBHOOK_SECRET lage, ar API_PUBLIC_URL local hote hobe.');
  process.exit(1);
}

async function main(key: string) {
  const txHash = randomBytes(32).toString('hex');
  const body = JSON.stringify({ type: 'deposit', eventId: `test-${txHash}`, status, address, asset, network, amount, txHash });
  const res = await fetch(`${base}/api/webhooks/crypto`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webhook-signature': createHmac('sha256', key).update(body).digest('hex') },
    body,
  });
  console.log(res.status, await res.text(), `txHash=${txHash}`);
  process.exit(res.ok ? 0 : 1);
}

void main(secret);
