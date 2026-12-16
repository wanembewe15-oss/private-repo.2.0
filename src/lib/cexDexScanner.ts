export const CEX_TAKER_FEE_BPS = 10;

export type CexVenue = 'Binance' | 'Bybit' | 'Coinbase';
export type CexDexDirection = 'DEX_TO_CEX' | 'CEX_TO_DEX';

export interface CexTopOfBook {
  venue: CexVenue;
  pair: string;
  bid: number;
  ask: number;
  fetchedAt: number;
}

export interface CexDexMarketInput {
  pair: string;
  baseSymbol: string;
  quoteSymbol: string;
  buyPriceUsd: number;
  sellPriceUsd: number;
  buyDex: string;
  sellDex: string;
  notionalUsd: number;
  estimatedGasUsd: number;
}

export interface CexDexOpportunity {
  pair: string;
  venue: CexVenue;
  direction: CexDexDirection;
  cexBid: number;
  cexAsk: number;
  notionalUsd: number;
  grossSpreadUsd: number;
  cexFeeUsd: number;
  dexFeeUsd: number;
  estimatedGasUsd: number;
  netSpreadUsd: number;
  netSpreadBps: number;
  executionLabel: 'Inventory / Dual-Leg Execution';
  fetchedAt: number;
}

interface PairDefinition {
  displayPair: string;
  normalizedBase: string;
  normalizedQuote: string;
  binanceSymbol: string;
  bybitSymbol: string;
  coinbaseProduct: string;
}

const PAIRS: PairDefinition[] = [
  {
    displayPair: 'WETH/USDC',
    normalizedBase: 'ETH',
    normalizedQuote: 'USDC',
    binanceSymbol: 'ETHUSDC',
    bybitSymbol: 'ETHUSDC',
    coinbaseProduct: 'ETH-USDC',
  },
  {
    displayPair: 'WBTC/USDC',
    normalizedBase: 'BTC',
    normalizedQuote: 'USDC',
    binanceSymbol: 'BTCUSDC',
    bybitSymbol: 'BTCUSDC',
    coinbaseProduct: 'BTC-USDC',
  },
  {
    displayPair: 'AERO/USD',
    normalizedBase: 'AERO',
    normalizedQuote: 'USD',
    binanceSymbol: 'AEROUSDT',
    bybitSymbol: 'AEROUSDT',
    coinbaseProduct: 'AERO-USD',
  },
];

const VENUES: CexVenue[] = ['Binance', 'Bybit', 'Coinbase'];

function positivePrice(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function parsePairSymbol(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/^WETH$/, 'ETH').replace(/^WBTC$/, 'BTC');
}

function findPair(baseSymbol: string, quoteSymbol: string): PairDefinition | null {
  const base = parsePairSymbol(baseSymbol);
  const quote = quoteSymbol.trim().toUpperCase();
  return (
    PAIRS.find(
      (pair) =>
        pair.normalizedBase === base &&
        (pair.normalizedQuote === quote ||
          (pair.normalizedQuote === 'USD' && ['USDC', 'USDT'].includes(quote)))
    ) ?? null
  );
}

async function fetchJson(url: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<unknown>;
}

function parseBinance(payload: unknown): { bid: number; ask: number } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid Binance response.');
  const row = payload as Record<string, unknown>;
  const bid = positivePrice(row.bidPrice);
  const ask = positivePrice(row.askPrice);
  if (!bid || !ask || ask < bid) throw new Error('Binance returned an invalid book.');
  return { bid, ask };
}

function parseBybit(payload: unknown): { bid: number; ask: number } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid Bybit response.');
  const result = (payload as Record<string, unknown>).result;
  const rows = result && typeof result === 'object' ? (result as Record<string, unknown>).list : null;
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || typeof row !== 'object') throw new Error('Bybit returned no ticker.');
  const bid = positivePrice((row as Record<string, unknown>).bid1Price);
  const ask = positivePrice((row as Record<string, unknown>).ask1Price);
  if (!bid || !ask || ask < bid) throw new Error('Bybit returned an invalid book.');
  return { bid, ask };
}

function parseCoinbase(payload: unknown): { bid: number; ask: number } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid Coinbase response.');
  const row = payload as Record<string, unknown>;
  const bid = positivePrice(row.bid);
  const ask = positivePrice(row.ask);
  if (!bid || !ask || ask < bid) throw new Error('Coinbase returned an invalid book.');
  return { bid, ask };
}

async function fetchVenueQuote(
  venue: CexVenue,
  pair: PairDefinition,
  fetcher: typeof fetch
): Promise<CexTopOfBook> {
  const requests: Array<{ url: string; parse: (payload: unknown) => { bid: number; ask: number } }> =
    venue === 'Binance'
      ? ['api.binance.com', 'api1.binance.com', 'api2.binance.com'].map((host) => ({
          url: `https://${host}/api/v3/ticker/bookTicker?symbol=${pair.binanceSymbol}`,
          parse: parseBinance,
        }))
      : venue === 'Bybit'
        ? ['api.bybit.com', 'api.bytick.com'].map((host) => ({
            url: `https://${host}/v5/market/tickers?category=spot&symbol=${pair.bybitSymbol}`,
            parse: parseBybit,
          }))
        : [
            'api.exchange.coinbase.com',
            'api.coinbase.com',
          ].map((host) => ({
            url: `https://${host}/products/${pair.coinbaseProduct}/ticker`,
            parse: parseCoinbase,
          }));

  let lastError: unknown = new Error(`${venue} endpoints are unavailable.`);
  for (const request of requests) {
    try {
      const book = request.parse(await fetchJson(request.url, fetcher));
      return {
        venue,
        pair: pair.displayPair,
        ...book,
        fetchedAt: Date.now(),
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`${venue} quote unavailable: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

export async function fetchCexTopOfBookQuotes(
  fetcher: typeof fetch = fetch
): Promise<{ quotes: CexTopOfBook[]; errors: Record<string, string> }> {
  const quotes: CexTopOfBook[] = [];
  const errors: Record<string, string> = {};
  const requests = PAIRS.flatMap((pair) =>
    VENUES.map(async (venue) => {
      try {
        quotes.push(await fetchVenueQuote(venue, pair, fetcher));
      } catch (error) {
        errors[`${venue}:${pair.displayPair}`] =
          error instanceof Error ? error.message : String(error);
      }
    })
  );
  await Promise.all(requests);
  return { quotes, errors };
}

export function calculateCexDexNetSpreads(
  markets: readonly CexDexMarketInput[],
  quotes: readonly CexTopOfBook[],
  dexFeeBps: (dex: string) => number
): CexDexOpportunity[] {
  const opportunities: CexDexOpportunity[] = [];
  for (const market of markets) {
    const pair = findPair(market.baseSymbol, market.quoteSymbol);
    if (
      !pair ||
      ![market.buyPriceUsd, market.sellPriceUsd, market.notionalUsd, market.estimatedGasUsd]
        .every((value) => Number.isFinite(value) && value >= 0) ||
      market.buyPriceUsd <= 0 ||
      market.notionalUsd <= 0
    ) {
      continue;
    }
    for (const quote of quotes) {
      if (quote.pair !== pair.displayPair) continue;

      const routes: Array<{
        direction: CexDexDirection;
        buyPrice: number;
        sellPrice: number;
        dex: string;
        cexFeeNotional: number;
      }> = [
        {
          direction: 'DEX_TO_CEX',
          buyPrice: market.buyPriceUsd,
          sellPrice: quote.bid,
          dex: market.buyDex,
          cexFeeNotional: (market.notionalUsd * quote.bid) / market.buyPriceUsd,
        },
        {
          direction: 'CEX_TO_DEX',
          buyPrice: quote.ask,
          sellPrice: market.sellPriceUsd,
          dex: market.sellDex,
          cexFeeNotional: market.notionalUsd,
        },
      ];
      for (const route of routes) {
        const quantity = market.notionalUsd / route.buyPrice;
        const grossSpreadUsd = quantity * route.sellPrice - market.notionalUsd;
        const cexFeeUsd = (route.cexFeeNotional * CEX_TAKER_FEE_BPS) / 10_000;
        const dexFeeUsd = (market.notionalUsd * Math.max(0, dexFeeBps(route.dex))) / 10_000;
        const netSpreadUsd =
          grossSpreadUsd - cexFeeUsd - dexFeeUsd - market.estimatedGasUsd;
        opportunities.push({
          pair: pair.displayPair,
          venue: quote.venue,
          direction: route.direction,
          cexBid: quote.bid,
          cexAsk: quote.ask,
          notionalUsd: market.notionalUsd,
          grossSpreadUsd,
          cexFeeUsd,
          dexFeeUsd,
          estimatedGasUsd: market.estimatedGasUsd,
          netSpreadUsd,
          netSpreadBps: (netSpreadUsd / market.notionalUsd) * 10_000,
          executionLabel: 'Inventory / Dual-Leg Execution',
          fetchedAt: quote.fetchedAt,
        });
      }
    }
  }
  return opportunities.sort((left, right) => right.netSpreadUsd - left.netSpreadUsd);
}
