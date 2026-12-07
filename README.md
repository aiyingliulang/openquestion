# OpenQuestion

OpenQuestion lets small groups turn an everyday yes-or-no question into a prediction market, trade positions with test funds, and see what their predictions earned.

## Why Solana

A market needs a shared record of who holds each outcome and which claims have been paid. On Solana, the Predict pm-AMM program owns the collateral vault, executes each swap and updates outcome tokens in the same transaction. The program also enforces the closing time, the creator's authority to resolve the market, and the one-time payout when a holder redeems winning tokens. Participants can verify the same market and receipts independently in Solana Explorer.

## Run locally

Requires Node.js 22 or later.

```sh
npm ci
npm run dev
```

Open <http://localhost:5173>. Build and serve the production app with `npm run build && npm run preview`.

The submission package includes the built app. Run this command from the extracted folder to serve it with Python 3.

```sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory dist
```

Open <http://127.0.0.1:4173>. The static app reads and writes public Solana devnet over HTTPS. To use another browser-accessible devnet RPC, set `VITE_DEVNET_RPC` before starting Vite or building. The app checks the RPC's devnet genesis hash before signing or requesting funds. Use a public endpoint in this setting because the build includes its URL.

## Demo walkthrough

1. Select **Try demo**. The app creates or reloads a browser-only test wallet and requests mUSDC if its balance is low. The same browser origin retains that wallet. For Phantom or Solflare, switch the extension to Solana devnet and choose **Connect wallet**. The extension keeps its own keys.
2. Open an active question under **Markets**, or choose **Create** and enter a question, a deadline at least five minutes away, and initial liquidity. The pool starts at 50% YES. Start with the 50 mUSDC default and budget about 0.05 devnet SOL for creation rent and the first trade.
3. Buy either outcome with mUSDC, then switch to **Sell** to sell some outcome tokens. The trade ticket shows the estimate, pm-AMM fee, and minimum output. **Positions** shows the token balances, estimated value, and trading P&L.
4. Hold both outcomes to try **Redeem pairs** before resolution. After the deadline, the creator selects the winner on the market page. A winning holder then clicks **Claim** to redeem 1 mUSDC per winning token. For a short demo, use a deadline six to seven minutes away and buy some of both sides before deciding the outcome.

The official faucet mints test collateral and supplies devnet SOL when available. **Get test funds** retries that faucet. Its errors include the retry time when wallet or global limits are reached. If Predict has paused the SOL top-up, use **Copy address** and **Get devnet SOL**, then refresh the balance after claiming funds. Devnet SOL covers transaction fees and rent. [Solana's faucet guide](https://solana.com/developers/cookbook/development/airdrops-and-faucets)

## Architecture

| Component | Role |
| --- | --- |
| React, TypeScript, Vite | Market directory, deep links, market creation, trade ticket, settlement, and positions |
| wallet-adapter and Anchor provider | Phantom/Solflare signing, or a test wallet generated and stored locally by the browser |
| `@pm-amm/sdk` and Solana web3.js | Read current binary Market accounts, submit on-chain instructions, and read confirmed signatures and token balances |
| Solana devnet | The Predict program prices and executes swaps, mints outcome tokens, holds collateral, and enforces the creator's resolution and payout |
| Browser receipt ledger | Stores transaction signatures and calculates trade cash flows from confirmed pre/post token balances |

The market directory reads standalone, current-layout markets with the devnet collateral mint. The trade ticket uses Predict's published time-adjusted quote helper and sets a 1% minimum-output tolerance.

## Known limits

Trading P&L is estimated from the marked value of current YES/NO balances plus net mUSDC from confirmed trades and redemptions recorded on this browser. It excludes SOL transaction fees, seed liquidity, liquidity-provider returns, and activity on other clients. The app shows **Cost basis unavailable** when recorded receipt totals cannot account for current balances. Price is a marginal pool mark and may differ from the price for selling the entire position.

OpenQuestion uses manual, creator-controlled resolution and exposes the creator address on each market. It supports standalone binary markets with the Predict mUSDC mint. LP-management screens and external oracle resolution are outside the current scope.

Faucet availability and public RPC rate limits affect live demos. Predict's faucet can supply mUSDC while reserving its remaining test SOL for faucet fees. The funded Demo wallet completed the full public devnet lifecycle, from market creation through the winning claim. The [public devnet demo](openquestion-demo-phase2b.mp4) shows that run, and the [Phase 2b report](REPORT-solana-phase2b.md) links all eight finalized transactions. See the [Phase 2 report](REPORT-solana-phase2.md) for the earlier isolated-ledger run and wallet-extension checks.

## Verification

```sh
npm run build
npm run smoke:devnet
```

The smoke command generates an in-memory devnet signer, requests test funds, creates a binary market, buys and sells each outcome, redeems a pair, then waits for the deadline to resolve and check the winning payout. Allow at least six minutes and one Predict faucet claim. If the faucet sends no SOL, the script displays the public test address and waits up to five minutes for funding. The script prints public transaction signatures. Set `DEVNET_RPC` to override the default smoke RPC with another confirmed devnet endpoint.

## Hackathon work

The OpenQuestion frontend, browser demo wallet integration, portfolio and receipt logic, devnet smoke script, and documentation were written for this hackathon. The existing Predict program and SDK supply the on-chain market engine. The upstream quote helper is included under its MIT license in `src/vendor`. [Predict builder kit](https://predict-pm-amm.dev/hackathon.md) · [Predict source](https://github.com/sparkfun-labs/pm-amm)
