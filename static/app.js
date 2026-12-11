/*
 * Solana Token Check — "check before you swap".
 *
 * Paste a Solana token mint address, get a plain-language safety report
 * powered by CoinGecko onchain data:
 *   - Token data   GET onchain/networks/solana/tokens/{address}
 *   - Token info   GET onchain/networks/solana/tokens/{address}/info
 *                  (holders, mint/freeze authority, trust score)
 *   - Top pools    GET onchain/networks/solana/tokens/{address}/pools
 *                  (liquidity, pool age, buy/sell counts)
 *
 * Two run modes, auto-detected:
 *   1. Backend mode — served by server.py; calls go through /api/cg/... so
 *      the CoinGecko API key stays on the server.
 *   2. Static mode — plain static hosting (e.g. GitHub Pages); the browser
 *      calls the keyless GeckoTerminal public API directly (CoinGecko's
 *      onchain data product, same dataset, lower rate limits).
 */

"use strict";

const GT_BASE = "https://api.geckoterminal.com/api/v2";
let proxyMode = null; // null = unknown, true = backend proxy, false = direct

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function detectMode() {
  if (proxyMode !== null) return proxyMode;
  try {
    const r = await fetch("/api/health", { signal: AbortSignal.timeout(2500) });
    proxyMode = r.ok;
  } catch {
    proxyMode = false;
  }
  return proxyMode;
}

async function fetchOnchain(path) {
  const useProxy = await detectMode();
  const url = useProxy ? `/api/cg/${path}` : `${GT_BASE}/${path}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const resp = await fetch(url, { headers: { Accept: "application/json" } });
    if (resp.status === 429) {
      await sleep(1500 * (attempt + 1)); // rate limited: back off and retry
      continue;
    }
    if (resp.status === 404) {
      const err = new Error("not_found");
      err.code = "not_found";
      throw err;
    }
    if (!resp.ok) {
      const err = new Error(`upstream_${resp.status}`);
      err.code = "upstream";
      err.status = resp.status;
      throw err;
    }
    return resp.json();
  }
  const err = new Error("rate_limited");
  err.code = "rate_limited";
  throw err;
}

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function checkToken(address) {
  address = (address || "").trim();
  if (!BASE58_RE.test(address)) {
    const err = new Error("invalid_address");
    err.code = "invalid_address";
    throw err;
  }
  const base = `networks/solana/tokens/${address}`;
  // Sequential with small gaps: friendly to keyless rate limits.
  const token = await fetchOnchain(base);
  await sleep(300);
  let info = null;
  try {
    info = await fetchOnchain(`${base}/info`);
  } catch (e) {
    if (e.code !== "not_found") throw e; // missing info is survivable
  }
  await sleep(300);
  const pools = await fetchOnchain(`${base}/pools`);
  return analyze(address, token?.data, info?.data, pools?.data || []);
}

/* ---------------- analysis (pure, unit-testable) ---------------- */

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

function analyze(address, token, info, pools) {
  const t = token?.attributes || {};
  const i = info?.attributes || {};
  const checks = [];
  let earned = 0;
  let possible = 0;
  const add = (points, max, check) => {
    if (points !== null) {
      earned += points;
      possible += max;
    }
    checks.push(check);
  };

  const price = num(t.price_usd);
  const mcap = num(t.market_cap_usd) ?? num(t.fdv_usd);
  const liquidity = num(t.total_reserve_in_usd);
  const volume24h = num(t.volume_usd?.h24);
  const holders = i.holders?.count ?? null;
  const top10 = num(i.holders?.distribution_percentage?.top_10);
  const verified = i.gt_verified === true;
  const bigIssuer = verified && mcap !== null && mcap >= 1e9;

  // 1) Liquidity — can you actually sell?
  if (liquidity === null) {
    add(null, 30, { status: "unknown", title: "Liquidity", detail: "We couldn't read how much money sits in this token's trading pools." });
  } else {
    const pts = liquidity >= 1e6 ? 30 : liquidity >= 250e3 ? 26 : liquidity >= 100e3 ? 21
      : liquidity >= 25e3 ? 14 : liquidity >= 10e3 ? 8 : liquidity >= 1e3 ? 4 : 0;
    const status = liquidity >= 100e3 ? "good" : liquidity >= 10e3 ? "warn" : "bad";
    const detail = liquidity >= 1e6
      ? `${fmtUSD(liquidity)} sits in trading pools. Buying and selling should be easy without moving the price much.`
      : liquidity >= 100e3
      ? `${fmtUSD(liquidity)} sits in trading pools. Fine for small trades; big orders will move the price.`
      : liquidity >= 10e3
      ? `Only ${fmtUSD(liquidity)} sits in trading pools. Even a modest sell can crash the price — and if that money is pulled out, you may not be able to sell at all.`
      : `Only ${fmtUSD(liquidity)} sits in trading pools. This is extremely thin: selling may be impossible at any fair price.`;
    add(pts, 30, { status, title: "Liquidity — can you sell it later?", detail });
  }

  // 2) Pool age — how long has it traded?
  const created = pools.map((p) => Date.parse(p.attributes?.pool_created_at)).filter(Number.isFinite);
  const oldest = created.length ? Math.min(...created) : null;
  const ageDays = oldest ? (Date.now() - oldest) / 86400000 : null;
  if (ageDays === null) {
    add(null, 20, { status: "unknown", title: "Trading history", detail: "We couldn't tell how long this token has been trading." });
  } else {
    const pts = ageDays >= 365 ? 20 : ageDays >= 180 ? 17 : ageDays >= 90 ? 14
      : ageDays >= 30 ? 10 : ageDays >= 7 ? 6 : ageDays >= 1 ? 3 : 0;
    const status = ageDays >= 90 ? "good" : ageDays >= 7 ? "warn" : "bad";
    const detail = ageDays >= 365
      ? `Its trading pools have existed for ${fmtAge(ageDays)}. It has survived a long time, which most scam tokens don't.`
      : ageDays >= 90
      ? `Its trading pools have existed for ${fmtAge(ageDays)} — a reasonable track record.`
      : ageDays >= 7
      ? `Its oldest trading pool is only ${fmtAge(ageDays)} old. New tokens are where most rug pulls happen.`
      : `Its oldest trading pool is only ${fmtAge(ageDays)} old. Brand-new tokens can vanish overnight — treat this as a gamble, not an investment.`;
    add(pts, 20, { status, title: "Trading history", detail });
  }

  // 3) Mint authority — can supply be inflated?
  if (i.mint_authority === "no") {
    add(12, 12, { status: "good", title: "Supply is locked", detail: "Nobody can create more of this token. The total supply can't be secretly inflated." });
  } else if (i.mint_authority === "yes") {
    add(0, 12, { status: "warn", title: "Supply can still be increased", detail: bigIssuer
      ? "The issuer can still create more tokens. For a large regulated stablecoin this is normal and expected. For a small unknown token it would be a warning sign."
      : "Someone still holds the power to create unlimited new tokens, which would dilute everyone else. For a small unknown token, that's a warning sign." });
  } else {
    add(null, 12, { status: "unknown", title: "Supply control", detail: "We couldn't check whether more of this token can still be created." });
  }

  // 4) Freeze authority — can wallets be frozen?
  if (i.freeze_authority === "no") {
    add(13, 13, { status: "good", title: "Wallets can't be frozen", detail: "Nobody can freeze your wallet or stop you from moving this token." });
  } else if (i.freeze_authority === "yes") {
    add(0, 13, { status: "warn", title: "Wallets can be frozen", detail: bigIssuer
      ? "The issuer can freeze wallets holding this token. For a large regulated stablecoin this is a compliance feature. For a small unknown token it would mean someone can lock your money."
      : "Someone can freeze wallets holding this token — including yours — and stop you from selling. For a small unknown token, that's a serious warning sign." });
  } else {
    add(null, 13, { status: "unknown", title: "Freeze control", detail: "We couldn't check whether wallets holding this token can be frozen." });
  }

  // 5) Holder count — how many people hold it?
  if (holders === null) {
    add(null, 15, { status: "unknown", title: "Holders", detail: "We couldn't read how many wallets hold this token." });
  } else {
    const pts = holders >= 500e3 ? 15 : holders >= 100e3 ? 13 : holders >= 10e3 ? 10
      : holders >= 1e3 ? 6 : holders >= 100 ? 3 : 0;
    const status = holders >= 10e3 ? "good" : holders >= 1e3 ? "warn" : "bad";
    const detail = holders >= 100e3
      ? `${fmtNum(holders)} wallets hold this token — a large, established holder base.`
      : holders >= 10e3
      ? `${fmtNum(holders)} wallets hold this token — a healthy number for a smaller token.`
      : holders >= 1e3
      ? `Only ${fmtNum(holders)} wallets hold this token. A small crowd means a few sellers can move the price a lot.`
      : `Only ${fmtNum(holders)} wallets hold this token. That's a tiny crowd — very easy for insiders to control.`;
    add(pts, 15, { status, title: "How many people hold it", detail });
  }

  // 6) Concentration — do a few wallets own most of it?
  if (top10 === null) {
    add(null, 10, { status: "unknown", title: "Ownership concentration", detail: "We couldn't read how concentrated ownership is." });
  } else {
    const pts = top10 <= 20 ? 10 : top10 <= 35 ? 7 : top10 <= 50 ? 4 : top10 <= 70 ? 2 : 0;
    const status = top10 <= 35 ? "good" : top10 <= 50 ? "warn" : "bad";
    const detail = `The 10 biggest wallets hold ${top10.toFixed(1)}% of all tokens. ` + (
      top10 <= 35
        ? "Ownership is reasonably spread out. (Exchange and treasury wallets are included in this number.)"
        : top10 <= 50
        ? "That's fairly concentrated — if a few big holders sell at once, the price can drop fast. (Exchange and treasury wallets are included, which inflates this number for big tokens.)"
        : "A handful of wallets control most of the supply. If they sell, everyone else is exit liquidity. (Exchange and treasury wallets are included in this number.)");
    add(pts, 10, { status, title: "Ownership concentration", detail });
  }

  // Context (not scored): buy/sell pressure in the last 24h across top pools.
  let buys = 0, sells = 0;
  for (const p of pools) {
    buys += p.attributes?.transactions?.h24?.buys || 0;
    sells += p.attributes?.transactions?.h24?.sells || 0;
  }
  const pressure = buys + sells === 0 ? null : { buys, sells };

  const score = possible > 0 ? Math.round((earned / possible) * 100) : null;
  const verdict =
    score === null ? { band: "unknown", headline: "Not enough data to judge", summary: "We couldn't gather enough data on this token. That itself is a reason for caution." }
    : score >= 80 ? { band: "good", headline: "Looks established", summary: "Deep liquidity, a real track record and no obvious control switches. No token is risk-free — only spend what you can afford to lose." }
    : score >= 60 ? { band: "ok", headline: "Mostly solid, with caveats", summary: "The basics look healthy, but read the warnings below so you know exactly what you're trusting before you buy." }
    : score >= 40 ? { band: "warn", headline: "Mixed picture — be careful", summary: "Some things check out, others don't. Understand every warning below before putting money in." }
    : score >= 20 ? { band: "bad", headline: "Risky — several red flags", summary: "This token fails several basic safety checks. If you buy anyway, treat it as money you may never see again." }
    : { band: "bad", headline: "High risk — think very carefully", summary: "Almost every safety check fails. Tokens like this are where most people lose money. Consider walking away." };

  return {
    address,
    name: t.name || i.name || "Unknown token",
    symbol: t.symbol || i.symbol || "?",
    image: t.image_url || i.image_url || null,
    verified,
    gtScore: num(i.gt_score),
    price, mcap, liquidity, volume24h, holders, top10, ageDays,
    priceChange24h: num(pools[0]?.attributes?.price_change_percentage?.h24),
    score, checks, verdict, pressure,
    checksKnown: checks.filter((c) => c.status !== "unknown").length,
    checksTotal: checks.length,
    pools: pools.slice(0, 5).map((p) => ({
      name: p.attributes?.name || "Pool",
      dex: p.relationships?.dex?.data?.id || "",
      reserve: num(p.attributes?.reserve_in_usd),
      volume24h: num(p.attributes?.volume_usd?.h24),
      createdAt: p.attributes?.pool_created_at || null,
    })),
  };
}

/* ---------------- formatting ---------------- */

function fmtUSD(v) {
  if (v === null || v === undefined) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toPrecision(3)}`;
}

function fmtPrice(v) {
  if (v === null || v === undefined) return "—";
  if (v >= 1) return `$${v.toFixed(4).replace(/0+$/, "").replace(/\.$/, ".0")}`;
  if (v >= 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toPrecision(3)}`;
}

function fmtNum(v) {
  if (v === null || v === undefined) return "—";
  return Math.round(v).toLocaleString("en-US");
}

function fmtAge(days) {
  if (days < 1) {
    const h = Math.max(1, Math.round(days * 24));
    return `${h} hour${h === 1 ? "" : "s"}`;
  }
  if (days < 30) return `${Math.round(days)} day${Math.round(days) === 1 ? "" : "s"}`;
  if (days < 365) return `${(days / 30.44).toFixed(1).replace(/\.0$/, "")} months`;
  return `${(days / 365.25).toFixed(1).replace(/\.0$/, "")} years`;
}

/* ---------------- UI ---------------- */

const EXAMPLES = [
  { label: "USDC (stablecoin)", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { label: "BONK (memecoin)", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "Wrapped SOL", address: "So11111111111111111111111111111111111111112" },
];

if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  const icons = { good: "✓", warn: "!", bad: "✕", unknown: "?" };

  function renderReport(r) {
    const el = $("result");
    const stats = [
      ["Price", fmtPrice(r.price) + (r.priceChange24h !== null
        ? ` <span class="${r.priceChange24h >= 0 ? "up" : "down"}">${r.priceChange24h >= 0 ? "+" : ""}${r.priceChange24h.toFixed(1)}% 24h</span>` : "")],
      ["Market cap", fmtUSD(r.mcap)],
      ["Liquidity in pools", fmtUSD(r.liquidity)],
      ["24h trading volume", fmtUSD(r.volume24h)],
      ["Holders", fmtNum(r.holders)],
      ["Top 10 wallets hold", r.top10 !== null ? `${r.top10.toFixed(1)}%` : "—"],
      ["Oldest pool age", r.ageDays !== null ? fmtAge(r.ageDays) : "—"],
      ["CoinGecko trust score", r.gtScore !== null ? `${r.gtScore.toFixed(0)} / 100` : "—"],
    ];
    el.innerHTML = `
      <div class="token-head">
        ${r.image ? `<img class="token-img" src="${r.image}" alt="" onerror="this.remove()">` : ""}
        <div>
          <h2>${escapeHtml(r.name)} <span class="symbol">${escapeHtml(r.symbol)}</span>
            ${r.verified ? '<span class="badge">✓ Verified</span>' : ""}</h2>
          <div class="addr">${r.address}</div>
        </div>
      </div>
      <div class="verdict band-${r.verdict.band}">
        <div class="score">${r.score !== null ? r.score : "—"}<span>/100</span></div>
        <div>
          <div class="headline">${r.verdict.headline}</div>
          <p>${r.verdict.summary}</p>
          <p class="based-on">Based on ${r.checksKnown} of ${r.checksTotal} safety checks · live CoinGecko onchain data</p>
        </div>
      </div>
      <div class="checks">
        ${r.checks.map((c) => `
          <div class="check status-${c.status}">
            <div class="check-icon">${icons[c.status]}</div>
            <div><div class="check-title">${c.title}</div><p>${c.detail}</p></div>
          </div>`).join("")}
      </div>
      ${r.pressure ? `<div class="pressure">
        <strong>Last 24 hours:</strong> ${fmtNum(r.pressure.buys)} buys vs ${fmtNum(r.pressure.sells)} sells
        across its top pools — ${r.pressure.buys > r.pressure.sells * 1.2 ? "more buying than selling right now."
          : r.pressure.sells > r.pressure.buys * 1.2 ? "more selling than buying right now."
          : "buying and selling are roughly balanced."}
        <span class="muted">(Context only — momentum is not safety.)</span>
      </div>` : ""}
      <div class="stats">
        ${stats.map(([k, v]) => `<div class="stat"><div class="stat-k">${k}</div><div class="stat-v">${v}</div></div>`).join("")}
      </div>
      ${r.pools.length ? `<h3>Biggest trading pools</h3>
      <table class="pools"><thead><tr><th>Pair</th><th>Exchange</th><th>Liquidity</th><th>24h volume</th><th>Pool age</th></tr></thead>
      <tbody>${r.pools.map((p) => `<tr><td>${escapeHtml(p.name)}</td><td>${escapeHtml(p.dex)}</td>
        <td>${fmtUSD(p.reserve)}</td><td>${fmtUSD(p.volume24h)}</td>
        <td>${p.createdAt ? fmtAge((Date.now() - Date.parse(p.createdAt)) / 86400000) : "—"}</td></tr>`).join("")}
      </tbody></table>` : ""}
      <p class="attribution">Data by <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko</a>
        (onchain data via GeckoTerminal). Not financial advice — a safety check, not a recommendation.</p>`;
    el.hidden = false;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  async function run(address) {
    const btn = $("check-btn"), status = $("status");
    btn.disabled = true;
    status.textContent = "Checking live onchain data…";
    status.className = "status";
    try {
      const report = await checkToken(address);
      status.textContent = "";
      renderReport(report);
    } catch (e) {
      status.className = "status error";
      status.textContent =
        e.code === "invalid_address" ? "That doesn't look like a Solana token address. Copy the full mint address (32–44 characters) and try again."
        : e.code === "not_found" ? "We couldn't find that token trading on Solana exchanges. Double-check the address — and be extra careful with tokens nobody can find."
        : e.code === "rate_limited" ? "The data provider is rate-limiting us right now. Wait a few seconds and try again."
        : "Something went wrong fetching live data. Please try again in a moment.";
    } finally {
      btn.disabled = false;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const input = $("address");
    $("check-btn").addEventListener("click", () => run(input.value));
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") run(input.value); });
    const ex = $("examples");
    for (const e of EXAMPLES) {
      const b = document.createElement("button");
      b.className = "chip";
      b.textContent = `Try ${e.label}`;
      b.addEventListener("click", () => { input.value = e.address; run(e.address); });
      ex.appendChild(b);
    }
    // Deep link: ?address=... auto-checks (handy for demos and sharing).
    const q = new URLSearchParams(location.search).get("address");
    if (q) { input.value = q; run(q); }
  });
}

if (typeof module !== "undefined") {
  module.exports = { analyze, checkToken, fmtUSD, fmtPrice, fmtAge };
}
