/* ============================================================
   travel_booking/public/js/traveller_billing.js
   Billing page — SO cards (accordion), items, documents,
   transactions, and new payment form.
   Requires: traveller_common.js (loaded before this)

   Melayani DUA page:
   - /traveller/billing          (mode lalai "self"   — billing pemilik)
   - /traveller/onbehalf-billing (mode "onbehalf" — billing booking
     3rd party yang diurus manager; endpoint booking-scoped, butang
     bayaran/muat turun ikut tahap akses View/Docs/Full)

   Konsep bayaran SELARI wizard /booknow (Item 5): Manual Payment
   TIDAK lagi borang inline di page ini — butang "Proceed to Manual
   Payment" mencipta sesi token 24 jam (create_manual_payment_session)
   lalu redirect ke halaman checkout berasingan /manual-payment (kaedah
   Bayaran, butir bank, muat naik resit + OCR, rujukan & tarikh).
   Online Payment kekal Stripe /checkout. Selepas hantar resit atau
   Back, /manual-payment bawa pengguna balik ke page billing ini
   (return_to).
   ============================================================ */

'use strict';

(function () {
  var BOOKING_REF = _pageData.booking_ref || '';
  var allOrders = [];
  var paymentSchedule = []; // Fasa A (G1): jadual Deposit/Balance booking ini
  var _bankSettings = null; // cache for get_payment_settings() response

  // mode "onbehalf" = page /traveller/onbehalf-billing (manager mengurus
  // billing booking pelanggan). mode "staff" = page desk
  // /app/booking-manager/b/<ref>/billing (staf urus SEMUA booking).
  // mode lalai = /traveller/billing pemilik.
  var MODE = (_pageData.mode === 'onbehalf' || _pageData.mode === 'staff')
    ? _pageData.mode : 'self';

  // Tahap akses on-behalf (server-authoritative dari endpoint data):
  //   View (0): baca sahaja · Docs (1): + add-ons · Full (2): + bayaran/PDF
  var LEVEL_RANK = { 'View': 0, 'Docs': 1, 'Full': 2 };
  var ACCESS_LEVEL = 'Full';
  var END_CUSTOMER_NAME = ''; // customer akhir (mod onbehalf/staff sahaja)

  function canDocs() { return MODE !== 'onbehalf' || LEVEL_RANK[ACCESS_LEVEL] >= 1; }
  function canFull() { return MODE !== 'onbehalf' || LEVEL_RANK[ACCESS_LEVEL] >= 2; }

  // Route desk Booking Manager untuk mod staff (corak sama dengan
  // traveller_detail.js _staffBookingUrl() — base dari window.BM_PAGE_HOME
  // yang ditetapkan booking_manager.js, fallback /app).
  function _staffBookingUrl(view) {
    const base = window.BM_PAGE_HOME || '/app/booking-manager';
    return base + '/b/' + encodeURIComponent(BOOKING_REF) + (view ? '/' + view : '');
  }
  function bookingDetailUrl() {
    return MODE === 'staff'
      ? _staffBookingUrl('')
      : '/traveller/booking?ref=' + encodeURIComponent(BOOKING_REF);
  }
  function manageAddonsUrl() {
    return MODE === 'staff'
      ? _staffBookingUrl('addons') + '?tab=manage'
      : '/traveller/manage_addon?ref=' + encodeURIComponent(BOOKING_REF);
  }

  function billingPageUrl() {
    if (MODE === 'staff') return _staffBookingUrl('billing');
    return MODE === 'onbehalf' ? '/traveller/onbehalf-billing' : '/traveller/billing';
  }
  function backToBookingUrl() {
    if (MODE === 'staff') return _staffBookingUrl('');
    return (MODE === 'onbehalf' ? '/traveller/onbehalf-booking' : '/traveller/booking')
      + '?ref=' + encodeURIComponent(BOOKING_REF);
  }

  /* ── Init ── */
  async function init() {
    if (!BOOKING_REF) return;
    try {
      await ensureSession();
      renderNav();
      await loadBilling();
    } catch (e) {
      console.error('Failed to load billing:', e);
    }
  }

  /* ── Online Payment tersedia untuk currency SO ni? Gateway dikonfig
     per-currency di Travel Settings > Currency Accounts — SO dalam
     currency tanpa gateway jatuh ke Manual Payment. ── */
  function onlinePayEnabledFor(so) {
    if (!_bankSettings || _bankSettings.online_payment_enabled === false) return false;
    var byCur = (_bankSettings && _bankSettings.online_payment_by_currency) || {};
    var cur = so && so.currency;
    if (cur && Object.keys(byCur).length && !byCur[cur]) return false;
    return true;
  }

  /* ── Load bank details from Travel Settings ── */
  async function loadBankSettings() {
    if (_bankSettings) return _bankSettings;
    try {
      // get_payment_settings is in pricing.py, not portal_payment.py
      var result = await _post('/api/method/travel_booking.api.pricing.get_payment_settings', {});
      if (result && result.bank_accounts) {
        _bankSettings = result;
      }
    } catch (e) {
      console.warn('Failed to load bank settings:', e);
    }
    return _bankSettings || {};
  }

  /* ── Handle Stripe Payment Return (after redirect from checkout) ── */
  async function handleStripeReturn(paymentIntent) {
    var content = document.getElementById('billing-content');
    if (!content) return;

    // Show loading state while verifying
    content.style.display = 'block';
    content.innerHTML =
      '<div class="tv-card tv-text-center" style="padding:40px;">' +
      '<div style="font-size:32px;color:var(--c-gold);margin-bottom:12px;">⏳</div>' +
      '<p style="color:var(--text-muted);">Verifying payment...</p>' +
      '</div>';

    try {
      // Use Stripe API helper (same as checkout.js)
      var result = await _post('/api/method/travel_booking.api.stripe_checkout.get_payment_result', { payment_intent: paymentIntent });

      var status = (result && result.status) || 'unknown';
      var amount = (result && result.amount) || 0;
      var currency = (result && result.currency) || '';
      // Simbol currency caj sebenar (dari Stripe / master Currency)
      var currencySymbol = (result && result.currency_symbol) || currency || RC.company_symbol;

      var cardHtml = '';
      if (status === 'succeeded') {
        cardHtml =
          '<div class="tv-card tv-animate-in" style="border-color:var(--c-success);border-width:2px;">' +
          '<div style="text-align:center;padding:32px 20px;">' +
          '<div style="font-size:48px;margin-bottom:12px;">✅</div>' +
          '<h3 style="margin:0 0 8px;color:var(--c-success);">Payment Successful!</h3>' +
          '<p style="font-size:18px;font-weight:700;color:var(--text-primary);margin:0 0 4px;">' + fmtDual(amount, currencySymbol) + '</p>' +
          (currency ? '<p style="font-size:13px;color:var(--text-muted);margin:0;">Payment verified via Stripe · ' + _esc(currency) + '</p>' : '') +
          '</div></div>';
      } else if (status === 'processing') {
        cardHtml =
          '<div class="tv-card tv-animate-in" style="border-color:var(--c-warning);border-width:2px;">' +
          '<div style="text-align:center;padding:32px 20px;">' +
          '<div style="font-size:48px;margin-bottom:12px;">⏳</div>' +
          '<h3 style="margin:0 0 8px;color:var(--c-warning);">Payment Processing</h3>' +
          '<p style="color:var(--text-secondary);margin:0;">Your payment is being confirmed. This may take a few minutes.</p>' +
          '<p style="font-size:12px;color:var(--text-muted);margin-top:12px;">Payment Intent: ' + _esc(paymentIntent) + '</p>' +
          '</div></div>';
      } else {
        cardHtml =
          '<div class="tv-card tv-animate-in" style="border-color:var(--c-danger-text);border-width:2px;">' +
          '<div style="text-align:center;padding:32px 20px;">' +
          '<div style="font-size:48px;margin-bottom:12px;">❌</div>' +
          '<h3 style="margin:0 0 8px;color:var(--c-danger-text);">Payment Failed</h3>' +
          '<p style="color:var(--text-secondary);margin:0 0 16px;">' + (result?.last_error || 'Could not complete payment. Please try again.') + '</p>' +
          '<a href="' + billingPageUrl() + '?ref=' + encodeURIComponent(BOOKING_REF) + '" class="tv-btn tv-btn--primary tv-btn--sm" style="margin-top:16px;">← Try Again</a>' +
          '</div></div>';
      }

      // Store result for potential later use
      window._stripeResult = result;

      // Replace loading with result card
      content.innerHTML = cardHtml;

    } catch (e) {
      content.innerHTML =
        '<div class="tv-card tv-text-center" style="padding:40px;border:1px solid var(--c-danger-text);">' +
        '<p style="color:var(--c-danger-text);">Failed to verify payment: ' + _esc(e.message || 'Unknown error') + '</p>' +
        '<a href="' + billingPageUrl() + '?ref=' + encodeURIComponent(BOOKING_REF) + '" class="tv-btn tv-btn--ghost tv-btn--sm" style="margin-top:16px;">← Back to Billing</a>' +
        '</div>';
    }
  }

  async function loadBilling() {
    var loading = document.getElementById('billing-loading');
    var content = document.getElementById('billing-content');

    // Check for ?bill= param (single-SO view from transactions page)
    var urlParams = new URLSearchParams(window.location.search);
    var targetBill = urlParams.get('bill') || '';

    // Check for ?payment_intent= (Stripe return redirect)
    var paymentIntent = urlParams.get('payment_intent') || '';
    if (paymentIntent) {
      await handleStripeReturn(paymentIntent);
      // Clean URL — remove payment_intent param
      urlParams.delete('payment_intent');
      var cleanUrl = window.location.pathname + (urlParams.toString() ? '?' + urlParams.toString() : '');
      window.history.replaceState({}, '', cleanUrl);
    }

    try {
      // Mod onbehalf/staff: endpoint booking-scoped (SO satu booking,
      // akses manager on-behalf / staf disaring server) + tahap akses
      // dari respons. Mod self: kelakuan sedia ada — semua SO milik
      // customer session.
      var data;
      if (MODE !== 'self') {
        data = await API_PM('get_booking_so_payments', { booking_number: BOOKING_REF });
        ACCESS_LEVEL = (data && data.on_behalf_access_level) || 'View';
        END_CUSTOMER_NAME = (data && data.end_customer_name) || '';
      } else {
        data = await API_PM('get_all_so_payments', { booking_number: BOOKING_REF });
      }
      allOrders = data.orders || [];
      // Fasa A (G1): jadual Deposit/Balance — disertakan kedua-dua endpoint
      // (mod onbehalf: get_booking_so_payments; mod self: get_all_so_payments
      // bila booking_number dihantar). Tiada jadual (booking pra-Fasa A) =
      // kad tidak dipapar.
      paymentSchedule = (data && data.payment_schedule) || [];

      // ── B2B end-customer: server pulangkan payload kosong + flag ──
      // (SO dibilkan kepada partner; billing bukan urusan traveller).
      if (data && data.price_hidden) {
        if (loading) loading.style.display = 'none';
        if (content) {
          content.style.display = 'block';
          content.innerHTML =
            '<div class="tv-card tv-text-center" style="padding:40px;">' +
            '<div style="font-size:34px;margin-bottom:8px;">🧾</div>' +
            '<h3 class="tv-empty__title" style="margin:0 0 8px 0;">Billing Managed by Your Agent</h3>' +
            '<p class="tv-empty__desc" style="max-width:420px;margin:0 auto;line-height:1.6;">Billing and payments for this booking are handled by your travel agent. For invoices or receipts, please contact your agent directly.</p>' +
            '<a href="' + bookingDetailUrl() + '" class="tv-btn tv-btn--ghost tv-btn--sm" style="margin-top:16px;">← Back to Booking</a>' +
            '</div>';
        }
        return;
      }

      // If ?bill= param present, filter to show only that specific SO
      if (targetBill) {
        allOrders = allOrders.filter(function (o) { return o.name === targetBill; });
        // Update data object so renderBilling uses filtered list
        data.orders = allOrders;
      }

      if (loading) loading.style.display = 'none';
      if (content) {
        content.style.display = 'block';

        // Load bank settings BEFORE render supaya renderPaymentFormCard
        // tahu sama ada Online Payment tersedia (payment gateway configured).
        await loadBankSettings();

        content.innerHTML = renderBilling(data, targetBill);
        wireDownloadButtons();
        wirePaymentForms();
      }
    } catch (e) {
      if (loading) loading.style.display = 'none';
      if (content) {
        content.style.display = 'block';
        content.innerHTML =
          '<div class="tv-card tv-text-center" style="padding:40px;">' +
          '<p style="color:var(--c-danger-text);">' + _esc(e.message || 'Failed to load billing.') + '</p>' +
          '<a href="' + backToBookingUrl() + '" class="tv-btn tv-btn--ghost tv-btn--sm" style="margin-top:16px;">← Back to Booking</a>' +
          '</div>';
      }
    }
  }

  /* ══════════════════════════════════════════════════
     Fasa A (G1): KAD JADUAL BAYARAN — Deposit / Balance
     Tarikh akhir baki selari emel reminder T-30/T-7/T-1.
     ══════════════════════════════════════════════════ */
  function renderScheduleCard() {
    if (!paymentSchedule.length) return '';
    function fmtAmt(n, cur) {
      return (cur ? cur + ' ' : '') + Number(n || 0).toLocaleString(
        undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    function fmtDue(d) {
      if (!d) return '—';
      var dt = new Date(d);
      if (isNaN(dt.getTime())) return _esc(d);
      return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    }
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var trs = paymentSchedule.map(function (r) {
      var outstanding = parseFloat(r.outstanding || 0);
      var overdue = outstanding > 0.009 && r.due_date && new Date(r.due_date) < today;
      var cellStyle = overdue ? 'color:var(--c-danger-text,#991B1B);font-weight:600;' : '';
      return '<tr>' +
        '<td style="padding:8px 10px 8px 0;">' + _esc(r.description || 'Payment') + '</td>' +
        '<td style="padding:8px 10px 8px 0;' + cellStyle + '">' + fmtDue(r.due_date) + '</td>' +
        '<td style="padding:8px 10px 8px 0;text-align:right;white-space:nowrap;">' + fmtAmt(r.payment_amount, r.currency) + '</td>' +
        '<td style="padding:8px 0;text-align:right;white-space:nowrap;' + cellStyle + '">' +
          (outstanding > 0.009 ? fmtAmt(outstanding, r.currency) : '<span style="color:var(--c-success-text,#0F6E56);">✓ Paid</span>') +
        '</td>' +
      '</tr>';
    }).join('');
    return (
      '<div class="tv-card" style="margin-bottom:16px;">' +
        '<div style="font-size:10px;font-weight:600;text-transform:uppercase;letter-spacing:.08em;color:var(--c-muted,#B0AC9F);margin-bottom:4px;">Payment Schedule</div>' +
        '<div style="font-size:12px;color:var(--c-muted,#7D7A70);margin-bottom:10px;">' +
          'Please complete the balance payment before its due date to secure your cabins.' +
        '</div>' +
        '<div style="overflow-x:auto;">' +
        '<table style="width:100%;font-size:13px;border-collapse:collapse;min-width:420px;">' +
          '<thead><tr>' +
            '<th style="text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-muted,#B0AC9F);padding:0 10px 6px 0;">Term</th>' +
            '<th style="text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-muted,#B0AC9F);padding:0 10px 6px 0;">Due Date</th>' +
            '<th style="text-align:right;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-muted,#B0AC9F);padding:0 10px 6px 0;">Amount</th>' +
            '<th style="text-align:right;font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--c-muted,#B0AC9F);padding:0 0 6px;">Outstanding</th>' +
          '</tr></thead><tbody>' + trs + '</tbody>' +
        '</table></div>' +
      '</div>'
    );
  }

  /* ══════════════════════════════════════════════════
     RENDER BILLING PAGE — Single Sales Order Detail View
     4 sequential cards: Billing Info → Items → Transactions → Payment
     ══════════════════════════════════════════════════ */

  function renderBilling(data, targetBill) {
    var orders = data.orders || [];
    targetBill = targetBill || '';

    // Extract single SO
    var so = null;
    if (targetBill) {
      so = orders.find(function (o) { return o.name === targetBill; });
    } else {
      so = orders[0] || null; // fallback: first SO
    }

    if (!so) {
      return '<div class="tv-empty"><div class="tv-empty__icon">💳</div>' +
             '<h3 class="tv-empty__title">No Billing Data</h3>' +
             '<p class="tv-empty__desc">' + (targetBill ? 'Sales Order <strong>' + _esc(targetBill) + '</strong> not found or no access.' : 'No sales orders found for this booking.') + '</p>' +
             '<a href="' + backToBookingUrl() + '" class="tv-btn tv-btn--ghost tv-btn--sm" style="margin-top:12px;">← Back to Booking</a></div>';
    }

    var html = '';
    var backLink = '<a href="' + backToBookingUrl() + '" class="tv-btn tv-btn--ghost tv-btn--sm" style="text-decoration:none;">← Back to Booking</a>';

    // Back link — TOP (before content)
    html += '<div style="margin-bottom:16px;">' + backLink + '</div>';

    // Fasa A (G1): kad jadual bayaran (Deposit / Balance due date) — hanya
    // pada paparan penuh (bukan tampilan single-SO ?bill=).
    if (!targetBill) html += renderScheduleCard();

    // Card 1: Billing Information (full width)
    html += renderBillingInfo(so);

    // Card 2: Items List (full width)
    html += renderItemsCard(so);

    // Cards 3+4: Transactions (2/3) + Payment Form (1/3) side by side
    var paymentCard = renderPaymentFormCard(so);
    if (paymentCard) {
      // Only show 2-col layout if payment card has content (not cancelled)
      // SWAP: Payment form di KIRI (utama — customer aksi), Transactions di
      // KANAN (rujukan). Desktop: flex 1:2 (payment lebih sempit). Mobile
      // (media query .tv-billing-grid): column + reverse supaya payment kekal
      // di atas (aksi utama lebih penting dari sejarah transaksi).
      html += '<div class="tv-billing-grid" style="display:flex;gap:16px;align-items:flex-start;flex-wrap:wrap;">';
      html += '<div class="tv-billing-payment" style="flex:1;min-width:280px;">'; // Payment — kiri
      html += paymentCard;
      html += '</div>';
      html += '<div class="tv-billing-transactions" style="flex:2;min-width:0;">'; // Transactions — kanan
      html += renderTransactionsCard(so);
      html += '</div>';
      html += '</div>'; // grid wrapper
    } else {
      // Cancelled SO — show transactions full width, no payment card
      html += renderTransactionsCard(so);
    }

    // Back link — BOTTOM (after content)
    html += '<div style="margin-top:24px;text-align:center;">' + backLink + '</div>';

    return html;
  }

  /* ── Card 1: Billing Information ── */
  function renderBillingInfo(so) {
    var name = _esc(so.name || '');
    var sym = curSym(so); // currency SO — papar jumlah ikut currency ini
    var grandTotal = parseFloat(so.grand_total) || 0;
    var advancePaid = parseFloat(so.advance_paid) || 0;
    var balance = grandTotal - advancePaid;
    var payPct = grandTotal > 0 ? Math.round((advancePaid / grandTotal) * 100) : 0;
    var isSettled = balance <= 0;
    var isCancelled = so.is_cancelled;

    var statusLabel = isCancelled ? 'Cancelled' : (isSettled ? 'Fully Settled' : payPct + '% paid');
    var statusCls = isCancelled ? 'danger' : (isSettled ? 'success' : 'warning');

    var html = '';
    html += '<div class="tv-card tv-animate-in">';
    // Header: title + SO name
    html += '<div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px;margin-bottom:12px;">';
    html += '<h3 class="tv-card__title" style="margin:0;">📋 Billing</h3>';
    html += '<span style="font-family:\'SF Mono\',Monaco,monospace;font-size:14px;font-weight:600;color:var(--c-gold-dark);">' + name + '</span>';
    html += '</div>';

    // Mod onbehalf/staff — customer akhir yang billing ini untuk (identiti
    // utama page, selari dengan blok customer di onbehalf-booking).
    if (MODE !== 'self' && END_CUSTOMER_NAME) {
      html += '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;padding:10px 14px;background:var(--bg-secondary);border-radius:8px;">';
      html += '<span style="font-size:13px;color:var(--text-muted);">Customer</span>';
      html += '<span style="font-size:14px;font-weight:700;color:var(--text-primary);">' + _esc(END_CUSTOMER_NAME) + '</span>';
      html += '<span class="tv-badge tv-badge--info" style="margin-left:auto;">' + (MODE === 'staff' ? 'Staff' : 'On-Behalf') + '</span>';
      html += '</div>';
    }

    // Progress bar
    html += '<div class="tv-progress" role="progressbar" aria-valuenow="' + payPct + '" aria-valuemin="0" aria-valuemax="100">';
    html += '<div class="tv-progress__fill' + (isSettled ? ' done' : '') + '" style="width:' + payPct + '%"></div>';
    html += '</div>';

    // Progress label
    html += '<div class="tv-progress-label" style="justify-content:center;margin-bottom:16px;">';
    if (isSettled && !isCancelled) {
      html += '<span class="tv-progress-label--success">✓ Fully Settled — thank you!</span>';
    } else if (isCancelled) {
      html += '<span class="tv-badge tv-badge--' + statusCls + '">' + statusLabel + '</span>';
    } else {
      html += '<span>' + fmtDual(balance, sym) + ' remaining to settle</span>';
    }
    html += '</div>';

    // 3-column totals grid
    html += '<div class="tv-hero-grid" style="margin-bottom:16px;">';
    html += '<div class="tv-hero-cell"><div class="tv-hero-label">Total Amount</div><div class="tv-hero-value" style="font-family:var(--font-heading);font-weight:700;">' + fmtDual(grandTotal, sym) + '</div></div>';
    html += '<div class="tv-hero-cell"><div class="tv-hero-label">Total Paid</div><div class="tv-hero-value tv-bk-fin-value--success" style="font-family:var(--font-heading);font-weight:700;">' + fmtDual(advancePaid, sym) + '</div></div>';
    html += '<div class="tv-hero-cell"><div class="tv-hero-label">Balance Due</div><div class="tv-hero-value ' + (isSettled ? 'tv-bk-fin-value--success' : 'tv-bk-fin-value--warning') + '" style="font-family:var(--font-heading);font-weight:700;">' + fmtDual(balance, sym) + '</div></div>';
    html += '</div>'; // grid

    // Additional info row
    html += '<div class="tv-billing-info-row" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding-top:12px;font-size:13px;color:var(--text-muted);">';
    // Status badge
    if (!isSettled || isCancelled) {
      html += '<span>Status: <span class="tv-badge tv-badge--' + statusCls + '">' + statusLabel + '</span></span>';
    } else {
      html += '<span>Status: <span class="tv-badge tv-badge--success">' + statusLabel + '</span></span>';
    }
    // Date & currency
    if (so.transaction_date) {
      html += '<span>Date: ' + fmtDate(so.transaction_date) + '</span>';
    }
    if (so.currency_symbol) {
      html += '<span>Currency: ' + _esc(so.currency_symbol) + '</span>';
    }
    // Manage Add-ons link — hanya kalau SO ada booking addon. Add-on
    // endpoints digate "Docs" di server — View nampak tanpa butang.
    if (so.has_booking_addon && canDocs()) {
      html += '<a href="' + manageAddonsUrl() + '" class="tv-btn tv-btn--ghost tv-btn--sm" style="text-decoration:none;">🎁 Manage Add-ons</a>';
    }
    html += '</div>';

    html += '</div>'; // card
    return html;
  }

  /* ── Card 2: Items List ── */
  function renderItemsCard(so) {
    var items = so.items || [];
    var sym = curSym(so);
    var grandTotal = parseFloat(so.grand_total) || 0;

    var html = '';
    html += '<div class="tv-card tv-animate-in">';
    html += '<div class="tv-sec">📦 Items</div>';

    if (items.length > 0) {
      html += '<div class="tv-items-scroll">';
      html += '<table class="tv-table">';
      html += '<thead><tr><th>Description</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>';
      items.forEach(function (item) {
        var amount = (parseFloat(item.qty) || 0) * (parseFloat(item.rate) || 0);
        // Item name (primary) + full description below (secondary) — ERPNext
        // descriptions contain HTML, strip tags & decode entities first.
        var desc = _stripHtml(item.description || '');
        html += '<tr>';
        html += '<td>';
        html += '<div style="font-weight:600;">' + _esc(item.item_name || '-') + '</div>';
        if (desc && desc !== item.item_name) {
          html += '<div style="font-size:12px;color:var(--text-muted);margin-top:2px;white-space:pre-line;">' + _esc(desc) + '</div>';
        }
        html += '</td>';
        html += '<td>' + (item.qty || 1) + '</td>';
        html += '<td>' + fmtDual(item.rate, sym) + '</td>';
        html += '<td>' + fmtDual(amount, sym) + '</td>';
        html += '</tr>';
      });
      // Grand Total row
      html += '<tr style="background:var(--bg-secondary);">';
      html += '<td colspan="3" style="text-align:right;font-weight:600;">Grand Total</td>';
      html += '<td style="font-weight:700;">' + fmtDual(grandTotal, sym) + '</td>';
      html += '</tr>';
      html += '</tbody></table>';
      html += '</div>'; // .tv-items-scroll
    } else {
      html += '<p style="font-size:13px;color:var(--text-muted);padding:12px 0;">No items found.</p>';
    }

    html += '</div>'; // card
    return html;
  }

  /* ── Card 3: Transaction List ── */
  function renderTransactionsCard(so) {
    var payments = so.payments || [];
    var sym = curSym(so); // paid_amount direkod dalam currency SO

    var html = '';
    html += '<div class="tv-card tv-animate-in">';
    html += '<div class="tv-sec">💳 Transactions</div>';

    if (payments.length > 0) {
      payments.forEach(function (pay) {
        var txStatus = _esc(pay.status || 'Pending');
        var txCls = txStatus === 'Verified' ? 'success' : (txStatus === 'Cancelled' ? 'danger' : 'warning');
        var channelLabel = _esc(pay.channel_label || pay.channel || 'Online Payment');
        var iconClass = (pay.channel === 'online') ? 'online' : 'bank';

        html += '<div class="tv-tx-item">';
        html += '<div class="tv-tx-icon tv-tx-icon--' + iconClass + '">';
        html += (pay.channel === 'online') ? '💳' : '🏦';
        html += '</div>';
        html += '<div class="tv-tx-details">';
        html += '<div class="tv-tx-date">' + (pay.payment_date ? fmtDate(pay.payment_date) : '') + '</div>';
        html += '<div class="tv-tx-desc">' + channelLabel + ' · ' + fmtDual(pay.paid_amount, sym) + '</div>';
        if (pay.reference_no) {
          html += '<div class="tv-tx-meta">Ref: ' + _esc(pay.reference_no) + '</div>';
        }
        html += '</div>'; // details
        html += '<div class="tv-tx-actions">';
        html += '<span class="tv-badge tv-badge--' + txCls + '">' + txStatus + '</span>';
        // Muat turun resit digate "Full" di server (get_document_pdf) —
        // sembunyikan butang bila tahap akses tak sampai.
        if (txStatus === 'Verified' && canFull()) {
          html += '<button class="tv-btn tv-btn--ghost tv-btn--sm" data-act="download-receipt" data-name="' + _esc(pay.name) + '">📥 Receipt</button>';
        }
        html += '</div>'; // actions
        html += '</div>'; // tx-item
      });
    } else {
      html += '<p style="padding:16px;text-align:center;color:var(--text-muted);font-size:13px;">No transactions yet.</p>';
    }

    html += '</div>'; // card
    return html;
  }

  /* ── Card 4: Payment Form (or settled/cancelled message) ── */
  function renderPaymentFormCard(so) {
    var grandTotal = parseFloat(so.grand_total) || 0;
    var advancePaid = parseFloat(so.advance_paid) || 0;
    var balance = grandTotal - advancePaid;
    var isSettled = balance <= 0;
    var isCancelled = so.is_cancelled;

    var html = '';

    // Mod onbehalf: kad pembayaran & muat turun dokumen untuk tahap
    // Full sahaja (server gate: create_payment_request,
    // create_manual_payment_session, submit_manual_payment,
    // get_document_pdf = "Full").
    if (isCancelled || !canFull()) {
      // Cancelled / tanpa hak pembayaran — no card rendered
      return '';
    }

    html += '<div class="tv-card tv-animate-in">';

    if (!isSettled) {
      // Payment form needed
      html += renderPaymentForm(so, grandTotal, advancePaid);
    } else {
      // Fully settled message
      html += '<div style="padding:24px;text-align:center;background:var(--c-success-bg);border-radius:8px;">';
      html += '<span style="font-size:28px;">✅</span>';
      html += '<p style="margin:10px 0 0;color:var(--c-success-text);font-weight:600;font-size:15px;">This order is fully settled.</p>';
      html += '<p style="margin:6px 0 0;color:var(--text-muted);font-size:13px;">Thank you for your payment!</p>';
      html += '</div>';

      // Invoice downloads — fully paid, user needs the Sales Invoice
      var invoices = so.invoices || [];
      if (invoices.length > 0) {
        html += '<div class="tv-sec">📄 Sales Invoice</div>';
        invoices.forEach(function (inv) {
          html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:10px 0;border-bottom:1px solid var(--border-light);">';
          html += '<div style="min-width:0;">';
          html += '<div style="font-size:13px;font-weight:600;color:var(--text-primary);">' + _esc(inv.name) + '</div>';
          html += '<div style="font-size:12px;color:var(--text-muted);">' + (inv.posting_date ? fmtDate(inv.posting_date) : '') + ' · ' + fmtDual(inv.grand_total, curSym(inv)) + '</div>';
          html += '</div>';
          html += '<div style="display:flex;gap:6px;flex-shrink:0;">';
          html += '<button class="tv-btn tv-btn--ghost tv-btn--sm" title="Download PDF" data-act="download-doc" data-type="invoice" data-name="' + _esc(inv.name) + '">📥 Download</button>';
          html += '</div>';
          html += '</div>';
        });
      } else {
        html += '<p style="font-size:13px;color:var(--text-muted);text-align:center;margin-top:12px;">Sales invoice will appear here once issued.</p>';
      }
    }

    html += '</div>'; // card
    return html;
  }

  /* ── Payment Form Section ── */
  function renderPaymentForm(so, grandTotal, alreadyPaid) {
    var soName = _esc(so.name || '');
    var sym = curSym(so); // amaun dibayar & di-validate ikut currency SO
    var outstanding = Math.round((grandTotal - alreadyPaid) * 100) / 100;

    var html = '';
    html += '<div class="tv-sec tv-pay-form">💵 Make a Payment</div>';

    // Inline alert bar (validation errors appear here, right after title)
    html += '<div class="tv-msg tv-msg--error pay-inline-error" role="alert" style="display:none;margin-bottom:16px;"></div>';

    html += '<form id="pay-form-' + soName + '" data-so="' + soName + '" autocomplete="off">';

    // Amount input — default = baki bayaran (outstanding). Min 0.01
    // (method-specific minimums enforced in JS handlers)
    html += '<div class="tv-form-group">';
    html += '<label class="tv-label">Payment Amount (' + _esc(sym) + ')</label>';
    html += '<input type="number" class="tv-input pay-amount-input" min="0.01" step="0.01" max="' + outstanding + '" value="' + outstanding.toFixed(2) + '" placeholder="Enter amount"/>';
    var minHint = outstanding < 2.00
      ? 'Max: ' + fmtDual(outstanding, sym) + ' · Online payment unavailable below ' + _esc(sym) + ' 2.00 — please use Manual Payment'
      : 'Min: ' + _esc(sym) + ' 2.00 (online) · Max: ' + fmtDual(outstanding, sym);
    html += '<div style="font-size:11px;color:var(--text-muted);margin-top:4px;">' + minHint + '</div>';
    html += '</div>';

    // Method selection — Online Payment hanya dipaparkan kalau payment
    // gateway diconfigure untuk CURRENCY SO ni di Travel Settings. Kalau
    // tiada, default ke Manual.
    var onlineEnabled = onlinePayEnabledFor(so);

    html += '<div class="tv-pay-methods">';
    if (onlineEnabled) {
      html += '<label class="tv-pay-method selected" data-method="online">';
      html += '<input type="radio" name="pay-method-' + soName + '" value="online" checked class="tv-pay-radio"/>';
      html += '<span>💳 Online Payment (Stripe)</span>';
      html += '</label>';
    } else {
      html += '<div class="tv-pay-method" style="opacity:0.5;cursor:not-allowed;pointer-events:none;">';
      html += '<span>💳 Online Payment — not available</span>';
      html += '</div>';
    }
    html += '<label class="tv-pay-method' + (onlineEnabled ? '' : ' selected') + '" data-method="manual">';
    html += '<input type="radio" name="pay-method-' + soName + '" value="manual"' + (onlineEnabled ? '' : ' checked') + ' class="tv-pay-radio"/>';
    html += '<span>🏦 Manual Payment</span>';
    html += '</label>';
    html += '</div>';

    // Online panel — sembunyi default kalau Online dilumpuhkan
    html += '<div class="tv-pay-panel' + (onlineEnabled ? ' on' : '') + '" id="panel-online-' + soName + '">';
    html += '<p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">You will be redirected to Stripe secure checkout to complete your payment.</p>';
    html += '<button type="submit" class="tv-btn tv-btn--primary" style="width:100%;" data-act="pay-online">Proceed to Payment →</button>';
    html += '</div>';

    // Manual Payment panel — redirect ke halaman checkout /manual-payment
    // (konsep wizard booknow Item 5): kaedah bayaran manual (Bank Transfer,
    // Cash, Card Terminal, Other), butir bank & muat naik resit diisi di
    // SANA — page ini cuma pilih amaun & mulakan sesi token.
    html += '<div class="tv-pay-panel' + (onlineEnabled ? '' : ' on') + '" id="panel-manual-' + soName + '">';
    html += '<p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">Pay via Bank Transfer, Cash, Card Terminal, or other manual method — you will be redirected to our manual payment page to upload your payment proof. Verified within 1–2 business days.</p>';
    html += '<button type="submit" class="tv-btn tv-btn--primary" style="width:100%;" data-act="pay-manual">Proceed to Manual Payment →</button>';
    html += '</div>';

    html += '</form>'; // form
    return html;
  }

  /* ── Fetch a document PDF from get_document_pdf.
     Backend serves the PDF as a BINARY response (frappe.response.filecontent,
     content-type application/pdf) on success, or JSON on error — _post()
     JSON-parses everything so it can't carry binary. Use raw fetch here. ── */
  async function _fetchDocPdf(doctype, docname) {
    var r = await fetch('/api/method/travel_booking.api.portal_payment.get_document_pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Frappe-CSRF-Token': _csrfToken() },
      credentials: 'include',
      body: JSON.stringify({ doctype: doctype, docname: docname })
    });

    // Binary PDF (success path) → object URL
    var ct = (r.headers.get('content-type') || '').toLowerCase();
    if (r.ok && ct.indexOf('application/pdf') !== -1) {
      var blob = await r.blob();
      return { url: URL.createObjectURL(blob) };
    }

    // JSON path — error dict or file_url fallback
    var d = await r.json().catch(function () { return {}; });
    var result = (d && d.message) || d;
    if (result && result.file_url) {
      return { url: result.file_url };
    }
    if (result && result.status === 'ok') {
      return { direct: true };
    }
    return { error: (result && result.message) || 'Document not available. Please contact support.' };
  }

  /* ── Wire up download buttons (documents + receipts) ── */
  function wireDownloadButtons() {
    // Document download buttons
    document.querySelectorAll('[data-act="download-doc"]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var docType = this.dataset.type;
        var docName = this.dataset.name;
        try {
          showToast('Preparing document...', 'info');
          var doc = await _fetchDocPdf(docType === 'invoice' ? 'Sales Invoice' : 'Proforma Invoice', docName);

          if (doc.url) {
            var a = document.createElement('a');
            a.href = doc.url;
            a.download = (docName.replace('/', '-') + '.pdf');
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            showToast('Document downloaded.', 'success');
          } else if (doc.direct) {
            showToast('Download started...', 'success');
          } else {
            showToast(doc.error, 'warning');
          }
        } catch (e) {
          var msg = e.message || '';
          if (msg.includes('500') || msg.includes('PDF')) {
            showToast('PDF generation failed. Please try again or contact support.', 'error');
          } else {
            showToast(msg || 'Failed to download document.', 'error');
          }
        }
      });
    });

    // Receipt download buttons
    document.querySelectorAll('[data-act="download-receipt"]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        var payName = this.dataset.name;
        try {
          showToast('Preparing receipt...', 'info');
          var doc = await _fetchDocPdf('Payment Entry', payName);

          if (doc.url) {
            var a = document.createElement('a');
            a.href = doc.url;
            a.download = ('receipt-' + payName + '.pdf');
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            showToast('Receipt downloaded.', 'success');
          } else if (doc.direct) {
            showToast('Download started...', 'success');
          } else {
            showToast(doc.error || 'Receipt not available.', 'warning');
          }
        } catch (e) {
          showToast(e.message || 'Failed to download receipt.', 'error');
        }
      });
    });
  }

  /* ── Wire up payment forms ── */
  function wirePaymentForms() {
    // Method toggle
    document.querySelectorAll('.tv-pay-method').forEach(function (method) {
      method.addEventListener('click', function () {
        var soForm = this.closest('form');
        var m = this.dataset.method;
        soForm.querySelectorAll('.tv-pay-method').forEach(l => l.classList.remove('selected'));
        this.classList.add('selected');
        soForm.querySelectorAll('.tv-pay-radio').forEach(r => r.checked = r.value === m);
        soForm.querySelectorAll('.tv-pay-panel').forEach(p => p.classList.remove('on'));
        var target = document.getElementById('panel-' + m + '-' + soForm.dataset.so);
        if (target) target.classList.add('on');
      });
    });

    // Medan amount HANYA menerima format float currency — digit + maks 2
    // titik perpuluhan. Sanitasi semasa menaip (potong perpuluhan ke-3+),
    // normalisasi toFixed(2) di blur. Alert-level sahaja — nilai akhir tetap
    // disahkan oleh handler submit (round2).
    document.querySelectorAll('.pay-amount-input').forEach(function (input) {
      input.addEventListener('input', function () {
        var v = String(this.value || '');
        var m = v.match(/^\d*(?:\.\d{0,2})?/);
        var clean = m ? m[0] : '';
        if (clean !== v) this.value = clean;
      });
      input.addEventListener('blur', function () {
        var v = parseFloat(this.value);
        if (!isNaN(v) && this.value !== '') this.value = v.toFixed(2);
      });
    });

    // Form submissions
    document.querySelectorAll('#billing-content form').forEach(function (form) {
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        var action = e.submitter?.dataset?.act;
        if (action === 'pay-online') await handleOnlinePay(form);
        else if (action === 'pay-manual') await handleManualPay(form);
      });
    });
  }

  /* ── Round to 2 decimals (avoid float artifacts reaching Stripe/backend) ── */
  function round2(n) { return Math.round((parseFloat(n) || 0) * 100) / 100; }

  /* ── Strip HTML from ERPNext item descriptions (keeps line breaks) ── */
  function _stripHtml(s) {
    return String(s || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(div|p|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /* ── Handle Online Payment ── */
  async function handleOnlinePay(form) {
    var soName = form.dataset.so;
    var amountInput = form.querySelector('.pay-amount-input');
    var amount = round2(amountInput?.value);

    var so = allOrders.find(function (o) { return o.name === soName; });
    var outstanding = so ? round2((parseFloat(so.grand_total) || 0) - (parseFloat(so.advance_paid) || 0)) : 0;
    var sym = curSym(so);

    if (amount <= 0) {
      showPayError(form, 'Please enter a valid payment amount.');
      return;
    }

    // Guard currency: Online Payment hanya untuk SO yang currency-nya
    // ada payment gateway dikonfigur.
    if (!onlinePayEnabledFor(so)) {
      showPayError(form, 'Online payment is not available for this currency. Please use Manual Payment.');
      return;
    }

    // Stripe minimum amount (2.00 dalam currency caj SO) — below that only manual payment works
    var STRIPE_MIN_AMOUNT = 2.00;
    if (amount < STRIPE_MIN_AMOUNT) {
      showPayError(form, 'Minimum online payment is ' + sym + ' ' + STRIPE_MIN_AMOUNT.toFixed(2) + '. For amounts below ' + sym + ' ' + STRIPE_MIN_AMOUNT.toFixed(2) + ', please use Manual Payment.');
      return;
    }

    // Max = outstanding balance (both rounded to 2dp)
    if (outstanding > 0 && amount > outstanding) {
      showPayError(form, 'Amount exceeds the outstanding balance (' + fmtDual(outstanding, sym) + ').');
      return;
    }

    hidePayError(form);
    var submitBtn = form.querySelector('[data-act="pay-online"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Processing...';

    try {
      // Build return URL — come back to this billing page after Stripe
      // (page onbehalf-billing bila bayaran dibuat dari situ)
      var returnUrl = billingPageUrl() + '?ref=' + encodeURIComponent(BOOKING_REF);
      var targetBill = allOrders[0] ? allOrders[0].name : '';
      if (targetBill) returnUrl += '&bill=' + encodeURIComponent(targetBill);

      var result = await API_PM('create_payment_request', {
        booking_number: BOOKING_REF,
        sales_order: soName,
        amount: amount,
        return_to: returnUrl
      });

      if (result && result.payment_url) {
        showToast('Redirecting to Stripe checkout...', 'info');
        setTimeout(function () { window.location.href = result.payment_url; }, 500);
      } else {
        showPayError(form, result.message || 'Could not initiate payment.');
      }
    } catch (e) {
      showPayError(form, e.message || 'Payment request failed.');
    }

    submitBtn.disabled = false;
    submitBtn.textContent = 'Proceed to Payment →';
  }

  /* ── Inline payment alert helpers (alert bar inside Make a Payment card) ── */
  function showPayError(form, msg) {
    var box = form ? form.parentElement.querySelector('.pay-inline-error') : null;
    if (!box) box = document.querySelector('.pay-inline-error');
    if (!box) { showInlineError('billing-error', msg); return; }
    box.textContent = msg;
    box.style.display = 'block';
  }
  function hidePayError(form) {
    var box = form ? form.parentElement.querySelector('.pay-inline-error') : null;
    if (!box) box = document.querySelector('.pay-inline-error');
    if (box) box.style.display = 'none';
  }

  /* ── Handle Manual Payment — redirect ke halaman checkout /manual-payment
     (konsep wizard booknow Item 5). Borang resit/kaedah/bank berlaku di
     SANA; di sini kita sahkan amaun, cipta sesi token 24 jam
     (create_manual_payment_session — gate "Full" yang sama, meliputi
     pemilik self DAN manager onbehalf) dan redirect. Halaman /manual-payment
     bawa pengguna balik ke page billing ini (return_to) selepas hantar
     resit atau Back. ── */
  async function handleManualPay(form) {
    var soName = form.dataset.so;
    var amountInput = form.querySelector('.pay-amount-input');
    var amount = round2(amountInput?.value);

    if (amount <= 0) {
      showPayError(form, 'Please enter a valid payment amount.');
      return;
    }
    // Max = outstanding balance (rounded to 2dp, same as online handler)
    var soObj = allOrders.find(function (o) { return o.name === soName; });
    var outst = soObj ? round2((parseFloat(soObj.grand_total) || 0) - (parseFloat(soObj.advance_paid) || 0)) : 0;
    if (outst > 0 && amount > outst) {
      showPayError(form, 'Amount exceeds the outstanding balance (' + fmtDual(outst, curSym(soObj)) + ').');
      return;
    }

    hidePayError(form);
    var submitBtn = form.querySelector('[data-act="pay-manual"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Preparing manual payment...';

    try {
      // return_to — page billing asal (self / onbehalf / staff) supaya
      // /manual-payment boleh bawa pengguna balik ke sini; server sanitize
      // SEMULA (sanitize_portal_return_path) — anti open-redirect.
      var returnUrl = billingPageUrl() + '?ref=' + encodeURIComponent(BOOKING_REF);
      var targetBill = allOrders[0] ? allOrders[0].name : '';
      if (targetBill) returnUrl += '&bill=' + encodeURIComponent(targetBill);

      var result = await API_PM('create_manual_payment_session', {
        booking_number: BOOKING_REF,
        sales_order: soName,
        amount: amount,
        return_to: returnUrl
      });

      if (result && result.manual_payment_url) {
        window.location.href = result.manual_payment_url;
        return; // navigasi berlaku — jangan pulihkan butang
      }
      showPayError(form, (result && result.message) || 'Manual payment page could not be started.');
    } catch (e) {
      showPayError(form, e.message || 'Could not start manual payment. Please try again.');
    }

    submitBtn.disabled = false;
    submitBtn.textContent = 'Proceed to Manual Payment →';
  }

  /* ── Start on DOM ready ── */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
