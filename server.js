/**
 * SAYI AVI - 7/24 ÇOKLU YAYINCI TIKTOK LIVE + BYNOGAME (STREAMLABS) OTOMATİK BAĞIŞ SUNUCUSU
 * -----------------------------------------------------------------------------------------
 * 1) Aktif yayıncıların TikTok canlı yayınlarına otomatik bağlanır ve gelen hediyeleri
 *    gerçek TikTok görselleriyle (`giftPictureUrl`) birlikte oyuna aktarır.
 * 2) TikTok'un resmi hediye kataloğunu Firestore `tiktok_channels/sys_gift_catalog` dokümanına senkronlar.
 * 3) Streamlabs Socket API üzerinden ByNoGame bağışlarını canlı dinler; bağış açıklamasındaki
 *    oyuncu rumuzunu (#uyeNo veya rumuz) eşleştirip otomatik 👑 Destekçi rozeti + makul rastgele
 *    mağaza hediye paketi tanımlar.
 */

const http = require("http");
const ioClient = require("socket.io-client");
const { WebcastPushConnection } = require("tiktok-live-connector");

const PROJECT_ID = "elbeer-sayi-oyunu";
const PORT = process.env.PORT || 3000;
const aktifBaglantilar = new Map(); // kanal -> { conn, sonDenemeMs }
let sonKatalogSenkronMs = 0;

// Streamlabs / ByNoGame state
let streamlabsSocket = null;
let aktifStreamlabsToken = "";
let streamlabsBagliMi = false;
const islenenBagisIdSet = new Set();

const BAGIS_MIN_LIMIT_TL = 25;

// Tiered cosmetic reward pools (balanced by donation amount)
const BAGIS_KOZMETIK_HAVUZLARI = {
  1: [ // 25 - 49 TL (Bronz Destekçi: 120p - 600p)
    { tur: "cerceve", id: "gold", ad: "Altın Alev Çerçevesi" },
    { tur: "cerceve", id: "neon-purple", ad: "Neon Mor Çerçevesi" },
    { tur: "cerceve", id: "emerald", ad: "Zümrüt Aura Çerçevesi" },
    { tur: "cerceve", id: "frame_006", ad: "Güneş Patlaması Halkası" },
    { tur: "isim", id: "cyan", ad: "Buz Mavisi İsim Rengi" },
    { tur: "isim", id: "gold", ad: "Altın Sarısı İsim Rengi" },
    { tur: "isim", id: "emerald", ad: "Zümrüt Yeşili İsim Rengi" },
    { tur: "isim", id: "rose", ad: "Immortal Kızıl İsim Rengi" },
    { tur: "unvan", id: "title_002", ad: "🎯 Keskin Avcı Unvanı" },
    { tur: "unvan", id: "title_004", ad: "🎯 Korkusuz Avcı Unvanı" },
    { tur: "unvan", id: "title_005", ad: "🎯 Efsane Avcı Unvanı" },
    { tur: "tema", id: "theme_002", ad: "Güneş Patlaması Arenası" },
    { tur: "tema", id: "theme_004", ad: "Ejderha Nefesi Arenası" },
    { tur: "tema", id: "theme_005", ad: "Buzul Mavisi Arenası" },
    { tur: "efekt", id: "fx_002", ad: "Zümrüt Ormanı Patlaması" },
    { tur: "efekt", id: "fx_004", ad: "Kozmik Nebula Patlaması" }
  ],
  2: [ // 50 - 99 TL (Gümüş Destekçi: 700p - 2.250p)
    { tur: "cerceve", id: "immortal-fire", ad: "Immortal Kızılı Çerçevesi" },
    { tur: "cerceve", id: "frame_008", ad: "Derin Okyanus Halkası" },
    { tur: "cerceve", id: "frame_010", ad: "Kozmik Nebula Halkası" },
    { tur: "cerceve", id: "frame_012", ad: "Yakut Ateşi Halkası" },
    { tur: "cerceve", id: "frame_016", ad: "Ejderha Nefesi Halkası" },
    { tur: "isim", id: "rainbow", ad: "Neon Gökkuşağı İsim Rengi" },
    { tur: "isim", id: "name_008", ad: "Kraliyet Altını Parıltısı" },
    { tur: "isim", id: "name_013", ad: "Kutup Işığı Parıltısı" },
    { tur: "isim", id: "name_016", ad: "Güneş Patlaması Parıltısı" },
    { tur: "unvan", id: "title_009", ad: "🎯 Altın Avcı Unvanı" },
    { tur: "unvan", id: "title_010", ad: "🎯 Elmas Avcı Unvanı" },
    { tur: "unvan", id: "title_014", ad: "🎯 Kraliyet Avcı Unvanı" },
    { tur: "tema", id: "theme_008", ad: "Ejderha Nefesi Arenası #8" },
    { tur: "tema", id: "theme_012", ad: "Ejderha Nefesi Arenası #12" },
    { tur: "efekt", id: "fx_008", ad: "Kraliyet Altını Patlaması" },
    { tur: "efekt", id: "fx_014", ad: "Anka Külleri Patlaması" }
  ],
  3: [ // 100 - 249 TL (Altın Destekçi: 2.500p - 6.500p)
    { tur: "cerceve", id: "frame_022", ad: "Kraliyet Altını Aurası" },
    { tur: "cerceve", id: "frame_025", ad: "Volkanik Kızıl Aurası" },
    { tur: "cerceve", id: "frame_030", ad: "Kozmik Nebula Aurası" },
    { tur: "cerceve", id: "frame_035", ad: "Gece Yarısı Aurası" },
    { tur: "isim", id: "name_024", ad: "Kozmik Nebula Işıltısı" },
    { tur: "isim", id: "name_028", ad: "Kraliyet Altını Işıltısı" },
    { tur: "isim", id: "name_034", ad: "Anka Külleri Işıltısı" },
    { tur: "unvan", id: "title_025", ad: "🔮 Efsane Tahminci Unvanı" },
    { tur: "unvan", id: "title_030", ad: "🔮 Elmas Tahminci Unvanı" },
    { tur: "unvan", id: "title_034", ad: "🔮 Kraliyet Tahminci Unvanı" },
    { tur: "tema", id: "theme_022", ad: "Güneş Patlaması Tapınağı" },
    { tur: "tema", id: "theme_028", ad: "Ejderha Nefesi Tapınağı" },
    { tur: "efekt", id: "fx_024", ad: "Kozmik Nebula Yağmuru" },
    { tur: "efekt", id: "fx_028", ad: "Kraliyet Altını Yağmuru" }
  ],
  4: [ // 250 - 499 TL (Elmas Destekçi: 7.000p - 14.000p)
    { tur: "cerceve", id: "frame_036", ad: "Ejderha Nefesi Aurası" },
    { tur: "cerceve", id: "frame_042", ad: "Kraliyet Altını Kalkanı" },
    { tur: "cerceve", id: "frame_050", ad: "Kozmik Nebula Kalkanı" },
    { tur: "isim", id: "name_044", ad: "Kozmik Nebula Dalgası" },
    { tur: "isim", id: "name_048", ad: "Kraliyet Altını Dalgası" },
    { tur: "unvan", id: "title_045", ad: "🧠 Efsane Stratejist Unvanı" },
    { tur: "unvan", id: "title_050", ad: "🧠 Elmas Stratejist Unvanı" },
    { tur: "tema", id: "theme_044", ad: "Ejderha Nefesi Matrisi" },
    { tur: "tema", id: "theme_050", ad: "Güneş Patlaması Matrisi" },
    { tur: "efekt", id: "fx_044", ad: "Kozmik Nebula Fırtınası" },
    { tur: "efekt", id: "fx_048", ad: "Kraliyet Altını Fırtınası" }
  ],
  5: [ // 500+ TL (Efsane Destekçi: 14.500p - 25.000p)
    { tur: "cerceve", id: "frame_062", ad: "Kraliyet Altını Tac'ı" },
    { tur: "cerceve", id: "frame_066", ad: "Güneş Patlaması Tac'ı" },
    { tur: "cerceve", id: "frame_070", ad: "Kozmik Nebula Tac'ı" },
    { tur: "isim", id: "name_064", ad: "Kozmik Nebula Alevi" },
    { tur: "isim", id: "name_068", ad: "Kraliyet Altını Alevi" },
    { tur: "unvan", id: "title_065", ad: "🏆 Efsane Şampiyon Unvanı" },
    { tur: "unvan", id: "title_070", ad: "🏆 Elmas Şampiyon Unvanı" },
    { tur: "tema", id: "theme_064", ad: "Ejderha Nefesi Kalesi" },
    { tur: "tema", id: "theme_068", ad: "Ejderha Nefesi Kalesi #68" },
    { tur: "efekt", id: "fx_064", ad: "Kozmik Nebula Şöleni" },
    { tur: "efekt", id: "fx_068", ad: "Kraliyet Altını Şöleni" }
  ]
};

const BAGIS_JOKER_HAVUZU = [
  { id: "ek_hak", ad: "❤️ +2 Ek Tahmin Hakkı" },
  { id: "radar", ad: "📡 Sıcaklık Radarı" },
  { id: "cifte", ad: "⚡ 2x Tur Çarpanı" }
];

function bagisKademeBelirle(tutarTL) {
  const t = Number(tutarTL || 0);
  if (t >= 500) {
    return {
      kademe: 5,
      rozetAd: "👑 Efsane Destekçi",
      puan: 4500,
      kalkan: 8,
      kozAdet: 3,
      jokerHerBiri: 3,
      yedekKozBonus: 3000
    };
  }
  if (t >= 250) {
    return {
      kademe: 4,
      rozetAd: "💎 Elmas Destekçi",
      puan: 2000,
      kalkan: 5,
      kozAdet: 2,
      jokerHerBiri: 2,
      yedekKozBonus: 1500
    };
  }
  if (t >= 100) {
    return {
      kademe: 3,
      rozetAd: "🥇 Altın Destekçi",
      puan: 800,
      kalkan: 3,
      kozAdet: 2,
      jokerHerBiri: 1,
      yedekKozBonus: 750
    };
  }
  if (t >= 50) {
    return {
      kademe: 2,
      rozetAd: "🥈 Gümüş Destekçi",
      puan: 350,
      kalkan: 2,
      kozAdet: 1,
      jokerHerBiri: 0,
      jokerAdet: 2,
      yedekKozBonus: 350
    };
  }
  return {
    kademe: 1,
    rozetAd: "🥉 Bronz Destekçi",
    puan: 150,
    kalkan: 1,
    kozAdet: 1,
    jokerHerBiri: 0,
    jokerAdet: 1,
    yedekKozBonus: 150
  };
}

function rastgeleBenzersizSec(arr, adet) {
  const kopya = [...arr];
  for (let i = kopya.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [kopya[i], kopya[j]] = [kopya[j], kopya[i]];
  }
  return kopya.slice(0, Math.min(adet, kopya.length));
}

function trNormalize(str) {
  return String(str || "")
    .replace(/İ/g, "i")
    .replace(/I/g, "ı")
    .toLowerCase()
    .replace(/ş/g, "s")
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c")
    .replace(/ı/g, "i")
    .trim();
}

function makulBagisPaketiOlustur(donorName, amount, currency, message) {
  const tutar = Math.max(BAGIS_MIN_LIMIT_TL, Number(amount || BAGIS_MIN_LIMIT_TL));
  const cfg = bagisKademeBelirle(tutar);
  const havuz = BAGIS_KOZMETIK_HAVUZLARI[cfg.kademe] || BAGIS_KOZMETIK_HAVUZLARI[1];
  const secilenKozlar = rastgeleBenzersizSec(havuz, cfg.kozAdet);
  const ilkKoz = secilenKozlar[0] || { tur: "cerceve", id: "gold", ad: "Altın Alev Çerçevesi" };

  const jokerList = [];
  if (cfg.jokerHerBiri > 0) {
    for (const j of BAGIS_JOKER_HAVUZU) {
      jokerList.push({ id: j.id, ad: j.ad, adet: cfg.jokerHerBiri });
    }
  } else {
    const secilenJokerler = rastgeleBenzersizSec(BAGIS_JOKER_HAVUZU, cfg.jokerAdet || 1);
    for (const j of secilenJokerler) {
      jokerList.push({ id: j.id, ad: j.ad, adet: 1 });
    }
  }
  const ilkJok = jokerList[0] || { id: "ek_hak", ad: "❤️ +2 Ek Tahmin Hakkı", adet: 1 };
  const toplamJokerSayi = jokerList.reduce((acc, x) => acc + Number(x.adet || 1), 0);

  return {
    odulId: "bng_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    donorName: String(donorName || "Destekçi").slice(0, 40),
    amount: tutar,
    currency: String(currency || "TRY").slice(0, 8),
    message: String(message || "").slice(0, 140),
    kademe: cfg.kademe,
    rozetAd: cfg.rozetAd,
    puan: cfg.puan,
    kalkan: cfg.kalkan,
    yedekKozBonus: cfg.yedekKozBonus,
    jokerId: ilkJok.id,
    jokerAd: toplamJokerSayi > 1 ? `🃏 +${toplamJokerSayi} Joker Paketi` : ilkJok.ad,
    jokerList,
    kozTur: ilkKoz.tur,
    kozId: ilkKoz.id,
    kozAd: ilkKoz.ad,
    kozList: secilenKozlar,
    createdAtMs: Date.now()
  };
}

async function streamlabsDurumFirestoreYaz(durumObj = {}) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_channels/sys_streamlabs_cfg?updateMask.fieldPaths=streamlabsBagli&updateMask.fieldPaths=streamlabsDurumYazi&updateMask.fieldPaths=streamlabsSonKontrolMs`;
  const body = {
    fields: {
      streamlabsBagli: { booleanValue: !!durumObj.bagli },
      streamlabsDurumYazi: { stringValue: String(durumObj.yazi || "") },
      streamlabsSonKontrolMs: { integerValue: String(Date.now()) }
    }
  };
  try {
    await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch (e) {}
}

async function bagisLogFirestoreYaz(kayit) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_live/sys_donations/gifts`;
  const body = {
    fields: {
      donorName: { stringValue: String(kayit.donorName || "Destekçi") },
      amount: { stringValue: String(kayit.amount || "0") },
      currency: { stringValue: String(kayit.currency || "TRY") },
      message: { stringValue: String(kayit.message || "") },
      eslesenUid: { stringValue: String(kayit.eslesenUid || "") },
      eslesenRumuz: { stringValue: String(kayit.eslesenRumuz || "Eşleşmedi") },
      paketOzet: { stringValue: String(kayit.paketOzet || "") },
      createdAtMs: { integerValue: String(Date.now()) }
    }
  };
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch (e) {}
}

async function hedefOyuncuBul(message, donorName) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/leaderboard?pageSize=300`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const json = await res.json();
    const docs = json.documents || [];
    const oyuncular = docs.map(d => {
      const nameParts = String(d.name || "").split("/");
      const uid = nameParts[nameParts.length - 1] || "";
      const f = d.fields || {};
      const rumuz = (f.rumuz && f.rumuz.stringValue) || "";
      const uyeNo = Number((f.uyeNo && f.uyeNo.integerValue) || 0);
      const destekciKademe = Number((f.destekciKademe && f.destekciKademe.integerValue) || 0);
      const toplamBagisTL = Number((f.toplamBagisTL && f.toplamBagisTL.integerValue) || 0);
      const bekleyenBagisOdulJson = (f.bekleyenBagisOdulJson && f.bekleyenBagisOdulJson.stringValue) || "[]";
      return { uid, rumuz, uyeNo, destekciKademe, toplamBagisTL, bekleyenBagisOdulJson };
    }).filter(x => x.uid && x.rumuz);

    const adayMetinler = [String(message || ""), String(donorName || "")].filter(Boolean);

    for (const metin of adayMetinler) {
      // 1) Check #uyeNo tag first (e.g., #1, #12)
      const noEslesme = metin.match(/#(\d{1,6})/);
      if (noEslesme) {
        const hedefNo = parseInt(noEslesme[1], 10);
        const byNo = oyuncular.find(o => o.uyeNo === hedefNo);
        if (byNo) return byNo;
      }

      // 2) Check exact or substring rumuz match (longest rumuz first)
      const normMetin = trNormalize(metin);
      const siraliOyuncular = [...oyuncular].sort((a, b) => b.rumuz.length - a.rumuz.length);
      for (const o of siraliOyuncular) {
        const normRumuz = trNormalize(o.rumuz);
        if (normRumuz.length >= 3 && normMetin.includes(normRumuz)) {
          return o;
        }
      }
    }
    return null;
  } catch (e) {
    console.warn("[Oyuncu Arama Hatası]", e.message);
    return null;
  }
}

async function bynogameBagisIsle(donorName, amount, currency, message) {
  const tutarSayi = Number(amount || 0);
  if (tutarSayi < BAGIS_MIN_LIMIT_TL) {
    console.log(`⚠️ [ByNoGame Bağış] Alt limit (${BAGIS_MIN_LIMIT_TL} TL) altında bağış reddedildi -> Gönderen: ${donorName} | Tutar: ${tutarSayi} ${currency}`);
    await bagisLogFirestoreYaz({
      donorName,
      amount: tutarSayi,
      currency,
      message,
      eslesenUid: "",
      eslesenRumuz: `Alt Limit Altı (<${BAGIS_MIN_LIMIT_TL} TL)`,
      paketOzet: "Ödül tanımlanmadı"
    });
    return;
  }

  const oyuncu = await hedefOyuncuBul(message, donorName);
  if (!oyuncu) {
    console.log(`⚠️ [ByNoGame Bağış] Eşleşen oyuncu bulunamadı -> Gönderen: ${donorName} | Tutar: ${tutarSayi} ${currency} | Not: "${message}"`);
    await bagisLogFirestoreYaz({
      donorName,
      amount: tutarSayi,
      currency,
      message,
      eslesenUid: "",
      eslesenRumuz: "Eşleşmedi (Not içinde rumuz bulunamadı)",
      paketOzet: "Beklemede"
    });
    return;
  }

  const paket = makulBagisPaketiOlustur(donorName, tutarSayi, currency, message);
  const yeniToplamBagis = Math.max(0, Number(oyuncu.toplamBagisTL || 0)) + Math.round(tutarSayi);
  const toplamKademeCfg = bagisKademeBelirle(yeniToplamBagis);
  const nihaiKademe = Math.max(Number(oyuncu.destekciKademe || 0), paket.kademe, toplamKademeCfg.kademe);
  paket.nihaiKademe = nihaiKademe;
  paket.nihaiRozetAd = bagisKademeBelirle(
    nihaiKademe === 5 ? 500 : (nihaiKademe === 4 ? 250 : (nihaiKademe === 3 ? 100 : (nihaiKademe === 2 ? 50 : 25)))
  ).rozetAd;

  let mevcutListe = [];
  try {
    const parsed = JSON.parse(oyuncu.bekleyenBagisOdulJson || "[]");
    if (Array.isArray(parsed)) mevcutListe = parsed;
  } catch (e) {}
  mevcutListe.push(paket);

  const patchUrl = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/leaderboard/${encodeURIComponent(oyuncu.uid)}?updateMask.fieldPaths=destekci&updateMask.fieldPaths=destekciKademe&updateMask.fieldPaths=toplamBagisTL&updateMask.fieldPaths=bekleyenBagisOdulJson&updateMask.fieldPaths=sonBagisMs`;
  const body = {
    fields: {
      destekci: { booleanValue: true },
      destekciKademe: { integerValue: String(nihaiKademe) },
      toplamBagisTL: { integerValue: String(yeniToplamBagis) },
      bekleyenBagisOdulJson: { stringValue: JSON.stringify(mevcutListe.slice(-10)) },
      sonBagisMs: { integerValue: String(Date.now()) }
    }
  };

  try {
    const res = await fetch(patchUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const kozAdlari = (paket.kozList || []).map(k => k.ad).join(" + ");
    const paketOzet = `${paket.nihaiRozetAd} + ${kozAdlari} + +${paket.puan}p + 🛡️${paket.kalkan} + ${paket.jokerAd}`;
    if (res.ok) {
      console.log(`🎉 [BYNOGAME -> ${oyuncu.rumuz}] ${tutarSayi} ${currency} bağış işlendi! Ödül: ${paketOzet}`);
      await bagisLogFirestoreYaz({
        donorName,
        amount: tutarSayi,
        currency,
        message,
        eslesenUid: oyuncu.uid,
        eslesenRumuz: oyuncu.uyeNo > 0 ? `${oyuncu.rumuz} #${oyuncu.uyeNo}` : oyuncu.rumuz,
        paketOzet
      });
    }
  } catch (e) {
    console.error("[ByNoGame Ödül Yazma Hatası]", e.message);
  }
}

function streamlabsBaglan(token) {
  const temizToken = String(token || "").trim();
  if (!temizToken) {
    if (streamlabsSocket) {
      try { streamlabsSocket.disconnect(); } catch (e) {}
      streamlabsSocket = null;
    }
    aktifStreamlabsToken = "";
    streamlabsBagliMi = false;
    return;
  }

  if (streamlabsSocket && aktifStreamlabsToken === temizToken) return;

  if (streamlabsSocket) {
    try { streamlabsSocket.disconnect(); } catch (e) {}
    streamlabsSocket = null;
  }

  aktifStreamlabsToken = temizToken;
  streamlabsBagliMi = false;
  console.log("🔌 Streamlabs / ByNoGame Socket bağlantısı başlatılıyor...");

  const sock = ioClient(`https://sockets.streamlabs.com?token=${encodeURIComponent(temizToken)}`, {
    transports: ["websocket"],
    reconnection: true,
    reconnectionDelay: 5000
  });
  streamlabsSocket = sock;

  sock.on("connect", () => {
    streamlabsBagliMi = true;
    console.log("✅ Streamlabs / ByNoGame canlı bağış hattına bağlanıldı!");
    streamlabsDurumFirestoreYaz({
      bagli: true,
      yazi: "🟢 Streamlabs / ByNoGame Canlı Bağış Dinlemesi Aktif"
    });
  });

  sock.on("disconnect", reason => {
    streamlabsBagliMi = false;
    console.log(`⚠️ Streamlabs bağlantısı kesildi (${reason || "disconnect"}). Yeniden bağlanılacak...`);
    streamlabsDurumFirestoreYaz({
      bagli: false,
      yazi: `⚠️ Bağlantı kesildi (${reason || "yeniden deneniyor"})`
    });
  });

  sock.on("connect_error", err => {
    streamlabsBagliMi = false;
    console.warn("❌ Streamlabs bağlantı hatası:", err.message || err);
    streamlabsDurumFirestoreYaz({
      bagli: false,
      yazi: `❌ Bağlantı hatası: ${err.message || "Token geçersiz olabilir"}`
    });
  });

  sock.on("event", async eventData => {
    if (!eventData) return;
    console.log("📥 [Streamlabs Sinyali]", JSON.stringify({
      type: eventData.type,
      for: eventData.for || "",
      message: eventData.message
    }));

    const isDonationType = eventData.type === "donation";
    const mesajlar = Array.isArray(eventData.message)
      ? eventData.message
      : (eventData.message && typeof eventData.message === "object" ? [eventData.message] : []);

    if (!isDonationType) {
      // Check if an alert payload still carries donation fields (e.g., ByNoGame test alert)
      const hasDonationFields = mesajlar.some(m => m && (m.amount !== undefined || m.formatted_amount !== undefined) && (m.from || m.name));
      if (!hasDonationFields) return;
    }

    for (const m of mesajlar) {
      if (!m || typeof m !== "object") continue;
      const rawAmountStr = String(m.amount !== undefined ? m.amount : (m.formatted_amount || "10"));
      const parsedAmount = parseFloat(rawAmountStr.replace(",", ".").replace(/[^0-9.]/g, "")) || 10;
      const donorName = m.from || m.name || m.donor || "Destekçi";
      const currency = m.currency || "TRY";
      const message = m.message || m.body || "";
      const evId = String(m.id || m._id || `${donorName}_${parsedAmount}_${message}_${Math.floor(Date.now() / 5000)}`);

      if (islenenBagisIdSet.has(evId)) continue;
      islenenBagisIdSet.add(evId);
      if (islenenBagisIdSet.size > 500) {
        const ilk = islenenBagisIdSet.values().next().value;
        islenenBagisIdSet.delete(ilk);
      }

      await bynogameBagisIsle(donorName, parsedAmount, currency, message);
    }
  });
}

async function streamlabsAyarKontrolEt() {
  if (process.env.STREAMLABS_SOCKET_TOKEN) {
    streamlabsBaglan(process.env.STREAMLABS_SOCKET_TOKEN);
    return;
  }
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_channels/sys_streamlabs_cfg`;
  try {
    const res = await fetch(url);
    if (!res.ok) return;
    const json = await res.json();
    const f = json.fields || {};
    const token = (f.socketToken && f.socketToken.stringValue || "").trim();
    if (token) {
      streamlabsBaglan(token);
    }
  } catch (e) {}
}

// =========================================================
// TIKTOK LIVE CATALOG & MULTI-STREAMER CONNECTOR
// =========================================================
async function resmiKatalogFirestoreYaz(giftArray) {
  if (!Array.isArray(giftArray) || !giftArray.length) return;
  const temizListe = [];
  const gorulen = new Set();

  for (const g of giftArray) {
    const name = String(g.name || g.giftName || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (gorulen.has(key)) continue;
    gorulen.add(key);

    const coins = Math.max(1, Number(g.diamond_count || g.diamondCount || 1));
    const imgUrl =
      (g.image && Array.isArray(g.image.url_list) && g.image.url_list[0]) ||
      (g.icon && Array.isArray(g.icon.url_list) && g.icon.url_list[0]) ||
      g.giftPictureUrl ||
      "";

    temizListe.push({ n: name, c: coins, u: imgUrl });
  }

  if (!temizListe.length) return;
  temizListe.sort((a, b) => a.c - b.c);

  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_channels/sys_gift_catalog`;
  const body = {
    fields: {
      isCatalog: { booleanValue: true },
      aktif: { booleanValue: false },
      count: { integerValue: String(temizListe.length) },
      giftsJson: { stringValue: JSON.stringify(temizListe) },
      updatedAtMs: { integerValue: String(Date.now()) }
    }
  };
  try {
    const res = await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (res.ok) {
      sonKatalogSenkronMs = Date.now();
      console.log(`🎁 Resmi TikTok hediye kataloğu güncellendi (${temizListe.length} hediye)!`);
    }
  } catch (err) {
    console.warn("[Katalog Firestore Yazma Hatası]", err.message);
  }
}

async function tiktokWebcastKatalogCek() {
  try {
    const res = await fetch("https://webcast.tiktok.com/webcast/gift/list/?aid=1988&app_language=tr-TR&region=TR", {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
      }
    });
    if (!res.ok) return;
    const json = await res.json();
    const gifts = (json && json.data && json.data.gifts) || [];
    if (gifts.length) {
      await resmiKatalogFirestoreYaz(gifts);
    }
  } catch (e) {
    console.warn("[Webcast Katalog Çekme Uyarısı]", e.message);
  }
}

async function firestoreAktifKanallariGetir() {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_channels?pageSize=100`;
  try {
    const res = await fetch(url);
    if (!res.ok) return [];
    const json = await res.json();
    const docs = json.documents || [];
    const simdi = Date.now();
    const aktifler = [];

    for (const d of docs) {
      const f = d.fields || {};
      const kanal = (f.kanal && f.kanal.stringValue || "").trim().toLowerCase();
      const aktif = !!(f.aktif && f.aktif.booleanValue);
      const oyundaAktifMi = !!(f.oyundaAktifMi && f.oyundaAktifMi.booleanValue);
      const oyunGorunurPingMs = Number(f.oyunGorunurPingMs && f.oyunGorunurPingMs.integerValue || 0);
      // Yayıncı doğrudan Sayı Avı oyununda aktifse dinle ve LIVE vitrininde göster (oyundan çıkınca duraklat)
      if (kanal && aktif && oyundaAktifMi && oyunGorunurPingMs > 0 && (simdi - oyunGorunurPingMs) < 75000) {
        aktifler.push(kanal);
      }
    }
    return aktifler;
  } catch (e) {
    console.warn("[Firestore Okuma Hatası]", e.message);
    return [];
  }
}

async function hediyeOyunaGonder(kanal, sender, giftName, coins, giftPictureUrl = "") {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_live/${encodeURIComponent(kanal)}/gifts`;
  const body = {
    fields: {
      sender: { stringValue: String(sender || "Izleyici") },
      giftName: { stringValue: String(giftName || "Hediye") },
      coins: { integerValue: String(Math.max(1, Number(coins || 1))) },
      giftPictureUrl: { stringValue: String(giftPictureUrl || "") },
      createdAtMs: { integerValue: String(Date.now()) }
    }
  };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    if (res.ok) {
      console.log(`[HEDİYE -> @${kanal}] @${sender}: ${giftName} (${coins} jeton)`);
    }
  } catch (err) {
    console.error(`[Gönderim Hatası @${kanal}]`, err.message);
  }
}

async function tiktokCanliOdaBilgisiSorgula(kanal, state = null) {
  let yayinda = false;
  let avatarUrl = "";
  let displayName = "";

  // 1) Extract from WebcastPushConnection state if available
  try {
    const owner = (state && state.roomInfo && state.roomInfo.owner) || {};
    if (state && (state.roomId || (state.roomInfo && state.roomInfo.id))) {
      yayinda = true;
    }
    avatarUrl =
      (owner.avatar_large && Array.isArray(owner.avatar_large.url_list) && owner.avatar_large.url_list[0]) ||
      (owner.avatar_medium && Array.isArray(owner.avatar_medium.url_list) && owner.avatar_medium.url_list[0]) ||
      (owner.avatar_thumb && Array.isArray(owner.avatar_thumb.url_list) && owner.avatar_thumb.url_list[0]) ||
      "";
    displayName = String(owner.nickname || owner.display_id || "").trim();
  } catch (e) {}

  // 2) Query TikTok's official live room API directly for reliable live status + avatar
  try {
    const apiUrl = `https://www.tiktok.com/api-live/user/room/?aid=1988&uniqueId=${encodeURIComponent(kanal)}&sourceType=54`;
    const res = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Referer": `https://www.tiktok.com/@${encodeURIComponent(kanal)}/live`
      }
    });
    if (res.ok) {
      const json = await res.json();
      const data = (json && json.data) || {};
      const user = data.user || {};
      const liveRoom = data.liveRoom || {};
      const roomStatus = Number(liveRoom.status || 0);
      const roomId = String(user.roomId || liveRoom.roomId || "");

      if (roomStatus === 2 || (roomId && roomId !== "0" && roomStatus !== 4)) {
        yayinda = true;
      }
      if (!avatarUrl) {
        avatarUrl = String(user.avatarLarger || user.avatarMedium || user.avatarThumb || "").trim();
      }
      if (!displayName && user.nickname) {
        displayName = String(user.nickname).trim();
      }
    }
  } catch (e) {}

  // 3) HTML fallback for avatar if still empty
  if (!avatarUrl) {
    try {
      const res = await fetch(`https://www.tiktok.com/@${encodeURIComponent(kanal)}`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8"
        }
      });
      if (res.ok) {
        const html = await res.text();
        const avMatch =
          html.match(/"avatarLarger"\s*:\s*"([^"]+)"/) ||
          html.match(/"avatarMedium"\s*:\s*"([^"]+)"/) ||
          html.match(/"avatarThumb"\s*:\s*"([^"]+)"/) ||
          html.match(/property="og:image"\s+content="([^"]+)"/);
        if (avMatch && avMatch[1]) {
          avatarUrl = avMatch[1].replace(/\\u002F/g, "/").replace(/&amp;/g, "&");
        }
        if (!displayName) {
          const nickMatch = html.match(/"nickname"\s*:\s*"([^"]+)"/);
          if (nickMatch && nickMatch[1]) {
            displayName = nickMatch[1];
          }
        }
      }
    } catch (e) {}
  }

  return {
    yayinda,
    avatarUrl: String(avatarUrl || ""),
    displayName: String(displayName || kanal)
  };
}

async function tiktokKanalCanliDurumYaz(kanal, yayindaMi, profil = null) {
  const temizKanal = String(kanal || "").trim().toLowerCase();
  if (!temizKanal) return;

  const masks = ["yayindaMi", "liveUpdatedAtMs"];
  const fields = {
    yayindaMi: { booleanValue: !!yayindaMi },
    liveUpdatedAtMs: { integerValue: String(Date.now()) }
  };

  if (profil && typeof profil === "object") {
    if (profil.avatarUrl) {
      masks.push("avatarUrl");
      fields.avatarUrl = { stringValue: String(profil.avatarUrl) };
    }
    if (profil.displayName) {
      masks.push("displayName");
      fields.displayName = { stringValue: String(profil.displayName) };
    }
  }

  const maskQuery = masks.map(m => `updateMask.fieldPaths=${encodeURIComponent(m)}`).join("&");
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_channels/${encodeURIComponent(temizKanal)}?${maskQuery}`;
  try {
    await fetch(url, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fields })
    });
  } catch (e) {}
}

function kanalaBaglan(kanal) {
  const mevcut = aktifBaglantilar.get(kanal);
  const simdi = Date.now();
  if (mevcut && (mevcut.bagli || (simdi - mevcut.sonDenemeMs) < 15000)) return;

  const conn = new WebcastPushConnection(kanal, { enableExtendedGiftInfo: true });
  const kayit = { conn, bagli: false, sonDenemeMs: simdi, sonProfilMs: 0 };
  aktifBaglantilar.set(kanal, kayit);

  conn.connect().then(async state => {
    kayit.bagli = true;
    kayit.sonProfilMs = Date.now();
    console.log(`✅ [@${kanal}] TikTok yayınına otomatik bağlanıldı!`);
    const profil = await tiktokCanliOdaBilgisiSorgula(kanal, state);
    await tiktokKanalCanliDurumYaz(kanal, true, profil);

    if ((Date.now() - sonKatalogSenkronMs) > 3600000 && typeof conn.fetchAvailableGifts === "function") {
      try {
        const avGifts = await conn.fetchAvailableGifts();
        if (Array.isArray(avGifts) && avGifts.length) {
          await resmiKatalogFirestoreYaz(avGifts);
        }
      } catch (e) {}
    }
  }).catch(async err => {
    kayit.bagli = false;
    // Fallback check via TikTok API in case WebSocket handshake was rate-limited
    const kontrol = await tiktokCanliOdaBilgisiSorgula(kanal, null);
    if (kontrol.yayinda) {
      kayit.sonProfilMs = Date.now();
      await tiktokKanalCanliDurumYaz(kanal, true, kontrol);
      console.log(`📡 [@${kanal}] API üzerinden canlı yayın doğrulandı!`);
    } else {
      await tiktokKanalCanliDurumYaz(kanal, false);
      console.log(`⏳ [@${kanal}] Yayın bekleniyor (${err.message})`);
    }
  });

  conn.on("gift", data => {
    if (data.giftType === 1 && !data.repeatEnd) return;
    const adet = Math.max(1, Number(data.repeatCount || 1));
    const tekJeton = Math.max(1, Number(data.diamondCount || 1));
    const toplamJeton = adet * tekJeton;
    const gonderen = data.uniqueId || data.nickname || "Izleyici";
    const hediyeAdi = data.giftName || "Hediye";
    const picUrl =
      data.giftPictureUrl ||
      (data.extendedGiftInfo && data.extendedGiftInfo.image && Array.isArray(data.extendedGiftInfo.image.url_list) && data.extendedGiftInfo.image.url_list[0]) ||
      "";
    hediyeOyunaGonder(kanal, gonderen, hediyeAdi, toplamJeton, picUrl);
  });

  conn.on("streamEnd", async () => {
    kayit.bagli = false;
    await tiktokKanalCanliDurumYaz(kanal, false);
    console.log(`🏁 [@${kanal}] Canlı yayın sona erdi.`);
  });

  conn.on("disconnected", async () => {
    kayit.bagli = false;
    await tiktokKanalCanliDurumYaz(kanal, false);
    console.log(`🔌 [@${kanal}] Yayın bağlantısı kapandı.`);
  });
}

async function kanalBaglantisiniKapat(kanal) {
  const kayit = aktifBaglantilar.get(kanal);
  if (kayit) {
    try { kayit.conn.disconnect(); } catch (e) {}
    aktifBaglantilar.delete(kanal);
  }
  await tiktokKanalCanliDurumYaz(kanal, false);
  console.log(`🛑 [@${kanal}] Dinleme durduruldu.`);
}

async function senkronDongusu() {
  const aktifKanallar = await firestoreAktifKanallariGetir();
  const aktifSet = new Set(aktifKanallar);

  for (const kanal of aktifKanallar) {
    kanalaBaglan(kanal);
    const kayit = aktifBaglantilar.get(kanal);
    if (kayit && kayit.bagli) {
      // Refresh avatar every 10 minutes so TikTok CDN tokens stay valid
      if ((Date.now() - (kayit.sonProfilMs || 0)) > 600000) {
        kayit.sonProfilMs = Date.now();
        const profil = await tiktokCanliOdaBilgisiSorgula(kanal, null);
        await tiktokKanalCanliDurumYaz(kanal, true, profil);
      } else {
        await tiktokKanalCanliDurumYaz(kanal, true);
      }
    }
  }
  for (const [kanal] of aktifBaglantilar) {
    if (!aktifSet.has(kanal)) {
      await kanalBaglantisiniKapat(kanal);
    }
  }
}

tiktokWebcastKatalogCek();
setInterval(tiktokWebcastKatalogCek, 6 * 3600 * 1000);
setInterval(senkronDongusu, 10000);
senkronDongusu();

streamlabsAyarKontrolEt();
setInterval(streamlabsAyarKontrolEt, 15000);

http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({
    durum: "aktif",
    dinlenenKanallar: Array.from(aktifBaglantilar.keys()),
    streamlabsBagli: streamlabsBagliMi
  }));
}).listen(PORT, () => {
  console.log(`🚀 Sayı Avı Bulut Sunucusu (TikTok + ByNoGame/Streamlabs) ${PORT} portunda çalışıyor...`);
});
