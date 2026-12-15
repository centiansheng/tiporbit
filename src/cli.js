'use strict';
/**
 * TipOrbit CLI
 *   node src/cli.js demo            Full testnet demo: fund agent + 2 creators,
 *                                   split one tip, verify on Horizon.
 *   node src/cli.js balance <G...>  Show testnet XLM balance.
 *   node src/cli.js verify <hash>   Verify a testnet transaction.
 */
const fs = require('fs');
const path = require('path');
const { createFundedWallet, getBalance, splitAmount, sendTip, verifyTx } = require('./tiporbit');

async function demo() {
  console.log('TipOrbit demo — Stellar TESTNET (free Friendbot funds, no real money)\n');
  console.log('1) Creating + funding agent wallet and two creator wallets...');
  const agent = await createFundedWallet();
  const creatorA = await createFundedWallet();
  const creatorB = await createFundedWallet();
  console.log('   agent    ', agent.publicKey(), 'balance', await getBalance(agent.publicKey()), 'XLM');
  console.log('   creator A', creatorA.publicKey());
  console.log('   creator B', creatorB.publicKey());

  // Secrets are testnet-only demo keys; keep them local and gitignored.
  const walletFile = path.join(__dirname, '..', '.demo-wallets.json');
  fs.writeFileSync(walletFile, JSON.stringify({
    note: 'TESTNET ONLY demo keys. Never reuse on mainnet.',
    agent: { publicKey: agent.publicKey(), secret: agent.secret() },
    creatorA: { publicKey: creatorA.publicKey(), secret: creatorA.secret() },
    creatorB: { publicKey: creatorB.publicKey(), secret: creatorB.secret() },
  }, null, 2), { mode: 0o600 });

  console.log('\n2) Agent splits a 12 XLM tip: 70% creator A / 30% creator B, one transaction...');
  const recipients = splitAmount('12', [
    { address: creatorA.publicKey(), percent: 70, label: 'Creator A (video)' },
    { address: creatorB.publicKey(), percent: 30, label: 'Creator B (music)' },
  ]);
  const receipt = await sendTip({
    secret: agent.secret(),
    recipients,
    memo: 'TipOrbit: great stream!',
    policy: { maxTotalXlm: 50, maxPerRecipientXlm: 25 },
  });
  console.log('   tx hash  ', receipt.hash);
  console.log('   ledger   ', receipt.ledger);
  console.log('   explorer ', receipt.explorerUrl);

  console.log('\n3) Verifying the transaction back from Horizon...');
  const verified = await verifyTx(receipt.hash);
  console.log(JSON.stringify(verified, null, 2));
  console.log('\nBalances after tip: A =', await getBalance(creatorA.publicKey()),
    'XLM, B =', await getBalance(creatorB.publicKey()), 'XLM');

  const receiptFile = path.join(__dirname, '..', 'demo-receipt.json');
  fs.writeFileSync(receiptFile, JSON.stringify({ receipt, verified }, null, 2));
  console.log('\nReceipt saved to demo-receipt.json');
  if (!verified.successful || verified.payments.length !== 2) process.exit(1);
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'demo') return demo();
  if (cmd === 'balance' && arg) { console.log(arg, await getBalance(arg), 'XLM (testnet)'); return; }
  if (cmd === 'verify' && arg) { console.log(JSON.stringify(await verifyTx(arg), null, 2)); return; }
  console.log('Usage: node src/cli.js demo | balance <G...> | verify <tx-hash>');
  process.exit(cmd ? 1 : 0);
}

main().catch((e) => {
  console.error('Error:', e.response?.data?.extras?.result_codes || e.message);
  process.exit(1);
});
