# Solana Token Check — check before you swap

**Someone sends you a token to buy. Before you swap, paste its address here and get a plain-language safety report in seconds.**

Built for the CoinGecko × Superteam **“Long Tail” hackathon — Consumer Apps track**.

- **Live demo:** https://fxw-boop.github.io/solana-token-check/
- **Demo video (2:26):** https://www.youtube.com/watch?v=KfbpGtLqnNw
- **Try it in 10 seconds:** [check USDC](https://fxw-boop.github.io/solana-token-check/?address=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) (established, with issuer-control caveats) or [check BONK](https://fxw-boop.github.io/solana-token-check/?address=DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263) — then paste any brand-new token address to see the warnings side of the report.

![Home screen](screenshots/01-home.png)

## The problem

Every day, newcomers get sent Solana token addresses in group chats and social feeds. The tools that exist to vet them speak fluent degen: “mint authority”, “LP burned”, “top-10 concentration”. A first-time buyer can't tell a $290M-liquidity stablecoin from a token created yesterday with $200 in its pool — until the money is gone.

Solana Token Check translates CoinGecko's onchain data into sentences anyone can act on:

- **Liquidity** — “Only $13.8K sits in trading pools. Even a modest sell can crash the price.”
- **Trading history** — “Its oldest trading pool is only 19 hours old. Brand-new tokens can vanish overnight.”
- **Supply control** — “Nobody can create more of this token” vs “Someone can still inflate the supply.”
- **Freeze control** — “Nobody can freeze your wallet” vs “Someone can lock your money.”
- **Holders & concentration** — how many wallets hold it, and whether 10 wallets control most of the supply.
- **Buy/sell pressure** — real 24h buy and sell counts across its top pools, for context.

Each check is scored transparently (weights are in `static/app.js`) and combined into a 0–100 score with a plain-English verdict: *Looks established*, *Mostly solid, with caveats*, *Mixed picture — be careful*, *Risky*, or *High risk*. Context matters: USDC scores “mostly solid, with caveats” because its issuer keeps mint/freeze controls on purpose — the report explains that instead of just flashing red.

![USDC report — mostly solid, with caveats](screenshots/02-usdc-report.png)
![A brand-new long-tail token — mixed picture, be careful](screenshots/03-small-token-report.png)

No wallet connection, nothing to sign, no account. Paste address → read verdict → decide.

## Run it locally

Requirements: Python 3.9+ (standard library only, no dependencies).

```bash
git clone https://github.com/fxw-boop/solana-token-check.git
cd solana-token-check
python3 server.py
# open http://localhost:8000
```

With a CoinGecko API key (Analyst plan or above for production limits), the backend proxies CoinGecko directly and the key never reaches the browser:

```bash
export COINGECKO_API_KEY=your_key_here   # see .env.example
python3 server.py
```

Without a key, the app falls back to the keyless GeckoTerminal public API (CoinGecko's onchain data product — same dataset, lower rate limits), so it runs anywhere out of the box. The static demo linked above uses that keyless mode from the browser; a self-hosted deployment with a key gets Analyst limits (500k calls/month, 500 RPM) and server-side caching.

Verify the data path end-to-end against live tokens:

```bash
node test_live.js   # checks USDC, BONK, and the thinnest trending Solana token
```

## How CoinGecko API is used

CoinGecko onchain data is the entire product — every number and every sentence in the report comes from three endpoints (network id `solana`):

| Endpoint | What it powers |
|---|---|
| `GET /onchain/networks/solana/tokens/{address}` | Price, market cap, total liquidity (`total_reserve_in_usd`), 24h volume |
| `GET /onchain/networks/solana/tokens/{address}/info` | Holder count & distribution, mint authority, freeze authority, GT trust score, verified badge |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Top pools: per-pool liquidity, pool creation time (age), 24h buy/sell transaction counts |

With a key, the backend calls `https://pro-api.coingecko.com/api/v3/onchain/...` with the `x-cg-pro-api-key` header, caches responses for 60s, backs off on HTTP 429, and only proxies an allowlist of paths. The API key is read from the `COINGECKO_API_KEY` environment variable and never appears in code, the repo, or the browser.

## How Solana is used

The app is Solana-native: it reads Solana mint addresses, Solana DEX pools (Orca, Raydium, Pump.fun and others as indexed by CoinGecko), and Solana-specific token controls — mint authority and freeze authority are Solana program-level switches that decide whether supply can be inflated or wallets frozen. Holder distribution uses Solana's `top_10 / 11_20 / 21_40 / rest` breakdown. It's designed for the exact moment a Solana user is about to swap in Phantom/Solflare or a Telegram bot and wants a second opinion first.

## Attribution & disclaimer

Market and onchain data by [CoinGecko](https://www.coingecko.com) (GeckoTerminal onchain data), attributed in the UI wherever data is shown.

This is a safety check, not financial advice. A good score doesn't make a token a good investment; a bad score is a reason to slow down, not proof of a scam. Holder concentration includes exchange and treasury wallets, which inflates the number for large tokens — the report says so where relevant.

## Project layout

```
server.py            # stdlib-only backend: static files + CoinGecko proxy
static/index.html    # single-page UI
static/app.js        # API client + scoring engine + rendering (also runs in Node for tests)
static/style.css
test_live.js         # live-data verification against real tokens
.env.example         # COINGECKO_API_KEY placeholder (never commit a real key)
screenshots/         # README screenshots
```
