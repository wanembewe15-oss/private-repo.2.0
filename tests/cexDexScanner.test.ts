import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateCexDexNetSpreads,
  fetchCexTopOfBookQuotes,
  type CexTopOfBook,
} from '../src/lib/cexDexScanner.ts';

const quotes: CexTopOfBook[] = [
  {
    venue: 'Coinbase',
    pair: 'WETH/USDC',
    bid: 101,
    ask: 101.2,
    fetchedAt: 1,
  },
];

test('subtracts CEX taker fees, selected DEX fee, and estimated network gas', () => {
  const spreads = calculateCexDexNetSpreads(
    [{
      pair: 'WETH/USDC',
      baseSymbol: 'WETH',
      quoteSymbol: 'USDC',
      buyPriceUsd: 100,
      sellPriceUsd: 102,
      buyDex: 'uniswap_v3',
      sellDex: 'aerodrome',
      notionalUsd: 1_000,
      estimatedGasUsd: 3,
    }],
    quotes,
    () => 25
  );

  const dexToCex = spreads.find((item) => item.direction === 'DEX_TO_CEX');
  const cexToDex = spreads.find((item) => item.direction === 'CEX_TO_DEX');
  assert.ok(dexToCex);
  assert.ok(cexToDex);
  assert.equal(dexToCex.cexFeeUsd, 1.01);
  assert.equal(dexToCex.dexFeeUsd, 2.5);
  assert.equal(dexToCex.netSpreadUsd, 3.49);
  assert.equal(cexToDex.cexFeeUsd, 1);
  assert.equal(cexToDex.dexFeeUsd, 2.5);
  assert.equal(cexToDex.estimatedGasUsd, 3);
  assert.ok(Math.abs(cexToDex.netSpreadUsd - 1.4051383399) < 0.000001);
  assert.equal(dexToCex.executionLabel, 'Inventory / Dual-Leg Execution');
});

test('ignores unsupported pairs and invalid quote economics', () => {
  const result = calculateCexDexNetSpreads(
    [{
      pair: 'UNKNOWN/USDC',
      baseSymbol: 'UNKNOWN',
      quoteSymbol: 'USDC',
      buyPriceUsd: 10,
      sellPriceUsd: 11,
      buyDex: 'uniswap',
      sellDex: 'aerodrome',
      notionalUsd: 500,
      estimatedGasUsd: 1,
    }],
    quotes,
    () => 5
  );
  assert.deepEqual(result, []);
});

test('maps canonical assets to supported spot symbols and parses public order books', async () => {
  const requestedUrls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);

    if (url.includes('api.exchange.coinbase.com')) {
      if (url.includes('/ETH-USD/')) return Response.json({}, { status: 404 });
      if (url.includes('/ETH-USDC/')) {
        return Response.json({ bids: [['2000', '1']], asks: [['2001', '1']] });
      }
      if (url.includes('/BTC-USD/')) return Response.json({}, { status: 404 });
      if (url.includes('/BTC-USDC/')) {
        return Response.json({
          pricebook: {
            bids: [{ price: '30000', size: '1' }],
            asks: [{ price: '30001', size: '1' }],
          },
        });
      }
      if (url.includes('/AERO-USD/')) {
        return Response.json({ bids: [['1.2', '10']], asks: [['1.21', '10']] });
      }
    }

    if (url.includes('api.coinbase.com')) return Response.json({}, { status: 404 });

    if (url.includes('api.kraken.com')) {
      const pair = new URL(url).searchParams.get('pair');
      if (pair === 'ETHUSD') {
        return Response.json({ error: [], result: { XETHZUSD: { b: [['2002', '1']], a: [['2003', '1']] } } });
      }
      if (pair === 'XBTUSD') {
        return Response.json({ error: ['EQuery:Unknown asset pair'], result: {} });
      }
      if (pair === 'XXBTZUSD') {
        return Response.json({ error: [], result: { XXBTZUSD: { b: [['30002', '1']], a: [['30003', '1']] } } });
      }
    }

    if (url.includes('api.binance.us')) {
      const symbol = new URL(url).searchParams.get('symbol');
      if (symbol === 'ETHUSDC') return Response.json({}, { status: 404 });
      if (symbol === 'ETHUSDT') return Response.json({ bidPrice: '2004', askPrice: '2005' });
      if (symbol === 'BTCUSDC') return Response.json({}, { status: 404 });
      if (symbol === 'BTCUSDT') return Response.json({ bidPrice: '30004', askPrice: '30005' });
    }

    if (url.includes('api.binance.com')) {
      return Response.json({}, { status: 404 });
    }

    return Response.json({}, { status: 404 });
  };

  const { quotes, errors } = await fetchCexTopOfBookQuotes(fetcher);
  const getQuote = (venue: CexTopOfBook['venue'], pair: string) =>
    quotes.find((quote) => quote.venue === venue && quote.pair === pair);

  assert.deepEqual(getQuote('Coinbase', 'WETH/USDC') && [
    getQuote('Coinbase', 'WETH/USDC')!.bid,
    getQuote('Coinbase', 'WETH/USDC')!.ask,
  ], [2_000, 2_001]);
  assert.deepEqual(getQuote('Coinbase', 'WBTC/USDC') && [
    getQuote('Coinbase', 'WBTC/USDC')!.bid,
    getQuote('Coinbase', 'WBTC/USDC')!.ask,
  ], [30_000, 30_001]);
  assert.deepEqual(getQuote('Coinbase', 'AERO/USD') && [
    getQuote('Coinbase', 'AERO/USD')!.bid,
    getQuote('Coinbase', 'AERO/USD')!.ask,
  ], [1.2, 1.21]);
  assert.equal(getQuote('Kraken', 'WETH/USDC')?.bid, 2_002);
  assert.equal(getQuote('Kraken', 'WBTC/USDC')?.bid, 30_002);
  assert.equal(getQuote('Binance.US', 'WETH/USDC')?.ask, 2_005);
  assert.equal(getQuote('Binance.US', 'WBTC/USDC')?.ask, 30_005);
  assert.equal(getQuote('Coinbase', 'AERO/USD')?.venue, 'Coinbase');
  assert.equal(getQuote('Kraken', 'AERO/USD'), undefined);
  assert.equal(getQuote('Binance.US', 'AERO/USD'), undefined);
  assert.equal(errors['Kraken:AERO/USD'], undefined);
  assert.equal(errors['Binance.US:AERO/USD'], undefined);

  assert.ok(requestedUrls.some((url) => url.includes('/products/ETH-USD/book?level=1')));
  assert.ok(requestedUrls.some((url) => url.includes('/products/ETH-USDC/book?level=1')));
  assert.ok(requestedUrls.some((url) => url.includes('/products/BTC-USD/book?level=1')));
  assert.ok(requestedUrls.some((url) => url.includes('/products/BTC-USDC/book?level=1')));
  assert.ok(requestedUrls.some((url) => url.includes('/products/AERO-USD/book?level=1')));
  assert.ok(requestedUrls.some((url) => url.includes('pair=ETHUSD')));
  assert.ok(requestedUrls.some((url) => url.includes('pair=XBTUSD')));
  assert.ok(requestedUrls.some((url) => url.includes('pair=XXBTZUSD')));
  assert.ok(requestedUrls.some((url) => url.includes('/0/public/Ticker?pair=ETHUSD')));
  assert.ok(requestedUrls.some((url) => url.includes('api.binance.us') && url.includes('symbol=ETHUSDC')));
  assert.ok(requestedUrls.some((url) => url.includes('api.binance.us') && url.includes('symbol=ETHUSDT')));
  assert.equal(requestedUrls.some((url) => url.includes('api.kraken.com') && url.includes('AERO')), false);
  assert.equal(requestedUrls.some((url) => url.includes('api.binance.us') && url.includes('AERO')), false);
});

test('does not use the global Binance endpoint after Binance.US returns HTTP 451', async () => {
  const requestedUrls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('api.binance.us')) return Response.json({}, { status: 451 });
    if (url.includes('api.exchange.coinbase.com')) {
      return Response.json({ bids: [['10', '1']], asks: [['11', '1']] });
    }
    if (url.includes('api.kraken.com')) {
      return Response.json({ error: [], result: { pair: { b: [['10', '1']], a: [['11', '1']] } } });
    }
    return Response.json({}, { status: 404 });
  };

  const { quotes, errors } = await fetchCexTopOfBookQuotes(fetcher);
  assert.equal(requestedUrls.some((url) => url.includes('api.binance.com')), false);
  assert.equal(quotes.some((quote) => quote.venue === 'Binance.US'), false);
  assert.ok(errors['Binance.US:WETH/USDC']);
});

test('falls back from Binance.US to global Binance for non-451 responses', async () => {
  const requestedUrls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('api.binance.us')) return Response.json({}, { status: 503 });
    if (url.includes('api.binance.com') && url.includes('symbol=ETHUSDC')) {
      return Response.json({ bidPrice: '2006', askPrice: '2007' });
    }
    return Response.json({}, { status: 404 });
  };

  const { quotes } = await fetchCexTopOfBookQuotes(fetcher);
  assert.ok(requestedUrls.some(
    (url) => url.includes('api.binance.com') && url.includes('symbol=ETHUSDC')
  ));
  assert.equal(
    quotes.find((quote) => quote.venue === 'Binance.US' && quote.pair === 'WETH/USDC')?.bid,
    2_006
  );
});
