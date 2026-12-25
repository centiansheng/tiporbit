# TipOrbit — AI-agent micro-tipping on Stellar

**Your AI agent can finally say thanks — with money it cannot overspend.**

AI agents watch, listen and browse for us, but they still cannot pay the
people who made what they enjoyed. Giving an autonomous agent a wallet is
scary for one reason: a hijacked prompt could drain it. TipOrbit solves
both halves:

1. **Split one tip across every creator, atomically.** Video creator,
   musician, editor — each gets their percentage share as separate payment
   operations inside **one Stellar transaction**. Everyone is paid, or
   nobody is. Fees are a fraction of a cent, so a 10-cent tip makes sense;
   settlement takes seconds; every tip carries a human-readable memo
   receipt anyone can verify on Horizon.
2. **Hard spending guardrails the agent cannot exceed.** Max per tip, max
   per recipient (aggregated per address, so splitting one person across
   many operations cannot dodge it), max recipients, and a rolling budget
   across tips. The agent can tip. It cannot drain.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Runs on Stellar
**testnet** with free Friendbot funds — no real money in the demo.

## Live proof (verify it yourself, 30 seconds)

One transaction split **12 XLM 70/30** between two creators with memo
`TipOrbit: great stream!`:

- Hash: `ea389a0f0ee065ffccafc7bd0945d6ec8e3de129b10c28f47c7920b58a132865`
- Ledger 6266735 · 8.4 XLM → Creator A (video) · 3.6 XLM → Creator B (music)
- Explorer: https://stellar.expert/explorer/testnet/tx/ea389a0f0ee065ffccafc7bd0945d6ec8e3de129b10c28f47c7920b58a132865
- Or open `public/index.html` — the hash is prefilled and verified live
  against Horizon in your browser.
- Or from the CLI: `node src/cli.js verify ea389a0f0ee065ffccafc7bd0945d6ec8e3de129b10c28f47c7920b58a132865`

## Try it (2 minutes)

```bash
npm install
npm test            # 18 unit tests: split math, guardrails, budget, memo bytes
npm run plan        # offline dry-run: preview a split tip + policy verdict
npm run guardrail   # offline: hijacked agent tries 4 attacks, all blocked
npm run demo        # live testnet: fund agent + 2 creators, split tip, verify
```

`plan` and `guardrail` need no network and sign nothing — they exist so a
judge (or an agent framework) can see the safety model before any key is
involved. `demo` creates three fresh testnet wallets via Friendbot, sends
the split tip, verifies it back from Horizon, and writes
`demo-receipt.json`. Demo secret keys are testnet-only, saved to
`.demo-wallets.json` (gitignored, mode 600) — never reuse them on mainnet.

## One-call agent SDK

The whole product is one function call:

```js
const { tip, createSpendTracker } = require('./src/tiporbit');

const tracker = createSpendTracker({ budgetXlm: 100 }); // rolling 24h budget

await tip({
  secret: agentSecret,
  totalXlm: '12',
  memo: 'TipOrbit: great stream!',
  shares: [
    { address: creatorA, percent: 70, label: 'video' },
    { address: creatorB, percent: 30, label: 'music' },
  ],
  policy: { maxTotalXlm: 50, maxPerRecipientXlm: 25, maxRecipients: 10 },
  tracker,
});
```

Prefer to preview first? `planTip({...})` runs the split, every cap and
the budget check without signing or touching the network, and throws with
the exact guardrail reason if the tip would be blocked.

## Why Stellar, why classic payments (not Soroban yet)

We checked the official Stellar docs first. A Soroban contract needs the
Rust + `wasm32v1-none` + Stellar CLI toolchain; classic payment operations
via Horizon do everything this product needs today — multi-recipient
atomic payments, memos, sub-cent fees — with the JavaScript SDK alone.
That is a deliberate scope choice, not a missing feature: the tip works
end-to-end today, and Soroban is where the policy caps move on-chain next
(see Roadmap).

- Create/fund testnet accounts with Friendbot:
  https://legacydocs.stellar.org/docs/build/guides/transactions/create-account
- Soroban deploy-to-testnet guide (roadmap reference):
  https://legacydocs.stellar.org/docs/build/smart-contracts/getting-started/deploy-to-testnet

## What is shipped vs. roadmap

Shipped and tested:

- `splitAmount()` — percentage splits exact to the stroop, remainder
  handled, invalid percents (≤0, >100, not summing to 100) rejected.
- `checkPolicy()` — per-tip / per-recipient (aggregated) / recipient-count
  caps and address validation, checked before any signing.
- `createSpendTracker()` — rolling budget across tips (default 24h), so
  repeating a legal tip cannot drain the wallet either.
- `planTip()` — offline dry-run with a human-readable verdict.
- `tip()` / `sendTip()` — one atomic multi-operation transaction, memo
  truncated to Stellar's 28-**byte** limit (UTF-8 safe).
- `verifyTx()` — read any tip back from Horizon; web page does the same
  in-browser.

Roadmap:

1. **Soroban policy contract** — move the caps on-chain so the agent's key
   alone cannot exceed them; session keys with expiry.
2. **USDC tips** via trustlines / path payments so creators receive stable value.
3. **Creator registry** — claim a handle, publish split rules per video/stream.
4. **Framework adapters** — LangChain/Eliza-style tools wrapping `tip()`.

## Architecture

```
src/tiporbit.js   Core library: wallets, split math, policy guardrails,
                  rolling budget, planTip, tip/sendTip, verifyTx (Horizon)
src/cli.js        CLI: demo / plan / guardrail / balance / verify
public/index.html Landing + in-browser tip verification (Horizon REST)
test/             18 unit tests (node, no framework)
demo-receipt.json Receipt + Horizon verification of the live proof tx
```

## License

MIT
