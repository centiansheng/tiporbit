# TipOrbit — AI-agent micro-tipping on Stellar

**One transaction. Every creator paid. Hard spending guardrails for autonomous agents.**

AI agents are starting to watch, listen and browse on our behalf — but they
still cannot say "thanks" with money. TipOrbit gives an agent a Stellar
wallet with a strict spending policy, and lets it split a single micro-tip
across everyone who made a piece of content (video creator, musician,
editor…) in **one atomic Stellar transaction** carrying multiple payment
operations. Fees are a fraction of a cent, settlement takes seconds, and
every tip leaves a verifiable memo receipt on Horizon.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Runs on Stellar
**testnet** with free Friendbot funds — no real money involved in the demo.

## Why Stellar, why classic payments (not Soroban)

We checked the official Stellar docs first. A Soroban contract needs the
Rust + `wasm32v1-none` + Stellar CLI toolchain; classic payment operations
via Horizon do everything this product needs today — multi-recipient atomic
payments, memos, sub-cent fees — with the JavaScript SDK alone. Soroban is
the roadmap for on-chain policy enforcement (see below), not a prerequisite
for a working tip.

- Create/fund testnet accounts with Friendbot:
  https://legacydocs.stellar.org/docs/build/guides/transactions/create-account
- Soroban deploy-to-testnet guide (roadmap reference):
  https://legacydocs.stellar.org/docs/build/smart-contracts/getting-started/deploy-to-testnet

## What it does

- **Split tips atomically** — `splitAmount()` divides a tip by percentage
  shares (exact to the stroop, remainder handled), then `sendTip()` sends
  all shares as payment operations in a single transaction: either everyone
  gets paid or nobody does.
- **Agent guardrails** — `checkPolicy()` enforces hard caps before signing:
  max total per tip, max per recipient, max recipients, address validation.
  An autonomous agent cannot drain the wallet even if its prompt is hijacked.
- **Memo receipts** — each tip carries a human-readable memo
  (e.g. `TipOrbit: great stream!`).
- **Public verification** — `verifyTx()` reads the transaction back from
  Horizon and lists every payment; the web page in `public/` lets anyone
  verify a tip hash in the browser.

## Run the demo (testnet, free)

```bash
npm install
npm test          # unit tests: split math + policy guardrails
npm run demo      # fund agent + 2 creators, split a 12 XLM tip, verify
node src/cli.js verify <tx-hash>
node src/cli.js balance <G...address>
```

The demo creates three fresh testnet wallets via Friendbot, splits a
12 XLM tip 70/30 between two creators in one transaction, verifies it on
Horizon, and writes `demo-receipt.json`. Demo secret keys (testnet only)
are saved to `.demo-wallets.json` (gitignored, mode 600) — never reuse
them on mainnet.

### Verified testnet transaction

- Hash: `ea389a0f0ee065ffccafc7bd0945d6ec8e3de129b10c28f47c7920b58a132865`
- Ledger: 6266735 · Memo: `TipOrbit: great stream!`
- Payments: 8.4 XLM → Creator A, 3.6 XLM → Creator B (one transaction)
- Explorer: https://stellar.expert/explorer/testnet/tx/ea389a0f0ee065ffccafc7bd0945d6ec8e3de129b10c28f47c7920b58a132865

## Architecture

```
src/tiporbit.js   Core library: wallets, balances, split math,
                  policy guardrails, sendTip, verifyTx (Horizon testnet)
src/cli.js        CLI: demo / balance / verify
public/index.html Landing + in-browser tip verification (Horizon REST)
test/             Unit tests (node, no framework)
```

## Roadmap

1. **Soroban policy contract** — move the spending caps on-chain so the
   agent's key alone cannot exceed them; session keys with expiry.
2. **USDC tips** via trustlines / path payments so creators receive stable value.
3. **Creator registry** — claim a handle, publish split rules per video/stream.
4. **Agent SDK** — one function call (`tip(contentUrl, amount)`) for
   LangChain/Eliza-style agents, with per-day budgets and receipts.

## License

MIT
