// Tüm ürünler ve çapraz varlıklar için sıfır gecikmeli, tema uyumlu inline SVG marka & varlık logoları

const PATHS = {
  aapl: 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701z',
  tsla: 'M12 5.362l2.475-3.026s4.245.09 8.471 2.054c-1.082 1.636-3.231 2.438-3.231 2.438-.146-1.439-1.154-1.79-4.354-1.79L12 24 8.619 5.034c-3.18 0-4.188.354-4.335 1.792 0 0-2.146-.795-3.229-2.43C5.28 2.431 9.525 2.34 9.525 2.34L12 5.362l-.004.002H12v-.002zm0-3.899c3.415-.03 7.326.528 11.328 2.28.535-.968.672-1.395.672-1.395C19.625.612 15.528.015 12 0 8.472.015 4.375.61 0 2.349c0 0 .195.525.672 1.396C4.674 1.989 8.585 1.435 12 1.46v.003z',
  meta: 'M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z',
  nflx: 'm5.398 0 8.348 23.602c2.346.059 4.856.398 4.856.398L10.113 0H5.398zm8.489 0v9.172l4.715 13.33V0h-4.715zM5.398 1.5V24c1.873-.225 2.81-.312 4.715-.398V14.83L5.398 1.5z',
  amd: 'M18.324 9.137l1.559 1.56h2.556v2.557L24 14.814V9.137zM2 9.52l-2 4.96h1.309l.37-.982H3.9l.408.982h1.338L3.432 9.52zm4.209 0v4.955h1.238v-3.092l1.338 1.562h.188l1.338-1.556v3.091h1.238V9.52H10.47l-1.592 1.845L7.287 9.52zm6.283 0v4.96h2.057c1.979 0 2.88-1.046 2.88-2.472 0-1.36-.937-2.488-2.747-2.488zm1.237.91h.792c1.17 0 1.63.711 1.63 1.57 0 .728-.372 1.572-1.616 1.572h-.806zm-10.985.273l.791 1.932H2.008zm17.137.307l-1.604 1.603v2.25h2.246l1.604-1.607h-2.246z',
  spcx: 'M24 7.417C8.882 8.287 1.89 14.75.321 16.28L0 16.583h2.797C10.356 9.005 21.222 7.663 24 7.417zm-17.046 6.35c-.472.321-.945.68-1.398 1.02l2.457 1.796h2.778zM2.948 10.8H.189l3.25 2.381c.473-.321 1.02-.661 1.512-.945Z',
  ant: 'M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z',
  nvda: 'M8.948 8.798v-1.43a6.7 6.7 0 0 1 .424-.018c3.922-.124 6.493 3.374 6.493 3.374s-2.774 3.851-5.75 3.851c-.398 0-.787-.062-1.158-.185v-4.346c1.528.185 1.837.857 2.747 2.385l2.04-1.714s-1.492-1.952-4-1.952a6.016 6.016 0 0 0-.796.035m0-4.735v2.138l.424-.027c5.45-.185 9.01 4.47 9.01 4.47s-4.08 4.964-8.33 4.964c-.37 0-.733-.035-1.095-.097v1.325c.3.035.61.062.91.062 3.957 0 6.82-2.023 9.593-4.408.459.371 2.34 1.263 2.73 1.652-2.633 2.208-8.772 3.984-12.253 3.984-.335 0-.653-.018-.971-.053v1.864H24V4.063zm0 10.326v1.131c-3.657-.654-4.673-4.46-4.673-4.46s1.758-1.944 4.673-2.262v1.237H8.94c-1.528-.186-2.73 1.245-2.73 1.245s.68 2.412 2.739 3.11M2.456 10.9s2.164-3.197 6.5-3.533V6.201C4.153 6.59 0 10.653 0 10.653s2.35 6.802 8.948 7.42v-1.237c-4.84-.6-6.492-5.936-6.492-5.936z',
  intc: 'M20.42 7.345v9.18h1.651v-9.18zM0 7.475v1.737h1.737V7.474zm9.78.352v6.053c0 .513.044.945.13 1.292.087.34.235.618.44.828.203.21.475.359.803.451.334.093.754.136 1.255.136h.216v-1.533c-.24 0-.445-.012-.593-.037a.672.672 0 0 1-.39-.173.693.693 0 0 1-.173-.377 4.002 4.002 0 0 1-.037-.606v-2.182h1.193v-1.416h-1.193V7.827zm-3.505 2.312c-.396 0-.76.08-1.082.241-.327.161-.6.384-.822.668l-.087.117v-.902H2.658v6.256h1.639v-3.214c.018-.588.16-1.02.433-1.299.29-.297.642-.445 1.044-.445.476 0 .841.149 1.082.433.235.284.359.686.359 1.2v3.324h1.663V12.97c.006-.89-.229-1.595-.686-2.09-.458-.495-1.1-.742-1.917-.742zm10.065.006a3.252 3.252 0 0 0-2.306.946c-.29.29-.525.637-.692 1.033a3.145 3.145 0 0 0-.254 1.273c0 .452.08.878.241 1.274.161.395.39.742.674 1.032.284.29.637.526 1.045.693.408.173.86.26 1.342.26 1.397 0 2.262-.637 2.782-1.23l-1.187-.904c-.248.297-.841.699-1.583.699-.464 0-.847-.105-1.138-.321a1.588 1.588 0 0 1-.593-.872l-.019-.056h4.915v-.587c0-.451-.08-.872-.235-1.267a3.393 3.393 0 0 0-.661-1.033 3.013 3.013 0 0 0-1.02-.692 3.345 3.345 0 0 0-1.311-.248zm-16.297.118v6.256h1.651v-6.256zm16.278 1.286c1.132 0 1.664.797 1.664 1.255l-3.32.006c0-.458.525-1.255 1.656-1.261z',
  pltr: 'M20.147 18L12 21.178 3.853 18 2.5 20.343 12 24l9.5-3.657L20.147 18zM12 0a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19zm0 16.078a6.568 6.568 0 1 1 0-13.136 6.568 6.568 0 0 1 0 13.136z',
  qcom: 'M12 0C6.22933 0 1.5761 4.48645 1.5761 10.47394c0 6.00417 4.65323 10.47394 10.4239 10.47394.98402 0 1.93468-.13343 2.8353-.3836l1.13412 2.9187c.11675.31688.35025.51702.7672.51702h1.80125c.43364 0 .75052-.28353.55038-.83391l-1.46768-3.81932c2.88534-1.81793 4.80333-5.03683 4.80333-8.8895C22.4239 4.48644 17.77067 0 12 0m4.53648 16.5615l-1.31758-3.41904c-.11675-.28353-.35024-.55038-.85059-.55038h-1.71786c-.43363 0-.7672.28353-.56706.83391l1.73454 4.48645c-.56706.1501-1.18416.21682-1.81793.21682-4.2196 0-7.22168-3.31897-7.22168-7.65532C4.77832 6.1376 7.7804 2.81862 12 2.81862s7.22168 3.31898 7.22168 7.65532c0 2.5351-1.01737 4.70327-2.6852 6.08756',
  btc: 'M23.638 14.904c-1.602 6.43-8.113 10.34-14.542 8.736C2.67 22.05-1.244 15.525.362 9.105 1.962 2.67 8.475-1.243 14.9.358c6.43 1.605 10.342 8.115 8.738 14.548v-.002zm-6.35-4.613c.24-1.59-.974-2.45-2.64-3.03l.54-2.153-1.315-.33-.525 2.107c-.345-.087-.705-.167-1.064-.25l.526-2.127-1.32-.33-.54 2.165c-.285-.067-.565-.132-.84-.2l-1.815-.45-.35 1.407s.975.225.955.236c.535.136.63.486.615.766l-1.477 5.92c-.075.166-.24.406-.614.314.015.02-.96-.24-.96-.24l-.66 1.51 1.71.426.93.242-.54 2.19 1.32.327.54-2.17c.36.1.705.19 1.05.273l-.51 2.154 1.32.33.545-2.19c2.24.427 3.93.257 4.64-1.774.57-1.637-.03-2.58-1.217-3.196.854-.193 1.5-.76 1.68-1.93h.01zm-3.01 4.22c-.404 1.64-3.157.75-4.05.53l.72-2.9c.896.23 3.757.67 3.33 2.37zm.41-4.24c-.37 1.49-2.662.735-3.405.55l.654-2.64c.744.18 3.137.524 2.75 2.084v.006z',
  eth: 'M11.944 17.97L4.58 13.62 11.943 24l7.37-10.38-7.372 4.35h.003zM12.056 0L4.69 12.223l7.365 4.354 7.365-4.35L12.056 0z',
  sol: 'm23.8764 18.0313-3.962 4.1393a.9201.9201 0 0 1-.306.2106.9407.9407 0 0 1-.367.0742H.4599a.4689.4689 0 0 1-.2522-.0733.4513.4513 0 0 1-.1696-.1962.4375.4375 0 0 1-.0314-.2545.4438.4438 0 0 1 .117-.2298l3.9649-4.1393a.92.92 0 0 1 .3052-.2102.9407.9407 0 0 1 .3658-.0746H23.54a.4692.4692 0 0 1 .2523.0734.4531.4531 0 0 1 .1697.196.438.438 0 0 1 .0313.2547.4442.4442 0 0 1-.1169.2297zm-3.962-8.3355a.9202.9202 0 0 0-.306-.2106.941.941 0 0 0-.367-.0742H.4599a.4687.4687 0 0 0-.2522.0734.4513.4513 0 0 0-.1696.1961.4376.4376 0 0 0-.0314.2546.444.444 0 0 0 .117.2297l3.9649 4.1394a.9204.9204 0 0 0 .3052.2102c.1154.049.24.0744.3658.0746H23.54a.469.469 0 0 0 .2523-.0734.453.453 0 0 0 .1697-.1961.4382.4382 0 0 0 .0313-.2546.4444.4444 0 0 0-.1169-.2297zM.46 6.7225h18.7815a.9411.9411 0 0 0 .367-.0742.9202.9202 0 0 0 .306-.2106l3.962-4.1394a.4442.4442 0 0 0 .117-.2297.4378.4378 0 0 0-.0314-.2546.453.453 0 0 0-.1697-.196.469.469 0 0 0-.2523-.0734H4.7596a.941.941 0 0 0-.3658.0745.9203.9203 0 0 0-.3052.2102L.1246 5.9687a.4438.4438 0 0 0-.1169.2295.4375.4375 0 0 0 .0312.2544.4512.4512 0 0 0 .1692.196.4689.4689 0 0 0 .2518.0739z',
  xrp: 'M20.55 14.65c-.846-.486-1.805-.632-2.752-.666-.79-.023-1.974-.541-1.974-1.985 0-1.072.868-1.94 1.985-1.985.947-.034 1.906-.18 2.752-.666A5.018 5.018 0 0022.4 2.502 5.04 5.04 0 0015.53.674a4.993 4.993 0 00-2.504 4.343c0 .97.35 1.861.79 2.696.372.699.553 1.996-.71 2.73-.948.54-2.132.202-2.719-.745-.496-.801-1.094-1.545-1.94-2.03C6.045 6.28 2.977 7.104 1.6 9.495A5.018 5.018 0 003.44 16.34a5.025 5.025 0 005.008 0c.846-.485 1.444-1.23 1.94-2.03.406-.654 1.433-1.489 2.718-.744.948.541 1.241 1.737.711 2.73-.44.823-.79 1.725-.79 2.695A5.011 5.011 0 0018.034 24a5.011 5.011 0 005.008-5.008 4.982 4.982 0 00-2.492-4.343z',
  doge: 'M12.288 7.908h-1.715v3.38h2.697v1.415h-2.697v3.38h1.799c.462 0 3.794.052 3.789-3.933-.005-3.984-3.232-4.242-3.873-4.242zM12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm.472 18.481H8.126v-5.778H6.594v-1.415h1.532V5.511h3.73c.882 0 6.727-.183 6.727 6.594-.001 6.888-6.111 6.376-6.111 6.376z',
  link: 'M12 0L9.798 1.266l-6 3.468L1.596 6v12l2.202 1.266 6.055 3.468L12.055 24l2.202-1.266 5.945-3.468L22.404 18V6l-2.202-1.266-6-3.468zM6 15.468V8.532l6-3.468 6 3.468v6.936l-6 3.468z',
};

const ALIAS = {
  xyz100: 'ndx',
  'spot-nq1': 'ndx',
  nq: 'ndx',
  'nq1!': 'ndx',
  ndx: 'ndx',
  sp500: 'sp500',
  'spot-es': 'sp500',
  'es1!': 'sp500',
  es1: 'sp500',
  es: 'sp500',
  spx: 'sp500',
  gold: 'gold',
  'spot-xau': 'gold',
  xau: 'gold',
  xauusd: 'gold',
  brent: 'brent',
  brentoil: 'brent',
  'spot-brent': 'brent',
  'spot-dxy': 'dxy',
  dxy: 'dxy',
  eur: 'eur',
  eurusd: 'eur',
  gbp: 'gbp',
  gbpusd: 'gbp',
  jpy: 'jpy',
  usdjpy: 'jpy',
  btc: 'btc',
  btcusd: 'btc',
  eth: 'eth',
  ethusd: 'eth',
  sol: 'sol',
  solusd: 'sol',
  xrp: 'xrp',
  xrpusd: 'xrp',
  doge: 'doge',
  dogeusd: 'doge',
  link: 'link',
  linkusd: 'link',
  hype: 'hype',
  hypeusd: 'hype',
};

function resolveKey(id, ticker, coin) {
  if (id && ALIAS[id.toLowerCase()]) return ALIAS[id.toLowerCase()];
  if (id && ['aapl', 'tsla', 'amzn', 'meta', 'googl', 'nflx', 'amd', 'mu', 'spcx', 'ant', 'oai', 'nvda', 'intc', 'asml', 'pltr', 'crwd', 'msft', 'qcom'].includes(id.toLowerCase())) {
    return id.toLowerCase();
  }
  const raw = (coin || ticker || id || '').toLowerCase();
  const stripped = raw.includes(':') ? raw.split(':').pop() : raw;
  if (ALIAS[stripped]) return ALIAS[stripped];
  const base = stripped.replace(/\/(usdc|usdt|usd)$/i, '').replace(/perp$/i, '');
  if (ALIAS[base]) return ALIAS[base];
  const tk = (ticker || '').toLowerCase().replace(/\/(usdc|usdt|usd)$/i, '');
  return ALIAS[tk] || base || tk;
}

const STROKE = 'rgba(128,128,128,0.34)';

function Tile({ bg, circle = false, children }) {
  return circle ? (
    <>
      <circle cx="12" cy="12" r="11.4" fill={bg} stroke={STROKE} strokeWidth="1" />
      {children}
    </>
  ) : (
    <>
      <rect x="0.6" y="0.6" width="22.8" height="22.8" rx="5.5" fill={bg} stroke={STROKE} strokeWidth="1" />
      {children}
    </>
  );
}

function hashHue(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 360;
}

function renderGraphic(key, ticker) {
  switch (key) {
    case 'aapl':
      return (
        <Tile bg="#18181b">
          <g transform="translate(4,3.8) scale(0.66)">
            <path d={PATHS.aapl} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'msft':
      return (
        <Tile bg="#18212f">
          <rect x="5" y="5" width="6.3" height="6.3" rx="0.6" fill="#f25022" />
          <rect x="12.7" y="5" width="6.3" height="6.3" rx="0.6" fill="#7fba00" />
          <rect x="5" y="12.7" width="6.3" height="6.3" rx="0.6" fill="#00a4ef" />
          <rect x="12.7" y="12.7" width="6.3" height="6.3" rx="0.6" fill="#ffb900" />
        </Tile>
      );
    case 'googl':
      return (
        <Tile bg="#ffffff">
          <g transform="translate(12,12)">
            <path d="M 7.2 0 A 7.2 7.2 0 0 1 -5.1 5.1" fill="none" stroke="#34a853" strokeWidth="3.1" />
            <path d="M -5.1 5.1 A 7.2 7.2 0 0 1 -5.1 -5.1" fill="none" stroke="#fbbc05" strokeWidth="3.1" />
            <path d="M -5.1 -5.1 A 7.2 7.2 0 0 1 5.2 -5.0" fill="none" stroke="#ea4335" strokeWidth="3.1" />
            <path d="M 7.2 0 A 7.2 7.2 0 0 1 2.2 6.85" fill="none" stroke="#4285f4" strokeWidth="3.1" />
            <path d="M 0 0 H 7.4" fill="none" stroke="#4285f4" strokeWidth="3.1" strokeLinecap="round" />
            <path d="M 7.2 -0.2 A 7.2 7.2 0 0 1 5.6 4.7" fill="none" stroke="#4285f4" strokeWidth="3.1" />
          </g>
        </Tile>
      );
    case 'amzn':
      return (
        <Tile bg="#131921">
          <text
            x="12"
            y="14"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="14.5"
            fontWeight="800"
            fontFamily="Inter, system-ui, sans-serif"
          >
            a
          </text>
          <path d="M5.2 16.3 Q12 20.4 18.2 16.1" fill="none" stroke="#ff9900" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M16.2 15.6 L19 15.9 L17.6 18.4" fill="none" stroke="#ff9900" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </Tile>
      );
    case 'nvda':
      return (
        <Tile bg="#76b900">
          <g transform="translate(3.8,3.8) scale(0.68)">
            <path d={PATHS.nvda} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'meta':
      return (
        <Tile bg="#0081fb">
          <g transform="translate(3.6,3.6) scale(0.7)">
            <path d={PATHS.meta} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'tsla':
      return (
        <Tile bg="#e31937">
          <g transform="translate(4.2,4.2) scale(0.65)">
            <path d={PATHS.tsla} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'nflx':
      return (
        <Tile bg="#111111">
          <g transform="translate(4.5,3.5) scale(0.68)">
            <path d={PATHS.nflx} fill="#e50914" />
          </g>
        </Tile>
      );
    case 'amd':
      return (
        <Tile bg="#0f172a">
          <g transform="translate(3.2,3.4) scale(0.73)">
            <path d={PATHS.amd} fill="#00d09c" />
          </g>
        </Tile>
      );
    case 'mu':
      return (
        <Tile bg="#005eb8">
          <ellipse cx="12" cy="12" rx="8.6" ry="4.5" transform="rotate(-24 12 12)" fill="none" stroke="rgba(255,255,255,0.65)" strokeWidth="1.3" />
          <path d="M6.8 16.5 L8.6 7.5 L12 13 L15.4 7.5 L17.2 16.5" fill="none" stroke="#ffffff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        </Tile>
      );
    case 'spcx':
      return (
        <Tile bg="#0b1020">
          <g transform="translate(3.4,3.6) scale(0.72)">
            <path d={PATHS.spcx} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'ant':
      return (
        <Tile bg="#d97757">
          <g transform="translate(4.2,4.2) scale(0.65)">
            <path d={PATHS.ant} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'oai':
      return (
        <Tile bg="#10a37f">
          <g stroke="#ffffff" strokeWidth="1.45" fill="none">
            <circle cx="12" cy="8.4" r="3.2" />
            <circle cx="15.1" cy="10.2" r="3.2" />
            <circle cx="15.1" cy="13.8" r="3.2" />
            <circle cx="12" cy="15.6" r="3.2" />
            <circle cx="8.9" cy="13.8" r="3.2" />
            <circle cx="8.9" cy="10.2" r="3.2" />
          </g>
          <circle cx="12" cy="12" r="2.2" fill="#10a37f" stroke="#ffffff" strokeWidth="1.2" />
        </Tile>
      );
    case 'intc':
      return (
        <Tile bg="#0068b5">
          <g transform="translate(3.2,3.4) scale(0.73)">
            <path d={PATHS.intc} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'asml':
      return (
        <Tile bg="#0f238c">
          <circle cx="12" cy="12" r="7.8" fill="none" stroke="rgba(125,211,252,0.55)" strokeWidth="1.2" strokeDasharray="3 2" />
          <text
            x="12"
            y="14.9"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="8.8"
            fontWeight="800"
            fontFamily="Inter, system-ui, sans-serif"
            letterSpacing="-0.4"
          >
            AS
          </text>
        </Tile>
      );
    case 'pltr':
      return (
        <Tile bg="#14171f">
          <g transform="translate(4.2,3.8) scale(0.66)">
            <path d={PATHS.pltr} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'crwd':
      return (
        <Tile bg="#dc2626">
          <path d="M4.5 9.2 L12 6.2 L19.5 9.2 L15 12.2 L12 18.5 L9 12.2 Z" fill="#ffffff" />
          <path d="M9.5 10.5 L12 13.5 L14.5 10.5" fill="none" stroke="#dc2626" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </Tile>
      );
    case 'qcom':
      return (
        <Tile bg="#3253dc">
          <g transform="translate(4.2,3.8) scale(0.66)">
            <path d={PATHS.qcom} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'ndx':
      return (
        <Tile bg="#0077b6">
          <rect x="4" y="4.5" width="16" height="2" rx="1" fill="#38bdf8" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="8.8"
            fontWeight="800"
            fontFamily="IBM Plex Mono, monospace"
            letterSpacing="-0.6"
          >
            100
          </text>
        </Tile>
      );
    case 'sp500':
      return (
        <Tile bg="#b91c1c">
          <rect x="4" y="4.5" width="16" height="2" rx="1" fill="#fbbf24" />
          <text
            x="12"
            y="16.2"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="8.8"
            fontWeight="800"
            fontFamily="IBM Plex Mono, monospace"
            letterSpacing="-0.6"
          >
            500
          </text>
        </Tile>
      );
    case 'btc':
      return (
        <Tile bg="#f7931a" circle>
          <path d={PATHS.btc} fill="#ffffff" />
        </Tile>
      );
    case 'eth':
      return (
        <Tile bg="#627eea" circle>
          <g transform="translate(4.2,3.8) scale(0.67)">
            <path d={PATHS.eth} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'sol':
      return (
        <Tile bg="#141122" circle>
          <g transform="translate(4.8,4.8) scale(0.6)">
            <path d={PATHS.sol} fill="#14f195" />
          </g>
        </Tile>
      );
    case 'xrp':
      return (
        <Tile bg="#0b1324" circle>
          <g transform="translate(4.5,4.2) scale(0.64)">
            <path d={PATHS.xrp} fill="#38bdf8" />
          </g>
        </Tile>
      );
    case 'doge':
      return (
        <Tile bg="#c2a633" circle>
          <path d={PATHS.doge} fill="#ffffff" />
        </Tile>
      );
    case 'link':
      return (
        <Tile bg="#375bd2" circle>
          <g transform="translate(4.5,4.2) scale(0.64)">
            <path d={PATHS.link} fill="#ffffff" />
          </g>
        </Tile>
      );
    case 'hype':
      return (
        <Tile bg="#0d2b2a">
          <path
            d="M8.5 7.2c-2.6 0-4.2 2.1-4.2 4.8s1.6 4.8 4.2 4.8c2 0 2.9-1.4 4.1-2.5 1.1-1 2.2.8 3.6.8 2 0 3.5-1.4 3.5-3.4 0-2.1-1.5-3.6-3.7-3.6-1.8 0-2.8 1.5-4 1.5-1.1 0-1.6-2.4-3.5-2.4z"
            fill="#50d2c1"
          />
        </Tile>
      );
    case 'gold':
      return (
        <Tile bg="#92400e">
          <rect x="0.6" y="0.6" width="22.8" height="22.8" rx="5.5" fill="#d97706" />
          <polygon points="6.2,9.2 17.8,9.2 19.6,16.5 4.4,16.5" fill="#fef08a" stroke="#92400e" strokeWidth="1" />
          <polygon points="7.4,9.8 16.6,9.8 15.6,12.2 8.4,12.2" fill="#facc15" />
          <path d="M12 4.2 L12.7 6 L14.5 6.7 L12.7 7.4 L12 9.2 L11.3 7.4 L9.5 6.7 L11.3 6 Z" fill="#fef9c3" />
        </Tile>
      );
    case 'brent':
      return (
        <Tile bg="#1e293b">
          <path d="M12 4.5 C12 4.5 6.8 11 6.8 14.8 a5.2 5.2 0 0 0 10.4 0 C17.2 11 12 4.5 12 4.5 Z" fill="#f59e0b" />
          <path d="M9.6 13.8 a2.8 2.8 0 0 0 2.2 3.3" fill="none" stroke="#fef3c7" strokeWidth="1.4" strokeLinecap="round" />
        </Tile>
      );
    case 'eur':
      return (
        <Tile bg="#003399" circle>
          <circle cx="12" cy="12" r="8.6" fill="none" stroke="#facc15" strokeWidth="1" strokeDasharray="1.3 3.2" />
          <text x="11.8" y="16.4" textAnchor="middle" fill="#ffffff" fontSize="13.5" fontWeight="800" fontFamily="Inter, system-ui, sans-serif">
            €
          </text>
        </Tile>
      );
    case 'gbp':
      return (
        <Tile bg="#1e3a8a" circle>
          <path d="M12 1.5 V22.5 M1.5 12 H22.5" stroke="rgba(239,68,68,0.45)" strokeWidth="2.5" />
          <text x="12" y="16.4" textAnchor="middle" fill="#ffffff" fontSize="13.5" fontWeight="800" fontFamily="Inter, system-ui, sans-serif">
            £
          </text>
        </Tile>
      );
    case 'jpy':
      return (
        <Tile bg="#ffffff" circle>
          <circle cx="12" cy="12" r="7.5" fill="#bc002d" />
          <text x="12" y="16.2" textAnchor="middle" fill="#ffffff" fontSize="12.5" fontWeight="800" fontFamily="Inter, system-ui, sans-serif">
            ¥
          </text>
        </Tile>
      );
    case 'dxy':
      return (
        <Tile bg="#047857" circle>
          <text x="12" y="16.4" textAnchor="middle" fill="#ffffff" fontSize="13.5" fontWeight="800" fontFamily="Inter, system-ui, sans-serif">
            $
          </text>
        </Tile>
      );
    default: {
      const label = (ticker || key || '?').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
      const hue = hashHue(key || label);
      return (
        <Tile bg={`hsl(${hue} 58% 34%)`}>
          <text
            x="12"
            y="15.3"
            textAnchor="middle"
            fill="#ffffff"
            fontSize={label.length === 1 ? '12' : '9.5'}
            fontWeight="800"
            fontFamily="IBM Plex Mono, monospace"
          >
            {label}
          </text>
        </Tile>
      );
    }
  }
}

export default function MarketLogo({ id, ticker, coin, size = 16, className = '' }) {
  const key = resolveKey(id, ticker, coin);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`mkt-logo ${className}`.trim()}
      aria-hidden="true"
    >
      {renderGraphic(key, ticker)}
    </svg>
  );
}
