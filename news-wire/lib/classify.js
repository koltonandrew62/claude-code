(function () {
'use strict';
// Tags each story with categories, stock tickers and a simple keyword-based tone.

const { UNIVERSE } = typeof require === 'function' ? require('./feeds') : self.NW.feeds;

// Company / index names -> ticker. Case-sensitive, whole-word matches.
const NAMES = [
  ['Apple', 'AAPL'], ['Microsoft', 'MSFT'], ['Nvidia|NVIDIA', 'NVDA'], ['Amazon', 'AMZN'], ['Alphabet|Google', 'GOOGL'],
  ['Meta Platforms|Meta|Facebook|Instagram|WhatsApp', 'META'], ['Tesla', 'TSLA'], ['Netflix', 'NFLX'], ['Broadcom', 'AVGO'],
  ['Advanced Micro Devices|AMD', 'AMD'], ['Intel', 'INTC'], ['Qualcomm', 'QCOM'], ['Micron', 'MU'], ['Palantir', 'PLTR'],
  ['Salesforce', 'CRM'], ['Oracle', 'ORCL'], ['Adobe', 'ADBE'], ['IBM', 'IBM'], ['Cisco', 'CSCO'], ['Arm Holdings', 'ARM'],
  ['Taiwan Semiconductor|TSMC', 'TSM'], ['ASML', 'ASML'], ['Super Micro|Supermicro', 'SMCI'], ['Dell', 'DELL'],
  ['Coinbase', 'COIN'], ['MicroStrategy', 'MSTR'], ['Robinhood', 'HOOD'], ['PayPal', 'PYPL'], ['Shopify', 'SHOP'],
  ['Uber', 'UBER'], ['Lyft', 'LYFT'], ['Airbnb', 'ABNB'], ['DoorDash', 'DASH'], ['Snowflake', 'SNOW'], ['CrowdStrike', 'CRWD'],
  ['Palo Alto Networks', 'PANW'], ['Datadog', 'DDOG'], ['ServiceNow', 'NOW'], ['Intuit', 'INTU'], ['Spotify', 'SPOT'],
  ['Disney', 'DIS'], ['Comcast', 'CMCSA'], ['Walmart', 'WMT'], ['Costco', 'COST'], ['Home Depot', 'HD'], ['Nike', 'NKE'],
  ['Starbucks', 'SBUX'], ["McDonald's", 'MCD'], ['Coca-Cola', 'KO'], ['PepsiCo', 'PEP'], ['Procter & Gamble', 'PG'],
  ['Johnson & Johnson', 'JNJ'], ['Pfizer', 'PFE'], ['Moderna', 'MRNA'], ['Eli Lilly', 'LLY'], ['Novo Nordisk', 'NVO'],
  ['Merck', 'MRK'], ['AbbVie', 'ABBV'], ['UnitedHealth', 'UNH'], ['JPMorgan|JP Morgan', 'JPM'], ['Goldman Sachs', 'GS'],
  ['Morgan Stanley', 'MS'], ['Bank of America', 'BAC'], ['Citigroup|Citi', 'C'], ['Wells Fargo', 'WFC'], ['BlackRock', 'BLK'],
  ['Charles Schwab|Schwab', 'SCHW'], ['Berkshire Hathaway|Berkshire', 'BRK-B'], ['Visa Inc', 'V'], ['Mastercard', 'MA'],
  ['American Express', 'AXP'], ['Boeing', 'BA'], ['Lockheed Martin|Lockheed', 'LMT'], ['RTX|Raytheon', 'RTX'],
  ['GE Aerospace|General Electric', 'GE'], ['Caterpillar', 'CAT'], ['Deere', 'DE'], ['UPS', 'UPS'], ['FedEx', 'FDX'],
  ['Exxon Mobil|ExxonMobil|Exxon', 'XOM'], ['Chevron', 'CVX'], ['Occidental', 'OXY'], ['Ford', 'F'], ['General Motors|GM', 'GM'],
  ['Rivian', 'RIVN'], ['Lucid', 'LCID'], ['Alibaba', 'BABA'], ['Baidu', 'BIDU'], ['Temu|PDD Holdings', 'PDD'],
  ['Verizon', 'VZ'], ['AT&T', 'T'], ['T-Mobile', 'TMUS'], ['Delta Air Lines|Delta Airlines', 'DAL'], ['United Airlines', 'UAL'],
  ['American Airlines', 'AAL'], ['Southwest Airlines', 'LUV'], ['Carnival', 'CCL'], ['GameStop', 'GME'],
  ['AMC Entertainment', 'AMC'], ['Rocket Lab', 'RKLB'], ['SoFi', 'SOFI'], ['Snap Inc|Snapchat', 'SNAP'], ['Reddit', 'RDDT'],
  ['Roblox', 'RBLX'], ['Marvell', 'MRVL'], ['Applied Materials', 'AMAT'], ['Lam Research', 'LRCX'], ['Texas Instruments', 'TXN'],
  ['CoreWeave', 'CRWV'], ['Oklo', 'OKLO'], ['IonQ', 'IONQ'], ['Rigetti', 'RGTI'], ['D-Wave', 'QBTS'], ['Vistra', 'VST'],
  ['Constellation Energy', 'CEG'], ['Lululemon', 'LULU'], ['Target Corp', 'TGT'], ['Hims & Hers', 'HIMS'], ['Carvana', 'CVNA'],
  ['AppLovin', 'APP'], ['Intuitive Surgical', 'ISRG'], ['Booking Holdings', 'BKNG'], ['MercadoLibre', 'MELI'],
  ['Arista', 'ANET'], ['Zoom', 'ZM'], ['Cloudflare', 'NET'], ['Pinterest', 'PINS'], ['eBay', 'EBAY'], ['Etsy', 'ETSY'],
  ['Chewy', 'CHWY'], ['Peloton', 'PTON'], ['Affirm', 'AFRM'], ['Marathon Digital|MARA Holdings', 'MARA'],
  ['Riot Platforms', 'RIOT'], ['NextEra', 'NEE'], ['Freeport-McMoRan|Freeport', 'FCX'], ['Newmont', 'NEM'],
  ['Schlumberger|SLB', 'SLB'], ['Halliburton', 'HAL'], ['Enphase', 'ENPH'], ['First Solar', 'FSLR'], ['Plug Power', 'PLUG'],
  ['Royal Caribbean', 'RCL'], ['Norwegian Cruise', 'NCLH'], ['Expedia', 'EXPE'], ['Marriott', 'MAR'], ['Hilton', 'HLT'],
  ['Sony', 'SONY'], ['Toyota', 'TM'], ['Honda', 'HMC'], ['Stellantis', 'STLA'], ['Nio', 'NIO'], ['XPeng', 'XPEV'],
  ['Li Auto', 'LI'], ['JD\\.com', 'JD'], ['Electronic Arts', 'EA'], ['Take-Two', 'TTWO'], ['Lowe\'s', 'LOW'],
  ['Chipotle', 'CMG'], ['Thermo Fisher', 'TMO'], ['Abbott Laboratories', 'ABT'], ['Amgen', 'AMGN'], ['Gilead', 'GILD'],
  ['Vertex Pharmaceuticals', 'VRTX'], ['Regeneron', 'REGN'], ['Bristol Myers|Bristol-Myers', 'BMY'], ['CVS', 'CVS'],
  ['Humana', 'HUM'], ['Cigna', 'CI'], ['Snowflake', 'SNOW'], ['MongoDB', 'MDB'], ['Atlassian', 'TEAM'], ['Workday', 'WDAY'],
  ['Fortinet', 'FTNT'], ['Okta', 'OKTA'], ['Twilio', 'TWLO'], ['Upstart', 'UPST'], ['Sea Limited', 'SE'], ['Coupang', 'CPNG'],
].map(([names, t]) => [new RegExp(`(?<![\\w&])(?:${names})(?![\\w&]|\\s*:)`), t]);

// Index moves -> the ETF traders actually use. Bare "Nasdaq"/"Dow" only count in a market-move
// context, so "listed on Nasdaq" or "Dow Inc." don't get tagged.
const MOVE = '(?:\\s+(?:\\w+\\s+)?(?:rise|rises|rose|fall|falls|fell|gain|gains|gained|drop|drops|dropped|slip|slips|slipped|close|closes|closed|end|ends|ended|jump|jumps|jumped|tumble|tumbles|climb|climbs|futures|rally|rallies|rallied|extend|extends|hit|hits|record|slide|slides|sink|sinks|surge|surges|soar|soars|dip|dips|edge|edges|lead|leads|led|lag|lags|index|composite|correction|sell-?off)\\b)';
NAMES.push(
  [new RegExp(`\\b(?:Nasdaq[- ]100|Nasdaq Composite|tech-heavy Nasdaq)\\b|\\bNasdaq(?=${MOVE})|S&P 500,? (?:and |the )?Nasdaq\\b`, 'i'), 'QQQ'],
  [/\bS&P ?500\b/, 'SPY'],
  [new RegExp(`\\bDow Jones Industrial|\\bthe Dow\\b|\\bDow(?=${MOVE})`), 'DIA'],
  [/\b(?:Russell 2000|small[- ]caps?)\b/i, 'IWM'],
);

const NOT_TICKERS = new Set(['NOW', 'ALL', 'LOW', 'OPEN', 'KEY', 'ON', 'IT', 'ARE', 'BE', 'GO', 'SO', 'AN', 'AT', 'DE', 'MA', 'MS',
  'GE', 'HD', 'PM', 'MO', 'KR', 'CI', 'SE', 'LI', 'EA', 'TM', 'U', 'W', 'O', 'T', 'F', 'C', 'V', 'D', 'NET', 'CAT', 'APP', 'RUN', 'PLUG',
  'BE', 'GOLD', 'DASH', 'SNOW', 'SHOP', 'COST', 'TEAM', 'ZM', 'HAL', 'SO', 'DIS', 'BA', 'CEO', 'AI', 'USA', 'US', 'IPO', 'ETF']);

function extractTickers(text, extraKnown) {
  const found = new Set();
  let m;
  // "(NASDAQ: NVDA)", "NYSE:F", "(OTC: ABCD)"
  const exch = /\b(?:NASDAQ|Nasdaq|NYSE(?:\s?American|\s?Arca)?|NYSEARCA|AMEX|OTC(?:QX|QB)?|CBOE|TSX|TSXV)\s*:\s*([A-Z][A-Z0-9.]{0,5})\b/g;
  while ((m = exch.exec(text))) found.add(m[1].replace('.', '-'));
  // Cashtags: $NVDA
  const cash = /\$([A-Z]{1,5})(?![\w])/g;
  while ((m = cash.exec(text))) found.add(m[1]);
  // Company and index names
  for (const [re, t] of NAMES) if (re.test(text)) found.add(t);
  // Bare uppercase symbols we know (e.g. "NVDA shares rise")
  const known = extraKnown;
  const bare = /\b([A-Z]{2,5})\b/g;
  while ((m = bare.exec(text))) {
    const s = m[1];
    if (known.has(s) && (!NOT_TICKERS.has(s) || extraKnown.watch.has(s))) found.add(s);
  }
  return [...found].slice(0, 8);
}

const CATS = {
  politics: /\b(trump|biden|vance|harris|newsom|desantis|congress(ional)?|senate|senators?|house speaker|speaker johnson|lawmakers?|republicans?|democrats?|gop|white house|supreme court|election|campaign|governor|impeach\w*|cabinet|pentagon|state department|executive order|midterms?|primar(y|ies)|ballot|voters?|filibuster|government shutdown|(spending|funding) bill|legislat\w+|attorney general|justice department|doj|fbi|immigration|deportation|border (wall|security|patrol|crossings?|czar))\b/i,
  economy: /\b(fed|federal reserve|powell|fomc|interest rates?|rate (cut|hike)s?|inflation|cpi|pce|ppi|jobs report|payrolls|unemployment|jobless claims|gdp|recession|treasury yields?|bond yields?|10-year|tariffs?|trade (deal|war|deficit)|consumer (sentiment|confidence|spending)|retail sales|housing starts|home sales|mortgage rates|debt ceiling|national debt|economy|economic|economists?)\b/i,
  crypto: /\b(bitcoin|btc|ethereum|ether|crypto\w*|stablecoins?|blockchain|solana|xrp|dogecoin|coinbase|binance|microstrategy|nft|defi|tether)\b/i,
  energy: /\b(oil|crude|brent|wti|opec\+?|natural gas|lng|gasoline|gas prices|gold|silver|copper|commodit(y|ies)|uranium|wheat|corn|soybeans?|refiner(y|ies)|pipeline|drilling)\b/i,
  tech: /\b(ai|a\.i\.|artificial intelligence|chips?|chipmakers?|semiconductors?|nvidia|openai|anthropic|chatgpt|software|cloud|data cent(er|re)s?|smartphones?|iphone|cyber\w*|hack(ers?|ed|ing)?|robot(s|ics)?|quantum|start-?ups?|silicon valley|tech|apple|microsoft|google|meta|amazon)\b/i,
  markets: /\b(stocks?|shares|earnings|revenue|profit|eps|ipo|wall street|nasdaq|s&p|dow|investors?|analysts?|upgraded?|downgraded?|price target|dividend|buybacks?|merger|acquisitions?|acquires?|takeover|valuation|market cap|futures|etfs?|hedge funds?|short sellers?|guidance|forecast|quarterly|sec filing)\b/i,
  world: /\b(ukraine|ukrainian|russia|russian|kremlin|china|chinese|beijing|israel|israeli|gaza|hamas|hezbollah|iran|iranian|nato|european union|united nations|taiwan|north korea|india|japan|mexico|canada|middle east|syria|venezuela|putin|xi jinping|zelensky|netanyahu|g7|g20|war|ceasefire|military|troops|missiles?|europe|britain|u\.k\.|germany|france)\b/i,
};

const BULL = /\b(surg(e|es|ed|ing)|soar(s|ed|ing)?|jump(s|ed)?|ral(ly|lies|lied)|beats?|tops? (estimates|expectations|forecasts)|record high|all-time high|upgrade[sd]?|raises? (guidance|forecast|outlook|dividend)|hikes? (guidance|forecast|dividend)|gains?|climb(s|ed)?|rises?|rose|buybacks?|outperform|bullish|rebound(s|ed)?|skyrocket(s|ed)?|spikes?|approv(al|ed|es)|strong demand|wins?|boost(s|ed)?|advances?|advanced|higher|strengthens?)\b/i;
const BEAR = /\b(plung(e|es|ed)|tumbl(e|es|ed)|sinks?|sank|slump(s|ed)?|falls?|fell|drops?|dropped|miss(es|ed)?|downgrade[sd]?|(cuts?|lowers?|slashes?) (guidance|forecast|outlook|dividend)|lawsuits?|sues|sued|probe|investigation|recalls?|layoffs?|job cuts|bankrupt(cy)?|warns?|warning|sell-?off|crash(es|ed)?|bearish|slides?|slid|loses|losses|plummet(s|ed)?|fraud|halt(s|ed)?|delay(s|ed)?|underperform|default(s|ed)?|tanks?|tanked|declin(e|es|ed|ing)|dips?|dipped|slips?|slipped|retreats?|retreated|weak(er|ens)?)\b/i;

function tone(text) {
  const b = BULL.test(text), s = BEAR.test(text);
  if (b && !s) return 1;
  if (s && !b) return -1;
  return 0;
}

function enrich(raw, feed, knownSet) {
  const text = `${raw.title} ${raw.summary || ''}`;
  const titleOnly = raw.title;
  const cats = new Set();
  for (const [c, re] of Object.entries(CATS)) if (re.test(titleOnly)) cats.add(c);
  if (cats.size === 0) for (const [c, re] of Object.entries(CATS)) if (re.test(text)) cats.add(c);
  if (feed.category) cats.add(feed.category);
  const tickers = extractTickers(text, knownSet);
  if (feed.ticker && !tickers.includes(feed.ticker)) tickers.unshift(feed.ticker);
  if (tickers.length) cats.add('markets');
  return { categories: [...cats], tickers, tone: tone(titleOnly) };
}

function buildKnownSet(watchlist) {
  const s = new Set(UNIVERSE);
  for (const t of watchlist) s.add(t);
  s.watch = new Set(watchlist);
  return s;
}

const api = { enrich, extractTickers, buildKnownSet, tone };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else (self.NW = self.NW || {}).classify = api;
})();
