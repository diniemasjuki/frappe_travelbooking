// travel_booking/public/js/manual_payment.js
// Halaman bayaran manual berasingan (`/manual-payment`) — Items 5, 6 & 7.

(function () {
  var dataEl = document.getElementById("pageData");
  if (!dataEl) return;
  var DATA = JSON.parse(dataEl.textContent || "{}");

  var BOOKING_NUMBER = DATA.booking_number || "";
  var TOKEN          = DATA.token || "";
  var SOURCE         = DATA.source || "wizard";
  // Aliran portal traveller/onbehalf (create_manual_payment_session):
  // Back & penghantaran berjaya kembali ke page billing yang sama — modal
  // "Hold Booking" & confirmation /booknow KHUSUS wizard sahaja.
  var RETURN_TO      = DATA.return_to || "";
  var IS_PORTAL      = SOURCE === "portal" && !!RETURN_TO;
  var CURRENCY       = DATA.currency || "MYR";
  var BASE_AMOUNT    = parseFloat(DATA.requested_amount) || 0;
  var METHODS        = Array.isArray(DATA.manual_methods) ? DATA.manual_methods : [];
  var CASHBACK_ON    = !!DATA.cashback_enabled;
  var CASHBACK_PCT   = parseFloat(DATA.cashback_percent) || 0;
  var CSRF_TOKEN     = DATA.csrf_token || "";

  var receiptDataUrl = "";
  var receiptFileName = "";
  var submitting = false;

  var formEl         = document.getElementById("mpForm");
  var errEl          = document.getElementById("mpError");
  var submitBtn      = document.getElementById("mpSubmitBtn");
  var bankBox        = document.getElementById("mpBankBox");
  var refInput       = document.getElementById("mpRefInput");
  var dateInput      = document.getElementById("mpDateInput");
  var noteInput      = document.getElementById("mpNoteInput");
  var reqStar        = document.getElementById("mpReceiptReqStar");
  var payableDisplay = document.getElementById("mpPayableDisplay");
  var cashbackLine   = document.getElementById("mpCashbackLine");

  var fileInput      = document.getElementById("mpReceiptFile");
  var camInput       = document.getElementById("mpReceiptCamera");
  var uploadBtn      = document.getElementById("mpUploadBtn");
  var camBtn         = document.getElementById("mpCamBtn");
  var previewBox     = document.getElementById("mpPreviewBox");
  var previewImg     = document.getElementById("mpPreviewImg");
  var previewPdf     = document.getElementById("mpPreviewPdf");
  var previewFile    = document.getElementById("mpPreviewFileName");
  var ocrStatus      = document.getElementById("mpOcrStatus");

  var backBtn        = document.getElementById("mpBackBtn");
  var abortModal     = document.getElementById("mpAbortModal");
  var holdConfirmBtn = document.getElementById("mpHoldConfirmBtn");
  var returnBtn      = document.getElementById("mpReturnWizardBtn");
  var stayBtn        = document.getElementById("mpStayBtn");

  function showError(msg) {
    if (!errEl) return;
    if (!msg) {
      errEl.style.display = "none";
      errEl.textContent = "";
      return;
    }
    errEl.textContent = msg;
    errEl.style.display = "block";
    errEl.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function fmtAmt(n) {
    return CURRENCY + " " + Number(n || 0).toFixed(2);
  }

  function selectedMethodName() {
    var checked = document.querySelector('input[name="mpModeOfPayment"]:checked');
    return checked ? checked.value : (METHODS[0] ? METHODS[0].mode_of_payment : "Bank Transfer");
  }

  function selectedMethodCfg() {
    var name = selectedMethodName();
    for (var i = 0; i < METHODS.length; i++) {
      if (METHODS[i].mode_of_payment === name) return METHODS[i];
    }
    return METHODS[0] || {
      mode_of_payment: name,
      show_bank_details: true,
      require_receipt: true,
      cashback_eligible: false,
      reference_placeholder: "e.g. Reference No.",
    };
  }

  function syncMethodUI() {
    var cfg = selectedMethodCfg();

    document.querySelectorAll(".mp-method-opt").forEach(function (lbl) {
      var radio = lbl.querySelector('input[name="mpModeOfPayment"]');
      lbl.classList.toggle("is-selected", !!(radio && radio.checked));
    });

    if (bankBox) {
      bankBox.style.display = cfg.show_bank_details ? "block" : "none";
    }
    if (reqStar) {
      reqStar.style.display = cfg.require_receipt ? "inline" : "none";
    }
    if (refInput && cfg.reference_placeholder) {
      refInput.placeholder = cfg.reference_placeholder;
    }

    // Kemas kini paparan amaun tunai (tolak cashback jika kaedah layak)
    var cbPct = (CASHBACK_ON && CASHBACK_PCT > 0 && cfg.cashback_eligible) ? CASHBACK_PCT : 0;
    var cbAmt = cbPct > 0 ? Math.round(BASE_AMOUNT * (cbPct / 100) * 100) / 100 : 0;
    var netCash = Math.max(0, Math.round((BASE_AMOUNT - cbAmt) * 100) / 100);
    if (payableDisplay) payableDisplay.textContent = fmtAmt(netCash);
    if (cashbackLine) {
      if (cbAmt > 0) {
        cashbackLine.textContent = "Includes " + cbPct + "% cashback (-" + fmtAmt(cbAmt) + ") for " + (cfg.display_label || cfg.mode_of_payment);
        cashbackLine.style.display = "block";
      } else {
        cashbackLine.style.display = "none";
      }
    }
  }

  document.querySelectorAll('input[name="mpModeOfPayment"]').forEach(function (r) {
    r.addEventListener("change", syncMethodUI);
  });
  syncMethodUI();

  // ── Receipt upload & image compression ────────────────────────────────
  function compressImage(file, cb) {
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        var maxDim = 1600;
        var w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
          else { w = Math.round(w * maxDim / h); h = maxDim; }
        }
        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        cb(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.onerror = function () { cb(ev.target.result); };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  function runReceiptOCR(dataUrl, fname) {
    if (!ocrStatus) return;
    ocrStatus.textContent = "Analyzing receipt details...";
    ocrStatus.style.display = "block";

    var headers = { "Content-Type": "application/json" };
    if (CSRF_TOKEN) headers["X-Frappe-CSRF-Token"] = CSRF_TOKEN;

    fetch("/api/method/travel_booking.api.receipt_ocr.analyze_receipt", {
      method: "POST",
      headers: headers,
      credentials: "same-origin",
      body: JSON.stringify({ filedata: dataUrl, filename: fname }),
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        var ai = res && res.message;
        if (ai && ai.ok) {
          var filled = [];
          if (ai.reference_no && refInput && !refInput.value.trim()) {
            refInput.value = ai.reference_no;
            filled.push("Reference No.");
          }
          if (ai.date && dateInput && !dateInput.value) {
            dateInput.value = ai.date;
            filled.push("Transaction Date");
          }
          ocrStatus.textContent = filled.length
            ? "Auto-filled from receipt: " + filled.join(", ") + " — please verify."
            : "Receipt scanned — please enter reference number and transaction date.";
        } else {
          ocrStatus.style.display = "none";
        }
      })
      .catch(function () {
        ocrStatus.style.display = "none";
      });
  }

  function handleFileSelected(input) {
    var file = input && input.files && input.files[0];
    if (!file) return;
    showError("");
    if (file.size > 5 * 1024 * 1024 && file.type === "application/pdf") {
      showError("PDF receipt exceeds the 5MB limit. Please upload a smaller file.");
      input.value = "";
      return;
    }
    receiptFileName = file.name;

    function finishPreview(dataUrl) {
      receiptDataUrl = dataUrl;
      if (previewBox) previewBox.style.display = "block";
      if (file.type === "application/pdf") {
        if (previewImg) previewImg.style.display = "none";
        if (previewPdf) { previewPdf.src = dataUrl; previewPdf.style.display = "block"; }
      } else {
        if (previewPdf) previewPdf.style.display = "none";
        if (previewImg) { previewImg.src = dataUrl; previewImg.style.display = "block"; }
      }
      if (previewFile) previewFile.textContent = "✓ " + file.name;
      runReceiptOCR(dataUrl, file.name);
    }

    if (file.type && file.type.indexOf("image/") === 0) {
      compressImage(file, finishPreview);
    } else {
      var reader = new FileReader();
      reader.onload = function (ev) { finishPreview(ev.target.result); };
      reader.readAsDataURL(file);
    }
  }

  if (uploadBtn && fileInput) uploadBtn.addEventListener("click", function () { fileInput.click(); });
  if (camBtn && camInput) camBtn.addEventListener("click", function () { camInput.click(); });
  if (fileInput) fileInput.addEventListener("change", function () { handleFileSelected(this); });
  if (camInput) camInput.addEventListener("change", function () { handleFileSelected(this); });

  // ── Submit manual payment ─────────────────────────────────────────────
  if (formEl) {
    formEl.addEventListener("submit", function (e) {
      e.preventDefault();
      if (submitting) return;
      showError("");

      var cfg = selectedMethodCfg();
      var refVal = refInput ? refInput.value.trim() : "";
      var dateVal = dateInput ? dateInput.value.trim() : "";
      var noteVal = noteInput ? noteInput.value.trim().slice(0, 500) : "";

      if (cfg.require_receipt && !receiptDataUrl) {
        showError("Please upload your payment receipt before submitting.");
        return;
      }
      if (!refVal) {
        showError("Please enter your transaction reference number.");
        if (refInput) refInput.focus();
        return;
      }
      if (!dateVal) {
        showError("Transaction date is mandatory. Please select the date of your transaction.");
        if (dateInput) dateInput.focus();
        return;
      }

      submitting = true;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "Submitting Payment...";
      }

      var headers = { "Content-Type": "application/json" };
      if (CSRF_TOKEN) headers["X-Frappe-CSRF-Token"] = CSRF_TOKEN;

      fetch("/api/method/travel_booking.api.portal_payment.submit_wizard_manual_payment", {
        method: "POST",
        headers: headers,
        credentials: "same-origin",
        body: JSON.stringify({
          booking_number: BOOKING_NUMBER,
          t: TOKEN,
          mode_of_payment: cfg.mode_of_payment,
          reference_no: refVal,
          payment_date: dateVal,
          notes: noteVal,
          receipt: receiptDataUrl,
          amount: BASE_AMOUNT,
        }),
      })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          var msg = res && res.message;
          if (msg && msg.status === "ok" && (msg.confirm_url || IS_PORTAL)) {
            if (IS_PORTAL) {
              // Portal traveller/onbehalf — balik ke page billing asal;
              // transaksi Pending baharu dipapar dalam kad Transactions.
              window.location.href = RETURN_TO;
              return;
            }
            try { sessionStorage.removeItem("bnw_booking_wizard"); } catch (err) {}
            window.location.href = window.location.origin + msg.confirm_url;
            return;
          }
          var errMsg = "Failed to save manual payment. Please check your details and try again.";
          if (res && res._server_messages) {
            try {
              var arr = JSON.parse(res._server_messages);
              var parsed = JSON.parse(arr[0]);
              if (parsed && parsed.message) errMsg = parsed.message.replace(/<[^>]+>/g, "");
            } catch (ex) {}
          }
          throw new Error(errMsg);
        })
        .catch(function (err) {
          submitting = false;
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Submit Manual Payment";
          }
          showError(err.message || "Failed to save manual payment.");
        });
    });
  }

  // ── Abort → Recommend Held Booking Consent Modal (Items 5 & 7) ────────
  // Aliran portal (traveller/onbehalf): tiada modal hold — booking dah
  // wujud & boleh dibayar bila-bila masa dari portal; Back terus balik
  // ke page billing.
  if (backBtn) {
    backBtn.addEventListener("click", function () {
      if (IS_PORTAL) {
        window.location.href = RETURN_TO;
        return;
      }
      if (abortModal) abortModal.classList.add("is-open");
      else window.location.href = window.location.origin + "/booknow";
    });
  }
  if (stayBtn) {
    stayBtn.addEventListener("click", function () {
      if (abortModal) abortModal.classList.remove("is-open");
    });
  }
  if (returnBtn) {
    returnBtn.addEventListener("click", function () {
      if (abortModal) abortModal.classList.remove("is-open");
      window.location.href = window.location.origin + "/booknow";
    });
  }
  if (holdConfirmBtn) {
    holdConfirmBtn.addEventListener("click", function () {
      holdConfirmBtn.disabled = true;
      holdConfirmBtn.textContent = "Holding your booking...";
      if (returnBtn) returnBtn.disabled = true;

      var headers = { "Content-Type": "application/json" };
      if (CSRF_TOKEN) headers["X-Frappe-CSRF-Token"] = CSRF_TOKEN;

      fetch("/api/method/travel_booking.api.stripe_checkout.convert_booking_to_held", {
        method: "POST",
        headers: headers,
        credentials: "same-origin",
        body: JSON.stringify({
          booking_number: BOOKING_NUMBER,
          t: TOKEN,
        }),
      })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          var msg = res && res.message;
          if (msg && msg.confirm_url) {
            try { sessionStorage.removeItem("bnw_booking_wizard"); } catch (e) {}
            window.location.href = window.location.origin + msg.confirm_url;
            return;
          }
          throw new Error("Could not hold booking.");
        })
        .catch(function () {
          holdConfirmBtn.disabled = false;
          holdConfirmBtn.textContent = "Hold Booking for Later (Recommended)";
          if (returnBtn) returnBtn.disabled = false;
          if (abortModal) abortModal.classList.remove("is-open");
          showError("Could not place booking on hold. Please try again or return to the booking form.");
        });
    });
  }
})();
