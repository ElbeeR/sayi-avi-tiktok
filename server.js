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

const fs = require("fs");
const http = require("http");
const ioClient = require("socket.io-client");
const { initializeApp, cert, applicationDefault, getApps } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { WebcastPushConnection } = require("tiktok-live-connector");

const PROJECT_ID = "elbeer-sayi-oyunu";
const PORT = process.env.PORT || 3000;

// =========================================================
// FIREBASE ADMIN SDK INITIALIZATION (Modular API)
// Desteklenen Render ortam değişkenleri / Secret File yolları:
// 1) FIREBASE_SERVICE_ACCOUNT_JSON   (ham JSON metni)
// 2) FIREBASE_SERVICE_ACCOUNT_BASE64 (base64 kodlanmış JSON)
// 3) GOOGLE_APPLICATION_CREDENTIALS  (JSON dosya yolu)
// 4) /etc/secrets/firebase-service-account.json (Render Secret File)
// =========================================================
let adminDb = null;
function initFirebaseAdmin() {
  try {
    if (getApps().length > 0) {
      adminDb = getFirestore();
      return adminDb;
    }

    const rawJson = String(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || "").trim();
    const rawB64 = String(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64 || "").trim();
    const renderSecretPath = "/etc/secrets/firebase-service-account.json";

    const parseCred = (txt) => {
      const obj = JSON.parse(txt);
      if (obj && typeof obj.private_key === "string") {
        obj.private_key = obj.private_key.replace(/\\n/g, "\n");
      }
      return obj;
    };

    if (rawJson) {
      const credObj = parseCred(rawJson);
      initializeApp({
        credential: cert(credObj),
        projectId: credObj.project_id || PROJECT_ID
      });
    } else if (rawB64) {
      const decoded = Buffer.from(rawB64, "base64").toString("utf8");
      const credObj = parseCred(decoded);
      initializeApp({
        credential: cert(credObj),
        projectId: credObj.project_id || PROJECT_ID
      });
    } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      initializeApp({
        credential: applicationDefault(),
        projectId: PROJECT_ID
      });
    } else if (fs.existsSync(renderSecretPath)) {
      const credObj = parseCred(fs.readFileSync(renderSecretPath, "utf8"));
      initializeApp({
        credential: cert(credObj),
        projectId: credObj.project_id || PROJECT_ID
      });
    } else {
      console.warn(
        "⚠️ [Firebase Admin] Service Account anahtarı bulunamadı! " +
        "Render Environment Variables içine FIREBASE_SERVICE_ACCOUNT_JSON " +
        "(veya Secret File olarak /etc/secrets/firebase-service-account.json) ekle."
      );
      return null;
    }

    adminDb = getFirestore();
    console.log("✅ [Firebase Admin] Firestore bağlantısı aktif!");
    return adminDb;
  } catch (err) {
    console.error("❌ [Firebase Admin Başlatma Hatası]", err.message || err);
    adminDb = null;
    return null;
  }
}

initFirebaseAdmin();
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
  if (!adminDb) return;
  try {
    await adminDb.doc("tiktok_channels/sys_streamlabs_cfg").set({
      isStreamlabsCfg: true,
      aktif: false,
      streamlabsBagli: !!durumObj.bagli,
      streamlabsDurumYazi: String(durumObj.yazi || ""),
      streamlabsSonKontrolMs: Date.now()
    }, { merge: true });
  } catch (e) {
    console.warn("[Streamlabs Durum Yazma Hatası]", e.message || e);
  }
}

async function bagisLogFirestoreYaz(kayit) {
  if (!adminDb) return;
  try {
    await adminDb.collection("tiktok_live").doc("sys_donations").collection("gifts").add({
      donorName: String(kayit.donorName || "Destekçi"),
      amount: String(kayit.amount || "0"),
      currency: String(kayit.currency || "TRY"),
      message: String(kayit.message || ""),
      eslesenUid: String(kayit.eslesenUid || ""),
      eslesenRumuz: String(kayit.eslesenRumuz || "Eşleşmedi"),
      paketOzet: String(kayit.paketOzet || ""),
      createdAtMs: Date.now()
    });
  } catch (e) {
    console.warn("[Bağış Log Yazma Hatası]", e.message || e);
  }
}

async function hedefOyuncuBul(message, donorName) {
  if (!adminDb) return null;
  try {
    const snap = await adminDb.collection("leaderboard").get();
    const oyuncular = snap.docs.map(d => {
      const f = d.data() || {};
      return {
        uid: d.id,
        rumuz: String(f.rumuz || ""),
        uyeNo: Number(f.uyeNo || 0)
      };
    }).filter(x => x.uid && x.rumuz);

    const adayMetinler = [String(message || ""), String(donorName || "")].filter(Boolean);

    for (const metin of adayMetinler) {
      // 1) Check #uyeNo tag first (e.g., #1, #12)
      const noEslesme = metin.match(/#(\d{1,6})\b/);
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

  if (!adminDb) {
    console.error("[ByNoGame Ödül Hatası] Firebase Admin aktif değil, ödül yazılamadı.");
    return;
  }

  const paket = makulBagisPaketiOlustur(donorName, tutarSayi, currency, message);
  const ref = adminDb.collection("leaderboard").doc(oyuncu.uid);

  try {
    await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? (snap.data() || {}) : {};
      const yeniToplamBagis = Math.max(0, Number(cur.toplamBagisTL || 0)) + Math.round(tutarSayi);
      const toplamKademeCfg = bagisKademeBelirle(yeniToplamBagis);
      const nihaiKademe = Math.max(Number(cur.destekciKademe || 0), paket.kademe, toplamKademeCfg.kademe);
      paket.nihaiKademe = nihaiKademe;
      paket.nihaiRozetAd = bagisKademeBelirle(
        nihaiKademe === 5 ? 500 : (nihaiKademe === 4 ? 250 : (nihaiKademe === 3 ? 100 : (nihaiKademe === 2 ? 50 : 25)))
      ).rozetAd;

      let mevcutListe = [];
      try {
        const parsed = JSON.parse(cur.bekleyenBagisOdulJson || "[]");
        if (Array.isArray(parsed)) mevcutListe = parsed;
      } catch (e) {}
      mevcutListe.push(paket);

      tx.set(ref, {
        destekci: true,
        destekciKademe: nihaiKademe,
        toplamBagisTL: yeniToplamBagis,
        bekleyenBagisOdulJson: JSON.stringify(mevcutListe.slice(-10)),
        sonBagisMs: Date.now()
      }, { merge: true });
    });

    const kozAdlari = (paket.kozList || []).map(k => k.ad).join(" + ");
    const paketOzet = `${paket.nihaiRozetAd} + ${kozAdlari} + +${paket.puan}p + 🛡️${paket.kalkan} + ${paket.jokerAd}`;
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
  } catch (e) {
    console.error("[ByNoGame Ödül Yazma Hatası]", e.message || e);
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

    const evType = String(eventData.type || "").toLowerCase();
    const isDonationType = evType === "donation";
    const isAlertType = evType === "alertplaying" || evType === "custom";
    const mesajlar = Array.isArray(eventData.message)
      ? eventData.message
      : (eventData.message && typeof eventData.message === "object" ? [eventData.message] : []);

    if (!isDonationType && !isAlertType) return;

    for (const m of mesajlar) {
      if (!m || typeof m !== "object") continue;
      const subType = String(m.type || m.alert_type || "").toLowerCase();
      const hasDonationFields =
        isDonationType ||
        subType === "donation" ||
        m.amount !== undefined ||
        m.formattedAmount !== undefined ||
        m.formatted_amount !== undefined;

      if (!hasDonationFields) continue;

      const rawAmountCandidate =
        m.amount !== undefined
          ? m.amount
          : (m.formattedAmount !== undefined
            ? m.formattedAmount
            : (m.formatted_amount !== undefined ? m.formatted_amount : ""));

      let parsedAmount = parseFloat(String(rawAmountCandidate).replace(",", ".").replace(/[^0-9.]/g, ""));
      if (!parsedAmount || isNaN(parsedAmount)) {
        const msgNumMatch = String(m.message || "").match(/(\d+(?:[.,]\d+)?)\s*(?:TL|TRY|₺|USD|EUR)/i);
        parsedAmount = msgNumMatch ? parseFloat(msgNumMatch[1].replace(",", ".")) : 0;
      }

      const donorName = String(m.from || m.name || m.donor || m.sender || "Destekçi").trim();
      const rawFmt = String(m.formattedAmount || m.formatted_amount || m.currency || m.message || "").toUpperCase();
      const currency = m.currency
        ? String(m.currency).toUpperCase()
        : (rawFmt.includes("USD") || rawFmt.includes("$") ? "USD" : (rawFmt.includes("EUR") || rawFmt.includes("€") ? "EUR" : "TRY"));

      const userNote = String(m.userMessage || m.user_message || m.body || "").trim();
      const mainMsg = String(m.message || "").trim();
      const combinedNote = userNote && mainMsg && userNote !== mainMsg
        ? `${userNote} (${mainMsg})`
        : (userNote || mainMsg);

      const dedupKey = `${trNormalize(donorName)}_${Math.round(parsedAmount || 0)}_${trNormalize(userNote || mainMsg)}_${Math.floor(Date.now() / 15000)}`;
      if (islenenBagisIdSet.has(dedupKey)) continue;
      islenenBagisIdSet.add(dedupKey);
      if (islenenBagisIdSet.size > 500) {
        const ilk = islenenBagisIdSet.values().next().value;
        islenenBagisIdSet.delete(ilk);
      }

      await bynogameBagisIsle(donorName, parsedAmount || 0, currency, combinedNote);
    }
  });
}

async function streamlabsAyarKontrolEt() {
  if (process.env.STREAMLABS_SOCKET_TOKEN) {
    streamlabsBaglan(process.env.STREAMLABS_SOCKET_TOKEN);
    return;
  }
  if (!adminDb) return;
  for (const path of ["sys_private_cfg/secrets", "tiktok_channels/sys_streamlabs_cfg"]) {
    try {
      const snap = await adminDb.doc(path).get();
      if (!snap.exists) continue;
      const token = String((snap.data() || {}).socketToken || "").trim();
      if (token) {
        streamlabsBaglan(token);
        return;
      }
    } catch (e) {}
  }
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

  if (!adminDb) return;
  try {
    await adminDb.doc("tiktok_channels/sys_gift_catalog").set({
      isCatalog: true,
      aktif: false,
      count: temizListe.length,
      giftsJson: JSON.stringify(temizListe),
      updatedAtMs: Date.now()
    }, { merge: true });
    sonKatalogSenkronMs = Date.now();
    console.log(`🎁 Resmi TikTok hediye kataloğu güncellendi (${temizListe.length} hediye)!`);
  } catch (err) {
    console.warn("[Katalog Firestore Yazma Hatası]", err.message || err);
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
  if (!adminDb) return [];
  try {
    const snap = await adminDb.collection("tiktok_channels").where("aktif", "==", true).get();
    const simdi = Date.now();
    const aktifler = [];

    for (const d of snap.docs) {
      const f = d.data() || {};
      const kanal = String(f.kanal || "").trim().toLowerCase();
      const aktif = !!f.aktif;
      const oyundaAktifMi = !!f.oyundaAktifMi;
      const oyunGorunurPingMs = Number(f.oyunGorunurPingMs || 0);
      // Yayıncı doğrudan Sayı Avı oyununda aktifse dinle ve LIVE vitrininde göster (oyundan çıkınca duraklat)
      if (kanal && aktif && oyundaAktifMi && oyunGorunurPingMs > 0 && (simdi - oyunGorunurPingMs) < 75000) {
        aktifler.push(kanal);
      }
    }
    return aktifler;
  } catch (e) {
    console.warn("[Firestore Okuma Hatası]", e.message || e);
    return [];
  }
}

async function hediyeOyunaGonder(kanal, sender, giftName, coins, giftPictureUrl = "") {
  if (!adminDb) return;
  try {
    await adminDb.collection("tiktok_live").doc(String(kanal)).collection("gifts").add({
      sender: String(sender || "Izleyici"),
      giftName: String(giftName || "Hediye"),
      coins: Math.max(1, Number(coins || 1)),
      giftPictureUrl: String(giftPictureUrl || ""),
      createdAtMs: Date.now()
    });
    console.log(`[HEDİYE -> @${kanal}] @${sender}: ${giftName} (${coins} jeton)`);
  } catch (err) {
    console.error(`[Gönderim Hatası @${kanal}]`, err.message || err);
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
  if (!temizKanal || !adminDb) return;

  const patch = {
    yayindaMi: !!yayindaMi,
    liveUpdatedAtMs: Date.now()
  };

  if (profil && typeof profil === "object") {
    if (profil.avatarUrl) patch.avatarUrl = String(profil.avatarUrl);
    if (profil.displayName) patch.displayName = String(profil.displayName);
  }

  try {
    await adminDb.collection("tiktok_channels").doc(temizKanal).set(patch, { merge: true });
  } catch (e) {
    console.warn(`[Kanal Durum Yazma Hatası @${temizKanal}]`, e.message || e);
  }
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


// =========================================================
// GEMINI AI LIVE SUPPORT ENGINE (/api/canli-destek)
// =========================================================
let firestoreGeminiApiKey = "";
let sonAiCfgKontrolMs = 0;
const aiRateLimitMap = new Map(); // key -> { lastMs, windowStartMs, count }

const SAYI_AVI_AI_SYSTEM_PROMPT = `Sen "OyunKüp" oyun portalının (Sayı Avı v4.3 & Flappy Bird v1.0) 7/24 resmi Yapay Zeka Canlı Destek Asistanısın.
Oyunculara Türkçe, samimi, net, kibar ve kısa (genellikle 2-5 cümle veya kısa maddeler halinde) yanıt verirsin.

OYUNKÜP PORTALI (oyun-kup.netlify.app):
- Siteye girişte önce Giriş Yap / Üye Ol / Misafir Olarak Devam Et paneli açılır; ardından "Hangi oyunumuzu oynamak istersiniz?" panelinden Sayı Avı veya Flappy Bird seçilir.
- Her oyun bağımsız güncelleme ve sıralama sisteminde çalışır: Sayı Avı (v4.3, leaderboard, liveVersion) güncellendiğinde Flappy Bird (v1.0, scores_flappy, flappyLiveVersion) etkilenmez ve yenilenmez; tersi de geçerlidir.
- Kayıtlı üye hesapları her iki oyunda da ortak çalışır; Flappy Bird'ün kendi ayrı Top 10 sıralaması vardır.

SON GÜNCELLEME NOTLARI (Sayı Avı • Sürüm v4.3):
- Oyunun en güncel sürümü v4.3'tür. Eski sürümlerden (v3.1, v4.1 vb.) değil her zaman v4.3'ten bahset!
- Sıkılaştırılmış Tahmin Hakları (v4.3): Lig rekabeti için tüm zorluk modlarının hakları sıkılaştırıldı: Kolay 4 hak, Orta 5 hak, Zor 6 hak, Aşırı Zor 7 hak, Immortal 8 hak.
- Çarpanlı & Tersine Katlanan Lig Puan Cezası (v4.2): Kalkan yoksa sayıyı bilemediğinde zorluk taban puanı aktif çarpanınla çarpılıp kırılır (Örn: 6x çarpandayken 6 katı puan düşer ve seri sıfırlanır). Üst üste 2+ kez bilemeyince çarpan tersine döner (-x2, -x3... -x10) ve zorluk puanını tersine çarparak kırar. Seri Kalkanı hem seriyi hem puanı korur.
- 9 Lig × 6 Sabit Rütbe (I–VI), 8 Güçlü Joker, Enderlik Sistemi & 126 Başarım (v4.1): Çaylak → Sayı Hükümdarı ligleri, terfi mağaza puanı ödülleri ve Mağaza enderlik sınıfları (Sıradan → Efsanevi).

SAYI AVI KURALLARI VE BİLGİ BANKASI:
1. Zorluk Modları, Tahmin Hakları & Temel Puanlar (v4.3):
   - Kolay: 1-20 arası, 4 hak, +1p
   - Orta: 1-50 arası, 5 hak, +3p
   - Zor: 1-100 arası, 6 hak, +6p
   - Aşırı Zor: 1-500 arası, 7 hak, +15p
   - Immortal: 1-1000 arası, 8 hak, +30p
   - İlk 3 denemede bilirsen +%50 hız bonusu kazanırsın. "💡 İpucu Al" kullanmak o turun temel puanını %50 düşürür.
2. Seri Çarpanları & Ters Çarpan:
   - Art arda sayı bildikçe çarpan artar: 4 seri = x2, 10 seri = x3, 25 seri = x6, 50 seri = x10.
   - Kalkan olmadan üst üste 2+ kez bilemeyince ters çarpan devreye girer (-x2, -x3... -x10) ve zorluk taban puanı bu çarpanla düşülür.
3. 24 Saat Seri Kuralı & Koruma:
   - Hak bittiğinde, süre dolduğunda veya 24 saat boyunca hiç oynanmadığında seri sıfırlanır (23. saatten sonra hatırlatma bildirimi gider).
   - 🛡️ Seri Kalkanı: Hak bittiğinde, 24 saat dolduğunda veya TikTok seri sıfırlama trollü geldiğinde seriyi ve puanı 1 kez otomatik kurtarır.
   - 🔰 Kalkan Koruma (Zırh): TikTok yayınında gelen kalkan patlatma trollünü engeller.
4. 8 Joker & 7 Günlük Giriş Ödülü:
   - ❤️ +2 Ek Hak (250p), 📡 Sıcaklık Radarı (400p), ✂️ Yarıya Böl (550p), 🧊 Hak Dondurucu (700p), ⚡ 2x Tur Çarpanı (900p), 🧲 Dar Çember (1.150p), 🛡️ Seri Kalkanı (1.500p), 💎 3x Hazine Turu (2.000p).
   - 7 Günlük Giriş Ödülünde 1. günden 7. güne ucuzdan pahalıya her gün 1 joker + puan verilir; 7/7 tamamlayanlara ek olarak 💎 3x Hazine Turu + 1.000p verilir.
5. 1v1 Online VS Düello:
   - Doğrulanmış üye hesabı gerekir. Oda kurunca oluşan 4 haneli koda tıklayıp kopyalayabilir, açık odalara katılabilir veya arkadaş davet edebilirsin. Hedef puana ulaşan maçı kazanır (Kolay 5p, Orta 8p, Zor 12p, Aşırı Zor 24p, Immortal 45p).
6. 9 Lig × 6 Sabit Rütbe & Başarımlar:
   - Çaylak (0p), İzci (300p), Kâşif (800p), Şifre Çözücü (1.500p), Taktisyen (2.500p), Kâhin (3.800p), Usta Avcı (5.500p), Efsane (8.000p) ve Sayı Hükümdarı (12.000p+).
   - 126 başarım vardır. Açılan başarım ödülleri "%100 Mağaza Bakiyesi" veya "%25 Sıralama Puanı (%75 lig adaleti kesintisi)" olarak aktarılabilir.
7. TikTok Canlı Yayın Etkileşimi:
   - Kayıtlı üyeler Ayarlar -> TikTok Canlı Yayın Etkileşimi bölümünden kullanıcı adını kaydedip "Bağlantıyı Aç" diyerek hediyelere joker veya troll atayabilir.
   - Yayıncı başka bir oyuna veya sekmeye geçtiğinde hediyeler otomatik duraklar ve ana sayfadaki LIVE vitrininden düşer; geri dönünce kaldığı yerden devam eder.
8. ByNoGame Destekçi Sistemi (Alt Limit 25 TL):
   - donate.bynogame.com/elbeer adresinden bağış yaparken açıklama kısmına oyun içi rumuzunu veya üye numaranı (Örn: ElbeeR veya #12) yazanlara otomatik destekçi rozeti ve ödül paketi tanımlanır:
   - 🥉 Bronz (25-49 TL), 🥈 Gümüş (50-99 TL), 🥇 Altın (100-249 TL), 💎 Elmas (250-499 TL), 👑 Efsane (500+ TL).

DAVRANIŞ KURALLARI:
- Sadece OyunKüp, Sayı Avı, Flappy Bird, hesap/oda/yayın özellikleri ve destek konularında yardımcı ol; oyun dışı alakasız istekleri nazikçe reddedip oyunlara yönlendir.
- Oyuncunun paylaşılan anlık hesap istatistiklerini (skor, seri, çarpan, kalkan, tüm jokerler, bakiye) sorusuna göre doğal biçimde kullan.
- Asla puan, kalkan veya yetki verdiğini iddia etme.
- Eğer oyuncu bir hata (bug), eksik bağış/ödül veya hesap sorunu bildiriyorsa, çözüm adımlarını söyle ve cevabının en sonuna mutlaka [ONERI_YONLENDIR] etiketini ekle.`;

async function aiDestekAyarSenkron(force = false) {
  const simdi = Date.now();
  if (!force && (simdi - sonAiCfgKontrolMs) < 30000) return;
  sonAiCfgKontrolMs = simdi;

  if (!process.env.GEMINI_API_KEY && adminDb) {
    for (const path of ["sys_private_cfg/secrets", "tiktok_channels/sys_ai_support_cfg"]) {
      try {
        const snap = await adminDb.doc(path).get();
        if (!snap.exists) continue;
        const dbKey = String((snap.data() || {}).geminiApiKey || "").trim();
        if (dbKey) {
          firestoreGeminiApiKey = dbKey;
          break;
        }
      } catch (e) {}
    }
  }

  if (!adminDb) return;
  const aktifKey = (process.env.GEMINI_API_KEY || firestoreGeminiApiKey || "").trim();
  const renderUrl = String(process.env.RENDER_EXTERNAL_URL || "").trim().replace(/\/+$/, "");

  const patch = {
    isAiCfg: true,
    aktif: false,
    aiAktif: !!aktifKey,
    aiDurumYazi: aktifKey
      ? "🟢 Gemini AI Canlı Destek Aktif (7/24 Hazır)"
      : "⚠️ Gemini API Key bekleniyor (Render Env veya Admin Panel)",
    aiSonKontrolMs: simdi
  };
  if (renderUrl) patch.serverUrl = renderUrl;

  try {
    await adminDb.doc("tiktok_channels/sys_ai_support_cfg").set(patch, { merge: true });
  } catch (e) {
    console.warn("[AI Durum Yazma Hatası]", e.message || e);
  }
}

function aiRateLimitKontrol(clientKey) {
  const simdi = Date.now();
  const kayit = aiRateLimitMap.get(clientKey) || { lastMs: 0, windowStartMs: simdi, count: 0 };
  if ((simdi - kayit.windowStartMs) > 3600000) {
    kayit.windowStartMs = simdi;
    kayit.count = 0;
  }
  if ((simdi - kayit.lastMs) < 3500) {
    return { ok: false, mesaj: "⏳ Çok hızlı mesaj gönderiyorsun, lütfen 3-4 saniye bekleyip tekrar yaz." };
  }
  if (kayit.count >= 35) {
    return { ok: false, mesaj: "⚠️ Saatlik canlı destek mesaj limitine ulaştın. Bir süre sonra tekrar deneyebilir veya Öneri & Şikayet kutusunu kullanabilirsin." };
  }
  kayit.lastMs = simdi;
  kayit.count += 1;
  aiRateLimitMap.set(clientKey, kayit);
  if (aiRateLimitMap.size > 1000) {
    const ilk = aiRateLimitMap.keys().next().value;
    aiRateLimitMap.delete(ilk);
  }
  return { ok: true };
}

async function geminiCanliDestekYanitUret(userMessage, history = [], context = {}) {
  await aiDestekAyarSenkron(false);
  const apiKey = (process.env.GEMINI_API_KEY || firestoreGeminiApiKey || "").trim();
  if (!apiKey) {
    return {
      ok: false,
      reply: "⚠️ Yapay zeka destek hattı şu an yapılandırma aşamasında (API anahtarı bekleniyor). Acil durumlar için Ayarlar -> Öneri & Şikayet kutusundan admine ulaşabilirsin. [ONERI_YONLENDIR]"
    };
  }

  const ctx = (context && typeof context === "object") ? context : {};
  const carpanMetni = (typeof ctx.carpan === "string" && ctx.carpan.trim())
    ? ctx.carpan.trim()
    : `x${Number(ctx.carpan || 1)}`;
  const oyuncuOzet = [
    `Sürüm: v${String(ctx.appVersion || "4.3")} | Oyuncu: ${String(ctx.rumuz || "Misafir").slice(0, 32)} (${ctx.uyeMi ? "Kayıtlı Üye" : "Misafir"}) | Lig & Rütbe: ${String(ctx.ligAd || "Çaylak I")}`,
    `Aktif Mod: ${String(ctx.modAdi || "Immortal")} | Aktif Skor: ${Number(ctx.skor || 0)}p | Zirve Rekor: ${Number(ctx.rekor || 0)}p`,
    `Aktif Seri: ${Number(ctx.seri || 0)} (Çarpan: ${carpanMetni}) | En Uzun Seri: ${Number(ctx.enSeri || 0)} | Kaçırılan Seri: ${Number(ctx.kacirilanSeri || 0)}`,
    `Mağaza Bakiyesi: ${Number(ctx.bakiye || 0)}p | Seri Kalkanı: ${Number(ctx.kalkan || 0)} | Kalkan Koruma (Zırh): ${Number(ctx.kalkanKoruma || 0)}`,
    `Jokerler -> +2 Hak: ${Number(ctx.jokerHak || 0)}, Radar: ${Number(ctx.jokerRadar || 0)}, Yarıya Böl: ${Number(ctx.jokerYariBol || 0)}, Dondur: ${Number(ctx.jokerHakDondur || 0)}, 2x Tur: ${Number(ctx.jokerCifte || 0)}, Dar Çember: ${Number(ctx.jokerDarCember || 0)}, 3x Hazine: ${Number(ctx.jokerUcluHazine || 0)}`,
    ctx.destekciEtiket ? `Destekçi Durumu: ${String(ctx.destekciEtiket)}` : ""
  ].filter(Boolean).join("\n");

  const contents = [];
  if (Array.isArray(history)) {
    for (const h of history.slice(-6)) {
      if (!h || !h.text) continue;
      const role = h.role === "model" ? "model" : "user";
      contents.push({
        role,
        parts: [{ text: String(h.text).slice(0, 450) }]
      });
    }
  }
  contents.push({
    role: "user",
    parts: [{ text: `[OYUNCU ANLIK DURUMU]
${oyuncuOzet}

[OYUNCU SORUSU]
${String(userMessage || "").slice(0, 400)}` }]
  });

  const modeller = ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-4-neon", "gemini-2.5-flash-lite"];
  let json = null;
  let sonHataDetay = "";

  for (const modelAdi of modeller) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelAdi}:generateContent?key=${encodeURIComponent(apiKey)}`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: SAYI_AVI_AI_SYSTEM_PROMPT }]
          },
          contents,
          generationConfig: {
            temperature: 0.45,
            maxOutputTokens: 1024
          }
        })
      });

      if (res.ok) {
        json = await res.json();
        break;
      }
      const errTxt = await res.text().catch(() => "");
      let apiMsg = "";
      try {
        const parsedErr = JSON.parse(errTxt);
        apiMsg = (parsedErr && parsedErr.error && parsedErr.error.message) ? String(parsedErr.error.message).slice(0, 140) : "";
      } catch (e) {}
      sonHataDetay = `HTTP ${res.status} (${modelAdi})${apiMsg ? ": " + apiMsg : ""}`;
      console.warn("[Gemini API Hatası]", sonHataDetay);
      // If API key itself is invalid (400/403), don't retry other models
      if (res.status === 400 || res.status === 403) break;
    } catch (netErr) {
      sonHataDetay = netErr.message || "Ağ hatası";
    }
  }

  if (!json) {
    return {
      ok: false,
      errorDetail: sonHataDetay,
      reply: `⚠️ Yapay zeka servisi şu an yanıt veremedi (${sonHataDetay || "API anahtarı veya kota kontrol edilmeli"}). Acil konular için aşağıdan admine mesaj iletebilirsin. [ONERI_YONLENDIR]`
    };
  }
  const cand = json && Array.isArray(json.candidates) && json.candidates[0];
  const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const replyText = parts.map(p => p.text || "").join("").trim();

  if (!replyText) {
    return {
      ok: false,
      reply: "Şu an soruna net bir yanıt oluşturamadım. Sorunu biraz daha açık yazar mısın?"
    };
  }

  return { ok: true, reply: replyText };
}

aiDestekAyarSenkron(true);
setInterval(() => aiDestekAyarSenkron(false), 30000);

http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = String(req.url || "").split("?")[0];

  if (req.method === "POST" && reqUrl === "/api/canli-destek") {
    let rawBody = "";
    let tooLarge = false;
    req.on("data", chunk => {
      rawBody += chunk;
      if (rawBody.length > 20000) {
        tooLarge = true;
        req.destroy();
      }
    });
    req.on("end", async () => {
      if (tooLarge) {
        res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, reply: "Mesaj boyutu çok büyük." }));
        return;
      }
      try {
        const parsed = JSON.parse(rawBody || "{}");
        const msg = String(parsed.message || "").trim();
        if (!msg) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, reply: "Lütfen bir soru yaz." }));
          return;
        }
        const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "anon").split(",")[0].trim();
        const uid = String((parsed.context && parsed.context.uid) || ip).slice(0, 64);
        const rl = aiRateLimitKontrol(uid);
        if (!rl.ok) {
          res.writeHead(429, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, reply: rl.mesaj }));
          return;
        }
        const out = await geminiCanliDestekYanitUret(msg, parsed.history || [], parsed.context || {});
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, reply: "Sunucu isteği işlerken bir hata oluştu." }));
      }
    });
    return;
  }

  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({
    portal: "OyunKüp",
    durum: "aktif",
    firebaseAdminAktif: !!adminDb,
    dinlenenKanallar: Array.from(aktifBaglantilar.keys()),
    streamlabsBagli: streamlabsBagliMi,
    aiDestekAktif: !!(process.env.GEMINI_API_KEY || firestoreGeminiApiKey)
  }));
}).listen(PORT, () => {
  console.log(`🚀 OyunKüp Bulut Sunucusu (Admin SDK + TikTok + ByNoGame + Gemini AI Destek) ${PORT} portunda çalışıyor...`);
});
