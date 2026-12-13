// Canlı Piyasa Yorum Motoru — her 5 dakikada bir (ve kritik rejim kırılımlarında)
// Radar + Emir Defteri + XYZ100 + Makro verilerini tek akıcı kurumsal masa yorumuna dönüştürür.

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x, d = 1) => (fin(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

function fmtPx(x) {
  if (!fin(x)) return '—';
  return x.toLocaleString('en-US', { maximumFractionDigits: x >= 1000 ? 1 : 2 });
}

function fmtUsd(x) {
  if (!fin(x)) return '—';
  const s = x > 0 ? '+' : x < 0 ? '-' : '';
  const a = Math.abs(x);
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  return `${s}$${Math.round(a)}`;
}

function fmtPct(x, d = 2) {
  if (!fin(x)) return '—';
  const v = x * 100;
  return `${v > 0 ? '+' : ''}${v.toFixed(d)}%`;
}

function fmtBps(x, d = 1) {
  if (!fin(x)) return '—';
  return `${x > 0 ? '+' : ''}${x.toFixed(d)} bp`;
}

const SEMI_IDS = new Set(['nvda', 'amd', 'intc', 'mu', 'asml', 'qcom']);
const MAG7_IDS = new Set(['nvda', 'aapl', 'msft', 'tsla', 'amzn', 'meta', 'googl']);

function joinList(arr, max = 4) {
  const xs = arr.slice(0, max);
  if (!xs.length) return '';
  if (xs.length === 1) return xs[0];
  return `${xs.slice(0, -1).join(', ')} ve ${xs[xs.length - 1]}`;
}

function pickVariant(seed, list) {
  return list[Math.abs(seed) % list.length];
}

export function buildCommentaryEntry({ radarSnap, obSnap, xyzSnap, prevEntry = null, kind = 'periodic', triggerReason = null }) {
  if (!radarSnap?.markets?.length) return null;
  const now = radarSnap.now || Date.now();
  const seed = Math.floor(now / 60_000);

  const byId = new Map(radarSnap.markets.map((m) => [m.id, m]));
  const obById = new Map((obSnap?.markets || []).map((b) => [b.id, b]));

  const xyz = byId.get('xyz100');
  const sp = byId.get('sp500');
  const gold = byId.get('gold');
  const btc = byId.get('btc');
  const nvda = byId.get('nvda');
  const xyzOb = obById.get('xyz100');

  if (!xyz) return null;

  const tech = radarSnap.markets.filter((m) => m.group === 'tech');
  const semis = tech.filter((m) => SEMI_IDS.has(m.id));
  const mag7 = tech.filter((m) => MAG7_IDS.has(m.id));

  const b15 = xyz.bias?.[15]?.score ?? 0;
  const b60 = xyz.bias?.[60]?.score ?? 0;
  const spB15 = sp?.bias?.[15]?.score ?? 0;
  const goldB15 = gold?.bias?.[15]?.score ?? 0;
  const goldB60 = gold?.bias?.[60]?.score ?? 0;
  const btcB15 = btc?.bias?.[15]?.score ?? 0;

  const techLongs = tech.filter((m) => (m.bias?.[15]?.score ?? 0) >= 20);
  const techShorts = tech.filter((m) => (m.bias?.[15]?.score ?? 0) <= -20);
  const techCvd15 = tech.reduce((s, m) => s + (m.w?.[15]?.cvd || 0), 0);
  const xyzCvd15 = xyz.w?.[15]?.cvd || 0;
  const xyzRet15 = xyz.w?.[15]?.ret;
  const xyzOi15 = xyz.w?.[15]?.oi;
  const xyzReg15 = xyz.regime?.[15]?.code || 'NEUTRAL';

  // Aktif pozisyonlanma grupları
  const shortBuilders = tech
    .filter((m) => m.regime?.[15]?.code === 'SHORT_BUILD' || (m.regime?.[15]?.code === 'ACCUM' && m.regime?.[15]?.hint === 'short'))
    .sort((a, b) => (a.bias?.[15]?.score ?? 0) - (b.bias?.[15]?.score ?? 0));
  const longBuilders = tech
    .filter((m) => m.regime?.[15]?.code === 'LONG_BUILD' || (m.regime?.[15]?.code === 'ACCUM' && m.regime?.[15]?.hint === 'long'))
    .sort((a, b) => (b.bias?.[15]?.score ?? 0) - (a.bias?.[15]?.score ?? 0));
  const longUnwinds = tech.filter((m) => m.regime?.[15]?.code === 'LONG_UNWIND');
  const shortCovers = tech.filter((m) => m.regime?.[15]?.code === 'SHORT_COVER');
  const squeezeCandidates = radarSnap.markets
    .filter((m) => m.risk?.side === 'short' && m.risk.value >= 5)
    .sort((a, b) => b.risk.value - a.risk.value);
  const liqCandidates = radarSnap.markets
    .filter((m) => m.risk?.side === 'long' && m.risk.value >= 5)
    .sort((a, b) => b.risk.value - a.risk.value);

  const crowdedShorts = tech
    .filter((m) => fin(m.crowd) && m.crowd <= -45)
    .sort((a, b) => a.crowd - b.crowd);
  const crowdedLongs = tech
    .filter((m) => fin(m.crowd) && m.crowd >= 45)
    .sort((a, b) => b.crowd - a.crowd);

  const techGreenBookCount = tech.filter((m) => fin(m.imb) && m.imb >= 0.08).length;
  const techRedBookCount = tech.filter((m) => fin(m.imb) && m.imb <= -0.08).length;

  const semiFunds = semis.map((m) => m.fundApr).filter(fin);
  const minSemiFund = semiFunds.length ? Math.min(...semiFunds) : null;
  const maxSemiFund = semiFunds.length ? Math.max(...semiFunds) : null;
  const semiBases = semis.map((m) => m.basisBps).filter(fin);
  const avgSemiBasis = semiBases.length ? semiBases.reduce((a, b) => a + b, 0) / semiBases.length : null;

  // ── 1. Piyasa Modu & Ton Sınıflandırması ──
  const riskOff = b15 <= -20 && techShorts.length >= techLongs.length + 3 && goldB15 >= 12;
  const riskOn = b15 >= 20 && techLongs.length >= techShorts.length + 3;
  const idxUpTechDown = b15 >= 18 && techShorts.length >= techLongs.length + 3;
  const idxDownTechUp = b15 <= -18 && techLongs.length >= techShorts.length + 3;
  const sellAbsorption = xyzCvd15 <= -120_000 && fin(xyzRet15) && Math.abs(xyzRet15) <= 0.0007 && (xyzOb?.support?.strength ?? 0) >= 60;
  const buyAbsorption = xyzCvd15 >= 120_000 && fin(xyzRet15) && Math.abs(xyzRet15) <= 0.0007 && (xyzOb?.resistance?.strength ?? 0) >= 60;
  const shortCrowdTrap = crowdedShorts.length >= 4 && techGreenBookCount >= 6 && b15 <= -12;
  const longCrowdTrap = crowdedLongs.length >= 4 && techRedBookCount >= 6 && b15 >= 12;

  let mood = 'DENGEDE / YATAY SEYİR';
  let tone = 'flat';
  if (riskOff) {
    mood = shortCrowdTrap ? 'RİSK-OFF · SHORT KALABALIK' : 'RİSK-OFF · SATICI BASKILI';
    tone = 'down';
  } else if (riskOn) {
    mood = longCrowdTrap ? 'RİSK-ON · LONG ISINMA' : 'RİSK-ON · ALICI BASKILI';
    tone = 'up';
  } else if (idxUpTechDown) {
    mood = 'AYRIŞMA · ENDEKS YUKARI / HİSSELER ZAYIF';
    tone = 'warn';
  } else if (idxDownTechUp) {
    mood = 'AYRIŞMA · ENDEKS SATIŞTA / HİSSELER DİRENÇLİ';
    tone = 'warn';
  } else if (b15 <= -22) {
    mood = 'KISA VADELİ SATICI BASKISI';
    tone = 'down3';
  } else if (b15 >= 22) {
    mood = 'KISA VADELİ ALICI MOMENTUM';
    tone = 'up3';
  } else if (squeezeCandidates.length >= 2) {
    mood = 'SHORT SQUEEZE RADARI';
    tone = 'up2';
  } else if (liqCandidates.length >= 2) {
    mood = 'LONG ÇÖZÜLME RİSKİ';
    tone = 'down2';
  }

  // ── 2. Doğal, Akıcı 1 Paragraf Kurumsal Piyasa Yorumu ──
  const sentences = [];

  // Cümle 1: Büyük resim (Risk-Off / Risk-On / Ayrışma / Yatay)
  const topShortTickers = techShorts
    .slice()
    .sort((a, b) => (a.bias?.[15]?.score ?? 0) - (b.bias?.[15]?.score ?? 0))
    .map((m) => m.ticker);
  const topLongTickers = techLongs
    .slice()
    .sort((a, b) => (b.bias?.[15]?.score ?? 0) - (a.bias?.[15]?.score ?? 0))
    .map((m) => m.ticker);

  const regPhrase =
    xyzReg15 === 'LONG_UNWIND'
      ? 'long çözülmesiyle'
      : xyzReg15 === 'DELEV'
      ? 'pozisyon azalmasıyla'
      : xyzReg15 === 'SHORT_BUILD'
      ? 'yeni short girişiyle'
      : xyzReg15 === 'LONG_BUILD'
      ? 'yeni long kurulumuyla'
      : xyzReg15 === 'SHORT_COVER'
      ? 'short kapanışıyla'
      : xyzCvd15 < -50_000
      ? 'agresif satıcı akışıyla'
      : xyzCvd15 > 50_000
      ? 'agresif alıcı akışıyla'
      : 'dengeli işlem akışıyla';

  if (riskOff) {
    const leadNames = joinList(topShortTickers, 5);
    const goldPart = gold ? `Ons Altın (${goldB15 >= 0 ? '+' : ''}${goldB15} / ${goldB60 >= 0 ? '+' : ''}${goldB60}) alıcı momentumunu korurken` : 'güvenli liman talebi canlı kalırken';
    sentences.push(
      pickVariant(seed, [
        `Piyasada anlık olarak belirgin bir risk-off fiyatlaması hâkim: ${goldPart}, başta ${leadNames || 'teknoloji liderleri'} olmak üzere US Tech tarafına yayılan satış baskısı XYZ100'de (${fmtPx(xyz.px)}) ${fmtUsd(xyzCvd15)} net satış ve ${regPhrase} kısa vadeli eğilimi aşağı (${b15}) çevirdi.`,
        `Kısa vadede riskten kaçış öne çıkıyor: ${goldPart}, ${leadNames || 'büyük teknoloji hisseleri'} önderliğindeki satış akışı XYZ100'ü (${fmtPx(xyz.px)}) ${fmtUsd(xyzCvd15)} 15dk CVD ve ${regPhrase} satıcı kontrolüne (${b15}) çekti.`,
      ])
    );
  } else if (riskOn) {
    const leadNames = joinList(topLongTickers, 5);
    const spNote = sp ? ` S&P 500 (${spB15 >= 0 ? '+' : ''}${spB15}) de harekete eşlik ediyor.` : '';
    sentences.push(
      pickVariant(seed, [
        `Piyasada kısa vadeli risk-on iştahı güçlü: ${leadNames || 'lider teknoloji hisseleri'} öncülüğünde gelen alımlar XYZ100'ü (${fmtPx(xyz.px)}) ${fmtUsd(xyzCvd15)} 15dk net alış ve ${regPhrase} yukarı (${b15 > 0 ? '+' : ''}${b15}) taşıyor.${spNote}`,
        `Alıcılar tahtada inisiyatifi ele almış durumda: ${leadNames || 'Mag-7 ve çip liderleri'} tarafındaki pozitif akışla birlikte XYZ100 (${fmtPx(xyz.px)}) ${fmtUsd(xyzCvd15)} CVD ve ${regPhrase} yukarı momentum (+${b15}) üretiyor.${spNote}`,
      ])
    );
  } else if (idxUpTechDown) {
    sentences.push(
      `Endeks ile bileşen hisseler arasında dikkat çekici bir ayrışma oluştu: XYZ100 (${fmtPx(xyz.px)}, eğilim +${b15}, CVD ${fmtUsd(xyzCvd15)}) alıcılı görünse de arka planda ${joinList(topShortTickers, 4) || 'lider teknoloji hisseleri'} satıcılı (${techShorts.length} hisse zayıf, teknoloji CVD ${fmtUsd(techCvd15)})${btcB15 <= -20 ? ` ve BTC (${btcB15}) zayıf seyrediyor` : ''}.`
    );
  } else if (idxDownTechUp) {
    sentences.push(
      `Endeks ve hisse cephesinde ters yönlü ayrışma var: XYZ100 (${fmtPx(xyz.px)}, eğilim ${b15}, CVD ${fmtUsd(xyzCvd15)}) baskı altında kalırken ${joinList(topLongTickers, 4) || 'bazı büyük teknoloji hisseleri'} alıcı çekiyor (${techLongs.length} hisse pozitif).`
    );
  } else if (b15 <= -18) {
    const names = joinList(topShortTickers, 4);
    sentences.push(
      `Kısa vadede satıcı baskısı hissediliyor: XYZ100 (${fmtPx(xyz.px)}) ${fmtUsd(xyzCvd15)} 15dk CVD ve ${regPhrase} aşağı eğilimli (${b15})${names ? `; hisse tarafında ${names} satışa öncülük ediyor` : ''}.`
    );
  } else if (b15 >= 18) {
    const names = joinList(topLongTickers, 4);
    sentences.push(
      `Kısa vadede alıcı taraf hafif üstün: XYZ100 (${fmtPx(xyz.px)}) ${fmtUsd(xyzCvd15)} 15dk CVD ve ${regPhrase} yukarı eğilimli (+${b15})${names ? `; ${names} alım tarafında öne çıkıyor` : ''}.`
    );
  } else {
    const goldPart = goldB15 >= 20 ? `, Ons Altın (+${goldB15}) ise pozitif ayrışıyor` : goldB15 <= -20 ? `, Ons Altın (${goldB15}) zayıf` : '';
    const btcPart = btcB15 <= -25 ? ` BTC tarafındaki satış (${btcB15}) risk iştahını sınırlıyor.` : btcB15 >= 25 ? ` BTC (+${btcB15}) risk iştahına destek veriyor.` : '';
    sentences.push(
      `Piyasa şu an yön arayışında ve dar bantta dengeleniyor: XYZ100 (${fmtPx(xyz.px)}, 15dk eğilim ${b15 >= 0 ? '+' : ''}${b15}, CVD ${fmtUsd(xyzCvd15)}) ile S&P 500 (${spB15 >= 0 ? '+' : ''}${spB15}) belirgin bir kırılım üretmedi${goldPart}.${btcPart}`
    );
  }

  // Cümle 2: Pozisyonlanma + Crowding/Funding/Defter Emilimi (İkinci Derece Analiz)
  const detailBits = [];
  if (shortBuilders.length) {
    detailBits.push(`${joinList(shortBuilders.map((m) => m.ticker), 3)} tarafında yeni short pozisyon kurulumu`);
  }
  if (longBuilders.length) {
    detailBits.push(`${joinList(longBuilders.map((m) => m.ticker), 3)} tarafında taze long birikimi`);
  }
  if (longUnwinds.length) {
    detailBits.push(`${joinList(longUnwinds.map((m) => m.ticker), 2)} cephesinde long çözülmesi`);
  }
  if (shortCovers.length) {
    detailBits.push(`${joinList(shortCovers.map((m) => m.ticker), 2)} cephesinde short kapanışı`);
  }

  if (shortCrowdTrap || sellAbsorption) {
    const fundSpan =
      fin(minSemiFund) && fin(maxSemiFund) && minSemiFund < -0.1
        ? ` (${fmtPct(minSemiFund, 0)} ile ${fmtPct(Math.min(maxSemiFund, -0.05), 0)} arası negatif funding${fin(avgSemiBasis) && avgSemiBasis <= -4 ? ` ve ortalama ${fmtBps(avgSemiBasis, 1)} iskonto` : ''})`
        : '';
    const absText = sellAbsorption
      ? ` ve bu satışa rağmen XYZ100'ün 15dk fiyat değişiminin sadece ${fmtPct(xyzRet15, 2)} seviyesinde kalması`
      : '';
    sentences.push(
      `Ancak${detailBits.length ? ` ${detailBits.join(', ')} görülse de` : ''} ${crowdedShorts.length >= 3 ? `çip ve teknoloji hisselerinde short kalabalığının aşırı seviyelere çıkması${fundSpan}` : `satışların alt kademedeki alış defteri tarafından karşılanması`}${absText}, düşüş baskısının şimdilik emildiğine ve geç shortların ters tepki (squeeze) riski taşıdığına işaret ediyor${squeezeCandidates[0] ? ` (özellikle ${squeezeCandidates[0].ticker} tarafında S-SQZ %${squeezeCandidates[0].risk.value} sinyali canlı)` : ''}.`
    );
  } else if (longCrowdTrap || buyAbsorption) {
    sentences.push(
      `Buna karşılık${detailBits.length ? ` ${detailBits.join(', ')} sürse de` : ''} long kalabalığının artması ve üst kademelerdeki satış duvarlarının alımları emmesi${buyAbsorption ? ` (XYZ100 15dk değişim yalnızca ${fmtPct(xyzRet15, 2)})` : ''}, yukarı hareketin yorulma ve kâr realizasyonu riskini canlı tutuyor${liqCandidates[0] ? ` (${liqCandidates[0].ticker} L-TASF %${liqCandidates[0].risk.value})` : ''}.`
    );
  } else if (detailBits.length || squeezeCandidates.length || liqCandidates.length) {
    const riskStr = squeezeCandidates[0]
      ? ` Sıkışma radarında ${joinList(squeezeCandidates.slice(0, 2).map((m) => `${m.ticker} (S-SQZ %${m.risk.value})`), 2)} öne çıkıyor.`
      : liqCandidates[0]
      ? ` Tasfiye radarında ${joinList(liqCandidates.slice(0, 2).map((m) => `${m.ticker} (L-TASF %${m.risk.value})`), 2)} izleniyor.`
      : '';
    sentences.push(
      `Pozisyonlanma tarafında ${detailBits.length ? `${detailBits.join(' ve ')} dikkat çekerken` : 'belirgin bir kaldıraç yığılması henüz oluşmazken'}, XYZ100'de yıllıklandırılmış funding ${fmtPct(xyz.fundApr, 1)} ve canlı Oracle basis ${fmtBps(xyz.basisBps, 1)} bandında seyrediyor.${riskStr}`
    );
  } else {
    sentences.push(
      `Pozisyonlanma ve fiyatlama cephesinde XYZ100 funding ${fmtPct(xyz.fundApr, 1)}, Oracle basis ${fmtBps(xyz.basisBps, 1)} ve crowding ${xyz.crowd ?? 0} seviyesinde; ${xyzOb ? `emir defterinde destek ${xyzOb.support.fragility.toLowerCase()} (${xyzOb.support.strength}/100), direnç ${xyzOb.resistance.fragility.toLowerCase()} (${xyzOb.resistance.strength}/100)` : 'likidite dengeli dağılmış durumda'}.`
    );
  }

  // Cümle 3: Önümüzdeki 15–60dk kritik seviyeler ve aksiyon eşiği
  const supWall = xyzOb?.support?.nearWall || xyzOb?.support?.topWall;
  const resWall = xyzOb?.resistance?.nearWall || xyzOb?.resistance?.topWall;
  const vwap = xyzSnap?.intraday?.vwap;
  const nvdaCvd = nvda?.w?.[15]?.cvd;
  const supTxt = supWall ? `${fmtPx(supWall.px)} (${fmtUsd(supWall.usd).slice(1)})` : fin(vwap) ? fmtPx(vwap) : null;
  const resTxt = resWall ? `${fmtPx(resWall.px)} (${fmtUsd(resWall.usd).slice(1)})` : null;

  if (b15 <= -18) {
    sentences.push(
      `Önümüzdeki 15–60 dakika için ${supTxt ? `aşağıda ${supTxt} destek duvarının` : 'alt destek bandının'} yeni short girişiyle kırılıp kırılmayacağı belirleyici olacak; bu bölge tutunur ve NVDA (${fmtUsd(nvdaCvd)}) ile XYZ100 taker akışı pozitife dönerse kısa vadeli sert bir tepki sıçraması${resTxt ? ` (${resTxt} direncine doğru)` : ''} gündeme gelebilir.`
    );
  } else if (b15 >= 18) {
    sentences.push(
      `Önümüzdeki 15–60 dakikada yükselişin devamı için ${resTxt ? `yukarıda ${resTxt} direnç duvarının` : 'yakın satış duvarının'} hacimle aşılması ve ${idxUpTechDown ? 'NVDA/Mag-7 hisselerinin satıştan alıma dönerek endeksi teyit etmesi' : 'OI artışının alımları desteklemesi'} gerekiyor; aksi halde ${supTxt ? `${supTxt} desteğine` : 'gün içi VWAP eksenine'} doğru kâr realizasyonu beklenebilir.`
    );
  } else {
    sentences.push(
      `Kısa vadede net yön kırılımı için ${supTxt && resTxt ? `altta ${supTxt} desteği ile üstte ${resTxt} direnci arasındaki bandın` : 'mevcut dar bandın'} hangi yöne hacimli geçileceği ve ${fin(vwap) ? `VWAP (${fmtPx(vwap)})` : 'NVDA/XYZ100 CVD akışının'} vereceği teyit takip edilmeli.`
    );
  }

  const text = sentences.join(' ');

  // ── 3. Önceki 5dk Yorumuna Göre Değişim Özeti (Diff) ──
  const changes = [];
  if (prevEntry?.metrics) {
    const pm = prevEntry.metrics;
    if (fin(pm.px) && fin(xyz.px)) {
      const dPx = round(xyz.px - pm.px, 1);
      if (Math.abs(dPx) >= 0.5) changes.push(`XYZ100 ${dPx > 0 ? '+' : ''}${dPx} pt`);
    }
    if (fin(pm.b15) && pm.b15 !== b15) {
      const dB = b15 - pm.b15;
      if (Math.abs(dB) >= 5) changes.push(`15dk Eğilim ${pm.b15 > 0 ? '+' : ''}${pm.b15} → ${b15 > 0 ? '+' : ''}${b15}`);
    }
    if (fin(pm.cvd15) && Math.abs(xyzCvd15 - pm.cvd15) >= 35_000) {
      changes.push(`CVD ${fmtUsd(pm.cvd15)} → ${fmtUsd(xyzCvd15)}`);
    }
    if (pm.mood && pm.mood !== mood) {
      changes.push(`Mod değişti: ${mood}`);
    }
  }

  // Kısa X / Telegram paylaşım versiyonu
  const trTime = new Date(now).toLocaleTimeString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const shareText = `[${trTime} TRT · ${mood}]\n${text}`;

  const xPostRaw = `${trTime} TRT | ${mood}: XYZ100 ${fmtPx(xyz.px)} (${b15 > 0 ? '+' : ''}${b15}, CVD ${fmtUsd(xyzCvd15)}), Tech ${techLongs.length}↑/${techShorts.length}↓, GOLD ${goldB15 > 0 ? '+' : ''}${goldB15}.${supWall ? ` Destek ${fmtPx(supWall.px)}` : ''}${resWall ? ` · Direnç ${fmtPx(resWall.px)}` : ''}`.slice(0, 275);

  const highlights = [
    { label: 'XYZ100', val: `${fmtPx(xyz.px)} (${b15 > 0 ? '+' : ''}${b15})`, tone: b15 >= 15 ? 'up' : b15 <= -15 ? 'down' : 'flat' },
    { label: 'CVD 15dk', val: fmtUsd(xyzCvd15), tone: xyzCvd15 > 20_000 ? 'up' : xyzCvd15 < -20_000 ? 'down' : 'flat' },
    { label: 'Teknoloji', val: `${techLongs.length}↑ / ${techShorts.length}↓`, tone: techLongs.length > techShorts.length + 2 ? 'up' : techShorts.length > techLongs.length + 2 ? 'down' : 'flat' },
    gold ? { label: 'GOLD', val: `${goldB15 > 0 ? '+' : ''}${goldB15}`, tone: goldB15 >= 15 ? 'up' : goldB15 <= -15 ? 'down' : 'flat' } : null,
    supWall ? { label: 'Destek', val: `${fmtPx(supWall.px)}`, tone: 'up' } : null,
    resWall ? { label: 'Direnç', val: `${fmtPx(resWall.px)}`, tone: 'down' } : null,
  ].filter(Boolean);

  return {
    id: `${now}-${kind}`,
    t: now,
    kind, // 'periodic' | 'alert' | 'manual'
    triggerReason,
    mood,
    tone,
    text,
    xPost: xPostRaw,
    shareText,
    changes,
    highlights,
    metrics: {
      px: xyz.px,
      b15,
      b60,
      cvd15: xyzCvd15,
      oi15: xyzOi15,
      fundApr: xyz.fundApr,
      basisBps: xyz.basisBps,
      crowd: xyz.crowd,
      goldB15,
      spB15,
      btcB15,
      techUp: techLongs.length,
      techDown: techShorts.length,
      shortBuilders: shortBuilders.slice(0, 4).map((m) => m.ticker),
      longBuilders: longBuilders.slice(0, 4).map((m) => m.ticker),
      squeeze: squeezeCandidates.slice(0, 3).map((m) => `${m.ticker} %${m.risk.value}`),
      supportWall: supWall ? { px: supWall.px, usd: supWall.usd } : null,
      resistanceWall: resWall ? { px: resWall.px, usd: resWall.usd } : null,
      vwap: fin(vwap) ? vwap : null,
      mood,
    },
  };
}

// Gemini Flash AI Yorum Üretici (GEMINI_API_KEY ortam değişkeni tanımlıysa aktif olur; yoksa 0 maliyetli yerel motor anında döner)
export async function polishWithGeminiIfConfigured(entry, prevEntry = null) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || !entry) return entry;

  const models = [process.env.GEMINI_MODEL || 'gemini-2.5-flash', 'gemini-2.0-flash'];
  const prevNote = prevEntry?.text ? `\nÖnceki 5dk yorumu (aynı cümle kalıplarını tekrarlama, değişimi vurgula):\n${prevEntry.text}` : '';
  const prompt = `Sen kıdemli bir vadeli işlemler & emir akışı (orderflow) masası traderısın. Aşağıdaki canlı Hyperliquid verilerini okuyarak Türkçe, doğal, keskin ve tekrara düşmeyen bir kısa vadeli (15-60dk) piyasa fiyatlama yorumu üret.

Kurallar:
- Sadece verilen gerçek sayıları kullan; asla sayı uydurma.
- "Yatırım tavsiyesi değildir" gibi klişeler yazma.
- Eğer short/long kalabalığı ile emir defteri veya fiyat hareketi çelişiyorsa (emilim / squeeze tuzağı / ayrışma) bunu mutlaka yakala.
- Sadece geçerli JSON döndür:
  {"paragraph": "3-4 cümle, maksimum 95 kelime akıcı kurumsal masa yorumu", "xPost": "maksimum 265 karakter, X (Twitter) için vurucu kısa özet"}

Canlı metrikler:
${JSON.stringify(entry.metrics)}

Ham analiz taslağı:
${entry.text}${prevNote}`;

  for (const model of [...new Set(models)]) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.5,
              maxOutputTokens: 450,
              responseMimeType: 'application/json',
            },
          }),
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (!res.ok) continue;
      const j = await res.json();
      const rawText = j?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (!rawText) continue;
      let parsed = null;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        const m = rawText.match(/\{[\s\S]*\}/);
        if (m) parsed = JSON.parse(m[0]);
      }
      const para = typeof parsed?.paragraph === 'string' ? parsed.paragraph.trim() : '';
      const xPost = typeof parsed?.xPost === 'string' ? parsed.xPost.trim().slice(0, 280) : entry.xPost;
      if (para.length >= 60) {
        const trTime = new Date(entry.t).toLocaleTimeString('tr-TR', {
          timeZone: 'Europe/Istanbul',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });
        return {
          ...entry,
          text: para,
          xPost: xPost || entry.xPost,
          shareText: `[${trTime} TRT · ${entry.mood}]\n${para}`,
          ai: true,
          aiModel: model,
        };
      }
    } catch {
      /* try fallback model */
    }
  }
  return entry;
}
