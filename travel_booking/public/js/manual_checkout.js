// travel_booking/public/js/manual_checkout.js
//
// Manual Checkout (/manual-checkout) — logik penuh halaman bukti bayaran
// manual. Konsep sama dengan checkout.js (Stripe): data halaman dibaca dari
// <script id="pageData">, hantar bukti bayaran, redirect balik ke wizard
// (Step 4 Confirm).
//
// AMAUN BAYARAN ialah TETAP (dari booking — amaun yang customer pilih di
// Step 3). Hasil scan resit (AI / OCR) TIDAK PERNAH menukar amaun tu: bila
// amaun/currency resit berbeza, customer hanya dapat POPUP kesedaran.

(function () {
  var _dataEl = document.getElementById('pageData');
  if (!_dataEl) return;
  var _data;
  try { _data = JSON.parse(_dataEl.textContent); } catch (e) { return; }

  var BOOKING_NUMBER = _data.booking_number || '';
  var TOKEN = new URLSearchParams(window.location.search).get('t') || '';
  var CSRF_TOKEN = _data.csrf_token || '';
  // Amaun tetap (float currency) — dipaparkan server-side dalam HTML.
  var AMOUNT = Number(_data.amount_to_pay) || 0;
  var CURRENCY = _data.currency || '';

  // ── HELPERS ──────────────────────────────────────────────
  function fmt(n) {
    var num = Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (_data.currency_symbol || CURRENCY) + ' ' + num;
  }

  var _MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso) {
    var m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return '';
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var out = window.RC_DATE_FORMAT || 'dd MMM yyyy';
    return out.replace('MMM', _MONTHS[parseInt(m[2], 10) - 1] || '')
      .replace('yyyy', m[1]).replace('mm', pad(parseInt(m[2], 10))).replace('dd', pad(parseInt(m[3], 10)));
  }

  function _esc(s) {
    var d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }

  function apiCall(method, args, useGet) {
    var url = '/api/method/' + method;
    var options;
    if (useGet) {
      url = url + '?' + new URLSearchParams(args).toString();
      options = { method: 'GET', headers: { 'Accept': 'application/json' } };
    } else {
      var token = CSRF_TOKEN || (function () {
        var match = document.cookie.match(/csrftoken=([^;]+)/);
        return match ? decodeURIComponent(match[1]) : '';
      })();
      options = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Frappe-CSRF-Token': token,
          'Accept': 'application/json'
        },
        body: Object.keys(args).map(function (k) {
          var v = typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k];
          return encodeURIComponent(k) + '=' + encodeURIComponent(v);
        }).join('&')
      };
    }
    return fetch(url, options).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.exc || data.exception) {
          var msg = '';
          if (data._server_messages) {
            try {
              msg = JSON.parse(data._server_messages).map(function (x) {
                try { return JSON.parse(x).message; } catch (e) { return x; }
              }).join(' ');
            } catch (e) { msg = String(data._server_messages); }
            // Mesej boleh bawa HTML (<div class="modal-title">…</div>) —
            // ambil teks sahaja.
            msg = msg.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          }
          if (!msg && data.exc) {
            try {
              var excList = JSON.parse(data.exc);
              msg = String(excList[excList.length - 1] || '').trim().split('\n').pop();
            } catch (e) { msg = String(data.exc); }
          }
          throw new Error(msg || ('Server error (' + res.status + '). Please try again.'));
        }
        return data.message;
      });
    });
  }

  // ── Popup kesedaran (styling sama dengan wizard) ──
  function bnwPopup(title, message) {
    var old = document.getElementById('bnwPopupOverlay');
    if (old) old.remove();
    var overlay = document.createElement('div');
    overlay.id = 'bnwPopupOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(30,28,24,.6);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px;';
    overlay.innerHTML =
      '<div style="background:#fff;border-radius:14px;padding:28px 24px;max-width:380px;width:100%;' +
        'max-height:min(80vh, 640px);overflow-y:auto;-webkit-overflow-scrolling:touch;' +
        'box-shadow:0 20px 60px rgba(30,28,24,.35);text-align:center;font-family:Archivo,system-ui,sans-serif;">' +
        '<div style="font-size:42px;margin-bottom:12px;line-height:1;">\u26A0\uFE0F</div>' +
        '<div style="font-size:16px;font-weight:700;color:#1E1C18;margin-bottom:8px;">' + _esc(title) + '</div>' +
        '<div style="font-size:13.5px;color:#6E6A5F;line-height:1.5;margin-bottom:18px;text-align:left;">' + message + '</div>' +
        '<button type="button" id="bnwPopupBtn" style="background:#C9A84C;color:#1E1C18;border:none;border-radius:8px;padding:10px 28px;font-size:13.5px;font-weight:600;cursor:pointer;font-family:inherit;">OK</button>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.querySelector('#bnwPopupBtn').addEventListener('click', function () { overlay.remove(); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) overlay.remove(); });
    overlay.querySelector('#bnwPopupBtn').focus();
  }

  // ── Overlay scan (tiada butang tutup) & overlay hantar ──
  function showBlocking(label) {
    hideBlocking();
    var overlay = document.createElement('div');
    overlay.id = 'mc-blocking';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(30,28,24,.6);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px;';
    overlay.innerHTML =
      '<div style="background:#fff;border-radius:14px;padding:36px 28px;max-width:380px;width:100%;box-shadow:0 20px 60px rgba(30,28,24,.35);text-align:center;font-family:Archivo,system-ui,sans-serif;">' +
        '<div style="font-size:42px;margin-bottom:14px;animation:mcSpin 1s linear infinite;display:inline-block;">\u23F3</div>' +
        '<div style="font-size:15px;font-weight:700;color:#1E1C18;">' + _esc(label) + '</div>' +
        '<style>@keyframes mcSpin { to { transform: rotate(360deg); } }</style>' +
      '</div>';
    document.body.appendChild(overlay);
  }
  function hideBlocking() {
    var el = document.getElementById('mc-blocking');
    if (el) el.remove();
  }

  // ══════════════════════════════════════════════════
  // RESIT — pilih fail, preview, scan (AI → OCR)
  // ══════════════════════════════════════════════════
  var state_receipt_data = null;   // data-URL base64 (dihantar ke server)
  var state_receipt_file = null;   // File asal untuk OCR fallback

  /* Pemampatan imej (foto kamera 3-8MB → ~200-500KB) supaya muat naik
     dan OCR lebih laju. Gambar kecil dihantar asal. */
  function compressReceiptImage(file, cb) {
    var needsSize = file.size > 1.5 * 1024 * 1024;
    var img = new Image();
    var url = URL.createObjectURL(file);
    img.onload = function () {
      URL.revokeObjectURL(url);
      var longest = Math.max(img.width, img.height);
      if (!needsSize && longest <= 2000) { cb(null); return; }
      var scale = Math.min(1, 1600 / longest);
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(function (blob) {
        cb(blob && blob.size < file.size ? blob : null);
      }, 'image/jpeg', 0.85);
    };
    img.onerror = function () { URL.revokeObjectURL(url); cb(null); };
    img.src = url;
  }

  function showReceiptPreview(dataUrl, isImage) {
    var box = document.getElementById('bnwReceiptPreview');
    var img = document.getElementById('bnwReceiptPreviewImg');
    var pdf = document.getElementById('bnwReceiptPreviewPdf');
    if (img) {
      if (isImage) { img.src = dataUrl; img.style.display = 'block'; }
      else { img.removeAttribute('src'); img.style.display = 'none'; }
    }
    if (pdf) {
      if (isImage) { pdf.src = 'about:blank'; pdf.style.display = 'none'; }
      else { pdf.src = dataUrl; pdf.style.display = 'block'; }
    }
    if (box) box.style.display = 'block';
  }

  function onReceiptSelected(input) {
    if (!input.files || !input.files[0]) return;
    var file = input.files[0];
    input.value = '';   // reset supaya fail yang SAMA boleh dipilih semula
    hideError();

    var nameEl = document.getElementById('bnwReceiptFileName');
    var nameTxt = document.getElementById('bnwReceiptFileNameText');
    var ocrBox = document.getElementById('bnwReceiptOCR');
    var resultEl = document.getElementById('bnwReceiptOCRResult');
    if (resultEl) { resultEl.innerHTML = ''; resultEl.style.display = 'none'; }
    if (ocrBox) ocrBox.style.display = 'none';

    function afterRead(dataUrl, isImage, finalFile) {
      state_receipt_data = dataUrl;
      state_receipt_file = finalFile;
      if (nameEl) nameEl.style.display = 'block';
      if (nameTxt) nameTxt.textContent = file.name;
      showReceiptPreview(dataUrl, isImage);
      analyzeReceipt(finalFile);
    }

    if (file.type && file.type.indexOf('image/') === 0) {
      if (file.size > 20 * 1024 * 1024) {
        bnwPopup('Image Too Large', 'Please upload an image smaller than 20MB.');
        return;
      }
      compressReceiptImage(file, function (blob) {
        var finalFile = blob || file;
        var reader = new FileReader();
        reader.onload = function (e) { afterRead(e.target.result, true, finalFile); };
        reader.readAsDataURL(finalFile);
      });
    } else {
      if (file.size > 5 * 1024 * 1024) {
        bnwPopup('File Too Large', 'Please upload a PDF smaller than 5MB.');
        return;
      }
      var reader = new FileReader();
      reader.onload = function (e) { afterRead(e.target.result, false, file); };
      reader.readAsDataURL(file);
    }
  }

  // ── OCR (Tesseract fallback — gambar sahaja) ──
  var _ocrWorker = null;
  async function initReceiptOCR() {
    if (_ocrWorker) return _ocrWorker;
    if (typeof Tesseract === 'undefined') return null;
    try {
      _ocrWorker = await Tesseract.createWorker('eng', 1, {
        logger: function (m) {
          if (m.status === 'recognizing text') {
            var el = document.getElementById('bnwReceiptOCRStatus');
            if (el) el.textContent = 'Reading receipt... ' + Math.round(m.progress * 100) + '%';
          }
        }
      });
    } catch (e) {
      _ocrWorker = null;
    }
    return _ocrWorker;
  }

  /* Parse teks bank slip Malaysia: tarikh, rujukan, jumlah & currency. */
  function parseBankSlip(text) {
    if (!text) return { date: null, reference: null, amount: null, currency: '' };
    var clean = text.replace(/\s+/g, ' ').trim();
    var date = null, reference = null;

    var datePatterns = [
      /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/,
      /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})/,
      /(\d{1,2})\.(\d{1,2})\.(\d{4})/,
      /(\d{1,2})\.(\d{1,2})\.(\d{2})/,
      /(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})/i
    ];
    var months = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
                   jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    for (var i = 0; i < datePatterns.length; i++) {
      var m = clean.match(datePatterns[i]);
      if (m) {
        if (m[2].length === 3) {
          date = m[3] + '-' + months[m[2].toLowerCase()] + '-' + pad(m[1]);
        } else if (m[3].length === 2) {
          date = '20' + m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
        } else {
          date = m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
        }
        break;
      }
    }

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

    // Jumlah hanya diambil dari label (Total/Amount/Paid) — corak "nombor
    // pertama dalam teks" terlalu longgar (kerap tertangkap tarikh/nombor
    // akaun) dan akan picu popup "amaun berbeza" yang salah.
    var amount = null;
    var am = clean.match(/(?:Total|Amount|Paid)\s*[:\.]*\s*\$?\s*([\d,]+\.?\d{0,2})/i);
    if (am) {
      amount = parseFloat(am[1].replace(/,/g, ''));
      if (isNaN(amount)) amount = null;
    }

    var currency = '';
    if (/\bS\s*\$|SGD\b/i.test(clean)) currency = 'SGD';
    else if (/\bRM\b|\bMYR\b/i.test(clean)) currency = 'MYR';
    else if (/\bUSD\b|\bUS\s*\$/i.test(clean)) currency = 'USD';
    else if (/\bIDR\b|\bRp\b/i.test(clean)) currency = 'IDR';
    else if (/\bTHB\b/i.test(clean)) currency = 'THB';

    return { date: date, reference: reference, amount: amount, currency: currency, rawText: clean };
  }

  /* Papar hasil bacaan + auto-isi Reference No / Payment Date.
     AMAUN TIDAK disentuh — amaun bayaran halaman ni tetap (AMOUNT). Bila
     hasil bacaan berbeza dengan amaun/currency booking → popup kesedaran
     sahaja (tak sekat hantaran). */
  function renderScanResult(parsed) {
    var statusEl = document.getElementById('bnwReceiptOCRStatus');
    var resultEl = document.getElementById('bnwReceiptOCRResult');
    var ocrBox = document.getElementById('bnwReceiptOCR');
    if (ocrBox) ocrBox.style.display = 'block';

    function fill(id, value) {
      var el = document.getElementById(id);
      if (!el || !value) return;
      el.value = value;
      el.style.borderColor = 'var(--bnw-success,#2e7d32)';
      setTimeout(function () { el.style.borderColor = ''; }, 2000);
    }
    fill('bnwPaymentRefInput', parsed.reference);
    fill('bnwPaymentDateInput', parsed.date);

    var amtStatus, amtColor;
    if (parsed.amount && parsed.amount > 0) {
      var diff = Math.abs(parsed.amount - AMOUNT);
      if (diff <= 0.5) {   // toleransi 50 sen
        amtStatus = '\u2713 Document amount matches (' + fmt(AMOUNT) + ')';
        amtColor = 'var(--bnw-success,#2e7d32)';
      } else {
        amtStatus = '\u26A0 Document amount ' + fmt(parsed.amount) + ' differs from payment amount ' + fmt(AMOUNT);
        amtColor = 'var(--bnw-error,#c62828)';
      }
    } else {
      amtStatus = '\u2713 Receipt read (amount not detected)';
      amtColor = 'var(--bnw-gold,#C9A84C)';
    }

    var html = '';
    if (!parsed.reference && !parsed.date && !parsed.amount) {
      html = '<div style="color:var(--bnw-gold,#C9A84C);">\u26A0 Could not read the details. Please fill in the reference manually.</div>';
    } else {
      html += '<div style="font-weight:600;color:' + amtColor + ';margin-bottom:4px;">' + amtStatus + '</div>';
      if (parsed.reference) html += '<div style="color:var(--bnw-text-muted,#6E6A5F);">Reference: <strong style="color:var(--bnw-text,#1E1C18);">' + _esc(parsed.reference) + '</strong> \u2192 auto-filled</div>';
      if (parsed.date) html += '<div style="color:var(--bnw-text-muted,#6E6A5F);">Date: ' + fmtDate(parsed.date) + ' \u2192 auto-filled</div>';
    }
    if (resultEl) {
      resultEl.innerHTML = html;
      resultEl.style.display = 'block';
    }
    if (statusEl) statusEl.textContent = '';

    // ── Popup kesedaran: amaun / currency resit berbeza ──
    var notes = [];
    if (parsed.amount && parsed.amount > 0 && Math.abs(parsed.amount - AMOUNT) > 0.5) {
      notes.push('Your document shows <strong>' + fmt(parsed.amount) +
        '</strong> but the payment amount for this booking is <strong>' + fmt(AMOUNT) + '</strong>.');
    }
    if (parsed.currency && CURRENCY && parsed.currency !== CURRENCY) {
      notes.push('The receipt currency (' + _esc(parsed.currency) + ') differs from this booking\u2019s currency (' +
        _esc(CURRENCY) + ').');
    }
    if (notes.length) {
      bnwPopup('Please check your payment',
        notes.join('<br/><br/>') +
        '<br/><br/>The payment amount has <strong>not</strong> been changed. If you paid a different amount, ' +
        'tell us in the note below — our team will verify it.');
    }
  }

  /* Baca resit: 1) AI OCR server-side (gambar + PDF), 2) fallback Tesseract
     (gambar sahaja). Gagal baca → customer isi manual. */
  async function analyzeReceipt(file) {
    if (!file || !state_receipt_data) return false;
    var statusEl = document.getElementById('bnwReceiptOCRStatus');
    var ocrBox = document.getElementById('bnwReceiptOCR');
    if (ocrBox) ocrBox.style.display = 'block';
    showBlocking('Scanning receipt with AI...');

    try {
      var ai = await apiCall('travel_booking.api.receipt_ocr.analyze_receipt',
        { filedata: state_receipt_data, filename: file.name || 'receipt' }, false);
      if (ai && ai.ok) {
        hideBlocking();
        renderScanResult({
          reference: ai.reference_no || null,
          amount: (ai.amount !== null && ai.amount !== undefined) ? ai.amount : null,
          date: ai.date || null,
          currency: ai.currency || ''
        });
        return true;
      }
    } catch (e) { /* AI tak configured / gagal — terus ke fallback */ }

    if (!file.type || file.type.indexOf('image/') !== 0) {
      hideBlocking();
      if (statusEl) statusEl.textContent = 'PDF receipt — could not be read automatically, please fill in the reference manually.';
      return false;
    }
    showBlocking('Reading receipt (OCR)...');
    if (statusEl) statusEl.textContent = 'Reading receipt...';
    try {
      var worker = await initReceiptOCR();
      if (!worker) {
        hideBlocking();
        if (statusEl) statusEl.textContent = 'Could not be read automatically — please fill in the reference manually.';
        return false;
      }
      var result = await worker.recognize(file);
      hideBlocking();
      renderScanResult(parseBankSlip(result.data.text));
      return true;
    } catch (e) {
      hideBlocking();
      if (statusEl) statusEl.textContent = 'Could not be read automatically — please fill in the reference manually.';
      return false;
    }
  }

  // ══════════════════════════════════════════════════
  // WIRING
  // ══════════════════════════════════════════════════
  var fileInput = document.getElementById('bnwReceiptFile');
  var camInput = document.getElementById('bnwReceiptCamera');
  var modeSelect = document.getElementById('bnwModeOfPayment');
  if (modeSelect) {
    modeSelect.addEventListener('change', hideError);
  }
  if (fileInput) {
    fileInput.addEventListener('change', function () { onReceiptSelected(this); });
    var pickBtn = document.getElementById('bnwReceiptPickBtn');
    if (pickBtn) pickBtn.addEventListener('click', function () { fileInput.click(); });
  }
  if (camInput) {
    camInput.addEventListener('change', function () { onReceiptSelected(this); });
    var camBtn = document.getElementById('bnwReceiptCamBtn');
    if (camBtn) camBtn.addEventListener('click', function () { camInput.click(); });
  }

  var backBtn = document.getElementById('co-back-btn');
  if (backBtn) {
    backBtn.addEventListener('click', function () {
      // Wizard state (bnw_booking_wizard) kekal di sessionStorage —
      // /booknow pulihkan Step 3 supaya customer boleh tukar kaedah/amaun
      // dan confirm semula (backend cancel booking Pending yang lama).
      window.location.href = '/booknow';
    });
  }

  function showError(msg) {
    var el = document.getElementById('mc-error');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function hideError() {
    var el = document.getElementById('mc-error');
    if (el) { el.textContent = ''; el.style.display = 'none'; }
  }

  var form = document.getElementById('mc-form');
  if (form) {
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      hideError();

      var modeEl = document.getElementById('bnwModeOfPayment');
      var refEl = document.getElementById('bnwPaymentRefInput');
      var mode = modeEl ? modeEl.value : '';
      if (!mode) {
        showError('Please select your mode of payment.');
        if (modeEl) modeEl.focus();
        return;
      }
      if (!state_receipt_data) {
        showError('Please upload your payment receipt before submitting.');
        return;
      }
      var reference = refEl ? refEl.value.trim() : '';
      if (!reference) {
        showError('Please enter your payment reference number before submitting.');
        if (refEl) refEl.focus();
        return;
      }

      var btn = document.getElementById('mc-submit');
      if (btn) btn.disabled = true;
      showBlocking('Submitting your payment proof...');
      try {
        var dateEl = document.getElementById('bnwPaymentDateInput');
        var noteEl = document.getElementById('bnwPaymentNoteInput');
        var submitted = await apiCall('travel_booking.api.manual_checkout.submit_manual_checkout', {
          booking_number: BOOKING_NUMBER,
          token: TOKEN,
          receipt: state_receipt_data,
          payment_reference: reference,
          mode_of_payment: mode,
          payment_date: dateEl ? (dateEl.value || '') : '',
          note: noteEl ? (noteEl.value || '').trim().slice(0, 500) : ''
        }, false);

        // Buang snapshot wizard — booking ni dah selesai; data lama tak
        // boleh di-restore semula sebagai booking baharu.
        try {
          sessionStorage.removeItem('bnw_booking_wizard');
          sessionStorage.removeItem('bnw_cart');
        } catch (err) { /* abaikan */ }

        // Balik ke wizard → Step 4 (Confirm). Status datang dari backend.
        // 'amt' ialah amaun yang dihantar — untuk PAPARAN Step 4 sahaja, fallback
        // bila request konfirmasi dilayani worker web yang masih memegang modul
        // pricing versi lama (jawapan tiada payment_due_amount).
        var submittedAmt = submitted && submitted.amount != null ? Number(submitted.amount) : AMOUNT;
        window.location.href = '/booknow?ref=' + encodeURIComponent(BOOKING_NUMBER) +
          '&step=confirm&manual=1' +
          (isFinite(submittedAmt) && submittedAmt > 0 ? '&amt=' + encodeURIComponent(submittedAmt.toFixed(2)) : '');
      } catch (err) {
        hideBlocking();
        if (btn) btn.disabled = false;
        showError((err && err.message) ? err.message : 'Failed to submit your payment proof. Please try again.');
      }
    });
  }
})();
