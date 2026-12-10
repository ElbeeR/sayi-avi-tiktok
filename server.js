/**
 * SAYI AVI - 7/24 ÇOKLU YAYINCI OTOMATİK TIKTOK LIVE SUNUCUSU
 * -----------------------------------------------------------
 * Yayıncılar oyunun içinden kullanıcı adlarını yazıp "Bağlantıyı Aç" dediğinde
 * Firestore'daki `tiktok_channels` koleksiyonuna aktif olarak düşerler.
 * Bu sunucu aktif olan tüm yayıncıların TikTok canlı yayınlarına otomatik bağlanır
 * ve gelen hediyeleri saniyesinde ilgili yayıncının oyununa aktarır.
 */

const http = require("http");
const { WebcastPushConnection } = require("tiktok-live-connector");

const PROJECT_ID = "elbeer-sayi-oyunu";
const PORT = process.env.PORT || 3000;
const aktifBaglantilar = new Map(); // kanal -> { conn, sonDenemeMs }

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
      const lastPingMs = Number(f.lastPingMs && f.lastPingMs.integerValue || 0);
      // Son 90 saniye içinde oyunda canlı dinlemesi açık olan yayıncılar
      if (kanal && aktif && (simdi - lastPingMs) < 90000) {
        aktifler.push(kanal);
      }
    }
    return aktifler;
  } catch (e) {
    console.warn("[Firestore Okuma Hatası]", e.message);
    return [];
  }
}

async function hediyeOyunaGonder(kanal, sender, giftName, coins) {
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/tiktok_live/${encodeURIComponent(kanal)}/gifts`;
  const body = {
    fields: {
      sender: { stringValue: String(sender || "Izleyici") },
      giftName: { stringValue: String(giftName || "Hediye") },
      coins: { integerValue: String(Math.max(1, Number(coins || 1))) },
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

function kanalaBaglan(kanal) {
  const mevcut = aktifBaglantilar.get(kanal);
  const simdi = Date.now();
  if (mevcut && (mevcut.bagli || (simdi - mevcut.sonDenemeMs) < 20000)) return;

  const conn = new WebcastPushConnection(kanal, { enableExtendedGiftInfo: true });
  const kayit = { conn, bagli: false, sonDenemeMs: simdi };
  aktifBaglantilar.set(kanal, kayit);

  conn.connect().then(() => {
    kayit.bagli = true;
    console.log(`✅ [@${kanal}] TikTok yayınına otomatik bağlanıldı!`);
  }).catch(err => {
    kayit.bagli = false;
    console.log(`⏳ [@${kanal}] Yayın bekleniyor (${err.message})`);
  });

  conn.on("gift", data => {
    if (data.giftType === 1 && !data.repeatEnd) return;
    const adet = Math.max(1, Number(data.repeatCount || 1));
    const tekJeton = Math.max(1, Number(data.diamondCount || 1));
    const toplamJeton = adet * tekJeton;
    const gonderen = data.uniqueId || data.nickname || "Izleyici";
    const hediyeAdi = data.giftName || "Hediye";
    hediyeOyunaGonder(kanal, gonderen, hediyeAdi, toplamJeton);
  });

  conn.on("disconnected", () => {
    kayit.bagli = false;
    console.log(`🔌 [@${kanal}] Yayın bağlantısı kapandı.`);
  });
}

function kanalBaglantisiniKapat(kanal) {
  const kayit = aktifBaglantilar.get(kanal);
  if (!kayit) return;
  try { kayit.conn.disconnect(); } catch (e) {}
  aktifBaglantilar.delete(kanal);
  console.log(`🛑 [@${kanal}] Dinleme durduruldu.`);
}

async function senkronDongusu() {
  const aktifKanallar = await firestoreAktifKanallariGetir();
  const aktifSet = new Set(aktifKanallar);

  for (const kanal of aktifKanallar) {
    kanalaBaglan(kanal);
  }
  for (const [kanal] of aktifBaglantilar) {
    if (!aktifSet.has(kanal)) {
      kanalBaglantisiniKapat(kanal);
    }
  }
}

setInterval(senkronDongusu, 10000);
senkronDongusu();

// Render / Railway sağlık kontrolü (Health Check) için basit HTTP sunucusu
http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({
    durum: "aktif",
    dinlenenKanallar: Array.from(aktifBaglantilar.keys())
  }));
}).listen(PORT, () => {
  console.log(`🚀 Sayı Avı TikTok Bulut Sunucusu ${PORT} portunda çalışıyor...`);
});
