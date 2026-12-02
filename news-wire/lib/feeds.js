'use strict';
// Every news source NewsWire polls. Add or remove lines freely.
// category: default bucket for the feed (stories are also auto-tagged by keywords).
// every: polling interval in seconds (failed feeds back off automatically).

const gn = (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
const gnTopic = (t) => `https://news.google.com/rss/headlines/section/topic/${t}?hl=en-US&gl=US&ceid=US:en`;
const cnbc = (id) => `https://www.cnbc.com/id/${id}/device/rss/rss.html`;
const dj = (f) => `https://feeds.content.dowjones.io/public/rss/${f}`;

const FEEDS = [
  // ---------- Google News (aggregates thousands of outlets) ----------
  { name: 'Google News · Business', url: gnTopic('BUSINESS'), category: 'markets', every: 180 },
  { name: 'Google News · U.S.', url: gnTopic('NATION'), category: 'politics', every: 240 },
  { name: 'Google News · World', url: gnTopic('WORLD'), category: 'world', every: 240 },
  { name: 'Google News · Technology', url: gnTopic('TECHNOLOGY'), category: 'tech', every: 300 },
  { name: 'GN: stock market', url: gn('"stock market" when:1h'), category: 'markets', every: 180 },
  { name: 'GN: stocks movers', url: gn('stock shares (jumps OR falls OR surges OR plunges OR rallies OR slides) when:1h'), category: 'markets', every: 180 },
  { name: 'GN: earnings', url: gn('earnings (beats OR misses OR results OR guidance) when:1h'), category: 'markets', every: 180 },
  { name: 'GN: analyst calls', url: gn('analyst (upgrade OR downgrade OR "price target") when:2h'), category: 'markets', every: 240 },
  { name: 'GN: IPO / M&A', url: gn('(IPO OR merger OR acquisition OR buyout OR takeover) when:2h'), category: 'markets', every: 300 },
  { name: 'GN: Nasdaq / S&P / Dow', url: gn('(Nasdaq OR "S&P 500" OR "Dow Jones" OR "stock futures") when:1h'), category: 'markets', every: 180 },
  { name: 'GN: SEC / FTC / DOJ', url: gn('(SEC OR FTC OR antitrust) company when:2h'), category: 'markets', every: 360 },
  { name: 'GN: Fed & rates', url: gn('("Federal Reserve" OR Powell OR "interest rates" OR FOMC) when:2h'), category: 'economy', every: 240 },
  { name: 'GN: inflation & jobs', url: gn('(inflation OR CPI OR "jobs report" OR payrolls OR GDP OR "jobless claims") when:2h'), category: 'economy', every: 300 },
  { name: 'GN: tariffs & trade', url: gn('(tariffs OR "trade deal" OR "trade war") when:2h'), category: 'economy', every: 300 },
  { name: 'GN: bonds & dollar', url: gn('("Treasury yields" OR "bond market" OR "dollar index") when:2h'), category: 'economy', every: 360 },
  { name: 'GN: Congress', url: gn('(Congress OR Senate OR "House Republicans" OR "House Democrats") when:1h'), category: 'politics', every: 180 },
  { name: 'GN: White House', url: gn('("White House" OR Trump OR "executive order") when:1h'), category: 'politics', every: 180 },
  { name: 'GN: Supreme Court & courts', url: gn('("Supreme Court" OR "federal judge" OR "appeals court") when:2h'), category: 'politics', every: 300 },
  { name: 'GN: elections', url: gn('(election OR campaign OR governor OR poll OR midterms) when:2h'), category: 'politics', every: 300 },
  { name: 'GN: crypto', url: gn('(bitcoin OR crypto OR ethereum OR stablecoin) when:1h'), category: 'crypto', every: 240 },
  { name: 'GN: oil & energy', url: gn('("oil prices" OR crude OR OPEC OR "natural gas") when:2h'), category: 'energy', every: 300 },
  { name: 'GN: gold & commodities', url: gn('(gold OR silver OR copper OR commodities) prices when:2h'), category: 'energy', every: 360 },
  { name: 'GN: AI & chips', url: gn('(AI OR semiconductor OR chipmaker OR Nvidia) when:1h'), category: 'tech', every: 240 },
  { name: 'GN: world conflict', url: gn('(Ukraine OR Russia OR Israel OR Iran OR China OR Taiwan) when:1h'), category: 'world', every: 240 },
  { name: 'GN: Reuters', url: gn('site:reuters.com when:1h'), category: 'world', every: 180 },
  { name: 'GN: AP', url: gn('site:apnews.com when:1h'), category: 'politics', every: 240 },
  { name: 'GN: Bloomberg', url: gn('site:bloomberg.com when:1h'), category: 'markets', every: 240 },
  { name: 'GN: WSJ', url: gn('site:wsj.com when:1h'), category: 'markets', every: 300 },
  { name: 'GN: Barron\'s', url: gn('site:barrons.com when:2h'), category: 'markets', every: 360 },
  { name: 'GN: Benzinga', url: gn('site:benzinga.com when:1h'), category: 'markets', every: 300 },

  // ---------- Company press releases: earnings, deals, FDA news for ANY listed company ----------
  { name: 'PR Newswire', url: 'https://www.prnewswire.com/rss/news-releases-list.rss', category: 'markets', every: 60 },
  { name: 'GlobeNewswire (public companies)', url: 'https://www.globenewswire.com/RssFeed/orgclass/1/feedTitle/GlobeNewswire%20-%20News%20about%20Public%20Companies', category: 'markets', every: 60 },
  { name: 'GN: Business Wire', url: gn('site:businesswire.com when:1h'), category: 'markets', every: 240 },
  { name: 'GN: PR Newswire', url: gn('site:prnewswire.com (NYSE OR NASDAQ) when:1h'), category: 'markets', every: 300 },
  { name: 'GN: GlobeNewswire', url: gn('site:globenewswire.com (NYSE OR NASDAQ) when:1h'), category: 'markets', every: 300 },

  // ---------- Markets & business (direct) ----------
  { name: 'CNBC Top News', url: cnbc(100003114), category: 'markets', every: 60 },
  { name: 'CNBC Investing', url: cnbc(15839069), category: 'markets', every: 90 },
  { name: 'CNBC Earnings', url: cnbc(15839135), category: 'markets', every: 90 },
  { name: 'CNBC Finance', url: cnbc(10000664), category: 'markets', every: 120 },
  { name: 'CNBC Economy', url: cnbc(20910258), category: 'economy', every: 120 },
  { name: 'CNBC Technology', url: cnbc(19854910), category: 'tech', every: 120 },
  { name: 'CNBC Politics', url: cnbc(10000113), category: 'politics', every: 120 },
  { name: 'CNBC World', url: cnbc(100727362), category: 'world', every: 120 },
  { name: 'MarketWatch Top Stories', url: dj('mw_topstories'), category: 'markets', every: 60 },
  { name: 'MarketWatch Real-time Headlines', url: dj('mw_realtimeheadlines'), category: 'markets', every: 60 },
  { name: 'MarketWatch Market Pulse', url: dj('mw_marketpulse'), category: 'markets', every: 60 },
  { name: 'MarketWatch Bulletins', url: dj('mw_bulletins'), category: 'markets', every: 60 },
  { name: 'WSJ Markets', url: dj('RSSMarketsMain'), category: 'markets', every: 120 },
  { name: 'WSJ U.S. Business', url: dj('WSJcomUSBusiness'), category: 'markets', every: 180 },
  { name: 'WSJ World', url: dj('RSSWorldNews'), category: 'world', every: 180 },
  { name: 'Yahoo Finance', url: 'https://finance.yahoo.com/news/rssindex', category: 'markets', every: 60 },
  { name: 'Seeking Alpha Market Currents', url: 'https://seekingalpha.com/market_currents.xml', category: 'markets', every: 60 },
  { name: 'Investing.com Stock News', url: 'https://www.investing.com/rss/news_25.rss', category: 'markets', every: 90 },
  { name: 'Investing.com Economy', url: 'https://www.investing.com/rss/news_14.rss', category: 'economy', every: 120 },
  { name: 'Nasdaq Stocks', url: 'https://www.nasdaq.com/feed/rssoutbound?category=Stocks', category: 'markets', every: 120 },
  { name: 'Fox Business Markets', url: 'https://moxie.foxbusiness.com/google-publisher/markets.xml', category: 'markets', every: 120 },
  { name: 'Fox Business Economy', url: 'https://moxie.foxbusiness.com/google-publisher/economy.xml', category: 'economy', every: 180 },
  { name: 'NYT Business', url: 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml', category: 'markets', every: 180 },
  { name: 'BBC Business', url: 'https://feeds.bbci.co.uk/news/business/rss.xml', category: 'markets', every: 180 },
  { name: 'Federal Reserve Press', url: 'https://www.federalreserve.gov/feeds/press_all.xml', category: 'economy', every: 300 },

  // ---------- Politics (direct) ----------
  { name: 'Politico Politics', url: 'https://rss.politico.com/politics-news.xml', category: 'politics', every: 90 },
  { name: 'Politico Congress', url: 'https://rss.politico.com/congress.xml', category: 'politics', every: 120 },
  { name: 'Politico Economy', url: 'https://rss.politico.com/economy.xml', category: 'economy', every: 180 },
  { name: 'The Hill', url: 'https://thehill.com/feed/', category: 'politics', every: 90 },
  { name: 'NPR Politics', url: 'https://feeds.npr.org/1014/rss.xml', category: 'politics', every: 120 },
  { name: 'NPR News', url: 'https://feeds.npr.org/1001/rss.xml', category: 'politics', every: 120 },
  { name: 'NYT Politics', url: 'https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml', category: 'politics', every: 120 },
  { name: 'Washington Post Politics', url: 'https://feeds.washingtonpost.com/rss/politics', category: 'politics', every: 180 },
  { name: 'Fox News Politics', url: 'https://moxie.foxnews.com/google-publisher/politics.xml', category: 'politics', every: 120 },
  { name: 'ABC News Politics', url: 'https://abcnews.go.com/abcnews/politicsheadlines', category: 'politics', every: 180 },
  { name: 'CBS News Politics', url: 'https://www.cbsnews.com/latest/rss/politics', category: 'politics', every: 180 },

  // ---------- World ----------
  { name: 'BBC World', url: 'https://feeds.bbci.co.uk/news/world/rss.xml', category: 'world', every: 120 },
  { name: 'Al Jazeera', url: 'https://www.aljazeera.com/xml/rss/all.xml', category: 'world', every: 180 },
  { name: 'The Guardian World', url: 'https://www.theguardian.com/world/rss', category: 'world', every: 180 },
  { name: 'NYT World', url: 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml', category: 'world', every: 180 },

  // ---------- Tech ----------
  { name: 'TechCrunch', url: 'https://techcrunch.com/feed/', category: 'tech', every: 180 },
  { name: 'The Verge', url: 'https://www.theverge.com/rss/index.xml', category: 'tech', every: 240 },
  { name: 'Ars Technica', url: 'https://feeds.arstechnica.com/arstechnica/index', category: 'tech', every: 300 },

  // ---------- Crypto ----------
  { name: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', category: 'crypto', every: 120 },
  { name: 'Cointelegraph', url: 'https://cointelegraph.com/rss', category: 'crypto', every: 180 },
  { name: 'Decrypt', url: 'https://decrypt.co/feed', category: 'crypto', every: 240 },
];

// SEC EDGAR live 8-K filings (material company events). SEC requires a contact in the User-Agent,
// so this feed is only enabled when you set SEC_USER_AGENT="Your Name your@email.com".
if (process.env.SEC_USER_AGENT) {
  FEEDS.push({ name: 'SEC EDGAR 8-K filings', url: 'https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&start=0&count=100&output=atom',
    category: 'markets', every: 120, headers: { 'User-Agent': process.env.SEC_USER_AGENT } });
}

// Stock universe swept continuously via Yahoo Finance per-ticker headline feeds (batched).
// Your watchlist tickers get their own dedicated, faster feeds on top of this.
const UNIVERSE = (
  'QQQ SPY IWM DIA AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO NFLX AMD INTC QCOM MU PLTR CRM ORCL ADBE IBM ' +
  'CSCO ARM TSM ASML SMCI DELL COIN MSTR HOOD PYPL SHOP UBER ABNB DASH SNOW CRWD PANW DDOG NOW INTU SPOT ' +
  'DIS CMCSA WMT COST HD NKE SBUX MCD KO PEP PG JNJ PFE MRNA LLY NVO MRK ABBV UNH JPM GS MS BAC C WFC BLK ' +
  'SCHW V MA AXP BA LMT RTX GE CAT DE UPS FDX XOM CVX OXY F GM RIVN LCID NIO BABA PDD VZ T TMUS DAL UAL ' +
  'CCL GME AMC RKLB SOFI SNAP RDDT RBLX MRVL AMAT LRCX TXN CRWV OKLO IONQ RGTI QBTS VST CEG LULU TGT ' +
  'BRK-B HIMS CVNA APP CELH ISRG BKNG MELI ANET KLAC CDNS SNPS ADI PEP TMO ABT AMGN GILD VRTX REGN ' +
  'BMY CVS CI HUM ELV LOW TJX ROST ORLY AZO CMG YUM DPZ MAR HLT LVS WYNN MGM EA TTWO ZM DOCU NET MDB ' +
  'TEAM WDAY ADP PAYX FTNT OKTA TWLO U PINS ETSY EBAY W CHWY PTON OPEN AFRM UPST MARA RIOT CLSK SQ XYZ ' +
  'NEE DUK SO D NUE FCX NEM GOLD SLB HAL DVN EOG MPC PSX VLO KMI WMB ENPH FSLR SEDG RUN PLUG BE CHPT ' +
  'NKLA LUV AAL JBLU NCLH RCL EXPE TRIP LYFT GRAB SE CPNG JD BIDU NTES TME LI XPEV SONY TM HMC STLA'
).split(/\s+/).filter((t, i, a) => t && a.indexOf(t) === i);

const yahoo = (symbols) => `https://feeds.finance.yahoo.com/rss/2.0/headline?s=${symbols.join(',')}&region=US&lang=en-US`;

function universeFeeds(batchSize = 12) {
  const feeds = [];
  for (let i = 0; i < UNIVERSE.length; i += batchSize) {
    const batch = UNIVERSE.slice(i, i + batchSize);
    feeds.push({ name: `Yahoo tickers ${batch[0]}…${batch[batch.length - 1]}`, url: yahoo(batch), category: 'markets', every: 240, kind: 'universe' });
  }
  return feeds;
}

function watchlistFeeds(ticker) {
  return [
    { name: `★ ${ticker} · Yahoo Finance`, url: yahoo([ticker]), category: 'markets', every: 60, kind: 'watch', ticker },
    { name: `★ ${ticker} · Google News`, url: gn(`${ticker} stock when:1d`), category: 'markets', every: 180, kind: 'watch', ticker },
  ];
}

module.exports = { FEEDS, UNIVERSE, universeFeeds, watchlistFeeds };
