// Headless verification: runs the real checkToken() against live data.
// Usage: node test_live.js
const { checkToken } = require("./static/app.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function summarize(label, r) {
  console.log(`\n--- ${label}: ${r.name} (${r.symbol}) ---`);
  console.log(`address:   ${r.address}`);
  console.log(`score:     ${r.score}/100  verdict: ${r.verdict.headline}`);
  console.log(`price:     ${r.price}  mcap: ${r.mcap}  liquidity: ${r.liquidity}`);
  console.log(`holders:   ${r.holders}  top10: ${r.top10}%  pool age days: ${r.ageDays?.toFixed(1)}`);
  console.log(`pressure:  ${r.pressure ? `${r.pressure.buys} buys / ${r.pressure.sells} sells (24h)` : "n/a"}`);
  for (const c of r.checks) console.log(`  [${c.status}] ${c.title}`);
}

(async () => {
  // 1) Well-known: USDC
  summarize("well-known", await checkToken("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"));
  await sleep(2000);

  // 2) Mid-size memecoin: BONK
  summarize("memecoin", await checkToken("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"));
  await sleep(2000);

  // 3) Small long-tail token: pick the thinnest trending Solana pool right now
  const resp = await fetch("https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1",
    { headers: { Accept: "application/json" } });
  const trending = await resp.json();
  const candidates = (trending.data || [])
    .map((p) => ({
      name: p.attributes.name,
      reserve: parseFloat(p.attributes.reserve_in_usd),
      base: p.relationships.base_token.data.id.replace("solana_", ""),
    }))
    .filter((c) => c.reserve > 0)
    .sort((a, b) => a.reserve - b.reserve);
  const pick = candidates[0];
  console.log(`\n(small-token pick from live trending pools: ${pick.name}, reserve $${Math.round(pick.reserve)})`);
  await sleep(1500);
  summarize("small long-tail", await checkToken(pick.base));

  console.log("\nALL LIVE CHECKS PASSED");
})().catch((e) => {
  console.error("FAILED:", e.code || e.message);
  process.exit(1);
});
