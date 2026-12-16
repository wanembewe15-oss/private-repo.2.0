export const CEX_TAKER_FEE_BPS = 10;

export type CexVenue = 'Coinbase' | 'Kraken' | 'Binance.US';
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
  coinbaseProducts: string[];
  krakenPairs: string[];
  binanceSymbols: string[];
}

const PAIRS: PairDefinition[] = [
  {
    displayPair: 'WETH/USDC',
    normalizedBase: 'ETH',
    normalizedQuote: 'USDC',
    coinbaseProducts: ['ETH-USD', 'ETH-USDC'],
    krakenPairs: ['ETHUSD', 'ETHUSDC'],
    binanceSymbols: ['ETHUSDC', 'ETHUSDT'],
  },
  {
    displayPair: 'WBTC/USDC',
    normalizedBase: 'BTC',
    normalizedQuote: 'USDC',
    coinbaseProducts: ['BTC-USD', 'BTC-USDC'],
    krakenPairs: ['XBTUSD', 'XXBTZUSD'],
    binanceSymbols: ['BTCUSDC', 'BTCUSDT'],
  },
  {
    displayPair: 'AERO/USD',
    normalizedBase: 'AERO',
    normalizedQuote: 'USD',
    coinbaseProducts: ['AERO-USD'],
    krakenPairs: [],
    binanceSymbols: [],
  },
];

const VENUES: CexVenue[] = ['Coinbase', 'Kraken', 'Binance.US'];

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
  if (!response.ok) throw new HttpStatusError(response.status);
  return response.json() as Promise<unknown>;
}

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

function parseOrderBookLevels(
  bids: unknown,
  asks: unknown,
  label: string
): { bid: number; ask: number } {
  const firstPrice = (levels: unknown): number | null => {
    if (!Array.isArray(levels) || !levels[0]) return null;
    const level = levels[0];
    if (Array.isArray(level)) return positivePrice(level[0]);
    if (typeof level === 'object') {
      return positivePrice((level as Record<string, unknown>).price);
    }
    return null;
  };
  const bid = firstPrice(bids);
  const ask = firstPrice(asks);
  if (!bid || !ask || ask < bid) throw new Error(`${label} returned an invalid order book.`);
  return { bid, ask };
}

function parseCoinbaseOrderBook(payload: unknown): { bid: number; ask: number } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid Coinbase response.');
  const row = payload as Record<string, unknown>;
  const pricebook =
    row.pricebook && typeof row.pricebook === 'object'
      ? (row.pricebook as Record<string, unknown>)
      : row;
  return parseOrderBookLevels(pricebook.bids, pricebook.asks, 'Coinbase');
}

function parseKrakenTicker(payload: unknown): { bid: number; ask: number } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid Kraken response.');
  const response = payload as Record<string, unknown>;
  if (Array.isArray(response.error) && response.error.length > 0) {
    throw new Error(`Kraken returned ${String(response.error[0])}.`);
  }
  const result = response.result;
  if (!result || typeof result !== 'object') throw new Error('Kraken returned no order book.');
  const orderBook = Object.values(result as Record<string, unknown>)[0];
  if (!orderBook || typeof orderBook !== 'object') {
    throw new Error('Kraken returned no order book.');
  }
  const book = orderBook as Record<string, unknown>;
  return parseOrderBookLevels(book.b, book.a, 'Kraken');
}

function parseBinanceUsBook(payload: unknown): { bid: number; ask: number } {
  if (!payload || typeof payload !== 'object') throw new Error('Invalid Binance.US response.');
  const row = payload as Record<string, unknown>;
  const bid = positivePrice(row.bidPrice);
  const ask = positivePrice(row.askPrice);
  if (!bid || !ask || ask < bid) throw new Error('Binance.US returned an invalid book.');
  return { bid, ask };
}

async function fetchCoinbaseQuote(
  pair: PairDefinition,
  fetcher: typeof fetch
): Promise<CexTopOfBook> {
  let lastError: unknown = new Error('Coinbase endpoints are unavailable.');
  for (const product of pair.coinbaseProducts) {
    const requests = [
      `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/book?level=1`,
      `https://api.coinbase.com/api/v3/brokerage/market/product_book?product_id=${encodeURIComponent(product)}&limit=1`,
    ];
    for (const url of requests) {
      try {
        const book = parseCoinbaseOrderBook(await fetchJson(url, fetcher));
        return { venue: 'Coinbase', pair: pair.displayPair, ...book, fetchedAt: Date.now() };
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw new Error(`Coinbase quote unavailable: ${formatFetchError(lastError)}`);
}

async function fetchKrakenQuote(
  pair: PairDefinition,
  fetcher: typeof fetch
): Promise<CexTopOfBook> {
  let lastError: unknown = new Error('Kraken endpoints are unavailable.');
  for (const krakenPair of pair.krakenPairs) {
    const url = `https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(krakenPair)}`;
    try {
      const book = parseKrakenTicker(await fetchJson(url, fetcher));
      return { venue: 'Kraken', pair: pair.displayPair, ...book, fetchedAt: Date.now() };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`Kraken quote unavailable: ${formatFetchError(lastError)}`);
}

async function fetchBinanceUsQuote(
  pair: PairDefinition,
  fetcher: typeof fetch
): Promise<CexTopOfBook> {
  let lastError: unknown = new Error('Binance.US endpoints are unavailable.');
  for (const symbol of pair.binanceSymbols) {
    const query = `symbol=${encodeURIComponent(symbol)}`;
    const usUrl = `https://api.binance.us/api/v3/ticker/bookTicker?${query}`;
    try {
      const book = parseBinanceUsBook(await fetchJson(usUrl, fetcher));
      return { venue: 'Binance.US', pair: pair.displayPair, ...book, fetchedAt: Date.now() };
    } catch (error) {
      lastError = error;
      if (error instanceof HttpStatusError && error.status === 451) break;
    }

    const globalUrl = `https://api.binance.com/api/v3/ticker/bookTicker?${query}`;
    try {
      const book = parseBinanceUsBook(await fetchJson(globalUrl, fetcher));
      return { venue: 'Binance.US', pair: pair.displayPair, ...book, fetchedAt: Date.now() };
    } catch (error) {
      lastError = error;
      if (error instanceof HttpStatusError && error.status === 451) break;
    }
  }
  throw new Error(`Binance.US quote unavailable: ${formatFetchError(lastError)}`);
}

function formatFetchError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchVenueQuote(
  venue: CexVenue,
  pair: PairDefinition,
  fetcher: typeof fetch
): Promise<CexTopOfBook> {
  if (venue === 'Coinbase') return fetchCoinbaseQuote(pair, fetcher);
  if (venue === 'Kraken') return fetchKrakenQuote(pair, fetcher);
  return fetchBinanceUsQuote(pair, fetcher);
}

export async function fetchCexTopOfBookQuotes(
  fetcher: typeof fetch = fetch
): Promise<{ quotes: CexTopOfBook[]; errors: Record<string, string> }> {
  const quotes: CexTopOfBook[] = [];
  const errors: Record<string, string> = {};
  const requests = PAIRS.flatMap((pair) => {
    const listedVenues = VENUES.filter(
      (venue) =>
        venue === 'Coinbase' ||
        (venue === 'Kraken' && pair.krakenPairs.length > 0) ||
        (venue === 'Binance.US' && pair.binanceSymbols.length > 0)
    );
    return listedVenues.map(async (venue) => {
      try {
        quotes.push(await fetchVenueQuote(venue, pair, fetcher));
      } catch (error) {
        errors[`${venue}:${pair.displayPair}`] =
          error instanceof Error ? error.message : String(error);
      }
    });
  });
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
