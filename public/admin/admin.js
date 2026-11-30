"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const countLabels = {
    stale_refund: "Stale refunds",
    failed_refund: "Failed refunds",
    refunded_booking_not_cancelled: "Refunded bookings not cancelled",
    stale_payment: "Stale payments",
    unprocessed_webhook: "Unprocessed webhooks"
  };
  let token = null;
  let admin = null;
  let selectedCleaner = null;
  let listedCleaners = [];
  function notice(message, kind = "") {
    const target = $("notice");
    target.textContent = message;
    target.className = `notice ${kind}`;
    target.hidden = !message;
  }
  function setText(id, text) { $(id).textContent = text ?? "—"; }
  function signOut(announce = true) {
    token = null;
    admin = null;
    selectedCleaner = null;
    listedCleaners = [];
    $("cleaner-rows").replaceChildren();
    $("cleaner-table").hidden = true;
    $("cleaner-empty").hidden = false;
    $("verify-form").hidden = true;
    $("dashboard").hidden = true;
    $("login-panel").hidden = false;
    $("login-form").reset();
    $("verify-form").reset();
    $("verify-result").hidden = true;
    $("diagnostic-result").hidden = true;
    if (announce) notice("Signed out.");
  }
  async function api(path, { method = "GET", body, authorized = true } = {}) {
    if (authorized && !token) throw new Error("Administrator sign-in is required.");
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (authorized) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetch(`/api${path}`, {
        method, headers, cache: "no-store", credentials: "same-origin",
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch (_error) { throw new Error("Cannot reach the Scrubado API."); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (authorized && (response.status === 401 || response.status === 403)) signOut(false);
      const error = new Error(data.error || `Request failed (HTTP ${response.status})`);
      error.status = response.status;
      throw error;
    }
    return data;
  }
  function loading(form, active) {
    form.querySelectorAll("button[type=submit]").forEach(button => { button.disabled = active; });
  }
  $("login-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    loading(form, true);
    notice("");
    try {
      const result = await api("/auth/login", {
        method: "POST", authorized: false,
        body: { email: fields.get("email"), password: fields.get("password") }
      });
      if (result.user?.role !== "admin" || !result.access_token) throw new Error("This portal requires an administrator account.");
      token = result.access_token;
      // An API-side database check confirms current authority independently of login role.
      const who = await api("/admin/me");
      if (who.user?.role !== "admin") throw new Error("Administrator access not confirmed.");
      admin = who.user;
      setText("admin-name", `${admin.first_name || "Administrator"} ${admin.last_name || ""}`.trim());
      setText("admin-email", admin.email);
      $("login-panel").hidden = true;
      $("dashboard").hidden = false;
      form.reset();
      notice("Signed in. Financial health is read-only.", "ok");
      await loadHealth();
    } catch (error) {
      if (!admin) signOut(false);
      notice(error.message, "error");
    } finally { loading(form, false); }
  });
  $("signout").addEventListener("click", () => signOut());
  function makeCell(row, value) {
    const td = document.createElement("td");
    td.textContent = String(value ?? "—");
    row.append(td);
  }
  function humanTime(value) {
    if (!value) return "—";
    const time = new Date(value);
    return Number.isNaN(time.getTime()) ? "—" : time.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }) + " ET";
  }
  async function loadHealth() {
    const button = $("refresh-health");
    button.disabled = true;
    try {
      const report = await api("/admin/financial-health");
      setText("health-status", report.status === "ok" ? "OK" : "Attention required");
      setText("health-total", Number.isInteger(report.total_issues) ? report.total_issues : "—");
      setText("health-time", humanTime(report.checked_at));
      $("count-grid").replaceChildren();
      for (const [key, label] of Object.entries(countLabels)) {
        const tile = document.createElement("div"); tile.className = "count";
        const name = document.createElement("span"); name.textContent = label;
        const value = document.createElement("strong"); value.textContent = String(report.counts?.[key] ?? 0);
        tile.append(name, value); $("count-grid").append(tile);
      }
      const issues = Array.isArray(report.issues) ? report.issues : [];
      $("issue-rows").replaceChildren();
      for (const issue of issues) {
        const row = document.createElement("tr");
        makeCell(row, countLabels[issue.issue_type] || issue.issue_type);
        makeCell(row, issue.record_id);
        makeCell(row, issue.current_status);
        makeCell(row, humanTime(issue.last_updated));
        $("issue-rows").append(row);
      }
      $("issue-table").hidden = !issues.length;
      $("issue-empty").hidden = Boolean(issues.length);
      $("issue-empty").textContent = "No flagged local records in this report.";
      $("issue-truncated").hidden = report.issues_truncated !== true;
      notice("Financial health report refreshed. Stripe has not been independently verified.", "ok");
    } catch (error) { notice(error.message, "error"); }
    finally { button.disabled = false; }
  }
  $("refresh-health").addEventListener("click", loadHealth);
  function resetVerification() {
    selectedCleaner = null;
    $("verify-form").reset();
    $("verify-form").hidden = true;
    $("verify-result").hidden = true;
  }

  function chooseCleaner(cleaner) {
    if (!token || cleaner.is_verified === true || cleaner.account_status !== "active") return;
    resetVerification();
    selectedCleaner = cleaner.cleaner_profile_id;
    const name = `${cleaner.first_name || ""} ${cleaner.last_name || ""}`.trim() || "Unnamed cleaner";
    $("verify-selection").textContent = `Selected: ${name} (${cleaner.email || "no email"}). Only continue after independent screening.`;
    $("verify-form").elements.namedItem("cleaner_profile_id").value = cleaner.cleaner_profile_id;
    $("verify-form").hidden = false;
    $("verify-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function loadCleaners() {
    const button = $("refresh-cleaners");
    button.disabled = true;
    $("cleaner-empty").textContent = "Loading cleaner accounts…";
    try {
      const result = await api("/admin/cleaners");
      if (!token) return;
      if (!Array.isArray(result.cleaners)) throw new Error("Unexpected cleaner listing response.");
      listedCleaners = result.cleaners;
      resetVerification();
      const pending = listedCleaners.filter(c => c.is_verified !== true);
      setText("cleaner-total", listedCleaners.length);
      setText("cleaner-pending", pending.length);
      setText("cleaner-accepting", listedCleaners.filter(c => c.accepts_new_jobs === true).length);
      $("cleaner-limit-note").textContent = `Showing ${listedCleaners.length} profile(s) out of at most ${result.limit ?? 100} returned per request. Counts apply to displayed profiles only.`;
      const tbody = $("cleaner-rows");
      tbody.replaceChildren();
      for (const cleaner of listedCleaners) {
        const row = document.createElement("tr");
        const identity = document.createElement("td");
        const name = document.createElement("strong");
        name.textContent = `${cleaner.first_name || ""} ${cleaner.last_name || ""}`.trim() || "Unnamed cleaner";
        const email = document.createElement("div");
        email.className = "subtle";
        email.textContent = cleaner.email || "—";
        const id = document.createElement("div");
        id.className = "subtle cleaner-id";
        id.textContent = cleaner.cleaner_profile_id || "—";
        identity.append(name, email, id);
        row.append(identity);
        makeCell(row, cleaner.account_status || "—");
        makeCell(row, cleaner.is_verified === true ? "Verified" : "Unverified");
        makeCell(row, cleaner.accepts_new_jobs === true ? "Yes" : "No");
        const actionCell = document.createElement("td");
        if (cleaner.is_verified !== true && cleaner.account_status === "active" && UUID.test(cleaner.cleaner_profile_id || "")) {
          const action = document.createElement("button");
          action.type = "button";
          action.className = "secondary small-button";
          action.textContent = "Review";
          action.addEventListener("click", () => chooseCleaner(cleaner));
          actionCell.append(action);
        } else {
          actionCell.textContent = cleaner.is_verified === true ? "Already verified" : "Inactive account";
        }
        row.append(actionCell);
        tbody.append(row);
      }
      $("cleaner-table").hidden = listedCleaners.length === 0;
      $("cleaner-empty").hidden = listedCleaners.length !== 0;
      if (!listedCleaners.length) $("cleaner-empty").textContent = "No cleaner profiles returned.";
    } catch (error) {
      $("cleaner-rows").replaceChildren();
      $("cleaner-table").hidden = true;
      $("cleaner-empty").hidden = false;
      $("cleaner-empty").textContent = "Unable to load cleaner profiles. Try refreshing.";
      setText("cleaner-total", "—");
      setText("cleaner-pending", "—");
      setText("cleaner-accepting", "—");
      notice(error.message, "error");
    } finally { button.disabled = false; }
  }

  $("refresh-cleaners").addEventListener("click", loadCleaners);
  $("cancel-verification").addEventListener("click", resetVerification);
  $("verify-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const id = String(new FormData(form).get("cleaner_profile_id") || "").trim();
    const selected = listedCleaners.find(c => c.cleaner_profile_id === id);
    if (!UUID.test(id) || selectedCleaner !== id || !selected || selected.is_verified === true || selected.account_status !== "active") {
      notice("Selection is no longer valid. Refresh and choose a cleaner again.", "error");
      resetVerification();
      return;
    }
    if (!$("verify-confirm").checked) { notice("Confirm that all independent screening requirements were completed.", "error"); return; }
    const name = `${selected.first_name || ""} ${selected.last_name || ""}`.trim() || "Unnamed cleaner";
    if (!window.confirm(`VERIFY ${name} (${selected.email || "no email"})?\nProfile ID: ${id}\n\nThis makes an audited change in the connected database. It does NOT complete any screening or enable new-job acceptance.`)) return;
    loading(form, true);
    try {
      const result = await api(`/admin/cleaners/${encodeURIComponent(id)}/verify`, { method: "PATCH" });
      resetVerification();
      notice(`Verification recorded for ${name}. Job acceptance was not enabled.`, "ok");
      await loadCleaners();
      const target = $("verify-result");
      const p = document.createElement("p");
      p.textContent = `Profile ${result.cleaner?.id || id}: ${result.status}. Accepts new jobs: ${result.cleaner?.accepts_new_jobs === true ? "Yes" : "No"}.`;
      target.replaceChildren(p);
      target.hidden = false;
    } catch (error) {
      notice(error.message, "error");
      if (error.status === 409) { resetVerification(); await loadCleaners(); }
    } finally { loading(form, false); }
  });
  async function diagnose(event, category) {
    event.preventDefault();
    const form = event.currentTarget;
    const id = String(new FormData(form).get("id") || "").trim();
    if (!UUID.test(id)) { notice("Enter a valid local UUID (not a Stripe ID).", "error"); return; }
    loading(form, true);
    const target = $("diagnostic-result"); target.hidden = false;
    target.replaceChildren();
    try {
      const endpoint = category === "payment" ? `/admin/payments/${id}/recovery-status` : `/admin/refunds/${id}/recovery-status`;
      const result = await api(endpoint);
      // Show a concise read-only overview; never expose internal objects via unsafe HTML.
      const rows = category === "payment" ? [
        ["Status", result.status], ["Local payment", result.payment_id],
        ["Local booking", result.booking_id], ["Stripe status", result.stripe?.status],
        ["Reconciliation required", result.reconciliation_required], ["Read-only", result.read_only]
      ] : [
        ["Local refund operation", result.refund_operation_id], ["Local booking", result.booking_id],
        ["Stripe refund status", result.stripe?.refund_status], ["Reconciliation required", result.reconciliation_required],
        ["Identity match", result.identities_match], ["Read-only", result.read_only]
      ];
      for (const [label, value] of rows) {
        const line = document.createElement("p"); line.textContent = `${label}: ${value ?? "—"}`; target.append(line);
      }
      notice("Read-only sandbox diagnostic completed.", "ok");
    } catch (error) {
      const p = document.createElement("p");
      p.textContent = error.status === 503 ? `Diagnostic unavailable: ${error.message}. This is expected when disabled in production.` : error.message;
      target.append(p); notice(error.message, "error");
    } finally { loading(form, false); }
  }
  $("payment-form").addEventListener("submit", event => diagnose(event, "payment"));
  $("refund-form").addEventListener("submit", event => diagnose(event, "refund"));
})();
