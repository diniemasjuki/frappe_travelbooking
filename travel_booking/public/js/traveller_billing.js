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

  /* ── Cari SO dalam senarai yang dimuatkan ── */
  function soByName(soName) {
    return allOrders.find(function (o) { return o.name === soName; }) || null;
  }

  /* ── Online Payment tersedia untuk currency SO ni? Gateway dikonfig
     per-currency di Travel Settings > Currency Accounts — SO dalam
     currency tanpa gateway jatuh ke Manual Bank Transfer. ── */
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

  /* ── Populate bank table cells with live data ── */
  function populateBankTable(soName) {
    // Bank account ikut CURRENCY SO (bank_accounts dari server di-key
    // per currency) — bukan company currency, supaya SO SGD tunjuk
    // akaun bank SGD.
    var so = soByName(soName);
    var currency = (so && so.currency) || RC.company_currency || 'MYR';
    var banks = (_bankSettings && _bankSettings.bank_accounts) || {};
    var info = banks[currency] || {};

    var table = document.getElementById('bank-table-' + soName);
    if (!table) return;

    var nameEl = table.querySelector('.bank-name-el');
    var acctEl = table.querySelector('.bank-acct-el');
    var noEl   = table.querySelector('.bank-no-el');

    if (nameEl) nameEl.textContent = info.bank_name || '—';
    if (acctEl) acctEl.textContent = info.account_name || '—';
    if (noEl)   noEl.textContent = info.account_number || '—';

    // Hide bank section entirely if no data
    var wrapper = document.getElementById('bank-details-' + soName);
    if (wrapper && !info.bank_name && !info.account_name) {
      wrapper.style.display = 'none';
    }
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

        // Populate bank table cells with live data
        var so0 = allOrders[0];
        if (so0) populateBankTable(so0.name);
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
    // submit_manual_payment, get_document_pdf = "Full").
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
      ? 'Max: ' + fmtDual(outstanding, sym) + ' · Online payment unavailable below ' + _esc(sym) + ' 2.00 — please use Manual Bank Transfer'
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
    html += '<span>🏦 Manual Bank Transfer</span>';
    html += '</label>';
    html += '</div>';

    // Online panel — sembunyi default kalau Online dilumpuhkan
    html += '<div class="tv-pay-panel' + (onlineEnabled ? ' on' : '') + '" id="panel-online-' + soName + '">';
    html += '<p style="font-size:13px;color:var(--text-secondary);margin-bottom:12px;">You will be redirected to Stripe secure checkout to complete your payment.</p>';
    html += '<button type="submit" class="tv-btn tv-btn--primary" style="width:100%;" data-act="pay-online">Proceed to Payment →</button>';
    html += '</div>';

    // Manual transfer panel — papar default kalau Online dilumpuhkan
    html += '<div class="tv-pay-panel' + (onlineEnabled ? '' : ' on') + '" id="panel-manual-' + soName + '">';
    // Bank details table (populated dynamically after API load)
    html += '<div style="margin-bottom:16px;" id="bank-details-' + soName + '">';
    html += '<p style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:8px;">Bank Details:</p>';
    html += '<table class="tv-bank-table" id="bank-table-' + soName + '">';
    html += '<tr><td>Bank</td><td class="bank-name-el">Loading...</td></tr>';
    html += '<tr><td>Account Name</td><td class="bank-acct-el">Loading...</td></tr>';
    html += '<tr><td>Account Number</td><td class="bank-no-el">Loading...</td></tr>';
    html += '</table>';
    html += '</div>';

    // File upload + direct camera capture (peranti sentuh) — corak sama
    // dengan booknow Step 3. Scan bermula AUTOMATIK selepas pilih/capture.
    html += '<div class="tv-form-group">';
    html += '<label class="tv-label">Upload Proof of Payment</label>';
    html += '<div class="tv-file-upload" id="file-upload-' + soName + '">';
    html += '<div style="display:flex;flex-direction:row;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;">';
    html += '<button type="button" class="tv-btn tv-btn--ghost tv-btn--sm pay-cam-btn" style="display:none;">📷 Take Photo</button>';
    html += '<button type="button" class="tv-btn tv-btn--ghost tv-btn--sm pay-up-btn">⬆ Upload Image</button>';
    html += '</div>';
    html += '<div class="tv-file-upload__text pay-file-name" style="margin-top:8px;">Click or drag file here</div>';
    html += '<div class="tv-file-upload__hint pay-file-hint">JPG, PNG, PDF · Max 5MB · Scan starts automatically</div>';
    html += '<input type="file" accept=".jpg,.jpeg,.png,.pdf" class="pay-file-input" style="display:none;"/>';
    html += '<input type="file" accept="image/*" capture="environment" class="pay-camera-input" style="display:none;"/>';
    html += '<style>';
    html += '.pay-cam-btn { display: none; }';
    html += '@media (hover: none) and (pointer: coarse) { .pay-cam-btn { display: inline-flex; } }';
    html += '</style>';
    html += '</div>';
    html += '</div>';

    // Scan result — auto-isi bila disahkan melalui popup
    html += '<div class="tv-form-group pay-scan-result" style="display:none;background:var(--bg-secondary);border:1px solid var(--border-light);border-radius:10px;padding:12px 14px;font-size:12.5px;line-height:1.6;"></div>';

    // Transfer Date — auto-isi dari resit yang diimbas
    html += '<div class="tv-form-group">';
    html += '<label class="tv-label">Transfer Date</label>';
    html += '<input type="date" class="tv-input pay-date"/>';
    html += '</div>';

    // Reference No. — auto-isi dari resit yang diimbas
    html += '<div class="tv-form-group">';
    html += '<label class="tv-label">Reference No.</label>';
    html += '<input type="text" class="tv-input pay-ref-no" placeholder="Bank transaction reference"/>';
    html += '</div>';

    // Transaction Note / Memo — pilihan; dihantar ke Payment Entry remarks
    // (backend submit_manual_payment sudah menerima parameter `notes`).
    html += '<div class="tv-form-group">';
    html += '<label class="tv-label">Transaction Note / Memo <span style="font-weight:400;color:var(--text-muted);">(optional)</span></label>';
    html += '<input type="text" class="tv-input pay-note" maxlength="500" placeholder="e.g. transferred from Maybank, 2nd payment for balance..."/>';
    html += '</div>';

    // Cashback note — hanya papar bila dikonfigur (dimuat selepas API)
    html += '<div class="tv-form-group pay-cashback-note" style="display:none;background:var(--c-gold-light);border:1px solid var(--c-gold-dark);border-radius:8px;padding:10px 14px;font-size:12.5px;color:var(--c-gold-dark);"></div>';

    html += '<button type="submit" class="tv-btn tv-btn--primary" style="width:100%;margin-top:12px;" data-act="pay-manual">Submit Payment Proof</button>';
    html += '</div>'; // manual panel

    html += '</form>'; // form
    return html;
  }

  /* ══════════════════════════════════════════════════
     RECEIPT SCAN — AI DULU (endpoint receipt_ocr, sama seperti
     booknow Step 3), Tesseract.js hanya fallback. Selepas scan,
     POPUP pengesahan menunjukkan hasil & minta confirm sebelum
     auto-fill Transfer Date + Reference No.
     ══════════════════════════════════════════════════ */

  var _ocrWorker = null; // Tesseract worker (fallback sahaja)

  async function initReceiptOCR() {
    if (_ocrWorker) return _ocrWorker;
    if (typeof Tesseract === 'undefined') return null;
    try {
      _ocrWorker = await Tesseract.createWorker('eng', 1, {
        logger: function (m) {
          if (m.status === 'recognizing text') {
            var pct = Math.round(m.progress * 100);
            var el = document.querySelector('.pay-file-hint');
            if (el) el.textContent = 'Reading receipt (OCR fallback)... ' + pct + '%';
          }
        }
      });
    } catch (e) {
      _ocrWorker = null;
    }
    return _ocrWorker;
  }

  /* Parse Malaysian bank slip text (fallback Tesseract) — date/ref/amount/currency */
  function parseBankSlip(text) {
    if (!text) return { date: null, reference: null, amount: null, currency: '' };
    var clean = text.replace(/\s+/g, ' ').trim();
    var date = null, reference = null;

    var datePatterns = [
      /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/,
      /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2})/,
      /(\d{1,2})\.(\d{1,2})\.(\d{4})/,
      /(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{4})/i
    ];
    var months = {jan:'01',feb:'02',mar:'03',apr:'04',may:'05',jun:'06',
                 jul:'07',aug:'08',sep:'09',oct:'10',nov:'11',dec:'12'};
    for (var i = 0; i < datePatterns.length; i++) {
      var m = clean.match(datePatterns[i]);
      if (m) {
        if (m[2] && m[2].length === 3) {
          date = m[3] + '-' + months[m[2].toLowerCase()] + '-' + m[1].padStart(2, '0');
        } else if (m[3] && m[3].length === 2) {
          date = '20' + m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
        } else if (m[3]) {
          date = m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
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
    // jelas yang diiktiraf; selain itu kosong (elak false alert).
    var currency = '';
    if (/\bS\s*\$|SGD\b/i.test(clean)) currency = 'SGD';
    else if (/\bRM\b|\bMYR\b/i.test(clean)) currency = 'MYR';
    else if (/\bUSD\b|\bUS\s*\$/i.test(clean)) currency = 'USD';
    else if (/\bIDR\b|\bRp\b/i.test(clean)) currency = 'IDR';
    else if (/\bTHB\b/i.test(clean)) currency = 'THB';

    return { date: date, reference: reference, amount: amount, currency: currency };
  }

  /* Pemampatan imej (kamera 3-8MB → ~300KB) — sama corak booknow. */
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

  function _scanHint(form, html) {
    var el = form.querySelector('.pay-file-hint');
    if (el) el.innerHTML = html;
  }


  /* ── Blocking scan progress modal — menghalang user dari mengganggu
     proses AI/OCR. Tiada butang tutup; overlay click tidak buat apa-apa.
     Ditutup hanya oleh _hideScanProgress() apabila scan tamat. ── */
  function _showScanProgress(engineLabel) {
    _hideScanProgress(); // safety — buang sisa jika ada
    var overlay = document.createElement('div');
    overlay.id = 'rc-scan-progress';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(30,28,24,.6);display:flex;align-items:center;justify-content:center;z-index:10000;padding:20px;';
    overlay.innerHTML =
      '<div style="background:#fff;border-radius:14px;padding:36px 28px;max-width:380px;width:100%;box-shadow:0 20px 60px rgba(30,28,24,.35);text-align:center;font-family:inherit;">' +
        '<div style="font-size:42px;margin-bottom:14px;animation:rcScanSpin 1s linear infinite;display:inline-block;">⏳</div>' +
        '<div style="font-size:15px;font-weight:700;color:#1E1C18;margin-bottom:6px;">' + _esc(engineLabel || 'Scanning receipt with AI...') + '</div>' +
        '<div style="font-size:12.5px;color:#6E6A5F;line-height:1.5;">Please wait while we read your receipt. Do not close or refresh this page.</div>' +
      '</div>' +
      '<style>@keyframes rcScanSpin { to { transform: rotate(360deg); } }</style>';
    document.body.appendChild(overlay);
  }

  function _hideScanProgress() {
    var el = document.getElementById('rc-scan-progress');
    if (el) el.remove();
  }

  /* Scan resit: AI dahulu → fallback Tesseract → popup pengesahan. */
  async function autoFillFromReceipt(form, file) {
    if (!file) return false;

    var hintEl = form.querySelector('.pay-file-hint');
    var nameEl = form.querySelector('.pay-file-name');
    if (nameEl) nameEl.textContent = '✓ ' + file.name;
    _scanHint(form, '⏳ Scanning receipt with AI...');
    // Blocking modal — halang user daripada mengganggu semasa proses.
    _showScanProgress('Scanning receipt with AI...');

    var scanned = null;   // {date, reference, amount, engine}

    // ── 1) AI (endpoint sama dengan booknow — allow_guest tak menghalang
    //        session customer) ──
    try {
      var readFile = function (f) {
        return new Promise(function (res) {
          var r = new FileReader();
          r.onload = function (e) { res(e.target.result); };
          r.readAsDataURL(f);
        });
      };

      var filedata = await readFile(file);
      if (file.size > 20 * 1024 * 1024) {
        _hideScanProgress();
        _scanHint(form, 'File too large (max 20MB for images).');
        return false;
      }

      // Pemampatan untuk imej besar (kamera) sebelum hantar
      if (file.type && file.type.startsWith('image/')) {
        await new Promise(function (resolve) {
          compressReceiptImage(file, function (blob) {
            if (blob) {
              file = blob;
              readFile(blob).then(function (d) { filedata = d; resolve(); });
            } else { resolve(); }
          });
        });
      }

      var res = await fetch('/api/method/travel_booking.api.receipt_ocr.analyze_receipt', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-Frappe-CSRF-Token': _csrfToken(),
          'Accept': 'application/json'
        },
        credentials: 'include',
        body: 'filedata=' + encodeURIComponent(filedata) + '&filename=' + encodeURIComponent(file.name || 'receipt')
      }).then(function (r) { return r.json(); });

      var msg = res && res.message;
      if (msg && msg.ok) {
        scanned = {
          date: msg.date || null,  // tarikh transaksi (YYYY-MM-DD) dari AI
          reference: msg.reference_no || '',
          amount: msg.amount,      // float currency 2dp (dinormalisasi server)
          currency: msg.currency || '',  // kod ISO (cth MYR) — untuk alert currency
          engine: 'ai'
        };
      }
    } catch (e) {
      scanned = null;
    }

    // ── 2) Fallback: Tesseract client-side ──
    if (!scanned && file.type && file.type.startsWith('image/')) {
      _scanHint(form, '⏳ Reading receipt (OCR fallback)...');
      _showScanProgress('Reading receipt (OCR fallback)...');
      try {
        var worker = await initReceiptOCR();
        if (worker) {
          var result = await worker.recognize(file);
          var parsed = parseBankSlip(result.data.text);
          if (parsed.reference || parsed.date || parsed.amount) {
            scanned = {
              date: parsed.date,
              reference: parsed.reference || '',
              amount: parsed.amount,
              currency: parsed.currency || '',
              engine: 'ocr'
            };
          }
        }
      } catch (e) {
        scanned = null;
      }
    }

    _hideScanProgress();

    if (!scanned) {
      _scanHint(form, 'Could not read this receipt. Please fill in the details manually.');
      return false;
    }

    // ── 3) Popup pengesahan hasil scan sebelum auto-fill ──
    showScanConfirmPopup(form, scanned);
    return true;
  }

  /* Popup hasil scan — pengesahan sebelum auto-fill borang. */
  function showScanConfirmPopup(form, scanned) {
    var engineTag = scanned.engine === 'ai' ? '🤖 Scanned with AI' : 'Scanned with OCR';
    // Amaun resit dibanding dalam currency SO borang ini
    var so = soByName(form.dataset.so);
    var sym = curSym(so);
    var soCurrency = (so && so.currency) || '';
    var rows = '';
    if (scanned.reference) rows += '<div><strong>Reference No:</strong> ' + _esc(scanned.reference) + '</div>';
    if (scanned.date) rows += '<div><strong>Transfer Date:</strong> ' + _esc(fmtDate(scanned.date)) + '</div>';
    if (scanned.amount != null) rows += '<div><strong>Amount:</strong> ' + fmtDual(scanned.amount, sym) + '</div>';

    // Pengesahan CURRENCY — alert sahaja (tidak menyekat submit). Hanya bila
    // resit jelas nyatakan currency lain dari currency SO (cth resit SGD tapi
    // baki MYR); amaun papar ikut currency SO seperti biasa.
    var curAlert = '';
    if (scanned.currency && soCurrency && scanned.currency !== soCurrency) {
      curAlert = '<div style="margin-top:10px;color:var(--c-warning-text);font-weight:600;">⚠ Receipt currency ' +
        _esc(scanned.currency) + ' differs from this order\u2019s currency ' + _esc(soCurrency) +
        ' — please double-check before submitting.</div>';
    }

    var declared = round2(form.querySelector('.pay-amount-input')?.value);
    var amtNote = '';
    if (scanned.amount != null && declared > 0) {
      var diff = Math.abs(scanned.amount - declared);
      if (diff <= 0.5) {
        amtNote = '<div style="margin-top:10px;color:var(--c-success);font-weight:600;">✓ Amount matches your entered amount (' + fmtDual(declared, sym) + ')</div>';
      } else {
        amtNote = '<div style="margin-top:10px;color:var(--c-warning-text);font-weight:600;">⚠ Document amount (' + fmtDual(scanned.amount, sym) + ') differs from your entered amount (' + fmtDual(declared, sym) + ') by ' + fmtDual(diff, sym) + '. This is normal for partial payments — our team will verify.</div>';
      }
    }

    showModal({
      type: 'info',
      title: engineTag,
      message: (rows || '<div>No readable details found on this receipt.</div>') + curAlert + amtNote +
        '<br><br>Fill in the form with these details?',
      buttons: [
        { label: 'Fill in manually', cls: 'ghost', onClick: function () {
          _scanHint(form, 'JPG, PNG, PDF · Max 5MB — fill in details manually');
        } },
        { label: 'Yes, fill in', cls: 'primary', onClick: function () {
          if (scanned.reference) {
            var refInput = form.querySelector('.pay-ref-no');
            if (refInput) {
              refInput.value = scanned.reference;
              refInput.style.borderColor = 'var(--c-success)';
              setTimeout(function () { refInput.style.borderColor = ''; }, 2000);
            }
          }
          if (scanned.date) {
            var dateInput = form.querySelector('.pay-date');
            if (dateInput) {
              dateInput.value = scanned.date;
              dateInput.style.borderColor = 'var(--c-success)';
              setTimeout(function () { dateInput.style.borderColor = ''; }, 2000);
            }
          }
          _scanHint(form, '<span style="color:var(--c-success);">✓ ' + engineTag + ' — details filled in. Please review before submitting.</span>');
          var resBox = form.querySelector('.pay-scan-result');
          if (resBox) {
            resBox.style.display = 'block';
            resBox.innerHTML = '<strong>' + engineTag + '</strong><br>' + rows +
              (curAlert ? curAlert : '') +
              (amtNote ? amtNote : '') +
              '<div style="margin-top:4px;color:var(--text-muted);">Please review the details above before submitting.</div>';
          }
        } }
      ]
    });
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

    // Upload / camera buttons — scan bermula AUTOMATIK selepas pilih.
    document.querySelectorAll('.tv-file-upload').forEach(function (zone) {
      var form = zone.closest('form');
      var upBtn = zone.querySelector('.pay-up-btn');
      var camBtn = zone.querySelector('.pay-cam-btn');
      var fileInput = zone.querySelector('.pay-file-input');
      var camInput = zone.querySelector('.pay-camera-input');

      if (upBtn) upBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        fileInput && fileInput.click();
      });
      if (camBtn) camBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        camInput && camInput.click();
      });
      // Klik kawasan (drag hint) juga buka picker biasa
      zone.addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        fileInput && fileInput.click();
      });

      // Simpan fail pada form — input.value dilesenkan semula (supaya fail
      // SAMA boleh dipilih lagi) dan itu MEMBERSIHKAN FileList input, jadi
      // handleManualPay TIDAK boleh baca semula dari .files. Corak sama
      // dengan booknow Step 3 (state_receipt_file).
      [fileInput, camInput].forEach(function (input) {
        if (!input) return;
        input.addEventListener('change', async function () {
          var file = this.files[0];
          this.value = ''; // benarkan pilih fail sama semula
          if (!file) return;
          if (form) form._payReceiptFile = file;
          if (form) autoFillFromReceipt(form, file);
        });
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

    // Cashback note — dimuat dari konfigurasi Travel Settings (API sama
    // dengan booknow). Hanya papar bila cashback diaktifkan.
    (async function loadCashbackNotes() {
      try {
        var s = await _post('/api/method/travel_booking.api.pricing.get_payment_settings', {});
        var enabled = s && s.cashback_enabled;
        var pct = s && s.cashback_percent;
        if (!enabled || !pct) return;
        document.querySelectorAll('.pay-cashback-note').forEach(function (el) {
          el.textContent = '💰 Get ' + pct + '% cashback when you pay via bank transfer';
          el.style.display = 'block';
        });
      } catch (e) { /* cashback info bersifat pilihan */ }
    })();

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
      showPayError(form, 'Online payment is not available for this currency. Please use Manual Bank Transfer.');
      return;
    }

    // Stripe minimum amount (2.00 dalam currency caj SO) — below that only manual transfer works
    var STRIPE_MIN_AMOUNT = 2.00;
    if (amount < STRIPE_MIN_AMOUNT) {
      showPayError(form, 'Minimum online payment is ' + sym + ' ' + STRIPE_MIN_AMOUNT.toFixed(2) + '. For amounts below ' + sym + ' ' + STRIPE_MIN_AMOUNT.toFixed(2) + ', please use Manual Bank Transfer.');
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

  /* ── Modal Popup Helper ── */
  function showModal(options) {
    var type = options.type || 'info'; // 'success', 'error', 'info'
    var title = options.title || '';
    var message = options.message || '';
    var icon = { success: '✅', error: '❌', info: 'ℹ️', warning: '⚠️' }[type] || 'ℹ️';
    var onConfirm = options.onConfirm || null;

    // Remove existing modal
    var existing = document.getElementById('tv-modal-overlay');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'tv-modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.5);display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px;';

    // Butang: options.buttons[] (pelbagai, label+cls+onClick) ATAU options.button
    // tunggal lama (onConfirm). cls 'ghost' = kelabu, 'primary' = emas.
    var buttons = [];
    if (Array.isArray(options.buttons) && options.buttons.length) {
      options.buttons.forEach(function (b) {
        buttons.push(b);
      });
    } else {
      buttons.push({ label: options.button || 'OK', cls: 'primary', onClick: onConfirm });
    }

    var btnHtml = '<div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">';
    buttons.forEach(function (b, i) {
      var cls = b.cls === 'ghost'
        ? 'background:#fff;border:1px solid #D8D3C6;color:#1E1C18;'
        : 'background:var(--c-gold);border:1px solid var(--c-gold);color:#1E1C18;font-weight:600;';
      btnHtml += '<button type="button" data-btn-idx="' + i + '" class="tv-btn tv-btn--sm" style="' + cls + 'padding:9px 18px;border-radius:8px;min-width:110px;cursor:pointer;font-size:13px;">' + _esc(b.label) + '</button>';
    });
    btnHtml += '</div>';

    overlay.innerHTML =
      '<div style="background:#fff;border-radius:12px;padding:28px 24px;max-width:420px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,0.3);text-align:center;">' +
        '<div style="font-size:40px;margin-bottom:12px;">' + icon + '</div>' +
        (title ? '<h3 style="margin:0 0 8px;font-size:18px;color:#1E1C18;">' + _esc(title) + '</h3>' : '') +
        '<div style="margin:0 0 20px;font-size:14px;color:var(--text-secondary);line-height:1.6;text-align:left;">' + message + '</div>' +
        btnHtml +
      '</div>';

    document.body.appendChild(overlay);

    // Wire button clicks
    overlay.querySelectorAll('[data-btn-idx]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var b = buttons[parseInt(this.dataset.btnIdx, 10)];
        overlay.remove();
        if (b && b.onClick) b.onClick();
      });
    });

    // Overlay click = butang pertama (default lama)
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        overlay.remove();
        var b = buttons[0];
        if (b && b.onClick) b.onClick();
      }
    });

    return overlay;
  }

  /* ── Handle Manual Payment Upload ── */
  async function handleManualPay(form) {
    var soName = form.dataset.so;
    var amountInput = form.querySelector('.pay-amount-input');
    var dateInput = form.querySelector('.pay-date');
    var refInput = form.querySelector('.pay-ref-no');
    var noteInput = form.querySelector('.pay-note');

    // Fail resit dari state form (Bukan dari .files — input.value telah
    // dikosongkan selepas pilih/capture supaya fail sama boleh dipilih lagi)
    var payFile = form._payReceiptFile || null;

    var amount = round2(amountInput?.value);
    var refNo = (refInput?.value || '').trim();
    // Nota/memo transaksi (pilihan) — dihantar ke Payment Entry remarks.
    var note = (noteInput?.value || '').trim().slice(0, 500);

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
    if (!refNo) {
      showPayError(form, 'Please enter transaction reference number.');
      return;
    }
    var txDate = (dateInput?.value || '').trim();
    if (!txDate) {
      showPayError(form, 'Please select the transaction date.');
      return;
    }

    hidePayError(form);
    var submitBtn = form.querySelector('[data-act="pay-manual"]');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Uploading...';

    try {
      // Read file as base64
      var fileData = null;
      if (payFile) {
        if (payFile.size > 5 * 1024 * 1024) {
          showPayError(form, 'File size must be under 5MB.');
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit Payment Proof';
          return;
        }
        fileData = await new Promise(function (resolve) {
          var reader = new FileReader();
          reader.onload = function () { resolve(reader.result.split(',')[1]); };
          reader.readAsDataURL(payFile);
        });
      }

      var result = await API_PM('submit_manual_payment', {
        booking_number: BOOKING_REF,
        sales_order: soName,
        amount: amount,
        reference_no: refNo,
        payment_date: dateInput?.value || '',
        notes: note || '',
        filedata: fileData || '',
        filename: payFile ? payFile.name : ''
      });

      // Show success modal, then refresh page to show new transaction
      showModal({
        type: 'success',
        title: 'Payment Submitted!',
        message: result.message || 'Your payment proof has been submitted successfully. We will verify within 1-2 business days.',
        button: 'Done',
        onConfirm: function () {
          window.location.reload(); // Refresh to show new transaction
        }
      });
      return; // Skip the reset below — page will reload

    } catch (e) {
      showModal({
        type: 'error',
        title: 'Submission Failed',
        message: e.message || 'Failed to submit payment. Please try again.',
        button: 'Close'
      });
    }

    submitBtn.disabled = false;
    submitBtn.textContent = 'Submit Payment Proof';
  }

  /* ── Start on DOM ready ── */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
