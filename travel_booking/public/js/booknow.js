// travel_booking/public/js/booking.js
// Public Booking Wizard — logic penuh (dipindah keluar dari www/booking.html
// untuk organisasi kod yang lebih kemas — markup & logic diasingkan, ikut
// pattern yang sama dengan portal.js/portal_booking.js/dsb untuk
// traveller.html).
//
// Data dari Frappe (trip_group_dates, trip_packages, trip_master,
// trip_group_date) dibaca dari elemen <script id="pageData"> yang kekal
// inline dalam booking.html (perlu Jinja templating server-side, tak boleh
// dipindah ke fail static).

// ─── DATA FROM FRAPPE ─────────────────────────────────────
var _dataEl = document.getElementById("pageData");
if (!_dataEl) { window.location.href = "/trips"; }
var _data;
try { _data = JSON.parse(_dataEl.textContent); } catch(e) {
  alert("Unable to load booking data. Please refresh the page.");
  window.location.href = "/trips";
}
const trip_group_dateS    = _data.trip_group_dates;
const TRIP_PACKAGES = _data.trip_packages;
// {tripName: true|false} — cruise trip papar & susun tarikh ikut SAILING date
// (sailing_start), bukan departure_date. Sumber: trip_is_cruise di booking.py.
const TRIP_CRUISE_FLAGS = _data.trip_cruise_flags || {};
const INIT_TRIP   = _data.trip_master;
const INIT_DATE   = _data.trip_group_date;
// Kosong untuk Guest (customer biasa, tak login) — cookie kosong dah
// cukup selamat untuk endpoint allow_guest (rujuk apiCall()). Terisi
// HANYA kalau session semasa authenticated (repeat customer baru login
// /traveller, atau admin/staff Desk) — rujuk www/booking.py.
const CSRF_TOKEN  = _data.csrf_token || "";

// ─── BOOKING ACTOR (fasa 1 modul booking-channel) ──────────
// Session user yang layak buat "booking on behalf" — dikira SERVER-SIDE
// dalam www/booknow.py (resolve_booking_actor: role "Affiliate" dari app
// affiliate, atau "Sales User" standard ERPNext) dan disuntik ke pageData.
// null untuk Guest / user biasa — checkbox on-behalf tidak dipaparkan.
// PAPARAN sahaja: gate OTP sebenar disahkan semula di confirm_booking().
var BOOKING_ACTOR = (_data && _data.booking_actor) || null;

// ─── SESSION PROFILE (prefill Step 2 untuk user yang sudah login) ──
// {full_name, phone} — data user SENDIRI dari session, dikira server-side
// dalam www/booknow.py (Customer ikut email session → fallback User.phone).
// null untuk Guest. Prefill adalah KEMUDAHAN sahaja: field nama & telefon
// TIDAK dikunci — user bebas edit semula (keputusan produk 2026-09-13).
var SESSION_PROFILE = (_data && _data.user_profile) || null;

// ─── SELECTED PACKAGE (resolved from cart or wizard) ──
// Dideclare AWAL supaya available ke seluruh scope — elak implicit global.
// Diisi kemudian dalam block cart-read (line ~677) atau restoreWizard().
var selectedPackage = null;

// ─── PRICE CATEGORY LABELS (dari Travel Settings) ──
// Array of {price_key, display_label, display_note} — diisi oleh loadPriceLabels().
// Fallback ke defaults kalau API gagal / tiada config dalam Travel Settings.
var PRICE_LABELS = [];

// ─── PAYMENT STATE (declare awal untuk elak hoisting undefined) ──
// Nilai default ditetapkan di sini; di-overwrite oleh loadPaymentSettings()
// atau restoreWizard() bila ada data tersimpan.
var state_payment_amount = 0;
var state_voucher_code    = "";
var state_voucher_discount = 0;
var state_affiliate_code    = "";
var state_referral_percent  = 0;
var state_payment_method = "Online Payment";
var state_receipt_data   = null;
var state_receipt_file   = null; // File object asal untuk OCR (Tesseract.js perlu Blob/File)

// ─── B2B NET RATE (paparan wizard) ────────────────────────────────────
// Peratus diskaun partner untuk pakej terpilih — PAPARAN sahaja; angka
// sebenar diresolusi semula server-side dalam confirm_booking() melalui
// Additional Discount SO (apply_discount_on = Grand Total). Fetch sekali
// per pakej (cache) bila mod on-behalf B2B aktif.
var state_b2b_percent = 0;
var _b2bPctCache   = {};   // {package_name: percent}
var _b2bPctPending = false;

// ─── STATE ────────────────────────────────────────────────
const state = {
  step:         0,
  trip_master:  INIT_TRIP,
  trip_group_date:    INIT_DATE,
  trip_package: "",
  trip_name:    "",
  group_name:   "",
  // MULTI-COMPANY: harga pakej disimpan dalam currency NATIVE pakej dan
  // itulah currency yang dicaj (SO dikeluarkan oleh company yang sepadan
  // dengan currency pakej — paksi Travel Settings > Multi Currency
  // Account). package_currency/package_symbol = currency billing aktif
  // (disegerak dari pakej terpilih oleh syncBillingCurrency()). fmt() guna
  // currency billing sebagai asas.
  company_currency: _data.company_currency || "MYR",
  company_symbol:   _data.company_symbol || "MYR",
  package_currency: "MYR",
  package_symbol:   "RM",
  cabins:       [],
  rooms:        [],
  selections:   {},
  is_cruise_trip: false,
  group_seats_left: null,
  billing:      {},
  otp_verified: false,
  // Booking on behalf (fasa 1): true bila actor (Affiliate/Sales User)
  // menanda checkbox — email customer diisi tanpa OTP. Dihantar ke
  // confirm_booking() sebagai on_behalf; server sahkan semula role.
  on_behalf:    false,
  booking:      null,
};

// ─── PAYMENT SETTINGS (default, di-overwrite oleh API kalau ada) ──
// Didefinisi AWAL supaya semua fungsi (getMinPay, updatePaymentUI, dsb)
// boleh akses tanpa undefined error — rujuk issue #4.
//
// manual_checkout: capability flag dari backend — true bila backend
// menyokong halaman /manual-checkout (resit dimuat naik di halaman tu,
// konsep sama dengan checkout Stripe). False (worker kod lama / API gagal)
// → backend LEGASI: borang resit INLINE di Step 3 + peraturan minimum lama
// (deposit %) terus diguna, supaya aliran bayaran tak rosak selagi worker
// web belum di-restart dengan kod baharu.
var state_payment_settings = {
  bank_accounts: {
    MYR: {
      bank_name:      "Maybank",
      account_name:   "Rarecation Sdn Bhd",
      account_number: "1234 5678 9012",
    }
  },
  cashback_enabled:          true,
  cashback_percent:          5,
  default_deposit_percent:   20,
  manual_checkout:           false,
  online_payment_enabled:    true,
  online_payment_min_amount: 0,
};

// Amaun minimum bayaran di wizard — PERATUS DEPOSIT (Travel Settings >
// default_deposit_percent) TIDAK lagi mengehadkan minimum. Online Payment
// diangkat lagi ke online_payment_min_amount (min gateway) dalam
// getOnlineMinPay(). Selari MIN_PAYMENT_AMOUNT backend (constants.py).
var MIN_PAYMENT_AMOUNT = 1.0;

// Backend LEGASI = worker yang masih jalankan kod lama (flag manual_checkout
// tiada dalam get_payment_settings). Backend lama masih (a) mengenakan
// deposit % sebagai minimum dan (b) MENGABAIKAN amaun yang customer taip —
// jadi wizard kekalkan peraturan lama supaya apa yang customer nampak
// padan dengan apa yang dicaj, sepanjang tempoh peralihan.
function isLegacyBackend() {
  return !state_payment_settings.manual_checkout;
}

// Mod legasi: resit Manual dimuat naik INLINE di Step 3.
function isLegacyManualInline() {
  return state_payment_method === "Manual Transfer" && isLegacyBackend();
}

// Label kaedah bayaran untuk paparan pelanggan — nilai dalaman "Manual
// Transfer" kekal (dipakai backend/reports), nama di skrin "Manual Payment".
function paymentMethodLabel(method) {
  return method === "Manual Transfer" ? "Manual Payment" : (method || "Online Payment");
}

// Kapasiti PERINGKAT TRIP (Trip Group Date.max_participants). group_seats_left
// = baki tempat (max_participants − SUM booked_pax booking lain, dari
// www/booking.py). null/undefined → UNLIMITED (max_participants = 0) → tiada
// had di frontend. Dipakai groupCapFor() (mkStepper) supaya jumlah guest SEMUA
// room tak melebihi baki kapasiti trip — sepadan dengan gate backend
// confirm_booking() yang juga guna seats_left (bukan max_participants mentah).
function syncGroupSeatsLeft() {
  var all = (typeof trip_group_dateS !== "undefined" && trip_group_dateS)
    ? (trip_group_dateS[state.trip_master] || []) : [];
  var tgd = all.find(function(g) { return g.name === state.trip_group_date; });
  state.group_seats_left = tgd ? tgd.seats_left : null;
}

// Jumlah guest (main_guests + extra_beds + infants) SEMUA room — dipakai
// groupCapFor() untuk kira baki kapasiti trip selepas tolak guest room lain.
function totalGuestsAllRooms() {
  return state.rooms.reduce(function(a, r) {
    return a + (r.main_guests || 0) + (r.extra_beds || 0) + (r.infants || 0);
  }, 0);
}

// Papar petunjuk kapasiti trip di header section 2 (cth "3 / 10 pax").
// Disembunyikan bila unlimited (max_participants = 0).
function updateGroupCapacityHint(pax) {
  var hint = document.getElementById("bnwGroupCapacityHint");
  if (!hint) return;
  var gs = state.group_seats_left;
  if (gs == null) {
    hint.style.display = "none";
    hint.textContent = "";
    hint.classList.remove("bnw-capacity-hint.full");
    return;
  }
  hint.style.display = "";
  hint.textContent = pax + " / " + gs + " pax";
  hint.title = "Selected / available trip capacity";
  hint.classList.toggle("bnw-capacity-hint.full", pax >= gs);
}

// ─── PRICE LABELS (Travel Settings) ───────────────────────
// Load pricing category labels (Adult/Children/Infant/Main Guest/Extra Bed)
// dari Travel Settings doctype. Fallback ke hardcoded defaults kalau
// tiada config / API gagal.
function getDefaultPriceLabels() {
  // Akan dipanggil selepas state.is_cruise_trip ditetapkan — guna nilai terkini.
  if (state.is_cruise_trip) {
    return [
      { price_key: "price_adult", display_label: "Main Guest", display_note: "Main Guest must be adult at 12 years old and above." },
      { price_key: "price_upperberth", display_label: "Extra Bed", display_note: "Additional bed such as sofa bed or upper-berth." },
      { price_key: "price_infant", display_label: "Infant", display_note: "Infant is only valid for 0-23 months on embarkation date." },
    ];
  }
  return [
    { price_key: "price_adult", display_label: "Adult", display_note: "12 years old and above." },
    { price_key: "price_children", display_label: "Children", display_note: "2 to 11 years old on departure date." },
    { price_key: "price_infant", display_label: "Infant", display_note: "Valid for 0-23 months on embarkation date." },
  ];
}

function loadPriceLabels() {
  var tripType = state.is_cruise_trip ? "cruise" : "non_cruise";
  return fetch("/api/method/travel_booking.api.price_config.fetch_price_labels?trip_type=" + encodeURIComponent(tripType),
    { headers: { "X-Requested-With": "XMLHttpRequest" } })
    .then(function(r) { if (!r.ok) throw new Error("HTTP "+r.status); return r.json(); })
    .then(function(res) {
      var labels = (res && res.message) ? res.message : res;
      if (Array.isArray(labels) && labels.length) {
        PRICE_LABELS = labels;
      } else {
        PRICE_LABELS = getDefaultPriceLabels();
      }
    })
    .catch(function() {
      PRICE_LABELS = getDefaultPriceLabels();
    });
}

// Helper: dapat label untuk price_key tertentu
function getPriceLabel(priceKey) {
  var found = PRICE_LABELS.find(function(l) { return l.price_key === priceKey; });
  return found ? found.display_label : priceKey;
}

// Helper: dapat note/tooltip untuk price_key tertentu  
function getPriceNote(priceKey) {
  var found = PRICE_LABELS.find(function(l) { return l.price_key === priceKey; });
  return found ? found.display_note : "";
}

// ─── HELPERS ──────────────────────────────────────────────
const _MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const _MONTHS_FULL = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function fmtDate(iso) {
  if (!iso) return '';
  var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return String(iso);
  var y = m[1], mo = parseInt(m[2], 10), d = parseInt(m[3], 10);
  // Format pusat dari Travel Website (window.RC_DATE_FORMAT), fallback lalai.
  var fmt = window.RC_DATE_FORMAT || 'dd MMM yyyy';
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  var out = fmt;
  out = out.replace('MMMM', _MONTHS_FULL[mo - 1] || '');
  out = out.replace('MMM', _MONTHS[mo - 1] || '');
  out = out.replace('yyyy', y);
  out = out.replace('mm', pad(mo));
  out = out.replace('dd', pad(d));
  return out;
}

function fmt(n) {
  // PENTING: kedua-dua minimumFractionDigits DAN maximumFractionDigits
  // MESTI ditetapkan kepada 2 — hanya set minimumFractionDigits SAHAJA
  // tidak mencukupi, sebab toLocaleString() defaultkan maximumFractionDigits
  // ke max(minimumFractionDigits, 3) bila tak dinyatakan, jadi angka hasil
  // pengiraan discount % (floating-point, cth 5.486) masih boleh papar 3
  // titik perpuluhan di skrin — walhal jumlah SEBENAR yang dicaj (Stripe/
  // Payment Request) sentiasa dibundarkan ke 2 titik perpuluhan (sen) di
  // backend. Percanggahan paparan vs caj sebenar ni boleh buat customer
  // fikir mereka dicaj lebih/kurang dari yang sepatutnya.
  //
  // MULTI-COMPANY MODEL: currency caj = currency NATIVE pakej yang dipilih
  // (1 pakej = 1 currency; company pengeluar SO ikut currency itu).
  // `n` sentiasa dalam currency billing.
  var num = Number(n).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return billingSymbol() + " " + num;
}

// ── MULTI-COMPANY: currency billing = currency native pakej terpilih ──
// Helper tunggal supaya semua titik paparan/caj guna sumber sama. Bila
// pakej belum dipilih (awal wizard), fallback company currency (behavior
// lama). selectedPackage (dari TRIP_PACKAGES / cart) bawa currency +
// currency_symbol setiap pakej.
function billingCurrency() {
  return state.package_currency || state.company_currency || "MYR";
}
function billingSymbol() {
  return state.package_symbol || state.company_symbol || "RM";
}
// Selaraskan state.package_currency/symbol dengan pakej terpilih; pulang
// true bila berubah (caller boleh refresh paparan + rate indicative).
function syncBillingCurrency() {
  var pkg = (typeof selectedPackage !== "undefined" && selectedPackage) ? selectedPackage : null;
  var cur = (pkg && pkg.currency) || state.package_currency || state.company_currency || "MYR";
  var sym = (pkg && (pkg.currency_symbol || pkg.currency)) || state.package_symbol || state.company_symbol || "RM";
  var changed = cur !== state.package_currency;
  state.package_currency = cur;
  state.package_symbol = sym;
  return changed;
}

// Escape HTML — booknow.js standalone (tidak meload traveller_common.js
// yang ada _esc). Diperlukan untuk bnwPopup() supaya mesej dari server
// selamat dimasukkan tanpa XSS.
function _esc(s) {
  var d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}

function showLoading(msg) {
  var overlay = document.getElementById("bnwLoadingOverlay");
  if (overlay) overlay.style.display = "flex";
  var msgEl = document.getElementById("bnwLoadingMsg");
  if (msgEl) msgEl.textContent = msg || "Processing...";
}


// ── Modal popup untuk mesej user-facing (cth OTP salah) — styling konsisten
// dengan wizard (gold/dark/cream). Boleh dismiss dengan klik overlay. ──
function bnwPopup(title, message, icon, onClose) {
  var old = document.getElementById("bnwPopupOverlay");
  if (old) old.remove();

  var overlay = document.createElement("div");
  overlay.id = "bnwPopupOverlay";
  overlay.style.cssText = "position:fixed;inset:0;background:rgba(30,28,24,.6);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px;";
  overlay.innerHTML =
    '<div style="background:#fff;border-radius:14px;padding:28px 24px;max-width:380px;width:100%;' +
      /* max-height + scroll — mesej panjang (cth rate-limit) tak boleh
         terpotong tanpa cara scroll di skrin kecil (mobile). */
      'max-height:min(80vh, 640px);overflow-y:auto;-webkit-overflow-scrolling:touch;' +
      'box-shadow:0 20px 60px rgba(30,28,24,.35);text-align:center;font-family:Archivo,system-ui,sans-serif;">' +
      '<div style="font-size:42px;margin-bottom:12px;line-height:1;">' + (icon || "⚠️") + '</div>' +
      '<div style="font-size:16px;font-weight:700;color:#1E1C18;margin-bottom:8px;">' + title + '</div>' +
      '<div style="font-size:13.5px;color:#6E6A5F;line-height:1.5;margin-bottom:18px;">' + message + '</div>' +
      '<button type="button" id="bnwPopupBtn" style="background:#C9A84C;color:#1E1C18;border:none;border-radius:8px;padding:10px 28px;font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit;">OK</button>' +
    '</div>';
  document.body.appendChild(overlay);

  function close() {
    overlay.remove();
    if (onClose) onClose();
  }
  overlay.querySelector("#bnwPopupBtn").addEventListener("click", close);
  overlay.addEventListener("click", function (e) {
    if (e.target === overlay) close();
  });
  // Focus butang supaya Enter pun boleh tutup
  overlay.querySelector("#bnwPopupBtn").focus();
}

function hideLoading() {
  var overlay = document.getElementById("bnwLoadingOverlay");
  if (overlay) overlay.style.display = "none";
}

function saveState() {
  try {
    if (!state.trip_group_date || !state.trip_package || state.step < 1 || state.step >= 4) return;
    var bn = document.getElementById("bnwBillingName");
    var be = document.getElementById("bnwBillingEmail");
    var bp = document.getElementById("bnwBillingPhone");
    var billing = state.billing || null;
    if (bn || be || bp) {
      billing = {
        full_name: bn ? bn.value.trim() : (billing ? billing.full_name : ""),
        email:     be ? be.value.trim() : (billing ? billing.email : ""),
        phone:     (bp && _getBillingPhoneFull()) ? _getBillingPhoneFull() : (billing ? billing.phone : ""),
      };
    }
    if (billing) {
      // Billing address Step 2 — turut di-snapshot supaya wizard yang
      // di-restore (cth selepas Google OAuth redirect / refresh) kekal
      // membawa alamat yang customer dah isi.
      var _addr = _billingAddressValues();
      billing.address_line1 = _addr.bnwBillingStreet;
      billing.city          = _addr.bnwBillingCity;
      billing.postcode      = _addr.bnwBillingPostcode;
      billing.state         = _addr.bnwBillingState;
      billing.country       = _addr.bnwBillingCountry;
    }
    var snap = {
      step:         Math.min(state.step, 3),
      trip_master:  state.trip_master,
      trip_group_date:    state.trip_group_date,
      trip_package: state.trip_package,
      trip_name:    state.trip_name,
      group_name:   state.group_name,
      package_label: state.package_label,
      package_currency: state.package_currency,
      package_symbol:   state.package_symbol,
      // Save flight info for banner restore after refresh
      flight_code:   (typeof selectedPackage !== "undefined" && selectedPackage) ? (selectedPackage.flight || "") : "",
      flight_label:  (typeof selectedPackage !== "undefined" && selectedPackage) ? (selectedPackage.flight_label || "") : "",
      rooms:        state.rooms,
      billing:      billing,
      otp_verified: state.otp_verified,
      // On-behalf perlu survive refresh (cth selepas Google login
      // redirect balik) — sama seperti otp_verified. restoreWizard()
      // hanya pulihkan kalau session user masih layak (BOOKING_ACTOR).
      on_behalf:    !!state.on_behalf,
      pay_method:   (typeof state_payment_method !== "undefined") ? state_payment_method : "Online Payment",
      pay_amount:   (typeof state_payment_amount !== "undefined") ? state_payment_amount : 0,
      // Affiliate code mesti tersimpan supaya survive refresh selepas customer
      // taip manual (sebelum bayar) — tanpa ni, refresh di Step 3 hilangkan kod
      // dan confirm_booking hantar affiliate_code kosong.
      affiliate_code:   (typeof state_affiliate_code !== "undefined") ? state_affiliate_code : "",
      referral_percent: (typeof state_referral_percent !== "undefined") ? state_referral_percent : 0,
      // booking_number disimpan SELEPAS confirm_booking berjaya (Online Payment
      // redirect ke checkout). Bila customer tekan "Back" & kembali ke /booknow,
      // restoreWizard() pulihkan nilai ni supaya re-confirm tahu untuk cancel
      // booking lama (elak duplicate) sebelum cipta booking baharu.
      booking_number:   (state.booking && state.booking.booking_number) || "",
      // T&C + pesanan customer (Step 3) — tick persetujuan & teks mesej
      // tersimpan supaya customer yang refresh / balik dari checkout tak
      // perlu isi semula. terms_ref ikut serta: tick HANYA di-restore jika
      // dokumen T&C aktif semasa restore masih dokumen YANG SAMA ketika
      // customer tick (admin tukar versi semasa customer di Stripe → tick
      // dikosongkan supaya dia baca & setuju versi baharu secara sedar).
      terms_ok:     (function() { var cb = document.getElementById("bnwTermsAccept"); return cb ? !!cb.checked : false; })(),
      terms_ref:    (function() { var c = document.getElementById("bnwTermsCard"); return c ? (c.getAttribute("data-terms-name") || "") : ""; })(),
      cust_message: (function() { var el = document.getElementById("bnwCustomerMessage"); return el ? el.value : ""; })(),
    };
    sessionStorage.setItem("bnw_booking_wizard", JSON.stringify(snap));
  } catch (e) {}
}

function clearWizardState() {
  try { sessionStorage.removeItem("bnw_booking_wizard"); } catch (e) {}
}

function showStep(n) {
  // Guard: hide all sections first (safe - forEach skips empty NodeList)
  // CSS uses .bnw-section--active (bukan .active) untuk display:block
  document.querySelectorAll(".bnw-section").forEach(s => s.classList.remove("bnw-section--active"));

  // Show target section - guard kalau elemen tak wujud
  var targetStep = document.getElementById("bnwStep" + n);
  if (targetStep) targetStep.classList.add("bnw-section--active");

  // Update step indicators
  document.querySelectorAll(".bnw-step").forEach(el => {
    const s   = parseInt(el.dataset.step);
    const num = el.querySelector(".bnw-step__num");
    el.classList.remove("active", "done");
    if (s < n) {
      el.classList.add("done");
      if (num) num.innerHTML = '<i class="ti ti-check"></i>';
    } else {
      if (num) num.textContent = s + 1;
      if (s === n) el.classList.add("active");
    }
  });
  state.step = n;
  saveState();
  window.scrollTo(0, 0);
}

// ─── API CALL ─────────────────────────────────────────────
// useGet = true  → untuk READ data (get_booking_details, send_otp)
// useGet = false → untuk WRITE data (verify_otp, confirm_booking)
async function apiCall(method, args, useGet) {
  let url     = "/api/method/" + method;
  let options = {};

  if (useGet) {
    // GET request — read only, no CSRF needed
    const params = new URLSearchParams(args);
    url     = url + "?" + params.toString();
    options = { method: "GET", headers: { "Accept": "application/json" } };
  } else {
    // POST request — urlencoded.
    //
    // Keutamaan token: CSRF_TOKEN (dari pageData, rujuk www/booking.py)
    // dulu — ini SATU-SATUNYA sumber yang boleh dipercayai bila session
    // semasa authenticated (repeat customer baru login /traveller
    // dalam tab/session sama, atau admin/staff Desk buka /booking terus).
    // Tanpa ni, request POST akan kena reject "invalid request" (403 CSRF)
    // walaupun customer/staff tu sah — sebab Frappe WAJIBKAN token padan
    // untuk authenticated session, tak macam Guest yang di-skip terus.
    //
    // Fallback ke cookie 'csrftoken' (bukan 'csrf_token') kalau CSRF_TOKEN
    // kosong — ini kes Guest biasa (customer baru, tak login terus), cookie
    // kosong pun selamat sebab endpoint wizard semua allow_guest.
    const token = CSRF_TOKEN || (function() {
      const match = document.cookie.match(/csrftoken=([^;]+)/);
      return match ? decodeURIComponent(match[1]) : "";
    })();
    const body  = Object.keys(args).map(function(k) {
      const v = typeof args[k] === "object" ? JSON.stringify(args[k]) : args[k];
      return encodeURIComponent(k) + "=" + encodeURIComponent(v);
    }).join("&");
    options = {
      method:  "POST",
      headers: {
        "Content-Type":        "application/x-www-form-urlencoded",
        "X-Frappe-CSRF-Token": token,
        "Accept":              "application/json",
      },
      body: body,
    };
  }

  const res = await fetch(url, options);

  let data;
  try {
    data = await res.json();
  } catch (parseErr) {
    // Respons bukan JSON (cth halaman error HTML) — tetap beri mesej jelas.
    throw new Error("Server error (" + res.status + "). Please try again or contact support.");
  }

  // PENTING: ralat SEBENAR ditentukan oleh status HTTP (!res.ok) ATAU
  // kewujudan data.exc/data.exception — BUKAN kewujudan data._server_messages
  // semata-mata. _server_messages boleh mengandungi msgprint() BIASA yang
  // ERPNext sendiri hantar semasa request BERJAYA (cth "Item Price updated
  // for X in Price List Y" bila Sales Order Item disave dengan rate
  // berbeza dari Item Price sedia ada — perkara normal untuk item generik
  // macam TRAVEL-PKG yang dikongsi merentasi banyak rate berlainan).
  // Sebelum ni, kewujudan _server_messages sahaja (walaupun res.ok=true,
  // tiada exc/exception) dianggap error — punca customer nampak "Booking
  // failed" walaupun booking tu SEBENARNYA berjaya tercipta di backend
  // (data.message ada, cuma tak sempat dibaca sebab throw berlaku dulu).
  //
  // NOTE: HTTP 417 (EXPECTATION FAILED) adalah respons normal dari Frappe
  // frappe.throw() — digunakan untuk validation errors, rate limiting, dll.
  // Ini BUKAN error sebenar yang perlu log ke console — ia adalah expected
  // behavior untuk user-facing errors (cth "Too many requests", "Please wait").
  // Log hanya untuk unexpected errors (bukan 417) supaya console bersih.
  if (!res.ok || data.exc || data.exception) {
    // Log to console ONLY for non-417 errors (truly unexpected failures)
    if (res.status !== 417) {
      console.error("[API Error]", method, "HTTP", res.status, data.exc || data.exception);
    }

    let msg = "";
    if (data.exc) {
      try {
        var excList = JSON.parse(data.exc);
        var lastLine = String(excList[excList.length - 1] || "").trim().split("\n").pop();
        msg = lastLine || String(excList[excList.length - 1] || "");
      } catch (e) {
        msg = String(data.exc);
      }
    } else if (data.exception) {
      msg = String(data.exception);
    } else if (data._server_messages) {
      // res.ok = false tapi tiada exc/exception — cuba _server_messages
      // sebagai fallback terakhir untuk mesej yang lebih membantu.
      try {
        var sm = JSON.parse(data._server_messages);
        msg = sm.map(function(x) { try { return JSON.parse(x).message; } catch (e) { return x; } }).join(" ");
      } catch (e) {
        msg = String(data._server_messages);
      }
    } else {
      msg = "Server error (" + res.status + "). Please try again.";
    }
    throw new Error(msg || "An unknown error occurred.");
  }

  return data.message;
}


// ── Sanitasi nama pakej sebelum panggilan API ──
// state.trip_package boleh membawa nilai BASI dari snapshot sesi lama
// (cth format varian lama "TP260913:1") atau pakej yang dah ditapis
// keluar oleh currency filter server. get_booking_details dengan nama
// sedemikian memulangkan error "Trip Package not found" / 0 kabin —
// jadi sentiasa sahkan semula terhadap senarai pakej sah TGD semasa:
//   1. nama tepat wujud dalam TRIP_PACKAGES[TGD]      → kekal
//   2. buang suffix varian lama ":N" → cuba padan semula
//   3. fallback pakej PERTAMA TGD itu
// state.trip_package dikemas kini supaya API + payload kemudian
// (confirm_booking dsb.) semuanya konsisten dengan nama muktamad.
function resolveTripPackageName() {
  var pkgs = (typeof TRIP_PACKAGES !== "undefined" && TRIP_PACKAGES[state.trip_group_date])
    ? TRIP_PACKAGES[state.trip_group_date] : [];
  var name = state.trip_package || "";
  var hit = pkgs.find(function(p) { return p.name === name; });
  if (!hit && name) {
    // Format varian lama "TP260913:1" — buang ":<digits>" hujung & cuba lagi.
    var stripped = name.replace(/:\d+$/, "");
    if (stripped !== name) {
      hit = pkgs.find(function(p) { return p.name === stripped; });
      if (hit) name = stripped;
    }
  }
  if (!hit && pkgs.length) name = pkgs[0].name;
  state.trip_package = name;
  return name;
}

function restoreWizard() {
  var raw;
  try { raw = sessionStorage.getItem("bnw_booking_wizard"); } catch (e) { return false; }
  if (!raw) return false;
  var snap;
  try { snap = JSON.parse(raw); } catch (e) { return false; }
  if (!snap || !snap.trip_group_date || !snap.trip_package || snap.step === undefined) return false;

  state.trip_master  = snap.trip_master || "";
  state.trip_group_date    = snap.trip_group_date;
  state.trip_package = snap.trip_package;
  state.trip_name    = snap.trip_name || "";
  state.group_name   = snap.group_name || "";
  state.package_label = snap.package_label || "";
  state.package_currency = snap.package_currency || "MYR";
  state.package_symbol   = snap.package_symbol || "RM";
  // MULTI-COMPANY: selaraskan semula dengan selectedPackage yang
  // di-resolve di bawah (snapshot lama mungkin bawa nilai legacy).
  setTimeout(function () {
    if (syncBillingCurrency()) {
      refreshCurrencyDisplay();
      if (typeof renderPaymentSettingsUI === "function") renderPaymentSettingsUI();
    }
  }, 0);

  // Re-resolve selectedPackage dari TRIP_PACKAGES (available in pageData)
  // supaya selectedPackage.flight / .flight_label tersedia untuk banner.
  // resolveTripPackageName() TURUT membetulkan state.trip_package yang
  // basi (snapshot lama / format varian lama "TP...:N") — tanpa ni,
  // fallback _restoredPkgs[0] di bawah hanya betulkan selectedPackage
  // TETAPI state.trip_package kekal basi, dan loadCabins() tetap hantar
  // nama pakej tidak sah ke API (punca error "Trip Package not found").
  var _restoredPkgs = (typeof TRIP_PACKAGES !== "undefined" && TRIP_PACKAGES[state.trip_group_date])
    ? TRIP_PACKAGES[state.trip_group_date] : [];
  resolveTripPackageName();
  selectedPackage = _restoredPkgs.find(function(p) { return p.name === state.trip_package; }) || (_restoredPkgs[0] || null);

  // NOTE (fix 2026-09-13): blok lama di sini pernah MENGGANTI
  // selectedPackage.package_type = state.package_label. Itu MEMUTASI objek
  // kongsi TRIP_PACKAGES (pageData) — selectedPackage ialah rujukan yang
  // SAMA dengan entri senarai itu. Akibatnya selepas refresh, state.package_label
  // (label mentah butang pakej dari cart, cth "Cruise + Flight from
  // KULFlight Departure21 Sep 2026...") meracuni package_type, dan SEMUA
  // paparan yang baca package_type — baris trip Payment Summary Step 1-3
  // (renderSummaryHead), badge banner, Step 4 — memaparkan teks gila itu.
  // Override dibuang: package_type kekal enum bersih dari server; label
  // lama masih tersimpan di state.package_label untuk fallback/payload.

  // Fallback: kalau TRIP_PACKAGES tak ada (sepatutnya tak jadi), guna saved flight info
  if (!selectedPackage && (snap.flight_code || snap.flight_label)) {
    selectedPackage = {
      name: state.trip_package,
      package_type: state.package_label,
      flight: snap.flight_code || "",
      flight_label: snap.flight_label || "",
    };
  }

  if (snap.billing) state.billing = snap.billing;
  state.otp_verified = !!snap.otp_verified;

  // Pulihkan mode on-behalf HANYA kalau session user MASIH layak —
  // BOOKING_ACTOR dikira semasa page load ini (server-side), jadi kalau
  // user dah logout / role dibuang sepanjang tempoh itu, mode ini senyap
  // dimatikan dan flow OTP biasa diguna.
  // PENTING: di sini SET STATE sahaja — applyOnBehalf() (yang sentuh DOM
  // Step 2: emailInput/otpInline/checkStep2Ready) hanya dipanggil dalam
  // loadCabins().then() di bawah, kerana restoreWizard() sendiri dilaksana
  // AWAL dalam fail ini (line ~1055) SEBELUM var emailInput/step2NextBtn
  // di-assign di section STEP 2 (~line 2250) — var-var tu masih undefined
  // pada ketika ini.
  state.on_behalf = !!(snap.on_behalf
    && typeof BOOKING_ACTOR !== "undefined" && BOOKING_ACTOR);

  // Pulihkan booking_number dari sesi sebelum ni (booking yang dicipta sebelum
  // redirect ke checkout). Bila customer tekan "Back" & kembali ke wizard,
  // nilai ni ada supaya re-confirm boleh hantar booking_number ke backend
  // untuk cancel booking lama (elak duplicate).
  if (snap.booking_number) {
    state.booking = state.booking || {};
    state.booking.booking_number = snap.booking_number;
  }

  // Affiliate code dipulihkan ke state sahaja di sini — re-apply UI (validate
  // + lock input) dilakukan oleh prefillAffiliateCodeFromUrl() di hujung init
  // supaya turut cover kes kod datang dari URL ?sp= atau bnw_cart.
  state_affiliate_code   = snap.affiliate_code || "";
  state_referral_percent = snap.referral_percent || 0;

  // booknow: Tiada Step 0 — terus load cabins & restore rooms
  if (typeof renderPaymentSettingsUI === "function") renderPaymentSettingsUI();

  loadCabins().then(function() {
    if (snap.rooms && snap.rooms.length) {
      var isCompatible = snap.rooms.every(function(r) {
        return typeof r.main_guests !== "undefined";
      });
      if (isCompatible) {
        state.rooms = snap.rooms;
        roomSeq = snap.rooms.reduce(function(m, r) { return Math.max(m, r.uid || 0); }, 0);
        renderRooms();
      } else {
        clearWizardState();
        initRooms();
      }
    }
    // On-behalf: apply UI mode SEBELUM billing restore — clearEmail:false
    // supaya email customer yang tersimpan dipulihkan selepas ini tanpa
    // dibuang, dan field kekal boleh diedit (tiada lock OTP).
    if (state.on_behalf) applyOnBehalf(true, { clearEmail: false });

    if (snap.billing) {
      var bn = document.getElementById("bnwBillingName");   if (bn) bn.value = snap.billing.full_name || "";
      var be = document.getElementById("bnwBillingEmail");  if (be) be.value = snap.billing.email || "";
      if (snap.billing.phone) {
        if (_itiBillingPhone) _itiBillingPhone.setNumber(snap.billing.phone);
        else { var bp = document.getElementById("bnwBillingPhone"); if (bp) bp.value = snap.billing.phone; }
      }
      // Billing address — pulihkan 5 medan alamat supaya customer yang
      // refresh di Step 3 dan tekan "Back" nampak alamat masih terisi.
      // Country ialah <select>: hanya set bila nilai ada dalam options
      // (elak nilai "tidak sah" tersimpan senyap-senyap).
      var _addrMap = {
        address_line1: "bnwBillingStreet",
        city:          "bnwBillingCity",
        postcode:      "bnwBillingPostcode",
        state:         "bnwBillingState",
        country:       "bnwBillingCountry",
      };
      Object.keys(_addrMap).forEach(function(key) {
        var el = document.getElementById(_addrMap[key]);
        if (!el) return;
        var val = snap.billing[key] || "";
        if (el.tagName === "SELECT" && val) {
          for (var i = 0; i < el.options.length; i++) {
            if (el.options[i].value === val) { el.value = val; break; }
          }
        } else {
          el.value = val;
        }
      });
      // Restore field email yang dah verified sebelum ni sebagai LOCKED
      // juga — UX konsisten dengan apa customer nampak sebelum refresh
      // (bukan keperluan keselamatan tambahan; "input" listener sendiri
      // dah cukup untuk elak edit tanpa disedari tak kira macam mana
      // nilai field tu ditetapkan). DILANGKAU untuk on-behalf — email
      // customer mesti kekal boleh diedit (tiada OTP/lock untuk 3rd party).
      if (snap.otp_verified && be && !state.on_behalf) {
        lockEmailField();
        setEmailStatus("verified", '<i class="ti ti-circle-check"></i> Verified');
      }
      // On-behalf aktif: kira semula status email (programmatic .value
      // set di atas tidak trigger event "input") supaya Butang Continue
      // dibuka dan status "No verification needed" dipaparkan.
      if (state.on_behalf) syncOnBehalfEmailStatus();
    }
    if (snap.pay_method) state_payment_method = snap.pay_method;
    if (snap.pay_amount) state_payment_amount = snap.pay_amount;

    // T&C + pesanan customer — pulihkan tick & teks supaya customer yang
    // refresh di Step 3 / balik dari checkout (Stripe "Back") tak perlu
    // tick semula. Tick hanya di-restore bila dokumen T&C aktif semasa
    // MASIH dokumen yang sama ketika customer tick (snap.terms_ref) —
    // kalau admin dah tukar versi, tick dikosongkan supaya customer baca
    // & setuju versi baharu secara sedar. Guna getElementById terus
    // (bukan var module-level) kerana restoreWizard dilaksana awal sebelum
    // var-var itu di-assign.
    var _termsCbR = document.getElementById("bnwTermsAccept");
    var _termsCardR = document.getElementById("bnwTermsCard");
    var _cardRefR = _termsCardR ? (_termsCardR.getAttribute("data-terms-name") || "") : "";
    var _restoreTick = !!(_termsCbR && snap.terms_ok && _cardRefR && snap.terms_ref === _cardRefR);
    if (_termsCbR && _restoreTick) _termsCbR.checked = true;
    var _lblR = document.getElementById("bnwTermsAcceptLabel");
    if (_lblR) _lblR.classList.toggle("is-checked", _restoreTick);
    if (snap.cust_message) {
      var _msgR = document.getElementById("bnwCustomerMessage");
      if (_msgR) {
        _msgR.value = snap.cust_message;
        var _cntR = document.getElementById("bnwMessageCount");
        if (_cntR) _cntR.textContent = String(_msgR.value.length);
      }
    }

    var target = Math.min(snap.step, 3);
    if (target >= 2) {
      if (typeof buildBookingSummary === "function") buildBookingSummary();
      if (typeof checkStep2Ready === "function") checkStep2Ready();
    }
    if (target === 3) { buildOrderSummary(); updatePaymentUI(); }
    showStep(target);
    // Email session (jika logged in) hanya di-apply SELEPAS restore billing
    // selesai — elak race mengunci field sebelum email manual dipulihkan.
    if (typeof maybeApplySessionEmail === "function") maybeApplySessionEmail();
  }).catch(function() {});

  return true;
}

// ─── STATUS BADGE & CTA (kongsi antara showConfirmation & renderStripeReturnConfirmation) ──
// Sama palet warna dengan emel notifikasi (_email_shell di backend) supaya
// konsisten visual across sistem.
var STATUS_BADGE_MAP = {
  "Pending":    { bg: "#F0EDE7", fg: "#5C5850", label: "Booking Received" },
  "Accepted":   { bg: "#FEF3C7", fg: "#92400E", label: "Accepted" },
  "Processing": { bg: "#FEF3C7", fg: "#92400E", label: "Processing" },
  "Confirmed":  { bg: "#DBEAFE", fg: "#1E40AF", label: "Confirmed" },
  "Completed":  { bg: "#DCFCE7", fg: "#166534", label: "Completed" },
};

function renderConfirmStatusBadge(bookingStatus) {
  var el = document.getElementById("bnwConfirmStatusBadge");
  if (!el) return;
  var b = STATUS_BADGE_MAP[bookingStatus];
  if (!b) { el.innerHTML = ""; return; }
  el.innerHTML =
    '<span style="display:inline-block;font-size:12px;margin-bottom:20px;font-weight:700;padding:5px 16px;' +
    'border-radius:20px;background:' + b.bg + ';color:' + b.fg + ';' +
    'letter-spacing:0.03em;text-transform:uppercase">' + b.label + '</span>';
}

// Butang CTA "Complete Traveller Details" — portal kini TERBUKA untuk semua
// status (Pending/Accepted/Processing/Confirmed/Completed), tak kira
// payment_status. Customer boleh terus akses & isi traveller details
// bila-bila masa selepas booking dicipta.
//
// "View Booking" terus ke /traveller (login page — password yang
// dihantar dalam emel, atau Magic Link). booking_view (akses guna PIN)
// dah dibuang — satu sahaja "tempat" untuk customer lihat booking, elak
// kelirukan customer dengan dua laluan berasingan.
function renderConfirmActions(bookingStatus, bookingNumber) {
  var el = document.getElementById("bnwConfirmActions");
  if (!el) return;

  el.innerHTML =
    '<a href="/traveller" class="bnw-btn bnw-btn-primary">View Booking <i class="ti ti-arrow-right"></i></a>' +
    '<button type="button" class="bnw-btn bnw-btn-ghost" onclick="startNewBooking()">New Booking</button>';
}

// "New Booking" — kosongkan snapshot wizard (elak restoreWizard() tarik
// balik data booking yang BARU sahaja siap) dan redirect ke homepage
// (/trips) untuk booking baharu. Full page reload (bukan reset manual)
// — cara paling selamat untuk pastikan SEMUA state kosong.
function startNewBooking() {
  clearWizardState();
  window.location.href = "/";
}

// ─── STRIPE REDIRECT RETURN ────────────────────────────────
// Selepas bayar di checkout.html, Stripe redirect balik ke
// /booking?ref=<booking_number>&step=confirm&pr=<payment_request>.
// Ini FULL browser navigation (bukan SPA) — sessionStorage wizard state
// mungkin masih ada, tapi restoreWizard() clamp ke max Step 3, jadi kita
// perlu handle case ni secara eksplisit SEBELUM restoreWizard() jalan.
//
// Pulangan dari halaman MANUAL CHECKOUT pula datang sebagai
// /booknow?ref=<booking_number>&step=confirm&manual=1 — tanpa polling
// (PE masih draf menunggu verify, tiada apa yang perlu ditunggu).
function checkStripeReturn() {
  var params = new URLSearchParams(window.location.search);
  if (params.get("step") !== "confirm") return false;

  var bookingNumber   = params.get("ref");
  var prName          = params.get("pr");
  var paymentIntentId = params.get("payment_intent"); // Stripe auto-append selepas redirect
  var isManualReturn  = params.get("manual") === "1";
  // Amaun dari halaman Manual Checkout — paparan sahaja (fallback bila
  // worker yang layani request ini masih jalankan modul pricing lama).
  var manualAmt       = params.get("amt");
  if (!bookingNumber) return false;

  if (isManualReturn) {
    showLoading("Loading your booking...");
    apiCall(
      "travel_booking.api.booking.get_wizard_confirmation",
      { booking_number: bookingNumber, pr: "" },
      true // GET
    ).then(function(result) {
      renderStripeReturnConfirmation(bookingNumber, result, true, { manual: true, amount: manualAmt });
    }).catch(function() {
      renderStripeReturnConfirmation(bookingNumber, null, true, { manual: true, amount: manualAmt });
    });
    return true;
  }

  showLoading("Confirming your payment...");

  // FALLBACK VERIFICATION — jangan bergantung pada webhook Stripe semata-
  // mata. get_payment_result() semak status PaymentIntent TERUS dari
  // Stripe dan (kalau 'succeeded' tapi Payment Request kita masih belum
  // 'Paid') trigger set_as_paid() server-side SEGERA. Tanpa ni, webhook
  // yang lambat >18 saat buat screen confirm papar "Pending" +
  // "Amount Paid RM 0.00" walaupun bayaran sebenar dah berjaya —
  // inilah punca paparan sifar pada screen pengesahan bayaran.
  // Silent-fail (catch kosong) — polling di bawah tetap jalan walau apa
  // pun hasil verification ni.
  var verifyFirst = paymentIntentId ? verifyPaymentIntent(paymentIntentId) : Promise.resolve();
  verifyFirst.then(function() {
    pollWizardConfirmation(bookingNumber, prName, 0);
  });
  return true;
}

// Sahkan PaymentIntent guna backend (bukan percaya redirect_status URL —
// parameter tu boleh dipalsukan). Endpoint ni sama yang portal guna,
// dah ada rate limiting + ownership check server-side.
function verifyPaymentIntent(paymentIntentId) {
  return apiCall(
    "travel_booking.api.stripe_checkout.get_payment_result",
    { payment_intent: paymentIntentId },
    true // GET
  ).catch(function() { /* senyap — polling get_wizard_confirmation sambung */ });
}

// Webhook Stripe berjalan server-to-server & mungkin ambil beberapa saat
// untuk sampai + proses selepas customer redirect balik ke sini. Poll
// beberapa kali (bukan sekali) supaya kita tak papar status "Pending" yang
// sebenarnya dah "Confirmed" tapi webhook belum sempat catch up.
function pollWizardConfirmation(bookingNumber, prName, attempt) {
  var MAX_ATTEMPTS = 6;   // ~18 saat kalau semua attempt guna delay penuh
  var DELAY_MS     = 3000;

  // CUBA load snapshot dari sessionStorage dahulu — ini data yang kita simpan
  // SEBELUM redirect ke Stripe, jadi ia sentiasa ada walaupun API gagal
  var _savedSnapshot = null;
  try {
    var _rawSnap = sessionStorage.getItem("bnw_confirm_snapshot");
    if (_rawSnap) {
      _savedSnapshot = JSON.parse(_rawSnap);
      // Hanya guna snapshot kalau booking_number match (elak stale data)
      if (_savedSnapshot && _savedSnapshot.booking_number !== bookingNumber) {
        _savedSnapshot = null;
      }
    }
  } catch(_e) {}

  // Jika ada snapshot, render SEGERA — jangan tunggu API
  if (_savedSnapshot) {
    renderStripeReturnConfirmation(bookingNumber, _savedSnapshot, false); // false = still polling
  }

  apiCall(
    "travel_booking.api.booking.get_wizard_confirmation",
    { booking_number: bookingNumber, pr: prName || "" },
    true // GET
  ).then(function(result) {
    if (!result || result.exc) {
      // API gagal — tapi kalau kita dah render dari snapshot, biar je
      // Kalau takde snapshot, render dengan null (minimal info)
      if (!_savedSnapshot) {
        renderStripeReturnConfirmation(bookingNumber, null);
      }
      return;
    }

    // PENTING: "settled" kini ditentukan oleh payment_status (Pending ->
    // Partially Paid/Paid), BUKAN booking_status. Dengan flow status baharu,
    // booking_status KEKAL "Accepted" selepas bayaran penuh (sehingga admin
    // assign stateroom/flight untuk trigger "Processing", kemudian verify
    // semua traveller untuk "Confirmed") — polling terhadap booking_status
    // akan habis semua attempt (18 saat) sia-sia walaupun webhook Stripe
    // dah settle bayaran serta-merta.
    var isSettled = result.payment_status === "Paid" ||
                    result.payment_status === "Partially Paid" ||
                    result.booking_status === "Cancelled";

    if (!isSettled && attempt < MAX_ATTEMPTS) {
      setTimeout(function() {
        pollWizardConfirmation(bookingNumber, prName, attempt + 1);
      }, DELAY_MS);
      return;
    }

    // Update dengan fresh data dari backend — MERGE dengan snapshot, jangan overwrite
    // API mungkin ada data yang kosong (trip_name, dates, dsb) tapi snapshot ada
    if (_savedSnapshot) {
      // Merge: guna API data, tapi fallback ke snapshot kalau kosong
      var _merged = Object.assign({}, _savedSnapshot, result);
      // Pasti critical fields dari snapshot tak overwritten oleh empty API values
      if (!_merged.trip_name && _savedSnapshot.trip_name) _merged.trip_name = _savedSnapshot.trip_name;
      if (!_merged.group_name && _savedSnapshot.group_name) _merged.group_name = _savedSnapshot.group_name;
      if (!_merged.departure_date && _savedSnapshot.departure_date) _merged.departure_date = _savedSnapshot.departure_date;
      if (!_merged.return_date && _savedSnapshot.return_date) _merged.return_date = _savedSnapshot.return_date;
      if (!_merged.sailing_start && _savedSnapshot.sailing_start) _merged.sailing_start = _savedSnapshot.sailing_start;
      if (!_merged.sailing_end && _savedSnapshot.sailing_end) _merged.sailing_end = _savedSnapshot.sailing_end;
      if (!_merged.flight_label && _savedSnapshot.flight_label) _merged.flight_label = _savedSnapshot.flight_label;
      if (!_merged.flight && _savedSnapshot.flight) _merged.flight = _savedSnapshot.flight;
      result = _merged;
    }
    renderStripeReturnConfirmation(bookingNumber, result, isSettled);

    // Bersihkan snapshot — tak perlu lagi
    try { sessionStorage.removeItem("bnw_confirm_snapshot"); } catch(_e) {}
  }).catch(function() {
    // API error — tapi kalau dah ada snapshot, user nampak confirmation
    if (!_savedSnapshot) {
      renderStripeReturnConfirmation(bookingNumber, null);
    }
  });
}

// Papar Step 4 khusus untuk kembali dari Stripe — TIDAK guna showConfirmation()
// standard sebab ia rujuk state.billing.email / state.selections yang mungkin
// kosong selepas full-page redirect (wizard state client-side hilang konteks).
// Semua maklumat di sini datang dari backend (get_wizard_confirmation), bukan
// dari state client yang tak boleh dipercayai selepas redirect luar.
// opts.manual — pulangan dari halaman Manual Checkout: PE masih draf
// (menunggu verify), jadi papar "Payment Submitted" + status pending
// verification selain row Amount Paid (advance_paid masih 0).
function renderStripeReturnConfirmation(bookingNumber, result, isSettled, opts) {
  var isManualReturn = !!(opts && opts.manual);
  // Amaun yang dihantar: dari backend (payment_due_amount). Fallback: parameter
  // URL 'amt' bila backend belum pulangkan medan itu (worker versi lama).
  var manualAmount = (result && result.payment_due_amount != null)
    ? Number(result.payment_due_amount)
    : ((opts && opts.amount != null && isFinite(Number(opts.amount))) ? Number(opts.amount) : null);
  hideLoading();
  document.getElementById("bnwConfirmRef").textContent = bookingNumber;

  var bookingStatus = result ? (result.booking_status || "") : "";
  renderConfirmStatusBadge(bookingStatus);
  renderConfirmActions(bookingStatus, bookingNumber);

  // Event GA4 purchase — pulangan dari Stripe (online payment). Booking
  // sudah dicipta sebelum redirect; ni laluan KEDUA selain showConfirmation
  // (manual transfer). Dedupe ikut booking_number dalam RCGA.purchase
  // meliputi kedua-dua laluan + re-render poll di bawah. Skip jika booking
  // dibatalkan (Back → re-confirm menghasilkan nombor booking baharu).
  try {
    if (
      window.RCGA && RCGA.enabled() && result && bookingNumber &&
      bookingStatus !== "Cancelled"
    ) {
      RCGA.purchase({
        transaction_id: bookingNumber,
        value: Number(result.grand_total) || 0,
        payment_type: result.payment_type || "",
        items: [RCGA.item(
          result.is_cruise_trip ? "cruise" : "tour",
          result.trip_master || "",
          result.trip_name || ""
        )],
      });
    }
  } catch (_gaErr) { /* analytics tak boleh ganggu confirmation */ }

  // === POPULATE STEP 4 BLACK TRIP BANNER FROM BACKEND DATA ===
  // Client-side state is lost after Stripe redirect, so we must fill
  // the banner entirely from the backend API response (result object).
  if (result) {
    // Trip Name (h2 heading)
    var bannerName4El = document.getElementById("bnwBannerTripName4");
    if (bannerName4El) bannerName4El.textContent = result.trip_name || "";

    // Group Summary line: "Group: 2026-09-13 : TRIP2613 : Cruise + Flight"
    var bannerSum4El = document.getElementById("bnwBannerSummary4");
    if (bannerSum4El) {
      var groupText = "Group: " + (result.group_name || "");
      // Append package type if available
      if (result.package_label && !groupText.includes(result.package_label)) {
        groupText += " : " + result.package_label;
      }
      bannerSum4El.textContent = groupText;
    }

    // Departure/Return Dates line: "Departure: 13 Sep 2026 – 22 Sep 2026 ✈️"
    // Hide for Cruise Only — cruise only packages show Sailing date only
    var dep4El = document.getElementById("bnwBannerDeparture4");
    var depEmoji = "";
    var _pkgType = result.package_label || "";
    var _isCruiseOnly = (_pkgType === "Cruise Only");
    var _isGroundOnly = (_pkgType === "Ground Only");
    var _hasFlightComponent = !_isCruiseOnly && !_isGroundOnly;
    if (_hasFlightComponent && result.flight) depEmoji = " ✈️";

    if (dep4El && result.departure_date && !_isCruiseOnly) {
      dep4El.textContent = "Departure: " + fmtDate(result.departure_date) +
        (result.return_date ? " – " + fmtDate(result.return_date) : "") + depEmoji;
      dep4El.style.display = "";
    } else if (dep4El) {
      dep4El.style.display = "none";
    }

    // Depart From / Fly From line (only for packages with flight)
    var departFrom4El = document.getElementById("bnwBannerDepartFrom4");
    if (departFrom4El) {
      if (result.flight_label && !_isCruiseOnly && !_isGroundOnly) {
        departFrom4El.textContent = "Fly from " + result.flight_label;
        departFrom4El.style.display = "";
      } else {
        departFrom4El.style.display = "none";
      }
    }

    // Sailing Dates line (cruise trips only)
    // Show kalau: (is_cruise_trip flag) ATAU (package_label mengandungi "Cruise")
    var sail4El = document.getElementById("bnwBannerSailing4");
    if (sail4El) {
      var _isCruise = result.is_cruise_trip || (result.package_label && result.package_label.toLowerCase().includes("cruise"));
      if (_isCruise && result.sailing_start) {
        var sailEmoji = " ⚓";
        sail4El.textContent = "Sailing: " + fmtDate(result.sailing_start) +
          (result.sailing_end ? " – " + fmtDate(result.sailing_end) : "") + sailEmoji;
        sail4El.style.display = "";
      } else if (sail4El) {
        sail4El.style.display = "none";
      }
    }

    // Embarkation / Disembarkation Port — selepas Sailing (Stripe-return).
    // Sumber: result dari get_wizard_confirmation (return embarkation_port).
    var embark4El = document.getElementById("bnwBannerEmbarkation4");
    if (embark4El) {
      if (result.embarkation_port) {
        embark4El.textContent = "Embarkation: " + formatPortRange(result.embarkation_port, result.disembarkation_port);
        embark4El.style.display = "";
      } else {
        embark4El.style.display = "none";
      }
    }

    // Package Type Badge (yellow badge on right side of banner)
    var badge4El = document.getElementById("bnwBannerTripType4");
    if (badge4El) badge4El.textContent = badgeShort(result.package_label || "");

    // Fly From text below badge
    var flyFrom4El = document.getElementById("bnwBannerFlyFrom4");
    if (flyFrom4El) {
      if (result.flight && !_isCruiseOnly && !_isGroundOnly) {
        flyFrom4El.textContent = "Fly from " + result.flight;
        flyFrom4El.style.display = "";
      } else {
        flyFrom4El.style.display = "none";
      }
    }

    // Show the banner container itself (in case it was hidden)
    var banner4El = document.getElementById("bnwTripBanner4");
    if (banner4El) banner4El.style.display = "";

    // "Amount Paid" dipapar untuk SEMUA status settled (Paid & Partially
    // Paid) — bukan Partially Paid sahaja macam sebelum ni (bila customer
    // bayar penuh, row Amount Paid hilang terus — nampak macam tiada
    // pengesahan bayaran). Bila deposit (Partially Paid), tambah row
    // "Balance Due" supaya customer nampak baki tertunggak jelas.
    var amountPaidRow = "";
    var balanceDueRow = "";
    if (result.payment_status === "Paid" || result.payment_status === "Partially Paid") {
      amountPaidRow =
        '<div class="bnw-confirm-row"><span>Amount Paid</span><strong style="color:#166534">' +
        fmt(result.advance_paid || 0) + '</strong></div>';
      if (result.payment_status === "Partially Paid") {
        var balanceDue = Math.max(0, (result.grand_total || 0) - (result.advance_paid || 0));
        balanceDueRow =
          '<div class="bnw-confirm-row"><span>Balance Due</span><strong>' +
          fmt(balanceDue) + '</strong></div>';
      }
    }
    var paymentStatusRow = "";
    if (result.payment_status && bookingStatus !== "Accepted") {
      paymentStatusRow =
        '<div class="bnw-confirm-row"><span>Payment Status</span><strong>' + result.payment_status + '</strong></div>';
    }

    // Manual Checkout: amaun yang customer komit bayar (payment_due_amount)
    // + PE draf yang dihantar — belum dikira sebagai bayaran sehingga admin
    // verify & submit Payment Entry.
    var manualRows = "";
    if (isManualReturn) {
      manualRows =
        '<div class="bnw-confirm-row"><span>Payment Method</span><strong>' +
        paymentMethodLabel("Manual Transfer") +
        '</strong></div>' +
        (manualAmount !== null
          ? '<div class="bnw-confirm-row"><span>Payment Submitted</span><strong>' + fmt(manualAmount) + '</strong></div>'
          : '') +
        '<div class="bnw-confirm-row"><span>Payment Status</span><strong style="color:#92400E">Pending verification</strong></div>';
    }

    document.getElementById("bnwConfirmDetails").innerHTML =
      '<div class="bnw-confirm-row"><span>Trip</span><strong>' + (result.trip_name || "") + '</strong></div>' +
      '<div class="bnw-confirm-row"><span>Departure Group</span><strong>' + (result.group_name || "") + '</strong></div>' +
      '<div class="bnw-confirm-row"><span>Total</span><strong>' + fmt(result.grand_total || 0) + '</strong></div>' +
      (isManualReturn ? manualRows : (amountPaidRow + balanceDueRow + paymentStatusRow)) +
      '<div class="bnw-confirm-row"><span>Booking Ref</span><strong>' + bookingNumber + '</strong></div>';
  } else {
    // Result is null — API failed or returned error
    // Show minimal info but still display the banner & basic details
    var banner4El = document.getElementById("bnwTripBanner4");
    if (banner4El) banner4El.style.display = "";

    var bannerName4El = document.getElementById("bnwBannerTripName4");
    if (bannerName4El) bannerName4El.textContent = "Booking Confirmed";

    document.getElementById("bnwConfirmDetails").innerHTML =
      (isManualReturn && manualAmount !== null
        ? '<div class="bnw-confirm-row"><span>Payment Submitted</span><strong>' + fmt(manualAmount) + '</strong></div>' +
          '<div class="bnw-confirm-row"><span>Payment Status</span><strong style="color:#92400E">Pending verification</strong></div>'
        : '') +
      '<div class="bnw-confirm-row"><span>Booking Ref</span><strong>' + bookingNumber + '</strong></div>' +
      '<div class="bnw-confirm-row" style="color:#666;"><span>Status</span><strong>Loading details...</strong></div>';
  }

  if (isManualReturn) {
    // Resit dah dihantar — booking menunggu admin verify (PE draf).
    document.getElementById("bnwConfirmEmail").innerHTML =
      'A confirmation email has been sent with your booking details.<br>' +
      'We\'ll notify you by email once your payment is verified — traveller details can be completed after that.';
  } else if (isSettled === false) {
    document.getElementById("bnwConfirmEmail").innerHTML =
      'Your payment is being confirmed. This can take up to a minute — ' +
      'you will receive an email confirmation shortly. No need to pay again.';
  } else {
    // Traveller details boleh diisi bila-bila masa (kunci dah dibuang) —
    // mesej sama untuk semua status lepas payment settled (Accepted ke atas).
    document.getElementById("bnwConfirmEmail").innerHTML =
      'A confirmation email has been sent with your booking details.<br>' +
      'Complete traveller details anytime in your portal.';
  }
  showStep(4);
}

// intl-tel-input — SAMA library dengan fieldtype "Phone" di Frappe Desk,
// gantikan prefix "+60" hardcode readonly sebelum ni. initialCountry "my"
// (Malaysia) sebagai default, tapi customer BOLEH tukar ke negara lain.
// PENTING: initialize SEBELUM restoreWizard() (di bawah) supaya
// _itiBillingPhone.setNumber() tersedia semasa pulihkan snapshot wizard.
var _itiBillingPhone = null;
(function() {
  if (typeof window.intlTelInput === "undefined") {
    return;
  }
  var el = document.getElementById("bnwBillingPhone");
  if (el) {
    _itiBillingPhone = window.intlTelInput(el, {
      initialCountry: "my",
      separateDialCode: true,
    });
  }
})();

// PENTING: iti.getNumber() boleh pulangkan STRING KOSONG walaupun customer
// dah taip sesuatu (digit belum lengkap ikut format negara, atau race
// condition semasa widget baru initialize) — tanpa fallback, nombor yang
// customer TAIP SEBENAR terbuang senyap (Contact.phone_nos jadi kosong
// walaupun nampak terisi di skrin wizard). Fallback ke raw input.value()
// kalau getNumber() kosong, sama corak dengan affiliate app punya
// getPhoneValue() dan portal_traveller.js punya _getFullPhoneNumber().
function _getBillingPhoneFull() {
  var el = document.getElementById("bnwBillingPhone");
  if (!_itiBillingPhone) return (el ? el.value : "").trim();
  var full = _itiBillingPhone.getNumber().trim();
  if (full) return full;
  return (el ? el.value : "").trim();
}

// ─── DEEP LINK: ?trip=PACKAGE_ID (jump terus dari marketing site) ──
// Satu Trip Package boleh SAH untuk BANYAK Trip Group Date (hubungan
// many-to-many melalui child table 'Trip Package Group Date Select' —
// rujuk trip_package.json/select_group_by_date) — jadi bagi satu Package
// ID sahaja, kita TAK semestinya dapat SATU sailing date secara unik.
// Strategi: kumpul SEMUA Trip Group Date yang package ni sah untuknya,
// utamakan sailing AKAN DATANG (>= hari ini) yang TERAWAL — kalau semua
// dah lepas tarikh, fallback ke yang terawal keseluruhan (lebih baik
// drpd gagal terus). Customer tetap boleh tukar tarikh sendiri di UI
// lepas ni.
//
// Data (TRIP_PACKAGES, trip_group_dateS) SUDAH dimuatkan penuh di
// client-side (JSON dari server, rujuk _data di atas) — tiada perlu
// panggilan API tambahan untuk resolve ni.

var _stripeReturn = checkStripeReturn();
var _restored = _stripeReturn ? true : restoreWizard();
window.addEventListener("beforeunload", saveState);

// URL trip detail: /trip#### (route = Trip.name.lower(), cth /trip2622).
// Format lama /trip/xxx dah tak diguna. Jangan terima /trips (listing) —
// Back button mesti balik ke page TRIP yang asal, bukan listing.
function _isTripPageUrl(url) {
  if (!url || url.indexOf(window.location.origin) !== 0) return false;
  var path = url.slice(window.location.origin.length).split("?")[0].split("#")[0];
  return /^\/trip(?!s)[a-z0-9-]*$/i.test(path);
}

if (!_restored) {
  // ── Simpan referrer untuk Back button ──
  // Sumber utama: trip_detail.js simpan bnw_referrer semasa klik
  // [Book Now] (lebih reliable dari document.referrer yang boleh kosong
  // ikut referrer policy browser). Block ni cuma fallback untuk laluan
  // lain yang sampai ke /booknow terus dari page trip.
  try {
    var _ref = document.referrer || "";
    // Hanya simpan kalau referrer adalah trip detail page kita sendiri
    if (_isTripPageUrl(_ref)) {
      sessionStorage.setItem("bnw_referrer", _ref);
    }
  } catch (_e) {}

  // booknow.js: Baca dari add-to-cart (sessionStorage) — bukan URL params
  // Cart disimpan oleh trip_detail.js bila user klik [Book Now]
  var _cart = null;
  try { var _r = sessionStorage.getItem("bnw_cart"); if (_r) _cart = JSON.parse(_r); } catch(e) {}

  if (_cart && _cart.trip_master && _cart.group_date) {
    // VALIDATION: Pastikan cart group_date wujud dalam TRIP_PACKAGES
    // Kalau tak wujud → mungkin data stale dari trip lain, clear cart
    var _cartPkgs = (TRIP_PACKAGES && TRIP_PACKAGES[_cart.group_date]) || [];
    if (!_cartPkgs.length) {
      try { sessionStorage.removeItem("bnw_cart"); } catch(e) {}
      _cart = null;
    }
    state.trip_master  = _cart.trip_master;
    state.trip_group_date = _cart.group_date;
    state.trip_name     = _cart.trip_name || "";
    state.is_cruise_trip = !!_cart.is_cruise;

    // ── REVERSE TRACE (cruise): tentukan TGD SEBENAR dari (pakej + sailing) ──
    // Radio tarikh di page trip mewakili SAILING date; TGD yang tepat
    // ditentukan semula di sini daripada pautan pakej sebenar. Ini juga
    // menyembuhkan cart lama (pra-fix) yang membawa TGD salah akibat
    // merge dedupe sailing yang menulis semula pautan pakej.
    if (state.is_cruise_trip && _cart.package_name) {
      var _tdsAll = (typeof trip_group_dateS !== "undefined" && trip_group_dateS)
        ? (trip_group_dateS[state.trip_master] || []) : [];
      var _sailKey = _cart.sailing_start || "";
      if (!_sailKey) {
        // Cart lama tanpa sailing_start — terbitkan dari TGD cart (jika sah).
        var _cartTd = _tdsAll.find(function (g) { return g.name === state.trip_group_date; });
        _sailKey = (_cartTd && _cartTd.sailing_start) || "";
      }
      if (_sailKey) {
        var _cands = _tdsAll.filter(function (g) {
          return g.sailing_start === _sailKey
            && ((typeof TRIP_PACKAGES !== "undefined" && TRIP_PACKAGES[g.name]) || [])
              .some(function (p) { return p.name === _cart.package_name; });
        });
        if (_cands.length === 1) {
          state.trip_group_date = _cands[0].name;
        } else if (_cands.length > 1) {
          // Pilihan departure date (popup di page trip) dihormati selagi
          // masih salah satu kandidat; jika tidak, gunakan yang terawal.
          var _stillValid = _cands.some(function (g) { return g.name === state.trip_group_date; });
          if (!_stillValid) state.trip_group_date = _cands[0].name;
        }
      }
    }

    // Resolve selectedPackage dari TRIP_PACKAGES (diperlukan oleh loadCabins
    // dan fungsi lain seperti banner type display)
    var _pkgs = (typeof TRIP_PACKAGES !== "undefined" && TRIP_PACKAGES[state.trip_group_date])
      ? TRIP_PACKAGES[state.trip_group_date] : [];

    // Cari dalam current group date dulu
    selectedPackage = _cart.package_name
      ? (_pkgs.find(function(p) { return p.name === _cart.package_name; }) || null)
      : (_pkgs[0] || null);

    // FALLBACK: Kalau tak jumpa dalam current group date, cari dalam SEMUA group dates
    // (handle case mana package berkaitan dengan group date lain dalam database)
    if (!selectedPackage && _cart.package_name && typeof TRIP_PACKAGES !== "undefined") {
      var _allGroupDates = Object.keys(TRIP_PACKAGES);
      for (var _gi = 0; _gi < _allGroupDates.length; _gi++) {
        var _gPkgs = TRIP_PACKAGES[_allGroupDates[_gi]] || [];
        var _found = _gPkgs.find(function(p) { return p.name === _cart.package_name; });
        if (_found) {
          selectedPackage = _found;
          break;
        }
      }
    }

    // FALLBACK currency-filter: pakej cart tak wujud dalam TRIP_PACKAGES —
    // server tapis pakej ikut currency listing (polisi get_trip_detail),
    // jadi cart lama / dari fallback native boleh bawa pakej currency lain.
    // Guna pakej pertama TGD itu — elak pakej fantom (harga/currency kosong).
    if (!selectedPackage && _pkgs.length) {
      selectedPackage = _pkgs[0];
    }

    // Resolusi nama pakej: selectedPackage MENDAHULUI cart — bila fallback
    // currency-filter terpakai, nama pakej cart (fantomm) tidak diguna.
    var _resolvedPkgName = (selectedPackage && selectedPackage.name) || _cart.package_name || "";
    state.trip_package   = _resolvedPkgName;
    // Label paparan: ENUM package_type dari server SENTIASA didahulukan —
    // ia enum bersih ("Fly Package"/"Cruise Only"/dsb) yang sama dipakai
    // badge & baris trip. Cart package_label ialah teks mentah butang
    // trip-detail (tergabung tanpa ruang — cth "...KULFlight Departure21
    // Sep 2026...") — hanya fallback bila pakej tak berjaya di-resolve.
    state.package_label = (selectedPackage && selectedPackage.package_type)
      || _cart.package_label
      || "";
    // MULTI-COMPANY: currency billing = currency native PAKEJ TERPILIH
    // (selectedPackage mendahului cart — sama-alin bila fallback currency
    // terpakai). Cart lama mungkin tiada nilai ini — syncBillingCurrency()
    // turut selaraskan kemudian.
    state.package_currency = (selectedPackage && selectedPackage.currency)
      || _cart.package_currency
      || state.company_currency
      || "MYR";
    state.package_symbol = (selectedPackage && (selectedPackage.currency_symbol || selectedPackage.currency))
      || _cart.package_currency_symbol
      || state.company_symbol
      || "RM";


    var _allTds = (typeof trip_group_dateS !== "undefined" && trip_group_dateS)
      ? (trip_group_dateS[state.trip_master] || []) : [];
    var _td = _allTds.find(function(g) { return g.name === state.trip_group_date; });
    if (_td) {
      state.group_name = _td.trip_group_name || (fmtDate(_td.departure_date) + ' – ' + fmtDate(_td.return_date));
    }

    // MULTI-COMPANY: pastikan currency billing konsisten dengan
    // selectedPackage muktamad (cart lama / fallback), kemudian refresh
    // payment settings yang bergantung pada currency billing.
    syncBillingCurrency();
    if (typeof renderPaymentSettingsUI === "function") renderPaymentSettingsUI();

    // Event GA4 begin_checkout — wizard bermula dengan cart dari page trip
    // (entry segar selepas add_to_cart; restore Back dari checkout tak
    // melalui laluan ni). Per-site, no-op bila GA off.
    try {
      if (window.RCGA && RCGA.enabled()) {
        var _gaBcItem = RCGA.item(
          state.is_cruise_trip ? "cruise" : "tour",
          state.trip_master,
          state.trip_name
        );
        if (state.package_label) _gaBcItem.item_variant = state.package_label;
        RCGA.event("begin_checkout", {
          currency: RCGA.currency(),
          items: [_gaBcItem],
        });
      }
    } catch (_gaErr) { /* analytics tak boleh ganggu wizard */ }

    if (typeof renderPaymentSettingsUI === "function") renderPaymentSettingsUI();
    // booknow starts at Step 1 (Rooms) — no Step 0 (date selection removed)
    loadCabins().then(function() { showStep(1); maybeApplySessionEmail(); });
  } else {
    // Tiada cart — redirect ke trips listing
    window.location.href = "/trips";
  }
}
// ─── STEP 1: ROOMS & PAX ──────────────────────────────────
var roomSeq = 0;
// Array KONGSI untuk refreshButtons() SEMUA stepper (SEMUA room). Reset di
// renderRooms() sebelum rebuild, supaya bila mana-mana counter berubah,
// refreshAll() refresh SEMUA stepper — perlu untuk had PERINGKAT TRIP
// (groupCapFor → state.group_seats_left) yang bergantung pada jumlah guest
// SEMUA room, bukan satu room sahaja.
var allStepperRefreshers = [];

async function loadCabins() {
  showLoading("Loading room options...");
  // Pertahanan terakhir sebelum API: pastikan nama pakej masih sah dalam
  // katalog semasa (restoreWizard/cart path dah resolve, tapi snapshot
  // lama atau perubahan data server boleh tinggalkan nilai basi).
  resolveTripPackageName();
  try {
    const data = await apiCall(
      "travel_booking.api.booking.get_booking_details",
      { trip_group_date: state.trip_group_date, trip_package: state.trip_package },
      true  // GET
    );

    state.cabins = data.cabins;
    // is_cruise_trip: penentu model harga/kapasiti — cruise=slot (Main Guest/
    // Extra Bed/Infant), non-cruise=umur (Adult/Children/Infant).
    state.is_cruise_trip = !!(data.trip && data.trip.is_a_cruise_trip);
    // Sync baki kapasiti trip (seats_left) untuk limiter groupCapFor() di
    // stage 2 — null = unlimited (max_participants = 0). Dipanggil di sini
    // (loadCabins) supaya kedua-dua flow — restoreWizard — dapat
    // nilai terkini tanpa duplikasi.
    syncGroupSeatsLeft();
    state.rooms  = [];

    // Load price category labels dari Travel Settings (dynamic, bukan hardcoded)
    // Mesti selepas state.is_cruise_trip ditetapkan supaya API tahu nak
    // return labels untuk cruise atau non-cruise.
    await loadPriceLabels();

    // Update banner info - dengan null checks (elemen mungkin tak wujud semasa init)
    var bannerNameEl = document.getElementById("bnwBannerTripName");
    if (bannerNameEl && data.trip) bannerNameEl.textContent = data.trip.trip_name;

    // ── Hero cover — gambar cover trip sebagai background banner.
    // Trip tak berubah sepanjang wizard → apply sekali ke SEMUA banner
    // (Step 1-4) melalui CSS var --bnw-hero-img; gradient gelap di CSS
    // kekal melindungi kebolehbacaan teks di atas gambar.
    var _heroImg = (data.trip && data.trip.trip_image) || "/assets/travel_booking/img/defaultaroya.jpg";
    ["", "2", "3", "4"].forEach(function(_sfx) {
      var _bEl = document.getElementById("bnwTripBanner" + _sfx);
      if (_bEl) _bEl.style.setProperty("--bnw-hero-img", 'url("' + _heroImg + '")');
    });

    // ── Papar maklumat dari SELECTED TRIP GROUP DATE (②) ──
    // Gunakan state.trip_group_date (dari cart) untuk lookup Trip Group Date info.
    // Ini adalah group date yang USER PILIH dari dropdown di trip.html.
    var _selectedTgd = null;
    if (trip_group_dateS && trip_group_dateS[state.trip_master]) {
      _selectedTgd = trip_group_dateS[state.trip_master].find(function(g) {
        return g.name === state.trip_group_date;
      }) || null;
    }

    // Group Name (SKU format — full name dari Trip Group Date doctype).
    // Format "Group: <trip_group_name>" SAHAJA — sama dengan banner Step 2-4
    // (_updateBannerCore) supaya banner konsisten merentasi wizard. Dahulu
    // Step 1 prepend kod TGD ("RT2606 / ...") yang Steps 2-4 tak papar.
    var bannerGroupEl = document.getElementById("bnwBannerGroupName");
    if (bannerGroupEl) {
      var _groupName = (_selectedTgd && _selectedTgd.trip_group_name) || (data.trip_group_date && data.trip_group_date.trip_group_name) || "";
      bannerGroupEl.textContent = "Group: " + _groupName;
    }

    // ── Fly From note (outside badge, small text) ──
    // Source: selectedPackage.flight (airport code, e.g. "SIN") dan
    // selectedPackage.flight_label (full name, e.g. "Singapore Changi Airport")
    // Data ni dah ada dalam TRIP_PACKAGES dari trip_catalog.py / pricing.js
    var _pkgType = (selectedPackage && selectedPackage.package_type) || "";
    var _isCruiseOnly = _pkgType === "Cruise Only";
    var _isGroundOnly = _pkgType === "Ground Only";
    var _hasFlightComponent = !_isCruiseOnly && !_isGroundOnly;  // Cruise + Flight, etc.

    var _flightCode = (typeof selectedPackage !== "undefined" && selectedPackage && selectedPackage.flight) || "";
    var _flightLabel = (typeof selectedPackage !== "undefined" && selectedPackage && selectedPackage.flight_label) || "";

    var bannerTypeEl = document.getElementById("bnwBannerTripType");
    // Priority: selectedPackage.package_type > state.package_label (dari cart)
    var _badgeText = "";
    if (typeof selectedPackage !== "undefined" && selectedPackage && selectedPackage.package_type) {
      _badgeText = selectedPackage.package_type;
    } else if (state.package_label) {
      _badgeText = state.package_label;
    }
    if (bannerTypeEl) bannerTypeEl.textContent = badgeShort(_badgeText);

    // Fly From note — papar di luar/bawah badge, kecuali kalau tiada flight info
    // (Cruise Only / Ground Only — package tanpa komponen flight)
    var flyFromEl = document.getElementById("bnwBannerFlyFrom");
    if (flyFromEl) {
      if (_flightCode && _hasFlightComponent) {
        flyFromEl.textContent = "Fly from " + _flightCode;
        flyFromEl.style.display = "";
      } else {
        flyFromEl.textContent = "";
        flyFromEl.style.display = "none";
      }
    }

    // ── Date Info: Separate lines for Departure & Sailing ──
    // Semua tarikh dari SELECTED TRIP GROUP DATE (user's choice), bukan dari package
    var _depText = "", _sailText = "", _departFromText = "", _embarkText = "";

    // Departure/Return dates — papar kecuali Cruise Only (cruise only ada Sailing sahaja)
    // ✈️ emoji HANYA kalau ada flight component (Cruise + Flight, Fly Package, dsb)
    // Ground Only papar tarikh, tapi tanpa emoji
    if (_selectedTgd && !_isCruiseOnly) {
      if (_selectedTgd.departure_date) {
        var _depEmoji = _hasFlightComponent ? " ✈️ " : "";
        _depText = "Departure: " + fmtDate(_selectedTgd.departure_date) +
          (_selectedTgd.return_date ? " – " + fmtDate(_selectedTgd.return_date) : "") + _depEmoji;
      }
    }

    // Departure From: Airport Name (between departure date & sailing date)
    // Papar hanya kalau ada flight component + ada airport info.
    // Label "Departure From:" — sama dengan banner Step 4 (showConfirmation).
    if (_hasFlightComponent && _flightLabel) {
      _departFromText = "Departure From: " + _flightLabel;
    }

    // Sailing dates untuk cruise trips
    // Dari _selectedTgd (Trip Group Date yang user pilih)
    if (state.is_cruise_trip && _selectedTgd) {
      if (_selectedTgd.sailing_start) {
        _sailText = "Sailing: " + fmtDate(_selectedTgd.sailing_start) + " – " + fmtDate(_selectedTgd.sailing_end) + " ⛵";
      }
    }

    // Embarkation / Disembarkation Port — dipapar selepas Sailing (cruise).
    // Format: "Embarkation: {embark} – {disembark}". Sumber: _selectedTgd
    // (pageData trip_group_dates, dari get_ready_bundle trip_catalog.py).
    if (state.is_cruise_trip && _selectedTgd && _selectedTgd.embarkation_port) {
      _embarkText = "Embarkation: " + formatPortRange(_selectedTgd.embarkation_port, _selectedTgd.disembarkation_port);
    }

    // Helper function untuk update semua banner instances (Step 1-4)
    function _updateBannerDates(suffix) {
      var depEl = document.getElementById("bnwBannerDeparture" + (suffix || ""));
      var departFromEl = document.getElementById("bnwBannerDepartFrom" + (suffix || ""));
      var sailEl = document.getElementById("bnwBannerSailing" + (suffix || ""));
      var embarkEl = document.getElementById("bnwBannerEmbarkation" + (suffix || ""));
      var flyFromEl = document.getElementById("bnwBannerFlyFrom" + (suffix || ""));
      if (depEl) { depEl.textContent = _depText; depEl.style.display = _depText ? "" : "none"; }
      if (departFromEl) { departFromEl.textContent = _departFromText; departFromEl.style.display = _departFromText ? "" : "none"; }
      if (sailEl) { sailEl.textContent = _sailText; sailEl.style.display = _sailText ? "" : "none"; }
      if (embarkEl) { embarkEl.textContent = _embarkText; embarkEl.style.display = _embarkText ? "" : "none"; }
      // Fly From note — same logic for all banners
      if (flyFromEl) {
        if (_flightCode && _hasFlightComponent) {
          flyFromEl.textContent = "Fly from " + _flightCode;
          flyFromEl.style.display = "";
        } else {
          flyFromEl.textContent = "";
          flyFromEl.style.display = "none";
        }
      }
    }

    // Update semua 4 banner instances
    _updateBannerDates("");    // Step 1
    _updateBannerDates("2");   // Step 2
    _updateBannerDates("3");   // Step 3
    _updateBannerDates("4");   // Step 4


    var bannerName2El = document.getElementById("bnwBannerTripName2");
    if (bannerName2El && data.trip) bannerName2El.textContent = data.trip.trip_name;

    // Update Steps 2-4 banners (Trip Name, Group, Badge, Fly From)
    function _updateBannerCore(suffix) {
      var nameEl = document.getElementById("bnwBannerTripName" + suffix);
      var groupEl = document.getElementById("bnwBannerSummary" + suffix);
      var badgeEl = document.getElementById("bnwBannerTripType" + suffix);
      var flyFromEl = document.getElementById("bnwBannerFlyFrom" + suffix);
      if (nameEl && data.trip) nameEl.textContent = data.trip.trip_name;

      // Display trip_group_name sepenuhnya (SKU format — jangan modify)
      if (groupEl && data.trip_group_date) {
        var _groupName2 = data.trip_group_date.trip_group_name || "";
        groupEl.textContent = "Group: " + _groupName2;
      }

      if (badgeEl) badgeEl.textContent = badgeShort(_badgeText);

      // Fly From note for Steps 2-4
      if (flyFromEl) {
        if (_flightCode && _hasFlightComponent) {
          flyFromEl.textContent = "Fly from " + _flightCode;
          flyFromEl.style.display = "";
        } else {
          flyFromEl.textContent = "";
          flyFromEl.style.display = "none";
        }
      }
    }
    _updateBannerCore("2");  // Step 2 (Billing)
    _updateBannerCore("3");  // Step 3 (Payment)
    _updateBannerCore("4");  // Step 4 (Confirmation)

    initRooms();
  } catch(e) {
    // Hanya alert untuk API/network error, bukan DOM error
    if (e.message && !e.message.includes("null")) {
      alert("Failed to load room data. Please try again.\n" + e.message);
    }
  }
  hideLoading();
}

function availableCabins() {
  return state.cabins.filter(function(c) { return c.is_available; });
}

// Ekstrak YouTube video ID dari pelbagai format URL
// (watch?v=, youtu.be/, /embed/, /shorts/, /v/). Pulangkan null kalau
// bukan link YouTube sah — digunakan untuk tentukan sama ada gambar
// cabin dipaparkan sebagai POSTER video (click-to-play) atau statik.
function parseYouTubeId(url) {
  if (!url) return null;
  var m = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|shorts\/|v\/))([\w-]{11})/);
  if (m) return m[1];
  try {
    var u = new URL(url);
    if (u.hostname.indexOf("youtube.com") !== -1) {
      var v = u.searchParams.get("v");
      if (v) return v;
    }
  } catch (e) {}
  return null;
}

// Badge package type: cuma 2 perkataan pertama, UPPERCASE.
// cth "Cruise + Flight" → "CRUISE + FLIGHT", "Cruise Only" → "CRUISE ONLY".
// "+" dikira sebagai penyambung, bukan perkataan — kalau tidak,
// "Cruise + Flight" terpotong kepada "CRUISE +" (Flight hilang).
// Jika package_type masa depan lebih panjang (cth "Cruise + Flight Premium"),
// masih potong ke 2 perkataan pertama sahaja.
function badgeShort(label) {
  if (!label) return "";
  var s = String(label).trim();
  var hasPlus = /\s\+\s/.test(s);
  var words = s.split(/\s+/).filter(function (w) { return w !== "+"; });
  return words.slice(0, 2).join(hasPlus ? " + " : " ").toUpperCase();
}

// Gabungkan embarkation & disembarkation port: kalau sama, papar satu sahaja
// (cth. "Agra" bukan "Agra – Agra"); kalau berbeza, "Agra – Belgrade".
function formatPortRange(emb, disb) {
  emb = (emb || "").trim();
  disb = (disb || "").trim();
  if (!emb && !disb) return "";
  if (emb && disb && emb.toLowerCase() === disb.toLowerCase()) return emb;
  if (emb && disb) return emb + " – " + disb;
  return emb || disb;
}

function cabinByCategory(room_category) {
  return state.cabins.find(function(x) { return x.room_category === room_category; });
}

// Cermin EXACT logic backend _price_selection() (booking.py) — model SLOT
// (posisi bilik), bukan kategori umur:
//   main_guests == 1  -> price_adult_single
//   main_guests >= 2  -> price_adult x setiap org
//   extra_beds        -> price_upperberth x setiap org
//   infants           -> price_infant x setiap org (harga SEBENAR dari
//                        pakej, bukan percuma), tak masuk capacity bilik
function priceRoomSelection(pricing, mainGuests, extraBeds, infants, isCruise) {
  var mg  = Number(mainGuests) || 0;
  var eb   = Number(extraBeds)  || 0;
  var inf  = Number(infants)    || 0;
  var total = 0;

  // isCruise tak dihantar (caller lama) -> ambil dari state.is_cruise_trip
  // (sumber: data.trip.is_a_cruise_trip dari get_booking_details).
  if (isCruise === undefined) isCruise = state.is_cruise_trip;

  if (isCruise) {
    // Cruise: model SLOT — single occupancy (price_adult_single) atau twin
    // (price_adult x mg) + upper berth (price_upperberth).
    if (mg === 1) {
      total += Number(pricing.price_adult_single || 0);
    } else if (mg >= 2) {
      total += Number(pricing.price_adult || 0) * mg;
    }
    total += Number(pricing.price_upperberth || 0) * eb;
  } else {
    // Non-cruise: model UMUR — flat per pax (tiada single supplement).
    total += Number(pricing.price_adult || 0) * mg;
    total += Number(pricing.price_children || 0) * eb;
  }
  total += Number(pricing.price_infant || 0) * inf;
  return total;
}

// ── Travel Price Rule (promosi price slash) ──────────────────
// pricing cabin dari get_booking_details dah HARGA PROMO (harga jualan
// sebenar — priceRoomSelection/calcGrandTotal terus betul tanpa ubah).
// original_pricing (jika ada) ialah harga asal — helper bawah bina
// paparan strikethrough + jumlah jimat untuk baris promo Payment Summary.

// Teks kadar stepper: harga promo + strikethrough harga asal.
function rateWithSlash(current, original) {
  var c = Number(current) || 0;
  var s = fmt(c) + "/pax";
  var o = Number(original) || 0;
  if (o > c) s += ' <s class="bnw-price-was">' + fmt(o) + "</s>";
  return s;
}

// Jumlah jimat promosi atas pilihan bilik semasa (asal − promo).
function promoTotalSaved() {
  var saved = 0;
  state.rooms.forEach(function(r) {
    if ((r.main_guests + r.extra_beds + r.infants) === 0) return;
    var c = cabinByCategory(r.room_category);
    if (!c || !c.original_pricing) return;
    saved += priceRoomSelection(c.original_pricing, r.main_guests, r.extra_beds, r.infants)
           - priceRoomSelection(c.pricing, r.main_guests, r.extra_beds, r.infants);
  });
  return Math.round(saved * 100) / 100;
}

// Label rule dominan dari kabin terpilih (baris promo Step 3).
function promoDominantLabel() {
  var label = "";
  state.rooms.some(function(r) {
    var c = cabinByCategory(r.room_category);
    if (c && c.price_rule && c.price_rule.label) { label = c.price_rule.label; return true; }
    return false;
  });
  return label;
}

function refreshPromoDiscountRow() {
  var row = document.getElementById("bnwPromoDiscountRow");
  if (!row) return;
  var saved = promoTotalSaved();
  if (saved > 0) {
    var lbl = document.getElementById("bnwPromoDiscountLabel");
    var amt = document.getElementById("bnwPromoDiscountAmt");
    if (lbl) lbl.textContent = promoDominantLabel() || "Promo";
    if (amt) amt.textContent = "-" + fmt(saved);
    row.style.display = "flex";
  } else {
    row.style.display = "none";
  }
}

function initRooms() {
  state.rooms = [];
  roomSeq = 0;
  if (availableCabins().length) addRoom();
  else renderRooms();
}

// Had maksimum cabin per booking — dari Travel Settings melalui pageData
// (www/booknow.py → get_max_cabins()). 0 = TANPA HAD. Backend
// (confirm_booking → _validate_selection_capacity) menyemak semula had
// yang sama — nilai di sini untuk UX sahaja (disable butang + alert).
var MAX_CABINS_PER_BOOKING = Number(_data.max_cabins);
if (!isFinite(MAX_CABINS_PER_BOOKING) || MAX_CABINS_PER_BOOKING < 0) {
  MAX_CABINS_PER_BOOKING = 0; // pageData tiada/rosak → anggap unlimited (selari backend)
}

function addRoom() {
  var avail = availableCabins();
  if (!avail.length) return;
  if (MAX_CABINS_PER_BOOKING && state.rooms.length >= MAX_CABINS_PER_BOOKING) {
    alert("Maximum " + MAX_CABINS_PER_BOOKING + " rooms allowed per booking. Please contact us directly for larger reservations.");
    return;
  }
  // Collapse cabin sedia ada supaya customer fokus isi cabin baharu.
  state.rooms.forEach(function(r) { r.open = false; });
  // Non-cruise: kalau hanya 1 jenis bilik (pricing) tersenarai, auto-pilih
  // terus — customer tak perlu buka dropdown "Select rooming type".
  var _autoCat = (!state.is_cruise_trip && avail.length === 1) ? avail[0].room_category : "";
  state.rooms.push({
    uid:          ++roomSeq,
    room_category: _autoCat,
    main_guests:  0,
    extra_beds:   0,
    infants:      0,
    open:         true,
  });
  renderRooms();
}

function removeRoom(uid) {
  state.rooms = state.rooms.filter(function(r) { return r.uid !== uid; });
  renderRooms();
}

function renderRooms() {
  var list  = document.getElementById("bnwRoomList");
  list.innerHTML = "";
  var avail = availableCabins();

  // Reset array stepper kongsi — stepper dibina semula oleh forEach di bawah
  // dan akan mendaftar refreshButtons() masing-masing semula (rujuk mkStepper).
  allStepperRefreshers.length = 0;

  state.rooms.forEach(function(room, idx) {
    var card = document.createElement("div");
    card.className = "bnw-cabin-card";
    var isOpen = room.open !== false; // default terbuka kalau belum ditetapkan

    // Head: chevron + title (+ ringkasan bila collapsed) + remove.
    // Klik mana-mana bahagian head (kecuali butang Remove) toggle collapse.
    var head = document.createElement("div");
    head.className = "bnw-cabin-header";
    head.addEventListener("click", function(e) {
      if (e.target.closest(".bnw-cabin-remove")) return;
      room.open = !isOpen;
      renderRooms();
    });

    var headLeft = document.createElement("div");
    headLeft.className = "bnw-header-left";

    var chev = document.createElement("i");
    chev.className = "ti ti-chevron-down rc-room__chev" + (isOpen ? " rc-room__chev--open" : "");
    headLeft.appendChild(chev);

    var title = document.createElement("span");
    title.className = "bnw-cabin-type";
    title.textContent = "Room " + (idx + 1);
    headLeft.appendChild(title);

    var c = cabinByCategory(room.room_category);
    if (!isOpen) {
      var pax      = room.main_guests + room.extra_beds + room.infants;
      var subtotal = c ? priceRoomSelection(c.pricing, room.main_guests, room.extra_beds, room.infants) : 0;
      var summary  = document.createElement("span");
      summary.className = "bnw-cabin-summary";
      // summary.textContent = "\u00b7 " + (room.room_category || "No room selected") + " \u00b7 " + pax + " pax \u00b7 " + fmt(subtotal);
      summary.textContent = "\u00b7 " + (room.room_category || "No room selected") + " \u00b7 " + pax + " pax";
      headLeft.appendChild(summary);
    }
    head.appendChild(headLeft);

    var rm = document.createElement("button");
    rm.className = "bnw-cabin-remove";
    rm.type = "button";
    rm.textContent = "Remove";
    rm.addEventListener("click", function(e) { e.stopPropagation(); removeRoom(room.uid); });
    head.appendChild(rm);

    card.appendChild(head);

    if (isOpen) {

      // ── Cabin Type — BUTANG pembuka MODAL PICKER ──
      // Dahulu <select> dropdown; kini butang yang membuka modal popup
      // senarai kabin (info ringkas + media slide + filter room type).
      // Lepas kabin dipilih: butang ni papar NAMA KABIN TERPILIH +
      // KAPASITI sahaja (rujuk keputusan produk 2026-09-13) — media &
      // deskripsi penuh tinggal dalam modal.
      var typeField = document.createElement("div");
      typeField.className = "bnw-field";

      var typeLbl = document.createElement("label");
      typeLbl.className = "bnw-label";
      typeLbl.textContent = "Select Rooming Type";
      typeField.appendChild(typeLbl);

      var trigger = document.createElement("button");
      trigger.type = "button";
      trigger.className = "bnw-cabin-trigger";
      trigger.addEventListener("click", function() {
        openCabinPickerModal(room);
      });

      if (c) {
        trigger.classList.add("bnw-cabin-trigger--selected");
        // Info kabin terpilih di kad bilik: thumbnail + NAMA KABIN +
        // KAPASITI (explicit label) — keputusan produk 2026-09-13.
        if (c.room_image) {
          var tThumb = document.createElement("img");
          tThumb.className = "bnw-cabin-trigger-thumb";
          tThumb.src = c.room_image;
          tThumb.alt = c.room_name || c.room_category || "Room";
          tThumb.loading = "lazy";
          trigger.appendChild(tThumb);
        }
        var tText = document.createElement("span");
        tText.className = "bnw-cabin-trigger-text";
        var tMain = document.createElement("span");
        tMain.className = "bnw-cabin-trigger-main";
        tMain.textContent = c.room_name || c.room_category;
        var tSub = document.createElement("span");
        tSub.className = "bnw-cabin-trigger-sub";
        tSub.innerHTML = '<i class="ti ti-users-group"></i> Capacity: ' + capacityLabel(c);
        tText.appendChild(tMain);
        tText.appendChild(tSub);
        trigger.appendChild(tText);
        var tChange = document.createElement("span");
        tChange.className = "bnw-cabin-trigger-change";
        tChange.innerHTML = '<i class="ti ti-repeat"></i> Change';
        trigger.appendChild(tChange);
      } else {
        var tPh = document.createElement("span");
        tPh.className = "bnw-cabin-trigger-placeholder";
        tPh.textContent = " Select rooming type ";
        trigger.appendChild(tPh);
        var tChev = document.createElement("i");
        tChev.className = "ti ti-chevron-down bnw-cabin-trigger-chev";
        trigger.appendChild(tChev);
      }
      typeField.appendChild(trigger);

      // (Media & deskripsi penuh kabin DAH DIPINDAH ke dalam modal picker —
      // openCabinPickerModal(). Kad di sini cuma papar kabin terpilih +
      // kapasiti ikut keputusan produk 2026-09-13.)

      // Vertical counter list: Main Guest / Extra Bed / Infant. Had setiap
      // counter dikira SEMULA secara dinamik dalam mkStepper()'s capFor()
      // (Extra Bed & Infant kini berkongsi baki capacity yang sama), jadi
      // parameter 'max' di sini cuma placeholder — nilai sebenar diambil
      // terus dari cabinByCategory() semasa setiap render.
      var capacity = c ? (c.capacity || 0) : 0;
      var pricing  = c ? c.pricing : {};
      // Harga asal (pra-promosi) — untuk strikethrough Travel Price Rule.
      var origPricing = c ? (c.original_pricing || null) : null;

      // Steppers harga (Main Guest / Extra Bed / Infant) HANYA dibina &
      // dipapar bila cabin type DAH dipilih — selagi placeholder
      // "Select rooming type" dipapar, tiada harga untuk dipilih. Bila bilik
      // dipilih, selectCabinFromPicker() panggil renderRooms() semula jadi
      // steppers muncul serta-merta.
      var counters = null;
      if (c) {
        counters = document.createElement("div");
        counters.className = "bnw-steppers";

        // Extra Bed & Infant berkongsi kapasiti (capFor() masing-masing
        // bergantung pada nilai counter SATU LAGI — rujuk capFor() dalam
        // mkStepper()) — array ni kumpul refreshButtons() SETIAP stepper
        // untuk room ni, supaya bila SALAH SATU counter berubah, kita boleh
        // refresh SEMUA stepper (bukan cuma yang diklik). Sebelum ni, setiap
        // stepper cuma refresh dirinya sendiri — punca bug: butang "+" Extra
        // Bed kekal disabled selepas Infant dikurangkan (walhal kapasiti dah
        // terbuka semula), sebab tiada apa trigger refresh Extra Bed punya
        // capFor() semula bila Infant yang berubah.
        var stepperRefreshers = allStepperRefreshers;  // kongsi array global (semua room)


        if (state.is_cruise_trip) {
          counters.appendChild(mkStepper(room, "main_guests", getPriceLabel("price_adult"), capacity, function() {
            if(!pricing.price_adult ){ pricing.price_adult = 0; }
            return room.main_guests === 1
              ? rateWithSlash(pricing.price_adult_single, origPricing && origPricing.price_adult_single)
              : rateWithSlash(pricing.price_adult, origPricing && origPricing.price_adult);
          }, stepperRefreshers, getPriceNote("price_adult")));

          // Extra Bed (price_upperberth) — HANYA bila cabin ada slot katil
          // tambah, iaitu max_capacity > capacity. Bila capacity ===
          // max_capacity (cth Interior 2/2), tiada upper berth fizikal —
          // capFor() extra bed memang pulangkan 0 sentiasa, jadi stepper
          // lama cuma butang mati; sembunyikan sahaja. max_capacity === 0
          // (eksplisit) → UNLIMITED/overbooking dibenarkan → kekal papar.
          var _unlimitedMax = !!(c && c.max_capacity === 0);
          var _hasUpperBerth = !c || _unlimitedMax ||
            ((c.max_capacity || 0) > (c.capacity || 0));
          if (_hasUpperBerth) {
            counters.appendChild(mkStepper(room, "extra_beds", getPriceLabel("price_upperberth"), 0, function() {
              if(!pricing.price_upperberth ){ pricing.price_upperberth = 0; }
              return rateWithSlash(pricing.price_upperberth, origPricing && origPricing.price_upperberth);
            }, stepperRefreshers, getPriceNote("price_upperberth")));
          } else if (room.extra_beds) {
            // Cabin ditukar ke jenis tanpa upper berth — buang nilai lama
            // supaya harga & payload tak bawa extra bed fantom.
            room.extra_beds = 0;
          }
        } else {
          // Non-cruise (model UMUR): Adult (price_adult) + Children (price_children).
          counters.appendChild(mkStepper(room, "main_guests", getPriceLabel("price_adult"), capacity, function() {
            if(!pricing.price_adult ){ pricing.price_adult = 0; }
            return rateWithSlash(pricing.price_adult, origPricing && origPricing.price_adult);
          }, stepperRefreshers, getPriceNote("price_adult")));

          counters.appendChild(mkStepper(room, "extra_beds", getPriceLabel("price_children"), 0, function() {
            if(!pricing.price_children ){ pricing.price_children = 0; }
            return rateWithSlash(pricing.price_children, origPricing && origPricing.price_children);
          }, stepperRefreshers, getPriceNote("price_children")));
        }

        counters.appendChild(mkStepper(room, "infants", getPriceLabel("price_infant"), 0, function() {
          if(!pricing.price_infant ){ pricing.price_infant = 0; }
          return rateWithSlash(pricing.price_infant, origPricing && origPricing.price_infant);
        }, stepperRefreshers, getPriceNote("price_infant")));
      }

      card.appendChild(typeField);
      if (counters) card.appendChild(counters);
      // Room privacy — cabin cruise betul-betul SOLO sahaja (total penghuni
      // main_guests + extra_beds + infants = 1). Diletakkan di BAWAH kad
      // selepas counters: flow pilih kabin → set tetamu → baru soalan
      // sharing muncul; kad >1 orang kekal bersih. Harga tak berubah
      // (kekal price_adult_single masa checkout) — checkbox ni rekod janji
      // operasi: padankan roommate → refund lebihan nanti.
      var showPrivacy = state.is_cruise_trip && room.room_category &&
        (room.main_guests + room.extra_beds + room.infants) === 1;
      if (!showPrivacy && room.room_privacy) {
        // pax naik 1→2 — pilihan tak relevan lagi, buang nilai lama supaya
        // payload tak hantar data basi.
        room.room_privacy = "";
      }
      if (showPrivacy) {
        var privacyBlock = buildPrivacyBlock(room);
        card.appendChild(privacyBlock);
        // Extra Bed & Infant stepper TAK rebuild kad (flicker-free, rujuk
        // refreshAll() dalam mkStepper()) — tanpa refresher ni blok akan
        // "terlekat" bila user tambah tetamu selepas tick. Daftar semakan
        // ke array kongsi: buang blok + kosongkan nilai bila bukan solo
        // lagi, papar semula (checkbox unchecked) bila solo semula.
        stepperRefreshers.push(function() {
          var solo = state.is_cruise_trip && room.room_category &&
            (room.main_guests + room.extra_beds + room.infants) === 1;
          if (!solo) {
            room.room_privacy = "";
            if (privacyBlock.parentNode) privacyBlock.parentNode.removeChild(privacyBlock);
          } else if (!privacyBlock.parentNode) {
            var cb = privacyBlock.querySelector("input[type=checkbox]");
            if (cb) cb.checked = room.room_privacy === "Open Sharing";
            card.appendChild(privacyBlock);
          }
        });
      }
    }

    list.appendChild(card);
  });

  // Disable "Add another room" secara VISUAL bila dah cecah had maksimum
  // — elak customer klik berulang tanpa tahu kenapa tak jadi apa-apa
  // (sebelum ni cuma block senyap dalam addRoom(), tiada isyarat visual).
  // 0 = unlimited (Travel Settings) → butang tak pernah disabled.
  var addRoomBtnEl = document.getElementById("bnwAddRoomBtn");
  if (addRoomBtnEl) {
    var atMax = !!MAX_CABINS_PER_BOOKING && state.rooms.length >= MAX_CABINS_PER_BOOKING;
    addRoomBtnEl.disabled = atMax;
    addRoomBtnEl.title    = atMax
      ? "Maximum " + MAX_CABINS_PER_BOOKING + " rooms per booking"
      : "";
  }

  updateTotals();
}

// Room Privacy — checkbox MINIMAL untuk cabin cruise SOLO (guard total
// penghuni 1 orang ada dalam renderRooms()). Checked = "Open Sharing"
// (minta kami padankan roommate sejantina); unchecked/kosong = "Private"
// (default, konsisten behavior lama — nilai hantaran ke backend tak berubah).
function buildPrivacyBlock(room) {
  var wrap = document.createElement("div");
  wrap.className = "bnw-privacy";

  var lbl = document.createElement("label");
  lbl.className = "bnw-privacy-check";

  var input = document.createElement("input");
  input.type = "checkbox";
  input.checked = room.room_privacy === "Open Sharing";
  input.addEventListener("change", function() {
    room.room_privacy = this.checked ? "Open Sharing" : "";
    saveState();
    // Refresh summary serta-merta — baris "Room Privacy" dalam Payment
    // Summary tak akan dikemaskini sampai stepper seterusnya diklik.
    if (typeof updateTotals === "function") updateTotals();
  });

  var text = document.createElement("span");
  text.className = "bnw-privacy-text";
  text.textContent = "Find me a roommate";

  lbl.appendChild(input);
  lbl.appendChild(text);
  wrap.appendChild(lbl);

  // Hint ringkas ganti nota panjang lama — polisi tak berubah: refund
  // lebihan bila roommate dipadankan; kalau bawa passenger sendiri,
  // lebihan jadi kredit (tambah traveller dari portal kemudian).
  var hint = document.createElement("small");
  hint.className = "bnw-privacy-hint";
  hint.textContent = "We may try to match a same-gender roommate with you — " +
    "if a match is found, the single-occupancy difference will be refunded.";
  wrap.appendChild(hint);

  return wrap;
}

// ═════════════════════════════════════════════════════════
// ROOM PICKER MODAL — pengganti dropdown "Select Rooming Type".
// Modal popup yang senaraikan semua kabin available dengan INFO RINGKAS
// (nama, deskripsi, kapasiti, harga asas) + MEDIA: slider GAMBAR sahaja
// (cover room_profile dahulu, diikuti gallery) — video bilik dibuka
// melalui butang mini play (fullscreen) sebelah "Select This Room".
// SEARCH BOX carian nama & FILTER chips room_type di bahagian AWAL
// modal. Lepas kabin dipilih: modal tertutup & renderRooms() papar
// kabin terpilih + kapasiti sahaja (keputusan produk 2026-09-13).
// ═════════════════════════════════════════════════════════
var _cabinPickerRoomUid = null;  // room.uid yang sedang membuka picker
var _cabinPickerFilter  = "";    // room_type terfilter ("" = semua)
var _cabinPickerSearch  = "";    // carian nama kabin ("" = semua; lowercase)

// Label kapasiti kabin — format SAMA dengan option dropdown lama:
// "2 Pax" bila capacity == max_capacity, "2-4 Pax" bila berbeza;
// capacity sahaja bila max_capacity <= 0 (unlimited).
function capacityLabel(cab) {
  if (!cab) return "";
  if (!cab.max_capacity || cab.max_capacity <= 0) return cab.capacity + " Pax";
  return (cab.capacity === cab.max_capacity)
    ? cab.capacity + " Pax"
    : cab.capacity + "-" + cab.max_capacity + " Pax";
}

function openCabinPickerModal(room) {
  _cabinPickerRoomUid = room ? room.uid : null;
  _cabinPickerFilter  = "";  // reset filter setiap kali buka
  _cabinPickerSearch  = "";  // reset carian nama setiap kali buka

  var old = document.getElementById("bnwCabinPickerOverlay");
  if (old) old.remove();

  var overlay = document.createElement("div");
  overlay.id = "bnwCabinPickerOverlay";
  overlay.className = "bnw-cpick-overlay";

  var dialog = document.createElement("div");
  dialog.className = "bnw-cpick";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  // ── Head: tajuk + butang close ──
  var head = document.createElement("div");
  head.className = "bnw-cpick-head";
  var heading = document.createElement("div");
  heading.className = "bnw-cpick-heading";
  var h3 = document.createElement("h3");
  h3.className = "bnw-cpick-title";
  h3.textContent = "Choose Your Room";
  var sub = document.createElement("p");
  sub.className = "bnw-cpick-sub";
  sub.textContent = state.is_cruise_trip
    ? "Browse photos & videos, then select a room"
    : "Browse options, then select a room type";
  heading.appendChild(h3);
  heading.appendChild(sub);
  head.appendChild(heading);

  var closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bnw-cpick-close";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.innerHTML = '<i class="ti ti-x"></i>';
  closeBtn.addEventListener("click", closeCabinPickerModal);
  head.appendChild(closeBtn);
  dialog.appendChild(head);

  // ── Search box — cari kabin ikut NAMA (room_name / room_category).
  // Digabung dengan filter chips room_type: kedua-dua syarat mesti padan.
  // Input event rebuild senarai sahaja (renderCabinPickerList), bukan
  // keseluruhan dialog — fokus kekal dalam input semasa menaip.
  var search = document.createElement("div");
  search.className = "bnw-cpick-search";
  var searchIcon = document.createElement("i");
  searchIcon.className = "ti ti-search";
  var searchInput = document.createElement("input");
  searchInput.type = "text";
  searchInput.className = "bnw-cpick-search-input";
  searchInput.id = "bnwCabinPickerSearch";
  searchInput.placeholder = "Search room by name…";
  searchInput.setAttribute("autocomplete", "off");
  searchInput.addEventListener("input", function() {
    _cabinPickerSearch = searchInput.value.trim().toLowerCase();
    renderCabinPickerList();
  });
  search.appendChild(searchIcon);
  search.appendChild(searchInput);
  dialog.appendChild(search);

  // ── Filter chips ikut room_type — di AWAL section senarai kabin.
  // Hanya dipapar bila ada > 1 jenis room_type yang berbeza (kalau semua
  // kabin satu jenis, filter tak berguna — sembunyi).
  var avail = availableCabins();
  var types = [];
  avail.forEach(function(cab) {
    var rt = (cab.room_type || "").trim();
    if (rt && types.indexOf(rt) === -1) types.push(rt);
  });
  if (types.length > 1) {
    var filters = document.createElement("div");
    filters.className = "bnw-cpick-filters";
    ["All"].concat(types).forEach(function(t) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "bnw-cpick-chip" + (t === "All" ? " bnw-cpick-chip--active" : "");
      chip.textContent = t;
      chip.addEventListener("click", function() {
        _cabinPickerFilter = (t === "All") ? "" : t;
        filters.querySelectorAll(".bnw-cpick-chip").forEach(function(el) {
          el.classList.toggle("bnw-cpick-chip--active", el === chip);
        });
        renderCabinPickerList();
      });
      filters.appendChild(chip);
    });
    dialog.appendChild(filters);
  }

  // ── Body: senarai kabin (di-render oleh renderCabinPickerList) ──
  var list = document.createElement("div");
  list.className = "bnw-cpick-list";
  list.id = "bnwCabinPickerList";
  dialog.appendChild(list);

  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
  document.body.style.overflow = "hidden";  // lock scroll belakang modal

  // Klik kawasan gelap (di luar dialog) → tutup
  overlay.addEventListener("click", function(e) {
    if (e.target === overlay) closeCabinPickerModal();
  });

  renderCabinPickerList();
}

function closeCabinPickerModal() {
  var overlay = document.getElementById("bnwCabinPickerOverlay");
  if (overlay) overlay.remove();
  document.body.style.overflow = "";
  _cabinPickerRoomUid = null;
}

function currentPickerRoom() {
  return state.rooms.find(function(r) { return r.uid === _cabinPickerRoomUid; }) || null;
}

// Rebuild senarai kabin dalam modal — dipanggil bila filter ditukar.
function renderCabinPickerList() {
  var list = document.getElementById("bnwCabinPickerList");
  if (!list) return;
  list.innerHTML = "";

  var room = currentPickerRoom();
  var avail = availableCabins().filter(function(cab) {
    if (_cabinPickerFilter && (cab.room_type || "").trim() !== _cabinPickerFilter) return false;
    if (_cabinPickerSearch) {
      // Padan ikut nama paparan ATAU kod kategori — kedua-duanya dilihat
      // user sebagai "nama" bilik. Case-insensitive substring.
      var hay = ((cab.room_name || "") + " " + (cab.room_category || "")).toLowerCase();
      if (hay.indexOf(_cabinPickerSearch) === -1) return false;
    }
    return true;
  });

  if (!avail.length) {
    var empty = document.createElement("div");
    empty.className = "bnw-cpick-empty";
    // Papar teks asli yang user taip (bukan versi lowercase _cabinPickerSearch).
    var searchEl = document.getElementById("bnwCabinPickerSearch");
    var typed = searchEl ? searchEl.value.trim() : "";
    empty.textContent = typed
      ? 'No room matches "' + typed + '".'
      : "No room matches this filter.";
    list.appendChild(empty);
    return;
  }

  avail.forEach(function(cab) {
    var isSelected = !!(room && cab.room_category === room.room_category);

    var card = document.createElement("div");
    card.className = "bnw-cpick-card" + (isSelected ? " bnw-cpick-card--selected" : "");

    // ── Media slide (gambar + video) ──
    card.appendChild(buildCabinCarousel(cab));

    // ── Info ringkas ──
    var body = document.createElement("div");
    body.className = "bnw-cpick-body";

    var titleRow = document.createElement("div");
    titleRow.className = "bnw-cpick-title-row";
    var name = document.createElement("h4");
    name.className = "bnw-cpick-name";
    name.textContent = cab.room_name || cab.room_category;
    titleRow.appendChild(name);
    // Badge promosi Travel Price Rule — hanya bila rule berkesan kabin ni.
    if (cab.original_pricing && cab.price_rule && cab.price_rule.label) {
      var promoBadge = document.createElement("span");
      promoBadge.className = "bnw-promo-badge";
      promoBadge.textContent = cab.price_rule.label;
      titleRow.appendChild(promoBadge);
    }
    body.appendChild(titleRow);

    // Deskripsi kategori — terus selepas tajuk. Had 2 peringkat: JS potong
    // pada 120 aksara (limit PASTI, tak bergantung sokongan CSS), CSS clamp
    // 2 baris sebagai sandaran visual. Teks penuh kekal di title (hover) &
    // link More.
    if (cab.description) {
      var MAX_DESC_LEN = 120;
      var descText = String(cab.description).trim();
      if (descText.length > MAX_DESC_LEN) {
        descText = descText.slice(0, MAX_DESC_LEN).replace(/\s+\S*$/, "") + "…";
      }
      var desc = document.createElement("p");
      desc.className = "bnw-cpick-desc";
      desc.textContent = descText;
      if (String(cab.description).trim().length > descText.length) {
        desc.title = cab.description;
      }
      body.appendChild(desc);
    }

    // ── Blok bawah kad — DUA KOLUMN (selepas description): ──
    //   KIRI : badge room_type (Cabin/Suite) + link More
    //   KANAN: kapasiti pax, harga From, butang Select This Room
    var p = cab.pricing || {};
    var basePrices = state.is_cruise_trip
      ? [Number(p.price_adult_single) || 0, Number(p.price_adult) || 0].filter(function(v) { return v > 0; })
      : [Number(p.price_adult) || 0];
    var base = basePrices.length ? Math.min.apply(null, basePrices) : 0;

    var bottom = document.createElement("div");
    bottom.className = "bnw-cpick-bottom";

    var bottomLeft = document.createElement("div");
    bottomLeft.className = "bnw-cpick-bottom-left";
    if ((cab.room_type || "").trim()) {
      var badge = document.createElement("span");
      badge.className = "bnw-cpick-badge";
      badge.textContent = cab.room_type;
      bottomLeft.appendChild(badge);
    }
    if (cab.read_more_url) {
      var more = document.createElement("a");
      more.className = "bnw-cpick-more";
      more.href = cab.read_more_url;
      more.target = "_blank";
      more.rel = "noopener noreferrer";
      more.innerHTML = '<i class="ti ti-external-link"></i> More';
      bottomLeft.appendChild(more);
    }
    bottom.appendChild(bottomLeft);

    var bottomRight = document.createElement("div");
    bottomRight.className = "bnw-cpick-bottom-right";
    var capSpan = document.createElement("span");
    capSpan.className = "bnw-cpick-capacity";
    capSpan.innerHTML = '<i class="ti ti-users-group"></i> ' + capacityLabel(cab);
    bottomRight.appendChild(capSpan);
    if (base > 0) {
      var priceSpan = document.createElement("span");
      priceSpan.className = "bnw-cpick-meta-price";
      // Harga promo + strikethrough harga asal (Travel Price Rule).
      var priceHtml = "From " + fmt(base) + " /pax";
      var op = cab.original_pricing || null;
      if (op) {
        var origPrices = state.is_cruise_trip
          ? [Number(op.price_adult_single) || 0, Number(op.price_adult) || 0].filter(function(v) { return v > 0; })
          : [Number(op.price_adult) || 0];
        var origBase = origPrices.length ? Math.min.apply(null, origPrices) : 0;
        if (origBase > base) {
          priceHtml += ' <s class="bnw-price-was">' + fmt(origBase) + "</s>";
        }
      }
      priceSpan.innerHTML = priceHtml;
      bottomRight.appendChild(priceSpan);
    }

    // Baris butang: mini play video (fullscreen) SEBELAH "Select This
    // Room". Butang play hanya wujud bila kategori ada video YouTube —
    // slider carousel kini gambar sahaja.
    var btnRow = document.createElement("div");
    btnRow.className = "bnw-cpick-btnrow";

    var ytId = cab.room_video_url ? parseYouTubeId(cab.room_video_url) : null;
    if (ytId) {
      var playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "bnw-cpick-video-btn";
      playBtn.setAttribute("aria-label", "Play room video");
      playBtn.title = "Play room video";
      playBtn.innerHTML = '<i class="ti ti-player-play"></i>';
      playBtn.addEventListener("click", function() {
        openRoomVideoFullscreen(cab);
      });
      btnRow.appendChild(playBtn);
    }

    var selBtn = document.createElement("button");
    selBtn.type = "button";
    selBtn.className = "bnw-cpick-select";
    selBtn.innerHTML = isSelected
      ? '<i class="ti ti-circle-check"></i> Selected'
      : "Select This Room";
    selBtn.addEventListener("click", function() {
      selectCabinFromPicker(cab);
    });
    btnRow.appendChild(selBtn);

    bottomRight.appendChild(btnRow);
    bottom.appendChild(bottomRight);

    body.appendChild(bottom);

    card.appendChild(body);
    list.appendChild(card);
  });
}

// Simpan pilihan kabin ke room, TUTUP modal & render semula kad —
// counter pax direset (kapasiti kabin baru), sama tingkah laku dengan
// dropdown lama. renderRooms() papar nama kabin + kapasiti sahaja.
function selectCabinFromPicker(cab) {
  var room = currentPickerRoom();
  if (room) {
    room.room_category = cab.room_category;
    room.main_guests = 0;
    room.extra_beds  = 0;
    room.infants     = 0;
  }
  closeCabinPickerModal();
  renderRooms();
  saveState();
}

// ── Video bilik dalam mod FULLSCREEN ──
// Dibuka oleh butang mini play sebelah "Select This Room". Overlay fixed
// penuh skrin (di ATAS modal picker) memegang iframe YouTube autoplay;
// Fullscreen API diminta pada overlay bila disokong — kalau ditolak/tak
// disokong (cth iOS Safari pada iPad, sesetengah pelayar), overlay
// 100vw/100vh/dvh tetap memberi pengalaman fullscreen. Ditutup melalui:
// butang X, klik kawasan gelap, Escape, atau keluar native fullscreen.
function openRoomVideoFullscreen(cab) {
  var ytId = cab.room_video_url ? parseYouTubeId(cab.room_video_url) : null;
  if (!ytId) return;

  closeRoomVideoFullscreen();  // buang overlay lama kalau ada

  var wrap = document.createElement("div");
  wrap.id = "bnwRoomVideoOverlay";
  wrap.className = "bnw-video-overlay";

  var iframe = document.createElement("iframe");
  iframe.src = "https://www.youtube.com/embed/" + ytId + "?autoplay=1&rel=0&modestbranding=1";
  iframe.title = (cab.room_name || "Room") + " video";
  iframe.setAttribute("frameborder", "0");
  iframe.setAttribute("allow", "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share");
  iframe.setAttribute("allowfullscreen", "");
  wrap.appendChild(iframe);

  var closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "bnw-video-close";
  closeBtn.setAttribute("aria-label", "Close video");
  closeBtn.innerHTML = '<i class="ti ti-x"></i>';
  closeBtn.addEventListener("click", closeRoomVideoFullscreen);
  wrap.appendChild(closeBtn);

  // Klik kawasan gelap di luar video → tutup
  wrap.addEventListener("click", function(e) {
    if (e.target === wrap) closeRoomVideoFullscreen();
  });

  document.body.appendChild(wrap);

  if (wrap.requestFullscreen) {
    wrap.requestFullscreen().catch(function() { /* fallback: overlay dah penuh skrin */ });
  } else if (wrap.webkitRequestFullscreen) {
    wrap.webkitRequestFullscreen();
  }
}

function closeRoomVideoFullscreen() {
  var wrap = document.getElementById("bnwRoomVideoOverlay");
  if (!wrap) return;
  if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(function() {});
  }
  wrap.remove();
}

// ── Carousel media untuk kad kabin dalam modal ──
// Slider GAMBAR sahaja: cover kategori (room_profile) PALING DEPAN,
// diikuti gambar gallery kategori. Video bilik TAK lagi jadi slide —
// ia dibuka melalui butang mini play (fullscreen) sebelah butang
// "Select This Room" (rujuk openRoomVideoFullscreen). Dots + panah
// dipaparkan hanya bila > 1 slide.
function buildCabinCarousel(cab) {
  var slides = [];
  // Cover image dulu — user nampak gambar sebenar bilik serta-merta.
  if (cab.room_image) slides.push({ type: "image", src: cab.room_image });
  (cab.room_gallery || []).forEach(function(src) {
    if (src && src !== cab.room_image) slides.push({ type: "image", src: src });
  });

  var wrap = document.createElement("div");
  wrap.className = "bnw-cpick-carousel";

  // ── Nisbah bingkai slide ikut SAIZ SEMULA JADI cover photo (slide
  // pertama). Cover bilik selalunya BUKAN 16:9 (portrait/4:3) — bingkai
  // tetap 16:9 memotong gambar ekstrem walhal object-fit:cover. Siasat
  // saiz asal gambar (Image probe — cuma metadata, tak render), clamp
  // antara 3:4 (portrait) dan 16:9 (landscape), override --slide-ar pada
  // carousel. Slide gallery lain kekal cover-fit dalam bingkai SAMA
  // supaya tinggi kad tak melompat bila slide ditukar.
  if (slides.length) {
    (function() {
      var probe = new Image();
      probe.onload = function() {
        var w = probe.naturalWidth, h = probe.naturalHeight;
        if (!w || !h) return;
        var r = w / h;
        if (r < 3 / 4) r = 3 / 4;      // portrait paling tegak
        if (r > 16 / 9) r = 16 / 9;    // landscape paling lebar
        wrap.style.setProperty("--slide-ar", String(r));
      };
      probe.src = slides[0].src;
    })();
  }

  if (!slides.length) {
    // Tiada media — placeholder ikon supaya kad kekal sekata tingginya.
    var ph = document.createElement("div");
    ph.className = "bnw-cpick-slide bnw-cpick-slide--empty";
    ph.innerHTML = '<i class="ti ti-photo"></i>';
    wrap.appendChild(ph);
    return wrap;
  }

  var track = document.createElement("div");
  track.className = "bnw-cpick-track";
  wrap.appendChild(track);

  var dotsWrap = null;
  var idx = 0;

  function show(i) {
    idx = (i + slides.length) % slides.length;
    track.innerHTML = "";
    track.appendChild(buildSlide(slides[idx]));
    if (dotsWrap) {
      dotsWrap.querySelectorAll(".bnw-cpick-dot").forEach(function(d, di) {
        d.classList.toggle("bnw-cpick-dot--active", di === idx);
      });
    }
  }

  function buildSlide(s) {
    var slide = document.createElement("div");
    slide.className = "bnw-cpick-slide";
    var img = document.createElement("img");
    img.src = s.src;
    img.alt = cab.room_name || "Room";
    img.loading = "lazy";
    slide.appendChild(img);
    return slide;
  }

  if (slides.length > 1) {
    var prev = document.createElement("button");
    prev.type = "button";
    prev.className = "bnw-cpick-arrow bnw-cpick-arrow--prev";
    prev.setAttribute("aria-label", "Previous");
    prev.innerHTML = '<i class="ti ti-chevron-left"></i>';
    prev.addEventListener("click", function(e) { e.stopPropagation(); show(idx - 1); });
    wrap.appendChild(prev);

    var next = document.createElement("button");
    next.type = "button";
    next.className = "bnw-cpick-arrow bnw-cpick-arrow--next";
    next.setAttribute("aria-label", "Next");
    next.innerHTML = '<i class="ti ti-chevron-right"></i>';
    next.addEventListener("click", function(e) { e.stopPropagation(); show(idx + 1); });
    wrap.appendChild(next);

    dotsWrap = document.createElement("div");
    dotsWrap.className = "bnw-cpick-dots";
    slides.forEach(function(s, si) {
      var dot = document.createElement("button");
      dot.type = "button";
      dot.className = "bnw-cpick-dot";
      dot.setAttribute("aria-label", "Slide " + (si + 1));
      dot.addEventListener("click", function(e) { e.stopPropagation(); show(si); });
      dotsWrap.appendChild(dot);
    });
    wrap.appendChild(dotsWrap);
  }

  show(0);
  return wrap;
}

function mkStepper(room, key, label, max, rateFn, refreshers, noteText) {
  // ------------------------------------------
  var row = document.createElement("div");
  row.className = "bnw-stepper";
  // ------------------------------------------

  // ── Declare button elements AWAL (sebelum refreshButtons) ──
  var minus = document.createElement("button");
  minus.className = "bnw-stepper-btn";
  minus.type = "button";
  minus.textContent = "\u2212";

  var val = document.createElement("span");
  val.className = "bnw-stepper-val";
  val.textContent = room[key];

  var plus = document.createElement("button");
  plus.className = "bnw-stepper-btn";
  plus.type = "button";
  plus.textContent = "+";

  // ── ROW: Info (label+price) + Controls ──
  var stepperRow = document.createElement("div");
  stepperRow.className = "bnw-stepper-row";

  // Col 1: Label + Price (flexible width)
  var infoCol = document.createElement("div");
  infoCol.className = "bnw-stepper-info";

  var lbl = document.createElement("div");
  lbl.className = "bnw-stepper-label";

  var lblText = document.createElement("span");
  lblText.className = "bnw-stepper-label-text";
  lblText.textContent = label;
  lbl.appendChild(lblText);

  infoCol.appendChild(lbl);

  var rate = document.createElement("div");
  rate.className = "bnw-stepper-rate";
  // ------------------------------------------
  function capFor() {

    var c = cabinByCategory(room.room_category);
    var capacity    = c ? (c.capacity || 0) : 0;
    // max_capacity === 0 (eksplisit) -> UNLIMITED: overbooking cabin
    // dibenarkan (pilihan user "per-cabin"). Server (get_booking_details)
    // kekal hantar 0 untuk unlimited, fallback `capacity` bila NULL —
    // jadi bezakan 0 di sini SEBELUM `|| capacity` (0 falsy akan ter-skip).
    var unlimited   = !!(c && c.max_capacity === 0);
    var maxCapacity = unlimited ? Infinity : (c ? (c.max_capacity || capacity) : 0);
    // capacity sendiri 0 (cth cabin tanpa had fizikal) -> main guest tak
    // limited secara struktur; treat sebagai Infinity juga (defensive,
    // padan dengan _validate_selection_capacity server).
    var mainCap     = capacity > 0 ? capacity : Infinity;

    // Non-cruise (model UMUR): adult+children+infant berkongsi max_capacity;
    // children dibenarkan bila-bila (tiada syarat "adult penuh") selagi ada
    // >=1 adult. capacity (min) tak dipakai — had utama ialah max_capacity.
    if (!state.is_cruise_trip) {
      if (key === "main_guests") {
        return unlimited ? Infinity : Math.max(0, maxCapacity - room.extra_beds - room.infants);
      }
      if (key === "extra_beds") {
        if (room.main_guests < 1) return 0;
        return unlimited ? Infinity : Math.max(0, maxCapacity - room.main_guests - room.infants);
      }
      if (key === "infants") {
        if (room.main_guests < 1) return 0;
        return unlimited ? Infinity : Math.max(0, maxCapacity - room.main_guests - room.extra_beds);
      }
      return 0;
    }

    if (key === "main_guests") {
      // PENTING: bukan cuma capped oleh 'capacity' sendiri — Main Guest
      // JUGA kena disable "+" kalau menambahnya akan exceed max_capacity
      // KESELURUHAN cabin, memandangkan Extra Bed/Infant boleh dah guna
      // sebahagian ruang WALAUPUN Main Guest belum sampai capacity lagi
      // (cth Infant enable bila Main Guest >= 1, bukan perlu === capacity).
      // Sebelum ni, capFor() Main Guest cuma pulangkan 'capacity' tetap,
      // tak pernah ambil kira Extra Bed/Infant sedia ada — punca bug:
      // Main Guest=1, Infant=3 (dah guna 4/4 ruang), tapi butang "+"
      // Main Guest MASIH enabled, boleh diklik jadi Main Guest=2 (jumlah
      // jadi 5, overbook kapasiti fizikal cabin). Sekarang: begitu total
      // pax dah sampai max_capacity, "+" terus disabled — customer KENA
      // kurangkan Extra Bed/Infant dulu secara eksplisit sebelum boleh
      // tambah Main Guest semula (bukan auto-clamp/kurangkan senyap).
      // Bila unlimited (max_capacity=0): maxCapacity=Infinity -> pulangkan
      // mainCap (capacity struktur) sahaja.
      return Math.min(mainCap, maxCapacity - room.extra_beds - room.infants);
    }

    if (key === "extra_beds") {
      // Extra Bed: perlu Main Guest sudah penuh (= capacity) bila capacity
      // terhad. capacity 0 (unlimited struktur) -> skip syarat ni, cuma
      // perlu main_guests >= 1. Infant turut dikira dalam capacity bilik
      // — Extra Bed & Infant berkongsi baki ruang (max_capacity -
      // main_guests - infants). unlimited -> Infinity.
      if (capacity > 0 && room.main_guests !== capacity) return 0;
      if (capacity === 0 && room.main_guests < 1) return 0;
      return Math.max(0, maxCapacity - room.main_guests - room.infants);
    }

    if (key === "infants") {
      // Infant: enable bila Main Guest sekurang-kurangnya 1 (bukan 2 lagi).
      // Infant dikira dalam capacity bilik — berkongsi baki ruang dengan
      // Extra Bed (max_capacity - main_guests - extra_beds). unlimited
      // -> Infinity.
      if (room.main_guests < 1) return 0;
      return Math.max(0, maxCapacity - room.main_guests - room.extra_beds);
    }

    return 0;
  }

  // Had PERINGKAT TRIP: jumlah guest SEMUA room tak boleh melebihi baki
  // kapasiti trip-group-date (state.group_seats_left). null → unlimited.
  // Diaplikasikan DI SINI (bukan dalam capFor) supaya logik per-cabin
  // capFor() yang telah disahkan tak diusik — groupCapFor() bungkus capFor()
  // dan constrain dengan baki kapasiti trip (seats_left − guest room lain).
  function groupCapFor() {
    var cap = capFor();
    var gs = state.group_seats_left;
    if (gs == null) return cap;
    var others = totalGuestsAllRooms() - room[key];
    return Math.min(cap, Math.max(0, gs - others));
  }

  function max_capacity_for_mg() {
    var c = cabinByCategory(room.room_category);
    return c ? (c.capacity || 0) : 0;
  }

  function refreshRate() {
    // innerHTML — rateFn boleh pulangkan <s> strikethrough harga asal
    // (Travel Price Rule, rujuk rateWithSlash()). String rateFn semua
    // dibina dalaman dari fmt() nombor sahaja.
    rate.innerHTML = rateFn ? rateFn() : "";
  }

  function refreshButtons() {
    minus.disabled = room[key] <= 0;
    plus.disabled  = room[key] >= groupCapFor();
    refreshRate();
  }
  refreshButtons();

  // Daftar refreshButtons() stepper ni ke senarai KONGSI (refreshers, sama
  // array dipassing untuk ketiga-tiga stepper Main Guest/Extra Bed/Infant
  // dalam SATU room — rujuk renderRooms()). refreshAll() di bawah guna
  // senarai ni untuk refresh SEMUA stepper (bukan cuma diri sendiri) bila
  // mana-mana satu counter berubah — supaya Extra Bed & Infant, yang
  // capFor() masing-masing bergantung pada nilai SATU LAGI, sentiasa
  // sepadan dengan kapasiti TERKINI tanpa perlu rebuild seluruh DOM
  // (renderRooms()) — flicker-free, sepadan Opsyen 2.
  if (refreshers) refreshers.push(refreshButtons);

  function refreshAll() {
    if (refreshers && refreshers.length) {
      refreshers.forEach(function(fn) { fn(); });
    } else {
      refreshButtons();
    }
  }

  // minus button action
  minus.addEventListener("click", function() {

    room[key] = Math.max(0, room[key] - 1);
    
    if (key === "main_guests") {
      
      // Cascade: turunkan Extra Bed / Infant kalau melanggar rule
      var cap = max_capacity_for_mg();
      if (room.main_guests !== cap) room.extra_beds = 0;
      if (room.main_guests < 1) room.infants = 0;
      
      renderRooms();
      return;
    }

    val.textContent = room[key];
    refreshAll();
    updateTotals();
  });

  // plus button action
  plus.addEventListener("click", function() {

    room[key] = Math.min(groupCapFor(), room[key] + 1);

    if (key === "main_guests") {
      renderRooms();
      return;
    }

    val.textContent = room[key];
    refreshAll();
    updateTotals();
  });

  // Add rate to info column
  infoCol.appendChild(rate);

  // Col 2: Stepper controls (fixed width)
  var stepper = document.createElement("div");
  stepper.className = "bnw-stepper-controls";

  stepper.appendChild(minus);
  stepper.appendChild(val);
  stepper.appendChild(plus);

  // Assemble row: Info | Controls
  stepperRow.appendChild(infoCol);
  stepperRow.appendChild(stepper);
  row.appendChild(stepperRow);

  // Note text (full width below) - if provided
  if (noteText) {
    var noteDiv = document.createElement("div");
    noteDiv.className = "bnw-stepper-note";
    noteDiv.innerHTML = noteText;  // HTML from Travel Settings
    row.appendChild(noteDiv);
  }

  return row;
}

// NOTA: state.selections (agregat ikut kategori, across semua cabin) HANYA
// dipakai untuk VALIDATION (contoh: adakah ada sebarang pax dipilih sebelum
// boleh Next). Kiraan harga sebenar guna priceRoomSelection() per-cabin dari
// state.rooms — model SLOT, sepadan dengan backend.
function aggregateSelections() {
  state.selections = {};
  state.rooms.forEach(function(r) {
    var c = cabinByCategory(r.room_category);
    if (!c) return;
    if (!state.selections[r.room_category]) {
      state.selections[r.room_category] = {
        room_category:  c.room_category,
        room_name:      c.room_category,
        main_guests:    0,
        extra_beds:     0,
        infants:        0,
        capacity:       c.capacity,
        cabins_needed:  0,
      };
    }
    var sel = state.selections[r.room_category];
    sel.main_guests += r.main_guests;
    sel.extra_beds  += r.extra_beds;
    sel.infants     += r.infants;
    if (r.main_guests > 0) sel.cabins_needed++;
  });
}

function updateTotals() {
  aggregateSelections();
  var pax = 0, amt = 0;
  state.rooms.forEach(function(r) {
    var c = cabinByCategory(r.room_category);
    if (!c) return;
    pax += r.main_guests + r.extra_beds + r.infants;
    amt += priceRoomSelection(c.pricing, r.main_guests, r.extra_beds, r.infants);
  });
  // B2B net rate — Step 1 papar NET (sepadan dengan grand_total SO selepas
  // Additional Discount; deposit backend juga dikira dari net). Paparan
  // sahaja; angka sebenar diresolusi semula di confirm_booking().
  if (isB2bMode() && state_b2b_percent > 0) {
    amt = Math.max(0, Math.round(amt * (1 - state_b2b_percent / 100) * 100) / 100);
  }
  // Guard: Step 1 elements (Rooms section)
  var grandEl = document.getElementById("bnwTotalsGrand");
  if (grandEl) grandEl.textContent = fmt(amt);

  var nextBtn = document.getElementById("bnwStep1Next");
  if (nextBtn) nextBtn.disabled = pax === 0;

  updateGroupCapacityHint(pax);
  buildStep1Summary();
}

// ─── SHARED SUMMARY BUILDER (refactor 2026-09-13) ─────────
// SATU implementasi untuk kandungan Payment Summary yang dipaparkan di
// Step 1, 2 & 3 (dan dipetakan semula ke baris confirm di Step 4). Sebelum
// ni tiga fungsi (buildStep1Summary / buildBookingSummary / buildOrderSummary)
// setiap satu iterate state.rooms dengan salinan logika harga & label yang
// berlainan — punca baris guest & total nampak tak konsisten antara langkah
// (cth "Guest 1: Adult" vs "Guest 1 : Adult : RM 11.00").
//
// Format canonical (dari Payment Summary Step 1):
//   <cabin title>            →  cth "Standard (1)"  (room_name || room_category)
//   + Guest N: <label>       →  kadar per-pax di kanan (dua kolum)
//   Room Privacy: ...        →  cruise single-occupancy sahaja

// Label kategori harga ikut Travel Settings (PRICE_LABELS) — supaya label
// dalam summary SENTIASA sama dengan label stepper di kad bilik (cth kalau
// admin tukar "Children" → "Child", kedua-dua tempat ikut).
function guestLabel(priceKey, fallback) {
  var lbl = (typeof getPriceLabel === "function") ? getPriceLabel(priceKey) : "";
  if (!lbl || lbl === priceKey) return fallback;
  return lbl;
}

// Data ringkasan SEMUA room aktif: {cabins: [{title, guestLines, privacy, fare}],
// grand, totalPax}. Logika harga cermin backend _price_selection() — cruise =
// model slot (single/twin + upper berth), non-cruise = model umur (flat pax).
function getCabinSummaryData() {
  var activeRooms = state.rooms.filter(function(r) {
    return r.room_category && (r.main_guests + r.extra_beds + r.infants) > 0;
  });
  var cabins = [];
  var grand = 0;

  activeRooms.forEach(function(r, idx) {
    var c = cabinByCategory(r.room_category);
    if (!c) return;
    var p = c.pricing;
    var cabinFare = 0;
    var guestLines = [];
    var guestNo = 1;
    function addLines(priceKey, fallbackLabel, rate, count) {
      rate = Number(rate || 0);
      for (var i = 0; i < count; i++) {
        cabinFare += rate;
        guestLines.push(["Guest " + guestNo + ": " + guestLabel(priceKey, fallbackLabel), rate]);
        guestNo++;
      }
    }

    if (state.is_cruise_trip) {
      if (r.main_guests === 1) {
        var singleRate = Number(p.price_adult_single || 0);
        cabinFare += singleRate;
        guestLines.push(["Guest " + guestNo + ": " + guestLabel("price_adult", "Main Guest"), singleRate]);
        guestNo++;
      } else {
        addLines("price_adult", "Main Guest", p.price_adult, r.main_guests);
      }
      addLines("price_upperberth", "Extra Bed", p.price_upperberth, r.extra_beds);
    } else {
      addLines("price_adult", "Adult", p.price_adult, r.main_guests);
      addLines("price_children", "Children", p.price_children, r.extra_beds);
    }
    addLines("price_infant", "Infant", p.price_infant, r.infants);

    grand += cabinFare;
    cabins.push({
      title: (c.room_name || c.room_category || "Room") + " (" + (idx + 1) + ")",
      guestLines: guestLines,
      // Room Privacy — hanya wujud untuk cabin cruise SOLO (total penghuni 1)
      privacy: (state.is_cruise_trip && (r.main_guests + r.extra_beds + r.infants) === 1) ? (r.room_privacy || "Private") : "",
      fare: cabinFare,
    });
  });

  return {
    cabins: cabins,
    grand: grand,
    totalPax: activeRooms.reduce(function(a, r) {
      return a + r.main_guests + r.extra_beds + r.infants;
    }, 0),
  };
}

// Render blok bilik + guest ke elemen <container>. emptyMsg dipapar bila
// tiada room aktif (Step 1 guna mesej "Add a main guest to begin").
function renderCabinSummaryLines(linesEl, emptyMsg) {
  if (!linesEl) return getCabinSummaryData();
  var data = getCabinSummaryData();
  if (!data.cabins.length) {
    linesEl.innerHTML = '<div class="bnw-order-line bnw-order-line-muted"><span>' +
      (emptyMsg || "No rooms selected") + '</span></div>';
    return data;
  }
  linesEl.innerHTML = data.cabins.map(function(c) {
    return '<div class="bnw-order-cabin">' +
      '<div class="bnw-order-cabin-title">' + c.title + '</div>' +
      c.guestLines.map(function(g) {
        return '<div class="bnw-order-line bnw-order-line-guest"><span> + ' + g[0] + '</span><span>' + fmt(g[1]) + '</span></div>';
      }).join("") +
      (c.privacy
        ? '<div class="bnw-order-line bnw-order-line-muted"><span>Room Privacy: ' + c.privacy + '</span></div>'
        : "") +
    '</div>';
  }).join("");
  return data;
}

// Head kad summary: baris trip ("Nama · Tarikh · Jenis pakej") + baris
// Total Guests. Field admin (trip_group_name/package_title) SENGAJA tak
// diguna terus — dua-dua dah mengandungi nama trip + tarikh + jenis
// bertindih (rujuk nota buildOrderSummary lama). Bina dari field ATOMIC.
function renderSummaryHead(tripId, paxId, data) {
  var grpForSummary = (trip_group_dateS[state.trip_master] || []).find(function(g) {
    return g.name === state.trip_group_date;
  });
  var pkgForSummary = (TRIP_PACKAGES[state.trip_group_date] || []).find(function(p) {
    return p.name === state.trip_package;
  });
  var tripEl = document.getElementById(tripId);
  if (tripEl) {
    var tripParts = [
      state.trip_name,
      grpForSummary ? fmtDate(grpForSummary.departure_date) : "",
      pkgForSummary ? pkgForSummary.package_type : "",
    ].filter(Boolean);
    tripEl.textContent = tripParts.join(" \u00b7 ");
  }
  var paxEl = document.getElementById(paxId);
  if (paxEl) paxEl.textContent = data ? data.totalPax : 0;
}

// Kad "Payment Summary" di Step 1 (Rooms & Passengers) — live-sync setiap
// kali kaunter Main Guest/Extra Bed/Infant berubah. STRUKTUR yang sama
// dipaparkan di Step 2, 3 (kad summary) dan Step 4 (baris confirm).
function buildStep1Summary() {
  var lines    = document.getElementById("bnwStep1OrderLines");
  var guestsEl = document.getElementById("bnwStep1TotalGuests");
  if (!lines) return;
  var data = renderCabinSummaryLines(lines, "Add a main guest to begin");
  renderSummaryHead("bnwStep1TripLine", null, data);
  if (guestsEl) guestsEl.textContent = data.totalPax;
}

// Event listeners untuk Step 1 (Rooms) - dengan null checks
var addRoomBtnEl = document.getElementById("bnwAddRoomBtn");
if (addRoomBtnEl) addRoomBtnEl.addEventListener("click", addRoom);

var step1BackEl = document.getElementById("bnwStep1Back");
// Back button: kembali ke page asal (trip detail) kalau ada, fallback /trips
if (step1BackEl) step1BackEl.addEventListener("click", function() {
  try {
    sessionStorage.removeItem("bnw_cart");           // Clear trip selection cart
    sessionStorage.removeItem("bnw_booking_wizard"); // Clear wizard state
  } catch(e) {}

  // URL trip detail yang disimpan oleh trip_detail.js semasa klik
  // [Book Now] (atau fallback referrer semasa page ni load).
  var _backUrl = "/trips"; // default fallback
  try {
    var _savedRef = sessionStorage.getItem("bnw_referrer");
    if (_isTripPageUrl(_savedRef)) {
      _backUrl = _savedRef;
    }
    sessionStorage.removeItem("bnw_referrer"); // buang selepas diguna
  } catch (_e) {}
  window.location.href = _backUrl;
});

var step1NextEl = document.getElementById("bnwStep1Next");
if (step1NextEl) step1NextEl.addEventListener("click", function() {
  aggregateSelections();
  var active = Object.values(state.selections).filter(function(s) { return s.main_guests + s.extra_beds + s.infants > 0; });
  if (!active.length) return;
  
  // Build booking summary untuk Section 2 sebelum show
  if (typeof buildBookingSummary === "function") buildBookingSummary();
  
  showStep(2);
});

		// ─── STEP 2: BILLING + OTP ────────────────────────────────
	var step2BackEl = document.getElementById("bnwStep2Back") || document.getElementById("step2Back");
	if (step2BackEl) step2BackEl.addEventListener("click", function() { showStep(1); });

	var emailInput   = document.getElementById("bnwBillingEmail") || document.getElementById("billingEmail");
	var emailStatus  = document.getElementById("bnwEmailStatus") || document.getElementById("emailStatus");
	var otpInline    = document.getElementById("bnwOtpInline") || document.getElementById("otpInline");
	var otpInput     = document.getElementById("bnwOtpInput") || document.getElementById("otpInput");
	var step2NextBtn = document.getElementById("bnwStep2Next") || document.getElementById("step2Next");

	// ─── TRIP DETAILS BUTTON (Step 2 + Step 3) ─────────────────
	// "Back to Product Info" — navigate ke trip detail page tanpa hilang wizard state.
	// User boleh resume booking bila balik (state disimpan dalam localStorage).
	function initProductInfoButtons() {
	  var tripInfoBtns = [
		document.getElementById("step2ProductInfo"),
		document.getElementById("step3ProductInfo")
	  ];

	  tripInfoBtns.forEach(function(btn) {
		if (!btn) return;

		// Set href ke trip detail page berdasarkan trip_master semasa
		btn.addEventListener("click", function(e) {
		  e.preventDefault();

		  // Simpan wizard state SEBELUM pergi ke product page
		  saveState();

		  // Bina URL ke trip detail page (/trips/<trip_name>)
		  var tripName = state.trip_master || "";
		  if (tripName) {
			// Tambah query param supaya tahu user datang dari wizard
			var productUrl = "/trips/" + encodeURIComponent(tripName);
			window.location.href = productUrl;
		  } else {
			// Fallback: pergi ke trips listing kalau tiada trip selected
			window.location.href = "/trips";
		  }
		});
	  });
	}

	// Panggil selepas DOM ready
	initProductInfoButtons();

	function setEmailStatus(type, msg) {
	  if (!emailStatus) return;
	  emailStatus.className = "bnw-email-status bnw-email-status--" + type;
	  emailStatus.innerHTML = msg;
	}

// PENTING: field email DIKUNCI (readonly) selepas verified — customer
// idea asal: kalau field tak boleh diedit langsung selepas verified,
// keseluruhan kelas bug "state.otp_verified lama terpakai untuk email
// baharu yang tak disahkan" jadi MUSTAHIL berlaku, sebab kandungan field
// tu sendiri tak boleh berubah TANPA reset verification yang eksplisit.
//
// Unlock kini DIBENARKAN melalui pautan "Change email" (keputusan produk
// 2026-09-04) — unlock sentiasa melalui unlockEmailForChange() yang
// turut reset otp_verified, jadi kelas bug atas tetap mustahil berlaku
// secara semula jadi (taipan biasa pada field locked tak mungkin).
function lockEmailField() {
  emailInput.readOnly = true;
  var changeBtn = document.getElementById("bnwEmailChangeBtn");
  if (changeBtn) changeBtn.style.display = "inline";
  // Email dah verified — pilihan social login tak relevan lagi, sembunyi.
  var socialField = document.getElementById("bnwSocialLoginField");
  if (socialField) socialField.style.display = "none";
}

// Batal verified + buka semula field untuk tukar email lain secara manual.
// Email baharu akan melalui flow biasa semula (user sedia ada → auto
// verified; email baharu → OTP) — pilihan social login dipaparkan semula.
function unlockEmailForChange() {
  state.otp_verified = false;
  emailInput.readOnly = false;
  emailInput.value = "";
  var changeBtn = document.getElementById("bnwEmailChangeBtn");
  if (changeBtn) changeBtn.style.display = "none";
  var socialField = document.getElementById("bnwSocialLoginField");
  if (socialField) socialField.style.display = "block";
  if (otpInline) otpInline.style.display = "none";
  setEmailStatus("", "");
  checkStep2Ready();
  try { emailInput.focus(); } catch (e) {}
}

// Pautan "Change email"
(function initEmailChangeBtn() {
  var changeBtn = document.getElementById("bnwEmailChangeBtn");
  if (!changeBtn) return;
  changeBtn.addEventListener("click", function (e) {
    e.preventDefault();
    unlockEmailForChange();
  });
})();

// Gmail recommendation hint — show when user focuses email field
// and hide once they type @gmail.com or a different domain
(function initGmailHint() {
  var gmailHint = document.getElementById("bnwGmailHint");
  if (!gmailHint || !emailInput) return;

  emailInput.addEventListener("focus", function() {
    if (!emailInput.value.includes("@")) {
      gmailHint.style.display = "flex";
    }
  });

  emailInput.addEventListener("input", function() {
    var val = emailInput.value.toLowerCase();
    if (val.includes("@") && !val.includes("@gmail")) {
      // User typed non-Gmail domain — hide hint
      gmailHint.style.display = "none";
    } else if (val.includes("@gmail")) {
      // Already using Gmail — hide hint
      gmailHint.style.display = "none";
    } else if (!val.includes("@") && emailInput === document.activeElement) {
      // Still typing domain part, show hint
      gmailHint.style.display = "flex";
    }
  });

  emailInput.addEventListener("blur", function() {
    // Auto-hide after 3 seconds when user moves away
    setTimeout(function() { gmailHint.style.display = "none"; }, 3000);
  });
})();

// Reset SERTA-MERTA bila email field diedit — elak state.otp_verified
// (dari email SEBELUM ni yang mungkin verified) kekal sah untuk kandungan
// email BAHARU yang belum pernah disahkan langsung. Tanpa ni, ada tingkap
// masa (dari customer mula taip sehingga blur+async check selesai) di
// mana butang "Continue" kekal enabled berdasarkan status email LAMA —
// isu keselamatan sebenar (customer boleh proceed dengan email tak
// disahkan asalkan mereka pernah taip email lain yang verified dulu).
if (emailInput) {
  emailInput.addEventListener("input", function() {
    // On-behalf aktif: status "verified" dikira semula dari format email
    // (tiada OTP) — jangan reset butang Continue seperti flow biasa.
    if (state.on_behalf) { syncOnBehalfEmailStatus(); return; }
    state.otp_verified      = false;
    if (otpInline) otpInline.style.display = "none";
    var _cb = document.getElementById("bnwEmailChangeBtn");
    if (_cb) _cb.style.display = "none";
    setEmailStatus("", "");
    checkStep2Ready();
  });

  // Auto-check email bila keluar dari field
  // GUARD: Jangan trigger OTP semasa Stripe return — tiada wizard state yang sah
  emailInput.addEventListener("blur", async function() {
  if (_stripeReturn) return;  // Skip OTP semasa confirmation pasca-Stipe
  // On-behalf aktif: JANGAN hantar OTP ke email customer — 3rd party
  // ter-authenticate (Affiliate/Sales User) yang vouch untuk email ni.
  if (state.on_behalf) { syncOnBehalfEmailStatus(); return; }
  var email = this.value.trim();
  if (!email || !email.includes("@")) return;

  setEmailStatus("loading", '<i class="ti ti-loader-2 bnw-spin"></i> Checking...');

  try {
    var result = await apiCall(
      "travel_booking.api.booking.send_otp",
      { email: email },
      false  // POST — send_otp ada side-effect (hantar email), bukan GET
    );

    if (result.verified) {
      // Email ada dalam sistem — verified terus. Full Name & Phone Number
      // TIDAK di-auto-isi — customer sentiasa mengisi sendiri (keputusan
      // produk 2026-09-04; server juga tidak lagi memulangkan PII
      // nama/telefon dari endpoint ni).
      state.otp_verified      = true;
      otpInline.style.display = "none";
      lockEmailField();
      setEmailStatus("verified", '<i class="ti ti-circle-check"></i> Verified');
      checkStep2Ready();
    } else if (result.status === "cooldown") {
      // Cooldown 60s — respons NORMAL dari server. OTP sebelum ini mungkin
      // masih sampai — tunjuk OTP field + lock email; user guna OTP yang
      // dah dihantar ATAU tekan resend selepas 60s.
      state.otp_verified      = false;
      otpInline.style.display = "block";
      lockEmailField(); // LOCK — elak blur berulang yang trigger rate limit
      document.getElementById("bnwOtpNoticeText").textContent =
        "A verification code was already sent to " + email +
        ". Please check your inbox — or wait a moment to resend.";
      setEmailStatus("pending", '<i class="ti ti-mail"></i> OTP sent — check inbox');
    } else if (result.status === "hourly_limit" || result.status === "ip_rate_limited") {
      // Rate limit ketat (5/jam atau 30/min IP) — respons NORMAL dari
      // server. POPUP MODAL supaya user jelas; email di-lock supaya tak
      // terus spam resend.
      state.otp_verified      = false;
      lockEmailField();
      setEmailStatus("error", '<i class="ti ti-alert-circle"></i> Too many requests');
      document.getElementById("bnwOtpNoticeText").textContent = result.message;
      bnwPopup("Too Many Requests", _esc(result.message), "⏳", function () {
        // Kunci — user perlu guna "Change email" untuk cuba email lain
        // atau tunggu 1 jam untuk email yang sama.
      });
    } else {
      // Email baru — OTP dihantar, LOCK email field supaya blur berulang
      // (klik masuk-keluar field) tidak trigger rate limit. Gunakan
      // "Change email" untuk tukar.
      state.otp_verified      = false;
      otpInline.style.display = "block";
      lockEmailField(); // LOCK selepas OTP dihantar
      document.getElementById("bnwOtpNoticeText").textContent =
        "A verification code has been sent to " + email + ". Please check your inbox.";
      setEmailStatus("pending", '<i class="ti ti-mail"></i> OTP sent');
    }
  } catch(e) {
    // PENTING: WAJIB reset ke false di sini — kalau tidak, state.otp_verified
    // dari email SEBELUM ni (cth verified=true) kekal terpakai untuk email
    // BAHARU yang gagal disahkan (cth rate-limit "Sila tunggu sebentar..."),
    // dan butang "Continue" akan silap kekal enabled untuk email yang
    // sebenarnya BELUM disahkan langsung.
    state.otp_verified = false;
    setEmailStatus("error", '<i class="ti ti-alert-circle"></i> ' +
      ((e && e.message) ? e.message : "Error"));
  }

	  checkStep2Ready();
});
} // end if (emailInput)

// ── Email dari SESSION LOGIN (cth Google social login) — automatic verified ──
// Customer yang sudah sign in (butang "Continue with Google" di atas, atau
// dari portal) tidak perlu OTP: email session telah disahkan oleh Frappe.
// Hanya EMAIL di-auto-isi + dikunci; Full Name & Phone Number kekal untuk
// customer isi sendiri.
//
// PENTING (race fix): apply DITANGGUHKAN sehingga init/restore wizard tamat
// (kedua-duanya melalui loadCabins().then) — jika tidak, fetch session boleh
// resolve lebih awal daripada restore billing dan mengunci field kosong,
// kemudian restore menulis email manual ke atas field yang terkunci.
// Email user semasa dari pageData (server-side render — tiada API call,
// tiada 403 utk Guest seperti frappe.auth.get_logged_user yang tidak
// allow_guest). Kosong untuk Guest. Variable _data ialah parse pageData
// yang dibuat di atas fail ini (bukan _pageData).
var _sessionUserEmail = (_data && _data.current_user)
  ? String(_data.current_user).trim() || null
  : null;

// Prefill nama penuh & telefon dari SESSION PROFILE (user yang sudah login
// — data server-side pageData.user_profile). Cuma isi field yang MASIH
// KOSONG: nilai hasil restore snapshot / taipan manual user TIDAK pernah
// di-override. Field TIDAK dikunci — kalau user nak edit semula nama/phone,
// itu pilihannya (keputusan produk 2026-09-13).
function prefillSessionProfileFields() {
  if (!SESSION_PROFILE) return;
  if (state.on_behalf) return;  // nama/phone milik CUSTOMER pihak ketiga

  var nameInput = document.getElementById("bnwBillingName");
  if (nameInput && SESSION_PROFILE.full_name && !nameInput.value.trim()) {
    // UPPERCASE — konsisten dengan taipan manual (listener "input" paksa
    // uppercase) dan destini nilai: Customer.customer_name / Contact /
    // User.first_name (rujuk _create_customer()/_ensure_portal_user()).
    nameInput.value = String(SESSION_PROFILE.full_name).toUpperCase();
  }

  if (SESSION_PROFILE.phone) {
    var bp = document.getElementById("bnwBillingPhone");
    var hasVal = _getBillingPhoneFull();
    if (bp && !hasVal) {
      if (_itiBillingPhone) _itiBillingPhone.setNumber(SESSION_PROFILE.phone);
      else bp.value = SESSION_PROFILE.phone;
    }
  }
  checkStep2Ready();
}

function maybeApplySessionEmail() {
  if (_sessionUserEmail === undefined) {
    // Fetch session masih berjalan — cuba lagi tidak lama lagi.
    setTimeout(maybeApplySessionEmail, 300);
    return;
  }
  if (!_sessionUserEmail || !emailInput) return;
  // On-behalf aktif: field email milik CUSTOMER pihak ketiga, BUKAN email
  // session user (affiliate/staff) sendiri — jangan auto-isi/kunci.
  if (state.on_behalf) return;
  // Hormati pilihan manual customer: email LAIN yang sudah diisi (cth hasil
  // "Change email" atau restore snapshot) tidak di-override.
  var current = (emailInput.value || "").trim().toLowerCase();
  if (current && current !== _sessionUserEmail.toLowerCase()) return;
  state.otp_verified = true;
  emailInput.value = _sessionUserEmail;
  lockEmailField();
  if (otpInline) otpInline.style.display = "none";
  setEmailStatus("verified", '<i class="ti ti-circle-check"></i> Verified (signed in)');
  // Nama & telefon user yang sama di-prefill sekali (field kosong sahaja,
  // kekal boleh diedit) — sekali panggil ni cukup untuk semua kunjungan
  // logged-in (portal / Google OAuth / balik semula ke wizard).
  prefillSessionProfileFields();
}

// ─── BOOKING ON BEHALF (fasa 1 modul booking-channel) ────────────────
// Session user dengan role Affiliate / Sales User (BOOKING_ACTOR dari
// pageData, dikira server-side) boleh menanda booking ini dibuat BAGI
// PIHAK customer: email customer diisi tanpa OTP. Server mengesahkan
// kelayakan role SEMULA dalam confirm_booking() — toggle client sahaja
// tidak pernah mencukupi untuk langkau OTP.
var onBehalfField = document.getElementById("bnwOnBehalfField");
var onBehalfCheck = document.getElementById("bnwOnBehalfCheck");
var onBehalfSub   = document.getElementById("bnwOnBehalfSub");

// Bila on-behalf aktif, "verified" dikira dari FORMAT email sahaja (tiada
// OTP) — Butang Continue kekal ter-disabled sampai email nampak sah.
function syncOnBehalfEmailStatus() {
  if (!state.on_behalf) return;
  var email = (emailInput && emailInput.value.trim()) || "";
  if (email && email.includes("@")) {
    state.otp_verified = true;
    setEmailStatus("onbehalf", '<i class="ti ti-user-cog"></i> No verification needed');
  } else {
    state.otp_verified = false;
    setEmailStatus("", "");
  }
  checkStep2Ready();
}

// Aktifkan / nyahaktifkan mode on-behalf. opts.clearEmail (default true)
// kosongkan field email semasa TOGGLE MANUAL oleh user — field mungkin
// mengandungi email session user sendiri yang tak relevan. Restore dari
// snapshot (refresh) guna clearEmail:false supaya email customer yang
// tersimpan kekal.
function applyOnBehalf(on, opts) {
  var clearEmail = !opts || opts.clearEmail !== false;
  state.on_behalf = !!on && !!BOOKING_ACTOR;
  if (onBehalfField) onBehalfField.classList.toggle("bnw-onbehalf--active", state.on_behalf);
  if (onBehalfCheck) onBehalfCheck.checked = state.on_behalf;
  var socialField = document.getElementById("bnwSocialLoginField");
  var gmailHint   = document.getElementById("bnwGmailHint");
  var changeBtn   = document.getElementById("bnwEmailChangeBtn");
  if (state.on_behalf) {
    // Email field milik CUSTOMER sekarang: buka kunci (mungkin telah
    // di-auto-isi/dikunci dengan email session user), sembunyi pilihan
    // yang tak relevan (Google login milik customer sendiri, tip Gmail,
    // blok OTP).
    if (emailInput) {
      emailInput.readOnly = false;
      if (clearEmail) emailInput.value = "";
    }
    if (otpInline)   otpInline.style.display = "none";
    if (socialField) socialField.style.display = "none";
    if (gmailHint)   gmailHint.style.display = "none";
    if (changeBtn)   changeBtn.style.display = "none";
    state.otp_verified = false;
    syncOnBehalfEmailStatus();
  } else {
    // Balik ke flow biasa: email mesti lulus OTP / login semula. Field
    // kekal berisi — user boleh terus blur (trigger OTP) atau tukar email.
    if (socialField) socialField.style.display = "block";
    state.otp_verified = false;
    if (otpInline) otpInline.style.display = "none";
    setEmailStatus("", "");
    checkStep2Ready();
  }
  syncB2bDiscountBlock();
}

// ─── B2B (agen / reseller) ────────────────────────────────────────────
// Saluran B2B: harga partner ialah harga net kontrak — voucher & kod
// referral TIDAK dibenarkan atasnya (backend tolak terus untuk saluran
// B2B). Sembunyikan keseluruhan blok Voucher/Referral semasa mod
// on-behalf B2B aktif, dan kosongkan kod yang mungkin telah diaplikasi.
function syncB2bDiscountBlock() {
  var isB2B = state.on_behalf && BOOKING_ACTOR && BOOKING_ACTOR.channel === "B2B";
  var section = document.querySelector(".bnw-voucher-section");
  if (section) section.style.display = isB2B ? "none" : "block";
  if (isB2B) {
    if (state_voucher_code && typeof removeVoucher === "function") removeVoucher();
    if (state_affiliate_code && typeof removeAffiliateCode === "function") removeAffiliateCode();
    ensureB2bPercent();          // fetch peratus net utk paparan (cache per pakej)
  }
  applyB2bPercentToDisplay();
  if (typeof refreshOrderSummaryTotal === "function") refreshOrderSummaryTotal();
}

// Mod B2B aktif? (on-behalf ditanda + session user staf partner)
function isB2bMode() {
  return !!(state.on_behalf && BOOKING_ACTOR && BOOKING_ACTOR.channel === "B2B");
}

// Ambil peratus diskaun partner untuk pakej terpilih — SEKALI sahaja per
// pakej (cache). Gagal senyap = 0 (wizard kekal papar harga runcit; backend
// tetap authoritative).
function ensureB2bPercent() {
  if (!isB2bMode() || !state.trip_package) return;
  var pkg = state.trip_package;
  if (_b2bPctCache[pkg] !== undefined || _b2bPctPending) return;
  _b2bPctPending = true;
  apiCall("travel_booking.api.booking_engine.get_b2b_discount_percent",
          { trip_package: pkg }, true)
    .then(function (res) {
      _b2bPctCache[pkg] = (res && parseFloat(res.discount_percent)) || 0;
    })
    .catch(function () {
      _b2bPctCache[pkg] = 0;
    })
    .then(function () {
      _b2bPctPending = false;
      if (state.trip_package === pkg) state_b2b_percent = _b2bPctCache[pkg] || 0;
      if (typeof refreshOrderSummaryTotal === "function") refreshOrderSummaryTotal();
      if (typeof updateTotals === "function") updateTotals();
    });
}

// Baris "B2B Net Rate" dalam Order Summary — papar hanya bila mod aktif
// dan peratus > 0.
function applyB2bPercentToDisplay() {
  var row = document.getElementById("bnwB2bDiscountRow");
  if (!row) return;
  if (!isB2bMode() || !(state_b2b_percent > 0)) {
    row.style.display = "none";
    return;
  }
  var amt = Math.round(calcGrandTotal() * (state_b2b_percent / 100) * 100) / 100;
  var pctEl = document.getElementById("bnwB2bPercentApplied");
  var amtEl = document.getElementById("bnwB2bDiscountAmt");
  if (pctEl) pctEl.textContent = state_b2b_percent;
  if (amtEl) amtEl.textContent = "-" + fmt(amt);
  row.style.display = "flex";
}

// Papar + pasang toggle HANYA bila session user layak (BOOKING_ACTOR).
// Untuk Guest / customer biasa, blok ini kekal display:none dari HTML.
(function initOnBehalfToggle() {
  if (!onBehalfField || !onBehalfCheck || !BOOKING_ACTOR) return;
  onBehalfField.style.display = "block";
  if (onBehalfSub) {
    var subText =
      "You are signed in as " + (BOOKING_ACTOR.full_name || BOOKING_ACTOR.user) +
      " (" + BOOKING_ACTOR.channel + "). When enabled, the customer's email can be " +
      "entered without email verification.";
    if (BOOKING_ACTOR.channel === "B2B") {
      subText += " Sales order & billing will be issued to your agency's billing " +
        "account at net rates — your customer will not see any pricing.";
    }
    onBehalfSub.textContent = subText;
  }
  onBehalfCheck.addEventListener("change", function () {
    applyOnBehalf(this.checked);
  });
})();

// ── Butang "Continue with Google" — OAuth via Social Login Key Frappe ──
// URL authorize dijana server-side (get_google_login_url, portal_auth) —
// sama Social Login Key Google yang portal guna. redirect_to=/booknow
// bawa customer balik ke wizard selepas sign-in.
(function initGoogleBtn() {
  var gBtn = document.getElementById("bnwGoogleBtn");
  if (!gBtn) return;
  gBtn.addEventListener("click", async function () {
    gBtn.disabled = true;
    try {
      var authUrl = await apiCall(
        "travel_booking.api.portal_auth.get_google_login_url",
        { redirect_to: "/booknow" },
        true  // GET — tiada side-effect, jana URL authorize sahaja
      );
      window.location.href = authUrl;
    } catch (e) {
      alert("Could not start Google sign-in. Please fill in your email manually.");
      gBtn.disabled = false;
    }
  });
})();

// Auto verify bila 6 digit OTP diisi
if (otpInput) {
  otpInput.addEventListener("input", async function() {
  if (this.value.length !== 6) return;

  showLoading("Verifying OTP...");
  try {
    var result = await apiCall(
      "travel_booking.api.booking.verify_otp",
      { email: emailInput.value.trim(), otp: this.value },
      false  // POST
    );
    // Server memulangkan respons NORMAL (HTTP 200) untuk semua kegagalan
    // OTP — semak success flag, bukan bergantung pada catch.
    if (result && result.success === false) {
      // Kegagalan OTP — POPUP MODAL supaya user jelas nampak. Status line
      // turut dikemas kini supaya mesej kekal selepas popup ditutup.
      this.value = "";
      var _icon = result.status === "locked" ? "🔒" : (result.status === "expired" ? "⏰" : "❌");
      var _title = result.status === "locked" ? "OTP Locked" : (result.status === "expired" ? "OTP Expired" : "Invalid OTP");
      setEmailStatus("error", '<i class="ti ti-alert-circle"></i> ' + _title);
      document.getElementById("bnwOtpNoticeText").textContent = result.message || _title;
      hideLoading();
      bnwPopup(_title, _esc(result.message || _title), _icon, function () {
        otpInput.focus();
      });
      return;
    }
    state.otp_verified  = true;
    otpInline.innerHTML =
        '<i class="ti ti-circle-check"></i>' +
        '<span>Email verified successfully!</span>';
    lockEmailField();
    setEmailStatus("verified", '<i class="ti ti-circle-check"></i> Verified');
    checkStep2Ready();
  } catch(e) {
    // Hanya error SISTEM sebenar (network, server down) sampai sini —
    // semua kesilapan user (salah OTP, expired, lock) ditangani di atas.
    this.value = "";
    setEmailStatus("error", '<i class="ti ti-alert-circle"></i> ' + ((e && e.message) || "Error"));
    document.getElementById("bnwOtpNoticeText").textContent =
      (e && e.message) ? e.message : "Failed to verify OTP. Please try again.";
  }
  hideLoading();
	});
} // end if (otpInput)

// Resend OTP button
var resendOtpEl = document.getElementById("bnwResendOtp");
if (resendOtpEl) resendOtpEl.addEventListener("click", async function() {
  showLoading("Resending OTP...");
  try {
    var result = await apiCall(
      "travel_booking.api.booking.send_otp",
      { email: emailInput.value.trim() },
      false  // POST — sama sebab macam blur handler di atas
    );
    if (result && result.status === "cooldown") {
      // Cooldown aktif — OTP sebelum ini mungkin masih sah. Mesej status
      // sahaja (bukan popup) — ini perkara normal yang user sendiri boleh
      // elak dengan sabar menunggu 60 saat.
      setEmailStatus("pending", '<i class="ti ti-mail"></i> OTP already sent');
      document.getElementById("bnwOtpNoticeText").textContent =
        "A code was already sent recently. Please check your inbox — or wait a moment to resend.";
    } else if (result && (result.status === "hourly_limit" || result.status === "ip_rate_limited")) {
      // Rate limit ketat — POPUP MODAL supaya user jelas ia limit,
      // bukan system error. Tiada console noise (server return normal).
      setEmailStatus("error", '<i class="ti ti-alert-circle"></i> Too many requests');
      document.getElementById("bnwOtpNoticeText").textContent = result.message;
      bnwPopup("Too Many Requests", _esc(result.message), "⏳");
    } else {
      setEmailStatus("pending", '<i class="ti ti-mail"></i> OTP resent');
      document.getElementById("bnwOtpNoticeText").textContent =
        "A new code has been sent to " + emailInput.value.trim();
    }
  } catch(e) {
    setEmailStatus("error", '<i class="ti ti-alert-circle"></i> Failed to resend');
    document.getElementById("bnwOtpNoticeText").textContent =
      (e && e.message) ? e.message : "Failed to resend OTP. Please try again.";
	  }
	  hideLoading();
	}); // end if (resendOtpEl)

// ══════════════════════════════════════════════
// GOOGLE SIGN-IN (Social Login — faster & more secure than OTP)
// ══════════════════════════════════════════════
var googleSignInBtn = document.getElementById("googleSignInBtn");
if (googleSignInBtn) googleSignInBtn.addEventListener("click", async function() {
  showLoading("Connecting to Google...");
  try {
    // Simpan wizard state SEBELUM redirect supaya tak hilang bila user balik
    saveState();

    // Dapatkan OAuth URL dari server (include redirect back to booking page)
    var currentUrl = window.location.pathname + window.location.search;
    var result = await apiCall(
      "travel_booking.api.portal_auth.get_google_login_url",
      { redirect_to: currentUrl },
      true  // GET
    );

    if (result && result.url) {
      // Redirect ke Google OAuth — user akan balik sini dengan session aktif
      window.location.href = result.url;
    } else {
      // Fallback: guna return value terus sebagai URL (legacy format)
      window.location.href = result;
    }
  } catch(e) {
    hideLoading();
    setEmailStatus("error", '<i class="ti ti-alert-circle"></i> ' +
      ((e && e.message) ? e.message : "Failed to connect to Google. Please try again."));
  }
});

// ─── Check untuk post-OAuth session on page load ──
// Bila user balik dari Google OAuth redirect, session dah authenticated.
// Function ni auto-verify email + hide OTP/social login, isi nama dari Frappe User.
function checkPostGoogleAuth() {
  // CSRF_TOKEN terisi HANYA bila session authenticated (rujuk www/booking.py)
  // — ini penanda paling reliable bahawa user baru login via Google/portal.
  var wasGuest = !CSRF_TOKEN || CSRF_TOKEN === "";

  // Jika pageData ada `user` field dan bukan Guest → user dah login
  var userData = _data.user || null;
  var isLoggedIn = userData && userData !== "Guest";

  if (isLoggedIn && state.step >= 1 && !state.otp_verified) {
    // User baru login via Google tapi belum verify di wizard ni
    var emailInput = document.getElementById("bnwBillingEmail");
    var userEmail  = (userData && userData.email) || "";

    // Isi email dari Frappe User kalau field kosong
    if (emailInput && !emailInput.value.trim() && userEmail) {
      emailInput.value = userEmail;
    }

    // Auto-verify — Google OAuth sudah sahkan identiti email
    state.otp_verified = true;

    // Hide OTP + social login section
    var otpInline     = document.getElementById("otpInline");
    var socialSection = document.getElementById("socialLoginSection");
    if (otpInline) otpInline.style.display = "none";
    if (socialSection) socialSection.classList.add("verified");

    lockEmailField();
    setEmailStatus("verified", '<i class="ti ti-circle-check"></i> Verified via Google');

    // Cuba ambil nama dari Frappe User profile — PREFILL SAHAJA, field
    // kekal boleh diedit (dahulu di-lock readOnly; keputusan produk
    // 2026-09-13: user bebas edit semula nama & telefon mereka).
    if (userData && (userData.full_name || userData.first_name)) {
      var nameInput = document.getElementById("bnwBillingName");
      var displayName = userData.full_name ||
        (userData.first_name + " " + (userData.last_name || "")).trim();
      if (nameInput && displayName && !nameInput.value.trim()) {
        nameInput.value = displayName.toUpperCase();
      }
    }
    // Telefon dari SESSION PROFILE (server-side) — field kosong sahaja.
    prefillSessionProfileFields();

    checkStep2Ready();
  }
}

// Panggil check selepas init selesai (delay sedikit pastikan DOM ready)
setTimeout(checkPostGoogleAuth, 500);

// ─── Billing Address (Step 2) — 5 medan WAJIB untuk tujuan bil/invois ───
// confirm_booking() menyimpannya sebagai Address 'Billing' (primary)
// Customer di ERPNext & mengesahkan semula di server-side. Senarai id ini
// dipakai seragam oleh: validasi Continue (checkStep2Ready), snapshot
// wizard (saveState/restoreWizard) dan payload confirm_booking.
var BILLING_ADDRESS_IDS = [
  "bnwBillingStreet", "bnwBillingCity", "bnwBillingPostcode",
  "bnwBillingState", "bnwBillingCountry",
];

var BILLING_ADDRESS_LABELS = {
  bnwBillingStreet:   "Street Address",
  bnwBillingCity:     "City",
  bnwBillingPostcode: "Postcode",
  bnwBillingState:    "State",
  bnwBillingCountry:  "Country",
};

function _billingAddressValues() {
  // Nilai trimmed semua medan billing address — satu sumber untuk
  // validasi, snapshot & payload supaya ketiga-tiga sentiasa konsisten.
  var vals = {};
  BILLING_ADDRESS_IDS.forEach(function(id) {
    var el = document.getElementById(id);
    vals[id] = el ? el.value.trim() : "";
  });
  return vals;
}

function _billingAddressComplete() {
  var vals = _billingAddressValues();
  return BILLING_ADDRESS_IDS.every(function(id) { return !!vals[id]; });
}

function checkStep2Ready() {
  var nameEl = document.getElementById("bnwBillingName");
  var name  = nameEl ? nameEl.value.trim() : "";
  var phone = _getBillingPhoneFull();
  step2NextBtn.disabled = !(name && phone && state.otp_verified && _billingAddressComplete());
}

// Full Name dipaksa UPPERCASE semasa customer menaip — bukan sekadar
// CSS visual (text-transform), tapi nilai SEBENAR yang disimpan, sebab
// billing.full_name ni terus jadi Customer.customer_name, Contact.first_name,
// DAN User.first_name/last_name (rujuk _create_customer()/_ensure_portal_user()
// dalam booking.py) — uppercase di sini automatik mengalir ke ketiga-tiga
// rekod tanpa perlu ubah backend. Cursor position dikekalkan (setSelectionRange)
// supaya tak "terlonjak" ke hujung setiap kali menaip huruf tengah-tengah nama.
var billingNameEl = document.getElementById("bnwBillingName");
if (billingNameEl) billingNameEl.addEventListener("input", function() {
  var start = this.selectionStart;
  var end   = this.selectionEnd;
  this.value = this.value.toUpperCase();
  this.setSelectionRange(start, end);
});

["billingName", "billingPhone"].forEach(function(id) {
  var el = document.getElementById("bnw" + id.charAt(0).toUpperCase() + id.slice(1));
  if (el) el.addEventListener("input", checkStep2Ready);
});

// Billing address — "input" untuk teks dan "change" untuk <select> Country
// (programmatic/pilihan dropdown tidak selalu trigger "input").
BILLING_ADDRESS_IDS.forEach(function(id) {
  var el = document.getElementById(id);
  if (!el) return;
  el.addEventListener("input", checkStep2Ready);
  el.addEventListener("change", checkStep2Ready);
});

var step2NextEl = document.getElementById("bnwStep2Next");
if (step2NextEl) step2NextEl.addEventListener("click", function() {
  var phone = _getBillingPhoneFull();
  // Validate SEBELUM proceed — sama ketat dengan library Python
  // 'phonenumbers' yang Frappe check server-side, elak customer sampai
  // ke Step 3/pembayaran dengan nombor telefon yang tak sah.
  if (typeof libphonenumber === "undefined" || !libphonenumber.isValidPhoneNumber(phone)) {
    alert('Phone number "' + phone + '" does not look like a valid number. Please check the country code and number.');
    return;
  }
  // Billing address wajib (tujuan bil) — disahkan semula server-side di
  // confirm_booking(); check di sini untuk mesej yang jelas & segera.
  var addr = _billingAddressValues();
  var missing = BILLING_ADDRESS_IDS.filter(function(id) { return !addr[id]; })
    .map(function(id) { return BILLING_ADDRESS_LABELS[id]; });
  if (missing.length) {
    alert("Please complete your billing address: " + missing.join(", ") + ".");
    return;
  }
  state.billing = {
    full_name: document.getElementById("bnwBillingName").value.trim(),
    email:     emailInput.value.trim(),
    phone:     phone,
    // Billing address — kunci disamakan dengan kontrak API confirm_booking
    address_line1: addr.bnwBillingStreet,
    city:          addr.bnwBillingCity,
    postcode:      addr.bnwBillingPostcode,
    state:         addr.bnwBillingState,
    country:       addr.bnwBillingCountry,
  };
  buildOrderSummary();
  showStep(3);
}); // end if (step2NextEl)

function buildOrderSummary() {
  // Payment Summary yang sama seperti Step 1 & 2 — render blok bilik +
  // guest melalui SHARED builder (renderCabinSummaryLines), bukan salinan
  // logik kedua. Total di sini kemudian dioverwrite oleh
  // refreshOrderSummaryTotal() dengan jumlah selepas diskaun (voucher/
  // referral/cashback) — baris diskaun di kad menerangkan beza itu.
  var data = renderCabinSummaryLines(document.getElementById("bnwOrderLines"), "No rooms selected");
  renderSummaryHead("bnwOrderSummaryTrip", "bnwOrderTotalGuests", data);
  document.getElementById("bnwOrderGrandTotal").textContent = fmt(data.grand);

  refreshPromoDiscountRow();
  updatePaymentUI();
}

// ── Payment Summary untuk Section 2 (Billing) ──
// STRUKTUR & format yang SAMA dengan kad Step 1 — Total Guests, blok
// bilik/guest, Total. Info Step 1 dibawa penuh ke sini.
function buildBookingSummary() {
  if (!document.getElementById("bnwBookingSummaryLines")) return;

  var data = renderCabinSummaryLines(
    document.getElementById("bnwBookingSummaryLines"), "No rooms selected");
  renderSummaryHead("bnwBookingSummaryTrip", "bnwBookingTotalGuests", data);

  // Total (gross — sebelum voucher/referral/cashback yang hanya dipilih
  // di Step 3).
  document.getElementById("bnwBookingGrandTotal").textContent = fmt(data.grand);
}

// Kemaskini "Total" dalam Order Summary supaya konsisten dengan calcDiscountedTotal()
// (nilai sebenar yang dipakai untuk kira bayaran) — dipanggil bila voucher/referral
// diguna atau bila payment method ditukar (kerana cashback bergantung padanya).
function refreshOrderSummaryTotal() {
  var totalEl = document.getElementById("bnwOrderGrandTotal");
  if (!totalEl) return;

  refreshPromoDiscountRow();

  // B2B — pastikan peratus net dah/sedang di-fetch untuk pakej terpilih.
  if (typeof ensureB2bPercent === "function") ensureB2bPercent();
  totalEl.textContent = fmt(calcDiscountedTotal());
  if (typeof applyB2bPercentToDisplay === "function") applyB2bPercentToDisplay();

  // Cashback row — papar hanya bila Manual Transfer dipilih & cashback aktif
  // (B2B: tidak layak cashback — slot additional discount SO dipakai untuk
  // harga net kontrak partner; voucher/referral juga disekat dalam B2B)
  var cashbackRow = document.getElementById("bnwCashbackDiscountRow");
  if (!cashbackRow) return;

  var isManual = state_payment_method === "Manual Transfer";
  var s = state_payment_settings;
  if (isManual && !isB2bMode() && s.cashback_enabled && s.cashback_percent > 0) {
    var afterVoucher  = Math.max(0, calcGrandTotal() - (state_voucher_discount || 0));
    var referralAmt   = afterVoucher * ((state_referral_percent || 0) / 100);
    var afterReferral = Math.max(0, afterVoucher - referralAmt);
    var cashbackAmt   = afterReferral * (s.cashback_percent / 100);

    var cbPctEl = document.getElementById("bnwCashbackPercentApplied");
    var cbAmtEl = document.getElementById("bnwCashbackDiscountAmt");
    if (cbPctEl) cbPctEl.textContent = s.cashback_percent;
    if (cbAmtEl) cbAmtEl.textContent = "-" + fmt(cashbackAmt);
    cashbackRow.style.display = "flex";
  } else {
    cashbackRow.style.display = "none";
  }
}

// ─── STEP 3: PAYMENT ──────────────────────────────────────
// Diisi oleh loadPaymentSettings() dari Travel Settings — nilai default dah
// ditetapkan di awal file (selepas state object) untuk elak undefined error.
// MULTI-CURRENCY: bank_accounts ialah dict {currency: {bank_name,
// account_name, account_number}} — dipilih ikut state.package_currency
// bila render (rujuk renderPaymentSettingsUI()), sebab currency sebenar
// booking BELUM diketahui semasa loadPaymentSettings() jalan (page load,
// sebelum customer pilih Trip/Package).
async function loadPaymentSettings() {
  try {
    var result = await apiCall("travel_booking.api.booking.get_payment_settings", {}, true);
    if (result && !result.exc) {
      state_payment_settings = {
        bank_accounts:           (result.bank_accounts && Object.keys(result.bank_accounts).length)
                                    ? result.bank_accounts : state_payment_settings.bank_accounts,
        cashback_enabled:        !!result.cashback_enabled,
        cashback_percent:        result.cashback_percent || 0,
        default_deposit_percent: result.default_deposit_percent || 20,
        // Capability flag backend: halaman Manual Checkout disokong →
        // resit diisi di halaman tu (bukan inline di Step 3).
        manual_checkout:         result.manual_checkout === true,
        online_payment_enabled:  result.online_payment_enabled !== false,
        online_payment_min_amount: parseFloat(result.online_payment_min_amount) || 0,
      };
    }
  } catch (e) {
    // Diam-diam guna fallback di atas — booking tetap boleh diteruskan.
  }
  renderPaymentSettingsUI();
}

function renderPaymentSettingsUI() {
  // Guard: state_payment_settings mungkin belum di-initialize kalau fungsi ini
  // dipanggil awal (sebelum declaration sampai ke line tersebut). Gunakan
  // default values sebagai fallback.
  var s = state_payment_settings || {
    bank_accounts: {
      MYR: { bank_name: "Maybank", account_name: "Rarecation Sdn Bhd", account_number: "1234 5678 9012" }
    },
    cashback_enabled: true,
    cashback_percent: 5,
    default_deposit_percent: 20,
    manual_checkout: false,
    online_payment_enabled: true,
    online_payment_min_amount: 0
  };

  // MULTI-COMPANY: bank details (Manual Transfer) ikut CURRENCY BILLING
  // (currency native pakej terpilih) — customer dicaj dalam currency itu
  // oleh company yang sepadan (SO/Stripe/Payment Entry), jadi mereka kena
  // transfer ke bank account yang dikonfigurasikan untuk currency itu
  // (Travel Settings > Multi Currency Account → bank_account).
  var currency = billingCurrency();
  var bankInfo = (s.bank_accounts && s.bank_accounts[currency]) || null;

  // Bank transfer details
  var bankNameEl = document.getElementById("bnwBankNameDisplay");
  var acctNameEl = document.getElementById("bnwBankAccountNameDisplay");
  var acctNoEl   = document.getElementById("bnwBankAccountNumberDisplay");
  if (bankNameEl) bankNameEl.textContent = bankInfo ? bankInfo.bank_name : "";
  if (acctNameEl) acctNameEl.textContent = bankInfo ? bankInfo.account_name : "";
  if (acctNoEl)   acctNoEl.textContent   = bankInfo ? bankInfo.account_number : "";

  // Sembunyikan pilihan "Manual Bank Transfer" sepenuhnya kalau admin
  // belum konfigurasikan Bank Account untuk currency package ni (rujuk
  // dokumen reka bentuk multi-currency: "sembunyikan pilihan payment,
  // bukan fallback senyap ke MYR" — elak customer transfer duit currency
  // asing ke bank yang salah/tak ditrack betul).
  var labelManualEl = document.getElementById("bnwLabelManual");
  if (labelManualEl) {
    if (bankInfo) {
      labelManualEl.style.display = "";
    } else {
      labelManualEl.style.display = "none";
      // Kalau customer TERLANJUR dah pilih Manual Transfer sebelum tukar
      // ke currency yang tiada Manual Transfer — paksa balik ke Online
      // Payment (satu-satunya pilihan yang pasti sah untuk semua currency,
      // rujuk "Pilihan A" — satu akaun Stripe untuk semua currency).
      var manualRadio = labelManualEl.querySelector("input[type=radio]");
      if (manualRadio && manualRadio.checked) {
        var onlineRadio = document.querySelector('input[name="paymentMethod"][value="Online Payment"]');
        if (onlineRadio) {
          onlineRadio.checked = true;
          onPaymentMethodChange(onlineRadio);
        }
      }
    }
  }

  // Online Payment radio visibility — diuruskan oleh evaluateOnlinePayment()
  // (single source of truth: gateway configured + jumlah caj customer
  // mencukupi online_payment_min_amount). Dipanggil juga dari refreshPaySummary
  // bila customer edit amount, supaya Online boleh
  // muncul/hilang ikut jumlah yang dicaj.
  evaluateOnlinePayment();

  // Cashback badge — sembunyi terus kalau admin matikan cashback ATAU
  // Manual Transfer sendiri tak available untuk currency ni (tiada bank
  // untuk terima transfer = tiada cashback untuk ditawarkan).
  var badge = document.getElementById("bnwCashbackBadge");
  var note  = document.getElementById("bnwCashbackNote");
  if (bankInfo && s.cashback_enabled && s.cashback_percent > 0) {
    if (badge) { badge.textContent = s.cashback_percent + "% cashback"; badge.style.display = ""; }
    if (note)  { note.textContent  = "Get " + s.cashback_percent + "% cashback when you pay via bank transfer"; note.style.display = ""; }
  } else {
    if (badge) badge.style.display = "none";
    if (note)  note.style.display = "none";
    if (labelManualEl) labelManualEl.classList.add("bnw-no-cashback");
  }

  // Refresh total/pay summary sekiranya method dah dipilih dan cashback berbeza dari fallback
  if (typeof updatePaymentUI === "function") updatePaymentUI();
  // Refresh anggaran deposit Step 1 sekiranya cabin dah dipilih sebelum settings sampai
  if (typeof updateTotals === "function") updateTotals();
}

function onVoucherBtnClick() {
  // Butang TUNGGAL — toggle ikut state semasa. Bila voucher tak aktif,
  // klik = "Apply" (validate & apply kod dari input). Bila voucher DAH
  // aktif, klik SAMA butang tu (teks dah bertukar "Remove") = buang kod,
  // reset totals, unlock input untuk kod baharu.
  if (state_voucher_code) {
    removeVoucher();
  } else {
    applyVoucher();
  }
}

async function applyVoucher() {
  var code = document.getElementById("bnwVoucherInput").value.trim().toUpperCase();
  if (!code) return;

  var btn = document.getElementById("bnwVoucherBtn");
  btn.disabled = true;
  btn.textContent = "Checking...";

  var grand = calcGrandTotal();

  // Hantar breakdown per-cabin (sama struktur dengan payload confirm_booking)
  // supaya backend boleh kira diskaun ikut SCOPE voucher (subtotal cabin
  // yang match sahaja), bukan grand_total keseluruhan.
  var activeSelectionsForVoucher = state.rooms
    .filter(function(r) { return r.room_category && (r.main_guests + r.extra_beds + r.infants) > 0; })
    .map(function(r) {
      return {
        room_category: r.room_category,
        main_guests:   r.main_guests,
        extra_beds:    r.extra_beds,
        infants:       r.infants,
      };
    });

  try {
    var result = await apiCall(
      "travel_booking.api.booking.validate_voucher",
      {
        code:            code,
        trip_group_date: state.trip_group_date,
        grand_total:     grand,
        email:           state.billing ? state.billing.email : "",
        selections:      JSON.stringify(activeSelectionsForVoucher),
        trip_package:    state.trip_package,
        is_cruise:       state.is_cruise_trip,
      },
      true  // GET
    );

    if (result.valid) {
      state_voucher_code     = code;
      state_voucher_discount = result.discount_amount;

      // Show discount row
      document.getElementById("bnwVoucherDiscountRow").style.display = "flex";
      document.getElementById("bnwVoucherCodeApplied").textContent   = code;
      document.getElementById("bnwVoucherDiscountAmt").textContent    = "-" + fmt(result.discount_amount);

      // Kunci input (elak edit kod yang dah aktif) — butang sendiri TAK
      // dikunci, sebaliknya bertukar fungsi jadi "✕" (buang kod, rujuk
      // onVoucherBtnClick() — satu butang, dua peranan ikut state).
      document.getElementById("bnwVoucherInput").disabled = true;
      btn.textContent = "\u2715";
      btn.classList.add("bnw-btn-voucher-applied");

      // Show success message
      showVoucherMsg("success", "✓ " + result.message);

      // Update totals
      updatePaymentUI();
    } else {
      state_voucher_code     = "";
      state_voucher_discount = 0;
      document.getElementById("bnwVoucherDiscountRow").style.display = "none";
      btn.textContent = "Apply";
      showVoucherMsg("error", result.message);
      updatePaymentUI();
    }
  } catch(e) {
    btn.textContent = "Apply";
    showVoucherMsg("error", "Failed to validate voucher. Please try again.");
  }

  btn.disabled = false;
}

function removeVoucher() {
  state_voucher_code     = "";
  state_voucher_discount = 0;

  document.getElementById("bnwVoucherDiscountRow").style.display = "none";
  document.getElementById("bnwVoucherMsg").style.display = "none";

  var input = document.getElementById("bnwVoucherInput");
  input.disabled = false;
  input.value = "";

  var btn = document.getElementById("bnwVoucherBtn");
  btn.textContent = "Apply";
  btn.classList.remove("bnw-btn-voucher-applied");

  updatePaymentUI();
}



function showVoucherMsg(type, msg) {
  var el = document.getElementById("bnwVoucherMsg");
  el.style.display = "block";
  el.style.color   = type === "success" ? "var(--rc-green)" : "#CC0000";
  el.textContent   = msg;
}

function onAffiliateBtnClick() {
  // Butang TUNGGAL — sama pattern dengan onVoucherBtnClick().
  if (state_affiliate_code) {
    removeAffiliateCode();
  } else {
    applyAffiliateCode();
  }
}

async function applyAffiliateCode() {
  var code = document.getElementById("bnwAffiliateInput").value.trim().toUpperCase();
  if (!code) return;

  var btn = document.getElementById("bnwAffiliateBtn");
  btn.disabled = true;
  btn.textContent = "Checking...";

  try {
    var result = await apiCall(
      "travel_booking.api.booking.validate_affiliate_code",
      { code: code, trip_group_date: state.trip_group_date },
      true  // GET
    );

    if (result.valid) {
      state_affiliate_code   = code;
      state_referral_percent = result.discount_percent;

      if (state_referral_percent > 0) {
        // Ada discount sebenar untuk customer — papar row + amount.
        document.getElementById("bnwAffiliateDiscountRow").style.display = "flex";
        document.getElementById("bnwAffiliateCodeApplied").textContent   = code;
        // Amount papar dikira dari baki SELEPAS voucher (tier B) — sepadan backend.
        var afterVoucher   = Math.max(0, calcGrandTotal() - (state_voucher_discount || 0));
        var referralAmount = Math.round(afterVoucher * (state_referral_percent / 100) * 100) / 100;
        document.getElementById("bnwAffiliateDiscountAmt").textContent = "-" + fmt(referralAmount);
      } else {
        // Kod SAH (affiliate tetap dapat commission bila SO/SI dibayar
        // penuh) tapi admin belum konfigurasikan % discount customer di
        // Travel Settings — jangan papar row discount dengan "-RM 0.00"
        // yang mengelirukan; state_affiliate_code tetap disimpan untuk
        // dihantar ke confirm_booking() (attribution affiliate kekal).
        document.getElementById("bnwAffiliateDiscountRow").style.display = "none";
      }

      // Kod dah aktif — SEMBUNYIKAN input + butang Apply sepenuhnya supaya
      // customer TIDAK boleh membuang kod affiliate dari booking mereka
      // (attribution kekal sehingga confirm_booking). Kod yang diguna
      // dipaparkan sebagai teks sahaja (bnwAffiliateAppliedBox). Mesej
      // success tambahan TIDAK diperlukan lagi — applied box + discount
      // row (jika ada) sudah cukup; bnwAffiliateMsg kekal untuk error
      // sahaja (kod tak sah / validasi gagal).
      document.getElementById("bnwAffiliateInputRow").style.display = "none";
      document.getElementById("bnwAffiliateAppliedBox").style.display = "block";
      document.getElementById("bnwAffiliateAppliedCode").textContent = code;
      // Buang mesej error stale (cth "Invalid referral code." dari percubaan
      // sebelumnya) — tanpa ni ia terus melekat di bawah applied box.
      document.getElementById("bnwAffiliateMsg").style.display = "none";

      updatePaymentUI();
    } else {
      state_affiliate_code   = "";
      state_referral_percent = 0;
      document.getElementById("bnwAffiliateDiscountRow").style.display = "none";
      btn.textContent = "Apply";
      showAffiliateMsg("error", result.message);
      updatePaymentUI();
    }
  } catch (e) {
    btn.textContent = "Apply";
    showAffiliateMsg("error", "Failed to validate referral code. Please try again.");
  }

  btn.disabled = false;
}

function removeAffiliateCode() {
  state_affiliate_code   = "";
  state_referral_percent = 0;

  // Buang juga cookie rc_aff — customer yang sengaja membuang kod tidak
  // mahu kod itu di-apply semula (prefill / inquiry) pada kunjungan
  // akan datang.
  document.cookie = "rc_aff=; path=/; max-age=0; SameSite=Lax";

  document.getElementById("bnwAffiliateDiscountRow").style.display = "none";
  document.getElementById("bnwAffiliateMsg").style.display = "none";

  // Pulihkan kedua-dua keadaan UI. NOTA: bila kod aktif, input row
  // disembunyikan sepenuhnya — jadi fungsi ni kini TIDAK lagi dicapai
  // dari UI (tiada butang ✕); kekal untuk kes programatik sahaja.
  document.getElementById("bnwAffiliateInputRow").style.display = "";
  document.getElementById("bnwAffiliateAppliedBox").style.display = "none";

  var input = document.getElementById("bnwAffiliateInput");
  input.disabled = false;
  input.value = "";

  var btn = document.getElementById("bnwAffiliateBtn");
  btn.textContent = "Apply";
  btn.classList.remove("bnw-btn-voucher-applied");

  updatePaymentUI();
}


function prefillAffiliateCodeFromUrl() {
  // PENTING: guna parameter 'sp' (sales partner), BUKAN 'ref'. 'ref' sudah
  // digunakan checkStripeReturn() untuk booking_number selepas redirect
  // Stripe (?ref=RCXXXXXX&step=confirm&pr=...) — kalau function ni turut
  // baca 'ref' untuk affiliate code, customer yang balik dari bayaran
  // Stripe akan tersalah dapat booking_number diproses SEBAGAI kod
  // affiliate (dua maksud berlainan berkongsi satu nama parameter). 'sp'
  // parameter baharu yang tak bertembung dengan mana-mana penggunaan lain.
  //
  // Priority: URL ?sp= → restored wizard snapshot → bnw_cart → cookie
  // rc_aff → kod referral SENDIRI session user (pre-aktivasi affiliate).
  // Lima sumber jaminan kod affiliate tak hilang: deep-link baharu dari
  // trip-detail, refresh selepas taip manual, handoff dari trip-detail
  // via cart, KEMBALI BERHARI-HARI KEMUDIAN melalui cookie (disediakan
  // oleh affiliate_capture.js bila customer mula-mula mendarat dari link
  // affiliate di mana-mana page), dan user yang DIDAPATI ada profil
  // affiliate sah — booking dia di-pre-activate dengan kod sendiri.
  var params = new URLSearchParams(window.location.search);

  // Skip pada screen confirmation pasca-Stripe — booking dah dibuat, kod
  // affiliate sudah dipersist server-side di confirm_booking.
  if (params.get("step") === "confirm") return;

  var code = (params.get("sp") || "").trim().toUpperCase();
  if (!code) code = (state_affiliate_code || "").trim().toUpperCase();
  if (!code) {
    try {
      var _c = sessionStorage.getItem("bnw_cart");
      if (_c) code = (JSON.parse(_c).affiliate_code || "").trim().toUpperCase();
    } catch (_e) {}
  }
  if (!code) {
    var _ck = document.cookie.match(/(?:^|;\s*)rc_aff=([^;]+)/);
    if (_ck) code = decodeURIComponent(_ck[1]).trim().toUpperCase();
  }
  // Pre-aktivasi affiliate — fallback TERAKHIR: kod referral sendiri
  // session user dari pageData (dikira server-side dari Affiliate
  // Profile "Verified"; enforcement sebenar di confirm_booking()). Isyarat
  // EKSPLISIT di atas (?sp=/snapshot/cart/cookie — kod affiliate lain)
  // sentiasa diutamakan. B2B on-behalf di-skip: kod referral dilarang
  // atas harga net kontrak partner (server pun menolaknya).
  var _own = String((_data && _data.own_affiliate_code) || "").trim();
  // Guard: "None"/"null" (render server lama/stale) BUKAN kod sebenar —
  // abaikan supaya input kekal kosong, jangan pre-fill dengan "NONE".
  if (/^(none|null|undefined)$/i.test(_own)) _own = "";
  if (!code && _own
      && !(typeof isB2bMode === "function" && isB2bMode())) {
    code = _own.toUpperCase();
  }
  if (!code) return;

  var input = document.getElementById("bnwAffiliateInput");
  if (!input) return;

  input.value = code;
  applyAffiliateCode();
}

function showAffiliateMsg(type, msg) {
  var el = document.getElementById("bnwAffiliateMsg");
  el.style.display = "block";
  el.style.color   = type === "success" ? "var(--rc-green)" : "#CC0000";
  el.textContent   = msg;
}

function onPaymentMethodChange(radio) {
  // Sebelum tukar method: kenal pasti amaun semasa samada min/full
  // bagi method LAMA. Bila cashback aktif (Travel Settings), min/max berbeza
  // antara Online Payment (tanpa cashback) dan Manual Transfer (dengan
  // cashback) — tanpa remap ni, amaun "full" lama (cth RM 950 selepas
  // cashback) masih berada dalam range baru dan terus terpapar bila tukar
  // balik ke Online (patut RM 1000); amaun bawah min baru pula terlompat
  // terus ke full oleh clamp dalam updatePaymentUI.
  var prevMin = getEffectiveMin(), prevMax = getMaxPay();
  var wasMin   = state_payment_amount > 0 && Math.abs(state_payment_amount - prevMin) < 0.001;
  var wasFull  = state_payment_amount > 0 && Math.abs(state_payment_amount - prevMax) < 0.001;

  state_payment_method = radio.value;
  updatePaymentUI();

  // Re-apply amaun ikut range method BARU. Amaun custom (yang pelanggan
  // taip sendiri) dibiarkan — updatePaymentUI dah clamp ke range sah.
  // Pay Later tiada amount (0) — jangan re-apply.
  if ((wasMin || wasFull) && state_payment_method !== "Pay Later") {
    setPayAmount(wasMin ? getEffectiveMin() : getMaxPay());
  }
}

function getDiscounted() { return calcDiscountedTotal(); }
// Amaun minimum (Manual / Pay Later): MIN_PAYMENT_AMOUNT tetap — peratus
// deposit lalai TIDAK lagi mengehadkan minimum bayaran. Di-cap pada jumlah
// penuh (trip yang sangat murah). Backend legasi: deposit % (peraturan lama).
function getMinPay() {
  if (isLegacyBackend()) {
    return Math.round(getDiscounted() * (state_payment_settings.default_deposit_percent / 100) * 100) / 100;
  }
  return Math.min(getMaxPay(), MIN_PAYMENT_AMOUNT);
}
function getMaxPay()    { return Math.round(getDiscounted() * 100) / 100; }

// Lantai bayaran Online — diangkat ke online_payment_min_amount (min
// gateway, cth Stripe minimum per currency) bila ia lebih tinggi dari
// MIN_PAYMENT_AMOUNT, di-cap pada jumlah penuh. Online cuma disembunyikan
// bila jumlah penuh trip sendiri < min gateway (lihat evaluateOnlinePayment).
function getOnlineMinPay() {
  var base = getMinPay();
  var full = getMaxPay();
  var onlineMin = parseFloat((state_payment_settings || {}).online_payment_min_amount) || 0;
  if (!onlineMin) return base;
  return Math.min(Math.max(base, onlineMin), full);
}

// Lantai minimum berkesan ikut kaedah pembayaran: Online guna getOnlineMinPay
// (diangkat ke min gateway), lain-lain guna MIN_PAYMENT_AMOUNT (getMinPay).
function getEffectiveMin() {
  return (state_payment_method === "Online Payment") ? getOnlineMinPay() : getMinPay();
}

function refreshPaySummary() {
  var min = getEffectiveMin(), max = getMaxPay();
  var balance = Math.max(0, Math.round((max - state_payment_amount) * 100) / 100);
  var isPartial = state_payment_amount < max - 0.001;

  // Guard: semua elemen Step 3 (Payment)
  var noticeEl = document.getElementById("bnwDepositNotice");
  if (noticeEl) noticeEl.style.display = isPartial ? "flex" : "none";

  var balEl = document.getElementById("bnwBalanceAmt");
  if (balEl) balEl.textContent = fmt(balance);

  var payAmtEl = document.getElementById("bnwPayNowAmount");
  if (payAmtEl) payAmtEl.textContent = " — " + fmt(state_payment_amount);

  // Re-eval Online Payment availability — jumlah caj mungkin berubah
  // (edit amount custom), dan minimum amount bergantung padanya.
  evaluateOnlinePayment();
}

// ─── Online Payment availability (single source of truth) ──────────────
// Online Payment radio boleh dipilih kalau: (a) admin dah configure Payment
// Gateway Account (online_payment_enabled) DAN (b) jumlah caj customer
// mencukupi online_payment_min_amount (Stripe ada minimum charge per
// currency). Bila tak available, sembunyikan radio + note, dan kalau Online
// terlanjur dipilih, fallback ke Manual Transfer (kalau bank configured)
// atau Held Booking (Pay Later). Dipanggil dari renderPaymentSettingsUI
// (settings load) dan refreshPaySummary (bila customer edit amount).
function evaluateOnlinePayment() {
  var s = state_payment_settings || {};
  // MULTI-COMPANY: ketersediaan payment ikut CURRENCY BILLING (pakej) —
  // gateway/bank dikonfigurasikan per-currency dalam axis.
  var currency = billingCurrency();
  var bankInfo = (s.bank_accounts && s.bank_accounts[currency]) || null;
  var gatewayForCurrency = (s.online_payment_by_currency && s.online_payment_by_currency[currency]);
  var minAmount = parseFloat(s.online_payment_min_amount) || 0;

  var fullTotal = getMaxPay();

  // Gateway mesti dikonfigurasikan khusus untuk currency billing (axis
  // per-currency); flag global hanya fallback untuk struktur lama.
  var gatewayOk = (gatewayForCurrency !== undefined)
    ? !!gatewayForCurrency
    : (s.online_payment_enabled !== false);

  // GUARD: semasa page load BELUM ada room dipilih — fullTotal = 0. Tanpa
  // guard ni, amountOk = false (0 < min gateway) → Online terus disembunyikan
  // dan radio force-switch ke Manual Transfer walaupun customer TAK pilih
  // apa-apa lagi. Akibatnya bila sampai Step 3, Total mengejut berkurang
  // (cashback Manual Transfer) berbanding Total yang sama dilihat di Step
  // 1 & 2. Bila tiada pilihan bilik, kekalkan ketersediaan ikut gateway
  // sahaja dan JANGAN force-switch kaedah bayaran.
  var nothingSelected = fullTotal <= 0.001;
  var amountOk = nothingSelected || !minAmount || fullTotal >= minAmount - 0.001;
  var available = gatewayOk && amountOk;

  var labelOnlineEl = document.getElementById("bnwLabelOnline");
  if (labelOnlineEl) labelOnlineEl.style.display = available ? "" : "none";

  // Note: tunjuk bila Online disembunyikan kerana jumlah penuh trip terlalu
  // rendah untuk min gateway (gateway OK tapi total < min).
  var noteEl = document.getElementById("bnwOnlineMinNote");
  if (noteEl) {
    if (gatewayOk && !amountOk) {
      noteEl.textContent = "Online payment unavailable — total is below the minimum (" + fmt(minAmount) + ").";
      noteEl.style.display = "";
    } else {
      noteEl.style.display = "none";
    }
  }

  // Kalau Online disembunyikan tapi customer terlanjur pilih — fallback ke
  // Manual Transfer (kalau bank configured) atau Held Booking (Pay Later).
  if (!available && labelOnlineEl) {
    var onlineRadioEl = labelOnlineEl.querySelector("input[type=radio]");
    if (onlineRadioEl && onlineRadioEl.checked) {
      var fallback = bankInfo
        ? document.querySelector('input[name="paymentMethod"][value="Manual Transfer"]')
        : null;
      if (!fallback) {
        fallback = document.querySelector('input[name="paymentMethod"][value="Pay Later"]');
      }
      if (fallback) {
        fallback.checked = true;
        onPaymentMethodChange(fallback);
      }
    }
  }
}

function validatePay() {
  var err = document.getElementById("bnwPayAmountError");
  var btn = document.getElementById("bnwPayNowBtn");

  // Guard: kalau elemen error tak wujud (Step 3 belum render), skip validation UI
  if (!err) return true;

  // Pay Later: tiada bayaran dibuat sekarang (amount sentiasa 0) — skip
  // sepenuhnya validation min/max deposit/full, sebab tiada "amount"
  // untuk disahkan langsung dalam kes ni.
  if (state_payment_method === "Pay Later") {
    err.style.display = "none";
    if (btn) btn.disabled = false;
    return true;
  }

  var min = getEffectiveMin(), max = getMaxPay();
  var ok  = true;
  if (state_payment_amount < min) {
    err.style.display = "block";
    // Bila Online & minimum diangkat ke min gateway, label "(online
    // payment minimum)" lebih tepat.
    var raised = state_payment_method === "Online Payment" && min > getMinPay() + 0.001;
    var minNote = raised ? " (online payment minimum)."
      : (isLegacyBackend() ? " (" + state_payment_settings.default_deposit_percent + "% deposit)." : ".");
    err.textContent = "Minimum payment is " + fmt(min) + minNote;
    ok = false;
  } else if (state_payment_amount > max) {
    err.style.display = "block";
    err.textContent = "Maximum payment is " + fmt(max) + " (full amount).";
    ok = false;
  } else {
    err.style.display = "none";
  }
  if (btn) btn.disabled = !ok;
  return ok;
}

function setPayAmount(v) {
  var min = getEffectiveMin(), max = getMaxPay();
  if (isNaN(v)) v = max;
  v = Math.max(min, Math.min(max, Math.round(v * 100) / 100));
  state_payment_amount = v;
  document.getElementById("bnwPayAmountInput").value = v;
  validatePay();
  refreshPaySummary();
}

function updatePaymentUI() {
  var isPayLater = state_payment_method === "Pay Later";

  var min = getEffectiveMin(), max = getMaxPay();

  // Guard: elemen Step 3 (Payment) mungkin belum wujud bila fungsi ini
  // dipanggil awal (semasa init dari cart, user masih di Step 1).

  // MULTI-COMPANY: prefix input "Payment Amount" — amaun yang customer
  // BAYAR sentiasa dalam CURRENCY BILLING (currency native pakej —
  // dicaj Stripe/Payment Entry oleh company berkenaan), jadi prefix
  // mesti billingSymbol().
  var prefixEl = document.getElementById("bnwPayAmountPrefix");
  if (prefixEl) prefixEl.textContent = billingSymbol();

  var inp = document.getElementById("bnwPayAmountInput");
  if (inp) { inp.min = min; inp.max = max; }

  if (isPayLater) {
    // Pay Later: tiada bayaran sekarang — amount sentiasa 0.
    state_payment_amount = 0;
  } else if (!state_payment_amount || state_payment_amount > max || state_payment_amount < min) {
    // Default to full payment, or clamp an existing amount into the new range
    state_payment_amount = max;
  }
  if (inp) inp.value = state_payment_amount;

  // Sembunyikan seluruh card "Payment Amount" untuk Pay Later — tiada
  // amaun relevan bila tiada bayaran dibuat sekarang.
  var amountCard = document.getElementById("bnwPaymentAmountCard");
  if (amountCard) amountCard.style.display = isPayLater ? "none" : "block";

  // Payment method cards
  //
  // PENTING: kedua-dua card LABEL (.selected class, untuk warna/border
  // highlight) DAN radio input SEBENAR (.checked, untuk dot visual
  // browser native) MESTI disegerakkan dengan state_payment_method di
  // SINI. Sebelum ni, function ni cuma toggle .selected class — radio
  // input's .checked property (yang datang dari attribute HTML statik
  // "checked" pada radio "Online Payment") TAK PERNAH dikemas kini bila
  // state_payment_method direstore dari snapshot (cth selepas refresh
  // page dengan Manual Transfer dipilih sebelum ni) — punca bug radio
  // dot papar "Online Payment" walhal Bank Transfer Details/fields
  // Manual Transfer yang sebenarnya aktif di bawah.
  var radioOnline = document.querySelector('input[name="paymentMethod"][value="Online Payment"]');
  var radioManual = document.querySelector('input[name="paymentMethod"][value="Manual Transfer"]');
  var radioPayLater = document.querySelector('input[name="paymentMethod"][value="Pay Later"]');
  if (radioOnline) radioOnline.checked = state_payment_method === "Online Payment";
  if (radioManual) radioManual.checked = state_payment_method === "Manual Transfer";
  if (radioPayLater) radioPayLater.checked = isPayLater;

  // Guard: label elements (Step 3) mungkin belum wujud
  var labelOnlineEl = document.getElementById("bnwLabelOnline");
  var labelManualEl = document.getElementById("bnwLabelManual");
  // Toggle class "bnw-radio-selected" (BUKAN "selected") — itulah kelas CSS
  // yang beri highlight gold (booknow.css:.bnw-radio-selected). Sebelum ni
  // JS toggle "selected" (tiada CSS) + HTML hardcode "bnw-radio-selected" pada
  // Online → highlight terkatung pada Online, tak ikut pilihan customer.
  if (labelOnlineEl) labelOnlineEl.classList.toggle("bnw-radio-selected", state_payment_method === "Online Payment");
  if (labelManualEl) labelManualEl.classList.toggle("bnw-radio-selected", state_payment_method === "Manual Transfer");
  var labelPayLaterEl = document.getElementById("bnwLabelPayLater");
  if (labelPayLaterEl) labelPayLaterEl.classList.toggle("bnw-radio-selected", isPayLater);

  var isManual = state_payment_method === "Manual Transfer";
  // Kad butiran bank + resit INLINE hanya untuk mod LEGASI (backend belum
  // menyokong halaman Manual Checkout). Aliran semasa: tiada borang di
  // Step 3 — butang bawa customer ke /manual-checkout.
  var manualCardEl = document.getElementById("bnwManualTransferCard");
  if (manualCardEl) manualCardEl.style.display = isLegacyManualInline() ? "block" : "none";
  var payNowLabelEl = document.getElementById("bnwPayNowLabel");
  if (payNowLabelEl) {
    payNowLabelEl.textContent = isPayLater ? "Confirm Booking"
      : (isManual ? (isLegacyManualInline() ? "Submit Booking" : "Continue to Payment") : "Pay Now");
  }

  validatePay();
  refreshPaySummary();
  refreshOrderSummaryTotal();
}

// Payment-amount input wiring
// Medan amount HANYA menerima format float currency — digit + maks 2 titik
// perpuluhan. Sanitasi di input (potong perpuluhan ke-3 dan selepasnya) dan
// normalisasi di blur (toFixed(2)); alert-level sahaja — tiada blok keras
// semasa menaip (nilai akhir tetap di-clamp oleh setPayAmount/validatePay).
function sanitizeAmountInput(input) {
  var v = String(input.value || "");
  var m = v.match(/^\d*(?:\.\d{0,2})?/);
  var clean = m ? m[0] : "";
  if (clean !== v) input.value = clean;
  return clean;
}
var payInputEl = document.getElementById("bnwPayAmountInput");
if (payInputEl) {
  payInputEl.addEventListener("input", function() {
    sanitizeAmountInput(this);
    state_payment_amount = parseFloat(this.value);
    if (isNaN(state_payment_amount)) state_payment_amount = 0;
    // Amount sentiasa float currency 2dp dalam state — elak artifact
    // seperti 123.45600 tersebar ke summary/pengiraan.
    state_payment_amount = Math.round(state_payment_amount * 100) / 100;
    validatePay();
    refreshPaySummary();
  });
  payInputEl.addEventListener("blur", function() {
    var v = parseFloat(this.value);
    if (!isNaN(v) && this.value !== "") this.value = v.toFixed(2);
    setPayAmount(v);
  });
} // end if (payInputEl)

// ─── STEP 3: TERMS & CONDITIONS + MESSAGE TO ADMIN ─────────────────────
// Panel dirender server-side (booknow.py) HANYA bila dokumen Booking Terms
// and Condition aktif wujud. Gate frontend di sini adalah UX — gate sebenar
// disahkan semula server-side dalam confirm_booking() (terms_reference
// mesti padan dokumen aktif semasa), jadi nilai-nilai ini tidak dipercayai
// begitu sahaja di backend.
function getTermsCheckbox()  { return document.getElementById("bnwTermsAccept"); }
function getTermsCard()      { return document.getElementById("bnwTermsCard"); }
function getTermsRef() {
  var card = getTermsCard();
  return card ? (card.getAttribute("data-terms-name") || "") : "";
}
function customerMessageEl() { return document.getElementById("bnwCustomerMessage"); }
function customerMessageValue() {
  var el = customerMessageEl();
  return el ? el.value.trim() : "";
}
// Bila panel T&C tidak wujud (tiada dokumen aktif), tiada syarat di
// frontend — konsisten dengan server yang skip gate bila tiada dokumen.
function isTermsAccepted() {
  var cb = getTermsCheckbox();
  return (!cb) ? true : !!cb.checked;
}
function showTermsError(show) {
  var err = document.getElementById("bnwTermsError");
  var lbl = document.getElementById("bnwTermsAcceptLabel");
  if (err) err.style.display = show ? "flex" : "none";
  if (lbl) lbl.classList.toggle("bnw-terms-accept--alert", !!show);
}
function syncTermsAcceptLabel() {
  var lbl = document.getElementById("bnwTermsAcceptLabel");
  var cb  = getTermsCheckbox();
  if (lbl && cb) lbl.classList.toggle("is-checked", !!cb.checked);
}

var _termsCb = getTermsCheckbox();
if (_termsCb) {
  _termsCb.addEventListener("change", function() {
    if (_termsCb.checked) showTermsError(false);
    syncTermsAcceptLabel();
    // Persist tick dalam snapshot wizard — customer yang balik dari
    // checkout (Stripe "Back") tak perlu setuju semula secara senyap.
    saveState();
  });
}
var _msgEl = customerMessageEl();
if (_msgEl) {
  _msgEl.addEventListener("input", function() {
    var cnt = document.getElementById("bnwMessageCount");
    if (cnt) cnt.textContent = String(_msgEl.value.length);
  });
  _msgEl.addEventListener("blur", function() { saveState(); });
}

function calcGrandTotal() {
  // Kira PER-CABIN dari state.rooms — model SLOT (Main Guest/Extra Bed/
  // Infant), cermin EXACT backend _build_so_items() / _price_selection().
  var total = 0;
  state.rooms.forEach(function(r) {
    if ((r.main_guests + r.extra_beds + r.infants) === 0) return;
    var c = cabinByCategory(r.room_category);
    if (!c) return;
    total += priceRoomSelection(c.pricing, r.main_guests, r.extra_beds, r.infants);
  });
  return total;
}

function calcDiscountedTotal() {
  // Tier B: voucher dulu (dari jumlah asal), referral % kemudian (dari baki selepas voucher).
  // PENTING: round ke 2 titik perpuluhan pada SETIAP langkah — sepadan
  // tepat dengan backend (booking.py: referral_discount = round(grand_total
  // * (referral_percent / 100), 2)) — elak nilai floating-point tak
  // dibundarkan (cth 5.486) terbawa ke pengiraan seterusnya/paparan.
  var afterVoucher = Math.max(0, calcGrandTotal() - (state_voucher_discount || 0));
  var referralAmt  = Math.round(afterVoucher * ((state_referral_percent || 0) / 100) * 100) / 100;
  var afterReferral = Math.max(0, Math.round((afterVoucher - referralAmt) * 100) / 100);

  // B2B net rate — dikira di UI untuk paparan sahaja; backend apply
  // sebagai Additional Discount SO (apply_discount_on = Grand Total).
  // Voucher/referral sentiasa 0 dalam mod B2B (disekat), jadi asasnya
  // sentiasa harga runcit penuh — sepadan dengan pengiraan ERPNext.
  var b2bPct = isB2bMode() ? (state_b2b_percent || 0) : 0;
  if (b2bPct > 0) {
    return Math.max(0, Math.round(afterReferral * (1 - b2bPct / 100) * 100) / 100);
  }

  // Manual Transfer cashback — dikira di UI untuk paparan sahaja; jumlah
  // sebenar yang dicaj tetap dikira & disahkan semula di backend
  // (booking_engine.confirm_booking). SO membawa diskaun voucher/referral
  // sebagai Additional Discount (grand_total NET); cashback sahaja yang
  // direkodkan sebagai DEDUCTION pada Payment Entry manual (debit ke akaun
  // Marketing Expenses company).
  // (B2B tidak layak cashback — slot additional discount dipakai untuk net.)
  if (state_payment_method === "Manual Transfer" &&
      state_payment_settings.cashback_enabled &&
      state_payment_settings.cashback_percent > 0) {
    var cashbackAmt = Math.round(afterReferral * (state_payment_settings.cashback_percent / 100) * 100) / 100;
    return Math.max(0, Math.round((afterReferral - cashbackAmt) * 100) / 100);
  }
  return afterReferral;
}

/* Pemampatan imej resit (client-side) — kritikal untuk foto kamera
   (3-8MB) yang jika tidak akan melebihi cap 5MB endpoint AI OCR dan
   lembap untuk dihantar/di-OCR. Canvas resize ke maks 1600px sisi
   terpanjang + JPEG 0.85 → biasanya ~200-500KB. Hanya dilakukan bila
   perlu (imej besar); gambar kecil dihantar asal. Callback(blob|null). */
function compressReceiptImage(file, cb) {
  var needsSize = file.size > 1.5 * 1024 * 1024;
  var img = new Image();
  var url = URL.createObjectURL(file);
  img.onload = function() {
    URL.revokeObjectURL(url);
    var longest = Math.max(img.width, img.height);
    if (!needsSize && longest <= 2000) { cb(null); return; }
    var scale = Math.min(1, 1600 / longest);
    var canvas = document.createElement("canvas");
    canvas.width  = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(function(blob) {
      cb(blob && blob.size < file.size ? blob : null);
    }, "image/jpeg", 0.85);
  };
  img.onerror = function() { URL.revokeObjectURL(url); cb(null); };
  img.src = url;
}

/* Papar preview resit yang telah berjaya dimuat naik — imej sebagai
   thumbnail, PDF inline dalam iframe. Fallback: nama fail tetap dipapar
   walaupun preview PDF gagal dirender oleh browser. */
function showReceiptPreview(dataUrl, isImage) {
  var box = document.getElementById("bnwReceiptPreview");
  if (!box) return;
  var img = document.getElementById("bnwReceiptPreviewImg");
  var pdf = document.getElementById("bnwReceiptPreviewPdf");
  if (img) {
    if (isImage) { img.src = dataUrl; img.style.display = "block"; }
    else { img.removeAttribute("src"); img.style.display = "none"; }
  }
  if (pdf) {
    if (isImage) { pdf.src = "about:blank"; pdf.style.display = "none"; }
    else { pdf.src = dataUrl; pdf.style.display = "block"; }
  }
  box.style.display = "block";
}

/* Dipanggil dari input upload (bnwReceiptFile) DAN input kamera
   (bnwReceiptCamera — capture=environment, peranti sentuh). */
function onReceiptSelected(input) {
  if (!input.files || !input.files[0]) return;
  var file = input.files[0];
  // Reset input awal supaya fail yang SAMA boleh dipilih semula.
  input.value = "";

  var nameEl  = document.getElementById("bnwReceiptFileName");
  var nameTxt = document.getElementById("bnwReceiptFileNameText");

  if (file.type && file.type.startsWith("image/")) {
    // Imej: had input 20MB (foto kamera besar) — akan dimampatkan dahulu.
    if (file.size > 20 * 1024 * 1024) {
      alert("Image too large. Maximum 20MB.");
      return;
    }
    compressReceiptImage(file, function(blob) {
      var finalFile = blob || file;
      state_receipt_file = finalFile;
      var reader = new FileReader();
      reader.onload = function(e) {
        state_receipt_data = e.target.result; // base64
        if (nameEl) nameEl.style.display = "block";
        if (nameTxt) nameTxt.textContent = file.name;
        showReceiptPreview(e.target.result, true);
        analyzeReceipt(finalFile);
      };
      reader.readAsDataURL(finalFile);
    });
  } else {
    // PDF — tiada pemampatan client-side, kekal cap 5MB.
    if (file.size > 5 * 1024 * 1024) {
      alert("File too large. Maximum 5MB for PDF.");
      return;
    }
    state_receipt_file = file;
    var reader = new FileReader();
    reader.onload = function(e) {
      state_receipt_data = e.target.result; // base64
      if (nameEl) nameEl.style.display = "block";
      if (nameTxt) nameTxt.textContent = file.name;
      showReceiptPreview(e.target.result, false);
      // Setiap dokumen yang dimuat naik diproses — PDF dibaca oleh AI OCR
      // server-side (Tesseract fallback tak sokong PDF; analyzeReceipt
      // tunjuk mesej isi-manual bila AI tak configured/gagal).
      analyzeReceipt(file);
    };
    reader.readAsDataURL(file);
  }
}

/* ══════════════════════════════════════════════════
   RECEIPT OCR — Extract text dari bank slip (Tesseract.js)
   Corak sama macam traveller/billing: auto-isi Reference No,
   banding jumlah resit vs jumlah diisytiharkan.
   ══════════════════════════════════════════════════ */

var _ocrWorker = null; // Tesseract worker (lazy init)

/* Lazy-initialize Tesseract worker */
async function initReceiptOCR() {
  if (_ocrWorker) return _ocrWorker;
  if (typeof Tesseract === 'undefined') {
    console.warn('Tesseract.js not loaded — OCR unavailable');
    return null;
  }
  try {
    _ocrWorker = await Tesseract.createWorker('eng', 1, {
      logger: function (m) {
        if (m.status === 'recognizing text') {
          var pct = Math.round(m.progress * 100);
          var el = document.getElementById('bnwReceiptOCRStatus');
          if (el) el.textContent = 'Reading receipt... ' + pct + '%';
        }
      }
    });
  } catch (e) {
    console.warn('Failed to init Tesseract:', e);
    _ocrWorker = null;
  }
  return _ocrWorker;
}

/* Parse Malaysian bank slip text for date, reference, amount & currency */
function parseBankSlip(text) {
  if (!text) return { date: null, reference: null, amount: null, currency: '', rawText: '' };
  var clean = text.replace(/\s+/g, ' ').trim();
  var date = null, reference = null;

  // Date patterns — DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, D MMM YYYY
  var datePatterns = [
    /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/,
    /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})/,
    /(\d{1,2})\.(\d{1,2})\.(\d{4})/,
    /(\d{1,2})\.(\d{1,2})\.(\d{2})/,
    /(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})/i
  ];
  var months = {jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',
               jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'};
  for (var i = 0; i < datePatterns.length; i++) {
    var m = clean.match(datePatterns[i]);
    if (m) {
      if (m[2].length === 3) {
        date = m[3] + '-' + months[m[2].toLowerCase()] + '-' + m[1].padStart(2,'0');
      } else if (m[3].length === 2) {
        date = '20' + m[3] + '-' + m[2].padStart(2,'0') + '-' + m[1].padStart(2,'0');
      } else {
        date = m[3] + '-' + m[2].padStart(2,'0') + '-' + m[1].padStart(2,'0');
      }
      break;
    }
  }

  // Reference number patterns — MY bank slip formats
  var refPatterns = [
    /(?:Ref(?:erence)?|No\.?|Transaction\s*(?:ID|No\.?)?)\s*[:\.\-\s]*([A-Z0-9]{6,20})/i,
    /M2U\s*([A-Z0-9]{10,15})/i,
    /(FPX\d{7})/i,
    /(?:CIMB|RHB|PBB?|HLB)\s*([A-Z0-9]{8,16})/i,
    /\b([A-Z]{2,5}\d{8,12})\b/i
  ];
  for (var j = 0; j < refPatterns.length; j++) {
    var rm = clean.match(refPatterns[j]);
    if (rm) { reference = rm[1]; break; }
  }

  // Amount extraction — RM/MYR formats
  var amount = null;
  var amtPatterns = [
    /(?:RM\s*|MYR\s*)?(?:\$?\s*)([\d,]+\.?\d{0,2})\s*(?:RM|MYR)?/i,
    /(?:Total|Amount|Paid)\s*[:\.]*\s*\$?\s*([\d,]+\.?\d{0,2})/i
  ];
  for (var k = 0; k < amtPatterns.length; k++) {
    var am = clean.match(amtPatterns[k]);
    if (am) {
      amount = parseFloat(am[1].replace(/,/g, ''));
      if (!isNaN(amount)) break;
      else amount = null;
    }
  }

  // Currency detection (kod ISO kasar untuk alert currency) — hanya isyarat
  // jelas (RM/MYR, S$/SGD, USD, IDR, THB) yang diiktiraf, selain itu kosong
  // (elak false alert).
  var currency = '';
  if (/\bS\s*\$|SGD\b/i.test(clean)) currency = 'SGD';
  else if (/\bRM\b|\bMYR\b/i.test(clean)) currency = 'MYR';
  else if (/\bUSD\b|\bUS\s*\$/i.test(clean)) currency = 'USD';
  else if (/\bIDR\b|\bRp\b/i.test(clean)) currency = 'IDR';
  else if (/\bTHB\b/i.test(clean)) currency = 'THB';

  return { date: date, reference: reference, amount: amount, currency: currency, rawText: clean };
}

/* Papar hasil pembacaan resit (AI atau OCR tempatan) — auto-isi medan +
   alert perbandingan jumlah/currency (ALERT sahaja, tak block submit). */
function renderReceiptOCRResult(parsed, statusEl, resultEl) {
  // Auto-isi Bank Transfer Reference No.
  if (parsed.reference) {
    var refInput = document.getElementById('bnwBankTransferRefInput');
    if (refInput) {
      refInput.value = parsed.reference;
      refInput.style.borderColor = 'var(--bnw-success,#2e7d32)';
      setTimeout(function () { refInput.style.borderColor = ''; }, 2000);
    }
  }

  // Auto-isi Transfer Date — nilai input YYYY-MM-DD (format internal
  // sistem); tarikh dipapar dalam format sistem (RC_DATE_FORMAT) pada
  // hasil OCR di bawah.
  if (parsed.date) {
    var dateInput = document.getElementById('bnwBankTransferDateInput');
    if (dateInput) {
      dateInput.value = parsed.date;
      dateInput.style.borderColor = 'var(--bnw-success,#2e7d32)';
      setTimeout(function () { dateInput.style.borderColor = ''; }, 2000);
    }
  }

  // Banding jumlah resit vs jumlah diisytiharkan (state_payment_amount) —
  // alert sahaja: bezanya hanya dipapar, submission tidak disekat.
  var declared = parseFloat(state_payment_amount) || 0;
  var amtStatus, amtColor, amtDetail = '';
  if (parsed.amount && parsed.amount > 0 && declared > 0) {
    var diff = Math.abs(parsed.amount - declared);
    var isMatch = diff <= 0.5; // 50 sen tolerance
    if (isMatch) {
      amtStatus = '✓ Amounts match';
      amtColor = 'var(--bnw-success,#2e7d32)';
    } else {
      amtStatus = '⚠ Amount differs by ' + fmt(diff);
      amtColor = 'var(--bnw-error,#c62828)';
      var amtInput = document.getElementById('bnwPayAmountInput');
      if (amtInput) {
        amtInput.style.borderColor = 'var(--bnw-error,#c62828)';
        setTimeout(function () { amtInput.style.borderColor = ''; }, 4000);
      }
    }
    amtDetail = 'Document: ' + fmt(parsed.amount) + ' · Declared: ' + fmt(declared);
  } else if (parsed.amount === null && declared > 0) {
    amtStatus = '✓ Extracted (amount not detected)';
    amtColor = 'var(--bnw-gold,#C9A84C)';
  } else {
    amtStatus = '✓ Receipt read';
    amtColor = 'var(--bnw-success,#2e7d32)';
  }

  // Pengesahan CURRENCY — alert sahaja (tak block). Hanya bila resit
  // jelas nyatakan currency lain dari currency billing wizard ni
  // (cth resit SGD tapi bayaran MYR) — elak false alert bila OCR tak
  // pasti.
  var curAlert = '';
  var billCur = billingCurrency();
  if (parsed.currency && parsed.currency !== billCur) {
    curAlert = '<div style="color:var(--bnw-error,#c62828);margin-bottom:4px;">⚠ Receipt currency ' +
      parsed.currency + ' differs from billing currency ' + billCur +
      ' — please double-check before submitting.</div>';
  }

  var srcTag = parsed.source === 'ai' ? ' (AI)' : ' (OCR)';

  // Bina result card
  var html = '<div style="font-weight:600;color:' + amtColor + ';margin-bottom:6px;">' + amtStatus + srcTag + '</div>';
  if (amtDetail) html += '<div style="color:var(--bnw-text-muted,#6E6A5F);margin-bottom:4px;">' + amtDetail + '</div>';
  html += curAlert;
  if (parsed.reference) html += '<div style="color:var(--bnw-text-muted,#6E6A5F);">Reference: <strong style="color:var(--bnw-text,#1E1C18);">' + parsed.reference + '</strong> → auto-filled</div>';
  if (parsed.date) html += '<div style="color:var(--bnw-text-muted,#6E6A5F);">Date: ' + fmtDate(parsed.date) + ' → auto-filled</div>';
  if (!parsed.reference && !parsed.date && !parsed.amount) {
    html = '<div style="color:var(--bnw-gold,#C9A84C);">⚠ Could not extract details. Please fill reference manually.</div>';
  }
  if (resultEl) {
    resultEl.innerHTML = html;
    resultEl.style.display = 'block';
  }
  if (statusEl) statusEl.textContent = '';
}

/* Main orchestrator — baca resit & auto-isi medan.
   1) AI OCR dahulu (server-side, OpenAI-compatible — Travel Settings →
      AI Receipt OCR). Menyokong gambar DAN PDF.
   2) Fallback: Tesseract.js tempatan (gambar sahaja). */

/* ── Blocking scan progress modal — menghalang user daripada mengganggu
   proses AI/OCR scan resit. Tiada butang tutup; overlay click tidak
   melakukan apa-apa. Ditutup hanya oleh _hideReceiptScanProgress(). ── */
function _showReceiptScanProgress(engineLabel) {
  _hideReceiptScanProgress();
  var overlay = document.createElement('div');
  overlay.id = 'rcw-scan-progress';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(30,28,24,.6);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px;';
  overlay.innerHTML =
    '<div style="background:#fff;border-radius:14px;padding:36px 28px;max-width:380px;width:100%;box-shadow:0 20px 60px rgba(30,28,24,.35);text-align:center;font-family:Archivo,system-ui,sans-serif;">' +
      '<div style="font-size:42px;margin-bottom:14px;animation:rcwScanSpin 1s linear infinite;display:inline-block;">⏳</div>' +
      '<div style="font-size:15px;font-weight:700;color:#1E1C18;margin-bottom:6px;">' + (engineLabel || 'Scanning receipt with AI...') + '</div>' +
      '<div style="font-size:12.5px;color:#6E6A5F;line-height:1.5;">Please wait while we read your receipt. Do not close or refresh this page.</div>' +
    '</div>' +
    '<style>@keyframes rcwScanSpin { to { transform: rotate(360deg); } }</style>';
  document.body.appendChild(overlay);
}

function _hideReceiptScanProgress() {
  var el = document.getElementById('rcw-scan-progress');
  if (el) el.remove();
}

async function analyzeReceipt(file) {
  if (!file) return false;

  var ocrBox = document.getElementById('bnwReceiptOCR');
  var statusEl = document.getElementById('bnwReceiptOCRStatus');
  var resultEl = document.getElementById('bnwReceiptOCRResult');
  if (ocrBox) ocrBox.style.display = 'block';
  if (resultEl) resultEl.style.display = 'none';
  _showReceiptScanProgress('Scanning receipt with AI...');

  // ── 1) AI OCR (server-side) ──
  if (state_receipt_data) {
    if (statusEl) statusEl.textContent = 'Analyzing receipt with AI...';
    var ai = null;
    try {
      ai = await apiCall(
        'travel_booking.api.receipt_ocr.analyze_receipt',
        { filedata: state_receipt_data, filename: file.name },
        false  // POST
      );
    } catch (e) { ai = null; }
    if (ai && ai.ok) {
      _hideReceiptScanProgress();
      renderReceiptOCRResult({
        reference: ai.reference_no || null,
        amount: (ai.amount !== null && ai.amount !== undefined) ? ai.amount : null,
        // Tarikh transaksi ISO (YYYY-MM-DD) + kod currency (cth MYR) dari
        // endpoint — dinormalisasi server-side (float 2dp / ISO / kod ISO).
        date: ai.date || null,
        currency: ai.currency || '',
        source: 'ai'
      }, statusEl, resultEl);
      return true;
    }
    // AI tak configured / gagal — teruskan ke fallback di bawah tanpa
    // mengganggu customer (tiada mesej error AI didedahkan).
  }

  // ── 2) Fallback: Tesseract.js (gambar sahaja) ──
  if (!file.type.startsWith('image/')) {
    _hideReceiptScanProgress();
    if (statusEl) statusEl.textContent = 'PDF receipt — AI unavailable, please fill reference manually.';
    return false;
  }
  _showReceiptScanProgress('Reading receipt (OCR)...');
  if (statusEl) statusEl.textContent = 'Reading receipt...';

  try {
    var worker = await initReceiptOCR();
    if (!worker) {
      _hideReceiptScanProgress();
      if (statusEl) statusEl.textContent = 'OCR unavailable — please fill reference manually.';
      return false;
    }

    var result = await worker.recognize(file);
    var parsed = parseBankSlip(result.data.text);
    parsed.source = 'ocr';
    _hideReceiptScanProgress();
    renderReceiptOCRResult(parsed, statusEl, resultEl);
    return true;
  } catch (e) {
    console.warn('OCR failed:', e);
    _hideReceiptScanProgress();
    if (statusEl) statusEl.textContent = 'OCR failed — please fill reference manually.';
    return false;
  }
}

(document.getElementById("bnwStep3Back") || document.getElementById("step3Back")).addEventListener("click", function() { showStep(2); });

// ── Redirect ke halaman bayaran berasingan (checkout Stripe / Manual
// Checkout). Wizard state & snapshot confirmation disimpan dahulu supaya
// customer yang tekan "Back" pulih ke Step 3 — booking_number kekal dalam
// state supaya re-confirm tahu untuk cancel booking Pending yang lama
// (elak duplicate) sebelum cipta booking baharu.
function proceedToPaymentPage(result, paymentType) {
  saveState();

  // SAVE confirmation snapshot sebelum redirect — data ni hilang
  // selepas full-page redirect ke Stripe, jadi kita simpan dalam
  // sessionStorage supaya boleh restore bila user balik ke /booknow
  try {
    var _snapTgd = null;
    if (trip_group_dateS && trip_group_dateS[state.trip_master]) {
      _snapTgd = trip_group_dateS[state.trip_master].find(function(g) {
        return g.name === state.trip_group_date;
      }) || null;
    }
    var _confirmSnapshot = {
      booking_number:  result.booking_number || "",
      trip_master:     state.trip_master || "",
      trip_name:       state.trip_name || "",
      payment_type:    paymentType || "",
      group_name:      state.group_name || "",
      package_label:   state.package_label || (selectedPackage && selectedPackage.package_type) || "",
      departure_date:  (_snapTgd && _snapTgd.departure_date) || "",
      return_date:     (_snapTgd && _snapTgd.return_date) || "",
      sailing_start:   (_snapTgd && _snapTgd.sailing_start) || "",
      sailing_end:     (_snapTgd && _snapTgd.sailing_end) || "",
      is_cruise_trip:  !!state.is_cruise_trip,
      flight:          (selectedPackage && selectedPackage.flight) || "",
      flight_label:    (selectedPackage && selectedPackage.flight_label) || "",
      grand_total:     result.grand_total || 0,
      advance_paid:    result.advance_paid || 0,
      timestamp:       Date.now()
    };
    sessionStorage.setItem("bnw_confirm_snapshot", JSON.stringify(_confirmSnapshot));
  } catch(_e) { /* silent fail — API will be used as fallback */ }

  showLoading("Redirecting to " + (state_payment_method === "Manual Transfer" ? "manual payment" : "secure payment") + "...");
  window.location.href = result.payment_url;
}

document.getElementById("bnwPayNowBtn").addEventListener("click", async function() {
  if (!validatePay()) {
    alert("Please enter a payment amount between " + fmt(getEffectiveMin()) + " and " + fmt(getMaxPay()) + ".");
    return;
  }
  // Mod LEGASI sahaja: resit + rujukan bank diisi INLINE di Step 3. Aliran
  // semasa (Manual Checkout page) — resit dihantar di halaman tu selepas
  // redirect, jadi tiada medan wajib di sini.
  var legacyManual = isLegacyManualInline();
  if (legacyManual && !state_receipt_data) {
    alert("Please upload your payment receipt before submitting.");
    return;
  }
  var bankTransferRef = "";
  var bankTransferDate = "";
  var bankTransferNote = "";
  if (legacyManual) {
    bankTransferRef = document.getElementById("bnwBankTransferRefInput").value.trim();
    if (!bankTransferRef) {
      alert("Please enter your bank transfer reference number before submitting.");
      return;
    }
    // Tarikh transaksi (YYYY-MM-DD dari input date) + nota/memo — pilihan;
    // nilai di-trim, tarikh disahkan semula di backend (getdate).
    var dateEl = document.getElementById("bnwBankTransferDateInput");
    var noteEl = document.getElementById("bnwBankTransferNoteInput");
    bankTransferDate = dateEl ? (dateEl.value || "").trim() : "";
    bankTransferNote = noteEl ? noteEl.value.trim().slice(0, 500) : "";
  }
  // ── T&C gate — checkbox WAJIB bila panel T&C dipaparkan (dokumen aktif
  // wujud). Bila belum tick: tunjuk error inline + scroll ke kad supaya
  // customer nampak apa yang kurang (bukan alert pukal). Server sahkan
  // SEMULA di confirm_booking() — ini hanya UX.
  if (!isTermsAccepted()) {
    showTermsError(true);
    var _termsCard = getTermsCard();
    if (_termsCard) _termsCard.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  var payment_type = state_payment_method === "Pay Later"
    ? "Deposit"  // amount_paid=0 dihantar terus di bawah — nilai ni tak
                 // ubah kelakuan (deposit_amount = amount_paid bila
                 // amount_paid diberi eksplisit), cuma untuk kejelasan.
    : (state_payment_amount >= getMaxPay() - 0.001 ? "Full Payment" : "Deposit");
  showLoading(legacyManual ? "Submitting booking..." :
              state_payment_method === "Pay Later" ? "Confirming your booking..." :
              "Creating your booking...");
  
  try {
    // Hantar PER-CABIN (setiap room = satu cabin) — bukan agregat.
    // Ini kekalkan susunan cabin dalam SO + model SLOT (Main Guest/Extra Bed/Infant).
    var activeSelections = state.rooms
      .filter(function(r) { return r.room_category && (r.main_guests + r.extra_beds + r.infants) > 0; })
      .map(function(r) {
        return {
          room_category: r.room_category,
          main_guests:   r.main_guests,
          extra_beds:    r.extra_beds,
          infants:       r.infants,
          // Hanya relevan untuk cabin cruise SOLO (total penghuni 1 —
          // pilihan privacy dipapar situ sahaja). Kosong = Private
          // (behavior lama). Server sanitize semula — nilai luar jangka dibuang.
          room_privacy:  (state.is_cruise_trip && (r.main_guests + r.extra_beds + r.infants) === 1)
            ? (r.room_privacy === "Open Sharing" ? "Open Sharing" : "Private")
            : "",
        };
      });

    var result = await apiCall(
      "travel_booking.api.booking.confirm_booking",
      {
        trip_group_date:      state.trip_group_date,
        trip_package:   state.trip_package,
        selections:     activeSelections,
        billing:        state.billing,
        payment_type:   payment_type,
        amount_paid:    Math.round((state_payment_amount || 0) * 100) / 100,
        payment_method: state_payment_method,
        voucher_code:   state_voucher_code,
        affiliate_code: state_affiliate_code,
        // Resit + rujukan bank HANYA untuk mod legasi (borang inline).
        receipt:        legacyManual ? (state_receipt_data || "") : "",
        bank_transfer_ref: bankTransferRef,
        // Tarikh transaksi bank (ISO) + nota transaksi — disimpan pada
        // Payment Entry (posting_date/reference_date + remarks).
        bank_transfer_date: bankTransferDate,
        bank_transfer_note: bankTransferNote,
        // booking_number dari wizard state yang di-restored (jika customer
        // kembali dari checkout "Back" untuk tukar kaedah bayaran). Backend
        // guna ini untuk cancel booking lama (elak duplicate) sebelum cipta
        // booking baharu. Kosong untuk booking pertama.
        booking_number: (state.booking && state.booking.booking_number) || "",
        // On-behalf (fasa 1 booking-channel): affiliate/sales user tempah
        // bagi pihak customer — minta server langkau OTP. Server sahkan
        // semula role session; nilai ini sahaja TIDAK mencukupi.
        on_behalf:      !!state.on_behalf,
        // ── T&C + pesanan customer (Step 3) ── terms_reference ialah nama
        // dokumen T&C yang DIPAPAR semasa customer tick — server validasi
        // ia masih dokumen aktif semasa confirm (elak versi lapuk).
        terms_accepted:  isTermsAccepted() && !!getTermsCheckbox(),
        terms_reference: getTermsRef(),
        customer_message: customerMessageValue(),
      },
      false  // POST
    );

    if (!result) {
      throw new Error("No response from server. Please try again.");
    }

    state.booking = result;

    // Event GA4 add_payment_info — booking dicipta & maklumat bayaran
    // dihantar (sebelum redirect Stripe / papar confirmation). Per-site.
    try {
      if (window.RCGA && RCGA.enabled()) {
        RCGA.event("add_payment_info", {
          currency: RCGA.currency(),
          value: Number(result.grand_total) || 0,
          payment_type: payment_type,
          items: [RCGA.item(
            state.is_cruise_trip ? "cruise" : "tour",
            state.trip_master,
            state.trip_name
          )],
        });
      }
    } catch (_gaErr) { /* analytics tak boleh ganggu aliran bayaran */ }

    // Online Payment → redirect ke Stripe checkout. Manual Payment (aliran
    // semasa) → redirect ke halaman Manual Checkout (payment_url sama).
    // JANGAN clearWizardState() di sini — customer mungkin tekan "Back" di
    // halaman checkout untuk tukar kaedah bayaran. Wizard state tersimpan
    // supaya restoreWizard() boleh pulihkan Step 3 (payment step).
    // booking_number juga disimpan (via saveState) supaya re-confirm tahu
    // untuk cancel booking lama (elak duplicate) sebelum cipta booking
    // baharu.
    if (result.payment_url && !isLegacyBackend() && state_payment_method !== "Pay Later"
        && Math.abs((Number(result.amount_due) || 0) - state_payment_amount) > 0.01) {
      // Amaun yang dikembalikan backend ≠ amaun yang customer taip → request
      // ni dilayan worker LAMA (kod lama mengabaikan amaun custom dan caj
      // deposit). Jumlah SEBENAR dipaparkan pada halaman bayaran sebelum
      // customer confirm — beritahu dahulu, dan guna peraturan lama untuk
      // sesi ni.
      state_payment_settings.manual_checkout = false;
      hideLoading();
      bnwPopup("Payment amount updated",
        "The amount for this payment is now <strong>" + fmt(result.amount_due) +
        "</strong>. You will see the final amount on the secure payment page " +
        "before you confirm.", "\u2139\uFE0F", function () {
          proceedToPaymentPage(result, payment_type);
        });
      return;
    }

    if (result.payment_url) {
      proceedToPaymentPage(result, payment_type);
      return;
    }
    // Untuk Manual Transfer LEGASI (resit inline) / Pay Later /
    // payment_setup_failed — booking adalah muktamad (tiada pulangan ke
    // wizard), clear state.
    clearWizardState();

    // Payment setup failed — booking dicipta tapi URL bayaran gagal.
    // JANGAN tunjuk "berjaya" — tunjuk amaran jelas supaya customer tahu
    // perlu selesaikan bayaran secara berasingan di portal.
    if (result.payment_setup_failed) {
      showConfirmation(result);
      showStep(4);
      renderPaymentWarning(result.payment_error);
      return;
    }

    // Manual Transfer → terus ke halaman confirmation
    showConfirmation(result);
    showStep(4);
  } catch(e) {
    if (!legacyManual && state_payment_method === "Manual Transfer"
        && /bank transfer reference/i.test((e && e.message) || "")) {
      // Worker LAMA menolak hantaran tanpa rujukan bank → backend ni belum
      // menyokong halaman Manual Checkout. Tukar ke borang INLINE legasi &
      // minta customer muat naik resit + isi rujukan di sini, kemudian hantar
      // semula (aliran legasi berfungsi pada mana-mana worker).
      var _typedAmt = state_payment_amount;
      state_payment_settings.manual_checkout = false;
      updatePaymentUI();
      setPayAmount(_typedAmt);   // kekalkan amaun customer (di-clamp ke had lama)
      hideLoading();
      bnwPopup("One more step",
        "Please upload your payment receipt and enter the bank transfer " +
        "reference below, then submit again.", "\uD83D\uDCC4", function () {
          var card = document.getElementById("bnwManualTransferCard");
          if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
        });
      return;
    }
    alert("Booking failed. Please try again.\n" + e.message);
  }
  hideLoading();
});

// ─── STEP 4: CONFIRMATION ─────────────────────────────────
function showConfirmation(booking) {
  document.getElementById("bnwConfirmRef").textContent = booking.booking_number;

  // Event GA4 purchase — booking BERJAYA DICIPTA (syarat rekod revenue:
  // tak kira status bayaran — Manual Transfer/Pay Later pun dikira).
  // Dedupe ikut booking_number dalam RCGA.purchase (sessionStorage).
  try {
    if (window.RCGA && RCGA.enabled() && booking.booking_number) {
      RCGA.purchase({
        transaction_id: booking.booking_number,
        value: Number(booking.grand_total) || 0,
        payment_type: booking.payment_type || "",
        items: [RCGA.item(
          state.is_cruise_trip ? "cruise" : "tour",
          state.trip_master,
          state.trip_name
        )],
      });
    }
  } catch (_gaErr) { /* analytics tak boleh ganggu confirmation */ }

  // Reset amaran payment (kalau ada dari render sebelum ni) dan icon ke default
  var pwEl = document.getElementById("bnwPaymentWarning");
  if (pwEl) pwEl.innerHTML = "";
  var iconEl = document.querySelector(".bnw-confirm-icon");
  if (iconEl) {
    iconEl.style.background = "";
    iconEl.innerHTML = '<i class="ti ti-check"></i>';
  }

  var bookingStatus = booking.booking_status || "Accepted";
  renderConfirmStatusBadge(bookingStatus);
  renderConfirmActions(bookingStatus, booking.booking_number);

  // ── Update Step 4 Banner with full trip info ──
  // Same data as Steps 1-3 banners — papar trip details di confirmation
  var bannerName4El = document.getElementById("bnwBannerTripName4");
  if (bannerName4El) bannerName4El.textContent = state.trip_name;

  var bannerSum4El = document.getElementById("bnwBannerSummary4");
  if (bannerSum4El) bannerSum4El.textContent = "Group: " + state.group_name;

  // Departure / Sailing / Depart From dates
  var _selectedTgd4 = null;
  if (trip_group_dateS && trip_group_dateS[state.trip_master]) {
    _selectedTgd4 = trip_group_dateS[state.trip_master].find(function(g) {
      return g.name === state.trip_group_date;
    }) || null;
  }

  var dep4El = document.getElementById("bnwBannerDeparture4");
  if (dep4El && _selectedTgd4 && _selectedTgd4.departure_date && !_isCruiseOnly4) {
    // ✈️ emoji HANYA untuk package dengan flight component
    // Hide for Cruise Only — cruise only packages show Sailing date only
    var _depEmoji4 = _hasFlightComponent4 ? " ✈️ " : "";
    dep4El.textContent = "Departure: " + fmtDate(_selectedTgd4.departure_date) +
      (_selectedTgd4.return_date ? " – " + fmtDate(_selectedTgd4.return_date) : "") + _depEmoji4;
    dep4El.style.display = "";
  } else if (dep4El) { dep4El.style.display = "none"; }

  var departFrom4El = document.getElementById("bnwBannerDepartFrom4");
  var _flightLabel4 = (typeof selectedPackage !== "undefined" && selectedPackage && selectedPackage.flight_label) || "";
  var _pkgType4 = (selectedPackage && selectedPackage.package_type) || "";
  var _isCruiseOnly4 = _pkgType4 === "Cruise Only";
  var _isGroundOnly4 = _pkgType4 === "Ground Only";
  var _hasFlightComponent4 = !_isCruiseOnly4 && !_isGroundOnly4;

  if (departFrom4El) {
    if (_hasFlightComponent4 && _flightLabel4) {
      departFrom4El.textContent = "Departure From: " + _flightLabel4;
      departFrom4El.style.display = "";
    } else {
      departFrom4El.style.display = "none";
    }
  }

  var sail4El = document.getElementById("bnwBannerSailing4");
  if (sail4El && state.is_cruise_trip && _selectedTgd4 && _selectedTgd4.sailing_start) {
    sail4El.textContent = "Sailing: " + fmtDate(_selectedTgd4.sailing_start) + " – " + fmtDate(_selectedTgd4.sailing_end) + " ⛵";
    sail4El.style.display = "";
  } else if (sail4El) { sail4El.style.display = "none"; }

  // Embarkation / Disembarkation Port — selepas Sailing (Step 4 normal).
  // Sumber: _selectedTgd4 (pageData trip_group_dates dari get_ready_bundle).
  var embark4El = document.getElementById("bnwBannerEmbarkation4");
  if (embark4El) {
    if (state.is_cruise_trip && _selectedTgd4 && _selectedTgd4.embarkation_port) {
      embark4El.textContent = "Embarkation: " + formatPortRange(_selectedTgd4.embarkation_port, _selectedTgd4.disembarkation_port);
      embark4El.style.display = "";
    } else {
      embark4El.style.display = "none";
    }
  }

  // Badge (package type) — UTAMAKAN package_type dari selectedPackage (enum
  // bersih, sama sumber dengan badge Step 1-3). Dahulu guna
  // state.package_label yang mungkin membawa label penuh butang pakej dari
  // cart (cth "Cruise + Flight from KULFlight Departure21 Sep 2026...") —
  // badgeShort atas teks tu menghasilkan badge salah ("CRUISE +").
  var badge4El = document.getElementById("bnwBannerTripType4");
  var _badge4Text = (typeof selectedPackage !== "undefined" && selectedPackage && selectedPackage.package_type)
    ? selectedPackage.package_type
    : (state.package_label || "");
  if (badge4El) badge4El.textContent = badgeShort(_badge4Text);

  // Fly From note
  var flyFrom4El = document.getElementById("bnwBannerFlyFrom4");
  var _flightCode4 = (typeof selectedPackage !== "undefined" && selectedPackage && selectedPackage.flight) || "";
  if (flyFrom4El) {
    if (_flightCode4 && _hasFlightComponent4) {
      flyFrom4El.textContent = "Fly from " + _flightCode4;
      flyFrom4El.style.display = "";
    } else {
      flyFrom4El.style.display = "none";
    }
  }

  // PENTING: guna calcDiscountedTotal() — function SAMA yang dipakai untuk
  // papar Total di Order Summary & Payment Amount (Step 3). Sebelum ni,
  // fungsi ni kira totalAmt semula dari kosong (calcGrandTotal manual, tanpa
  // voucher/referral), lalu tolak cashback SAHAJA — jadi Total di sini jadi
  // lebih tinggi dari yang customer nampak di Step 3 bila voucher/referral
  // digunakan (kedua-dua tu tak pernah ditolak di sini).
  var totalAmt = calcDiscountedTotal();

  var voucherRowHtml = "";
  if (state_voucher_discount > 0) {
    voucherRowHtml =
      '<div class="bnw-confirm-row"><span>Voucher (' + state_voucher_code + ')</span><strong>-' + fmt(state_voucher_discount) + '</strong></div>';
  }
  var referralRowHtml = "";
  if (state_referral_percent > 0) {
    var afterVoucherAmt = Math.max(0, calcGrandTotal() - (state_voucher_discount || 0));
    var referralAmt     = afterVoucherAmt * (state_referral_percent / 100);
    referralRowHtml =
      '<div class="bnw-confirm-row"><span>Referral (' + state_referral_percent + '%)</span><strong>-' + fmt(referralAmt) + '</strong></div>';
  }
  var cashbackRowHtml = "";
  if (booking.cashback_percent > 0 && booking.cashback_amount > 0) {
    cashbackRowHtml =
      '<div class="bnw-confirm-row"><span>Cashback (' + booking.cashback_percent + '%)</span><strong>-' + fmt(booking.cashback_amount) + '</strong></div>';
  }

  // Payment Method label untuk confirmation ("Manual Transfer" → "Manual Payment")
  var payMethodLabel = paymentMethodLabel(state_payment_method);
  var payAmountDisplay = state_payment_method === "Pay Later"
    ? "Pay later via portal"
    : fmt(state_payment_amount);

  // Pecahan bilik & tetamu — data yang SAMA dengan Payment Summary Step 1-3
  // (renderCabinSummaryLines/getCabinSummaryData) supaya info yang customer
  // lihat dari awal wizard dibawa konsisten sehingga skrin pengesahan.
  var roomsRowsHtml = "";
  try {
    var cdata = getCabinSummaryData();
    if (cdata.cabins.length) {
      roomsRowsHtml +=
        '<div class="bnw-confirm-row"><span>Total Guests</span><strong>' + cdata.totalPax + '</strong></div>';
      cdata.cabins.forEach(function(c) {
        // Kira bilangan per label tanpa ubah susunan — cth "2 Adult, 1 Children"
        var counts = [];
        c.guestLines.forEach(function(g) {
          var lbl = g[0].slice(g[0].indexOf(": ") + 2);
          var found = null;
          for (var i = 0; i < counts.length; i++) {
            if (counts[i].lbl === lbl) { found = counts[i]; break; }
          }
          if (found) found.n++; else counts.push({ lbl: lbl, n: 1 });
        });
        var txt = counts.map(function(x) { return x.n + " " + x.lbl; }).join(", ");
        roomsRowsHtml +=
          '<div class="bnw-confirm-row"><span>' + c.title + '</span><strong>' + txt + '</strong></div>';
      });
    }
  } catch (_roomsErr) { /* jangan ganggu skrin pengesahan */ }

  document.getElementById("bnwConfirmDetails").innerHTML =
    '<div class="bnw-confirm-row"><span>Trip</span><strong>' + state.trip_name + '</strong></div>' +
    '<div class="bnw-confirm-row"><span>Departure Group</span><strong>' + state.group_name + '</strong></div>' +
    roomsRowsHtml +
    '<div class="bnw-confirm-row"><span>Payment Method</span><strong>' + payMethodLabel + '</strong></div>' +
    (state_payment_method !== "Pay Later" ? '<div class="bnw-confirm-row"><span>Amount Paid</span><strong>' + payAmountDisplay + '</strong></div>' : '') +
    voucherRowHtml + referralRowHtml + cashbackRowHtml +
    '<div class="bnw-confirm-row"><span>Total</span><strong>' + fmt(totalAmt) + '</strong></div>' +
    '<div class="bnw-confirm-row"><span>Booking Ref</span><strong>' + booking.booking_number + '</strong></div>';

  // Booking baru selalu "Accepted" di titik ini (Manual Transfer — PE masih
  // draft, menunggu admin verify) — portal masih locked, jadi jangan janji
  // "complete traveller details" yang belum boleh dibuat.
  //
  // Pay Later: TIADA bayaran/resit dihantar untuk "disahkan" — mesej
  // "payment verified" tak masuk akal di sini (mengelirukan, seolah-olah
  // ada sesuatu dalam proses semakan). Guna mesej berbeza — arah customer
  // terus ke portal untuk bayar bila-bila mereka nak.
  var confirmMsg = state_payment_method === "Pay Later"
    ? 'Confirmation sent to <strong>' + state.billing.email + '</strong>.<br>' +
      'Log in to your portal anytime to complete payment for this booking.'
    : 'Confirmation sent to <strong>' + state.billing.email + '</strong>.<br>' +
      'We\'ll notify you by email once your payment is verified — traveller details can be completed after that.';
  document.getElementById("bnwConfirmEmail").innerHTML = confirmMsg;
}

// ─── PAYMENT SETUP FAILED WARNING ──────────────────────────
// Bila _create_payment_url gagal (validation/Stripe error), booking tetap
// dicipta & dicommit, tapi customer tak dibawa ke Stripe. Tunjuk amaran
// jelas — JANGAN biar customer fikir "berjaya" tanpa bayar.
function renderPaymentWarning(errorMsg) {
  // Tukar check icon hijau ke alert icon oren
  var iconEl = document.querySelector(".bnw-confirm-icon");
  if (iconEl) {
    iconEl.style.background = "linear-gradient(135deg, #d97706, #f59e0b)";
    iconEl.innerHTML = '<i class="ti ti-alert-circle" style="font-size:40px;color:#fff"></i>';
  }

  // Amaran banner di antara status badge dan details
  var warnEl = document.getElementById("bnwPaymentWarning");
  if (warnEl) {
    warnEl.innerHTML =
      '<div style="background:#FEF3C7;border:1px solid #F59E0B;border-radius:8px;' +
      'padding:16px 20px;margin:16px 0;text-align:left">' +
      '<strong style="color:#92400E;display:block;margin-bottom:6px">' +
      '⚠ Online Payment Setup Failed</strong>' +
      '<span style="color:#78350F;font-size:14px">' +
      (errorMsg || "Payment setup failed unexpectedly.") +
      '</span></div>';
  }

  // Override mesej emel — arah customer ke portal untuk bayar
  var emailEl = document.getElementById("bnwConfirmEmail");
  if (emailEl) {
    emailEl.innerHTML =
      'Your booking has been created, but online payment could not be set up.<br>' +
      '<strong>Please log in to your portal to complete payment for this booking.</strong>';
  }
}

// Re-render step semasa supaya semua harga (fmt(), currency billing) dikira
// semula — dipanggil bila currency billing berubah (cth restore snapshot
// wizard yang membawa pakej ber-currency lain).
function refreshCurrencyDisplay() {
  try {
    if (state.step === 1) {
      // Step 1: Rooms & Passengers — re-render rooms + update totals
      if (typeof renderRooms === "function") renderRooms();
      if (typeof updateTotals === "function") updateTotals();
    } else if (state.step === 2) {
      // Step 2: Billing Details — rebuild booking summary with new currency
      if (typeof buildBookingSummary === "function") buildBookingSummary();
    } else if (state.step === 3) {
      // Step 3: Payment — rebuild order summary + payment UI
      if (typeof buildOrderSummary === "function") buildOrderSummary();
      if (typeof refreshOrderSummaryTotal === "function") refreshOrderSummaryTotal();
      if (typeof refreshPaySummary === "function") refreshPaySummary();
    }
    // Note: Step 4 (Confirmation) prices are static from booking time,
    // no need to refresh currency display after confirmation
  } catch (e) { /* jangan pecah flow utama */ }
}

// ─── BOOTSTRAP ─────────────────────────────────────────────
// Muat Travel Settings (bank account, cashback %) lebih awal supaya sedia
// bila user sampai ke Step 3 (Payment). Tidak menghalang render page lain.
loadPaymentSettings();

// Auto-fill + auto-apply referral code if the customer arrived via an
// affiliate's shareable link (?sp=CODE), or via a restored wizard snapshot
// / bnw_cart handoff dari trip-detail. Manual entry via the Apply button /
// Enter key continues to work exactly as before.
prefillAffiliateCodeFromUrl();

// Escape key menutup overlay video fullscreen dahulu (jika terbuka),
// barulah cabin picker modal (kedua-duanya no-op bila elemen tiada).
document.addEventListener("keydown", function(e) {
  if (e.key === "Escape") {
    if (document.getElementById("bnwRoomVideoOverlay")) {
      closeRoomVideoFullscreen();
    } else {
      closeCabinPickerModal();
    }
  }
});

// Keluar native fullscreen (Escape/butang sistem OS) juga perlu buang
// overlay video — kalau tidak, iframe autoplay kekal melekat di skrin.
document.addEventListener("fullscreenchange", function() {
  if (!document.fullscreenElement) closeRoomVideoFullscreen();
});
document.addEventListener("webkitfullscreenchange", function() {
  if (!document.webkitFullscreenElement) closeRoomVideoFullscreen();
});