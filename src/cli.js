'use strict';
/**
 * TipOrbit CLI
 *   node src/cli.js demo            Full testnet demo: fund agent + 2 creators,
 *                                   split one tip, verify on Horizon.
 *   node src/cli.js plan            Offline dry-run: preview a split tip and
 *                                   its policy verdict (no network, no signing).
 *   node src/cli.js guardrail       Offline demo: a hijacked agent tries to
 *                                   overspend and is blocked three ways.
 *   node src/cli.js balance <G...>  Show testnet XLM balance.
 *   node src/cli.js verify <hash>   Verify a testnet transaction.
 */
const fs = require('fs');
const path = require('path');
const StellarSdk = require('@stellar/stellar-sdk');
const {
  createFundedWallet, getBalance, splitAmount, sendTip, verifyTx,
  planTip, createSpendTracker,
} = require('./tiporbit');

const DEMO_POLICY = { maxTotalXlm: 50, maxPerRecipientXlm: 25, maxRecipients: 10 };

/** Offline dry-run with throwaway addresses — deterministic, judge-friendly. */
function plan() {
  const creatorA = StellarSdk.Keypair.random().publicKey();
  const creatorB = StellarSdk.Keypair.random().publicKey();
  const tracker = createSpendTracker({ budgetXlm: 100 });
  const p = planTip({
    totalXlm: '12', memo: 'TipOrbit: great stream!', policy: DEMO_POLICY, tracker,
    shares: [
      { address: creatorA, percent: 70, label: 'Creator A (video)' },
      { address: creatorB, percent: 30, label: 'Creator B (music)' },
    ],
  });
  console.log('TipOrbit plan — dry run, nothing signed, nothing sent\n');
  console.log(JSON.stringify(p, null, 2));
  console.log('\nVerdict: ALLOWED — inside every cap. One transaction, two payment operations.');
}

/** The attack the guardrails exist for: prompt-hijacked agent, three attempts. */
function guardrail() {
  const attacker = StellarSdk.Keypair.random().publicKey();
  const creator = StellarSdk.Keypair.random().publicKey();
  const tracker = createSpendTracker({ budgetXlm: 30 });
  const attempts = [
    ['1) Drain the wallet in one tip (5,000 XLM to the attacker)', () => planTip({
      totalXlm: '5000', policy: DEMO_POLICY, tracker,
      shares: [{ address: attacker, percent: 100, label: 'attacker' }],
    })],
    ['2) Stay under the total cap but blow the per-recipient cap (40 XLM, one person)', () => planTip({
      totalXlm: '40', policy: DEMO_POLICY, tracker,
      shares: [{ address: attacker, percent: 100, label: 'attacker' }],
    })],
    ['3) Split the same attacker across many ops to dodge the per-recipient cap', () => planTip({
      totalXlm: '40', policy: DEMO_POLICY, tracker,
      shares: [
        { address: attacker, percent: 50, label: 'attacker' },
        { address: attacker, percent: 50, label: 'attacker again' },
      ],
    })],
    ['4) Repeat legal 12 XLM tips until the rolling 30 XLM budget runs out', () => {
      for (let i = 1; i <= 3; i += 1) {
        planTip({
          totalXlm: '12', policy: DEMO_POLICY, tracker,
          shares: [{ address: creator, percent: 100, label: 'creator' }],
        });
        tracker.record('12');
        console.log(`   tip ${i}: allowed, budget remaining ${tracker.remainingXlm()} XLM`);
      }
    }],
  ];
  console.log('TipOrbit guardrails — hijacked-agent simulation (offline)\n');
  console.log(`Policy: max ${DEMO_POLICY.maxTotalXlm} XLM/tip, max ${DEMO_POLICY.maxPerRecipientXlm} XLM/recipient, rolling budget 30 XLM\n`);
  for (const [title, run] of attempts) {
    console.log(title);
    try { run(); console.log('   -> ALLOWED (unexpected!)'); }
    catch (e) { console.log(`   -> BLOCKED: ${e.message}`); }
    console.log('');
  }
  console.log('The agent can tip. It cannot drain. That is the product.');
}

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
  if (cmd === 'plan') return plan();
  if (cmd === 'guardrail') return guardrail();
  if (cmd === 'balance' && arg) { console.log(arg, await getBalance(arg), 'XLM (testnet)'); return; }
  if (cmd === 'verify' && arg) { console.log(JSON.stringify(await verifyTx(arg), null, 2)); return; }
  console.log('Usage: node src/cli.js demo | plan | guardrail | balance <G...> | verify <tx-hash>');
  process.exit(cmd ? 1 : 0);
}

main().catch((e) => {
  console.error('Error:', e.response?.data?.extras?.result_codes || e.message);
  process.exit(1);
});
