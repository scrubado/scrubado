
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
  let bookingPage = 1;
  let bookingHasMore = false;
  let bookingRequestId = 0;

  // UI visibility is convenience only; the server enforces development-only writes.
  const localCrewUI = ["localhost", "127.0.0.1"].includes(window.location.hostname);

  let crewRequestId = 0;
  let crewSelection = null;
  let crewCandidates = [];
  let crewSubmitting = false;

  function notice(message, kind = "") {
    const target = $("notice");
    target.textContent = message;
    target.className = `notice ${kind}`;
    target.hidden = !message;
  }

  function setText(id, text) {
    $(id).textContent = text ?? "—";
  }

  function signOut(announce = true) {
    token = null;
    admin = null;
    ++recruitmentListRequest;
    ++recruitmentDetailRequest;
    if ($("recruitment-list")) {
      $("recruitment-list").replaceChildren();
      $("recruitment-detail").replaceChildren();
      $("recruitment-status").textContent = "";
    }
    selectedCleaner = null;
    listedCleaners = [];
    bookingRequestId++;
    closeCrewPanel();
    bookingPage = 1;
    bookingHasMore = false;
    $("booking-rows").replaceChildren();
    $("booking-table").hidden = true;
    $("booking-empty").hidden = false;
    $("booking-empty").textContent = "Sign in to load bookings.";
    setText("booking-total", "—");
    setText("booking-requested", "—");
    setText("booking-overdue", "—");
    setText("booking-unfilled", "—");
    updateBookingNavigation();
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
    if (authorized && !token) {
      throw new Error("Administrator sign-in is required.");
    }

    const headers = { Accept: "application/json" };

    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    if (authorized) {
      headers.Authorization = `Bearer ${token}`;
    }

    let response;

    try {
      response = await fetch(`/api${path}`, {
        method,
        headers,
        cache: "no-store",
        credentials: "same-origin",
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch (_error) {
      throw new Error("Cannot reach the Scrubado API.");
    }

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (authorized && (response.status === 401 || response.status === 403)) {
        signOut(false);
      }

      const error = new Error(
        data.error || `Request failed (HTTP ${response.status})`
      );

      error.status = response.status;
      throw error;
    }

    return data;
  }

  function loading(form, active) {
    form.querySelectorAll("button[type=submit]").forEach(button => {
      button.disabled = active;
    });
  }

  $("login-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = event.currentTarget;
    const fields = new FormData(form);

    loading(form, true);
    notice("");

    try {
      const result = await api("/auth/login", {
        method: "POST",
        authorized: false,
        body: {
          email: fields.get("email"),
          password: fields.get("password")
        }
      });

      if (result.user?.role !== "admin" || !result.access_token) {
        throw new Error("This portal requires an administrator account.");
      }

      token = result.access_token;

      // An API-side database check confirms current authority independently of login role.
      const who = await api("/admin/me");

      if (who.user?.role !== "admin") {
        throw new Error("Administrator access not confirmed.");
      }

      admin = who.user;

      setText(
        "admin-name",
        `${admin.first_name || "Administrator"} ${admin.last_name || ""}`.trim()
      );

      setText("admin-email", admin.email);

      $("login-panel").hidden = true;
      $("dashboard").hidden = false;

      form.reset();

      notice("Signed in. Financial health is read-only.", "ok");

      await loadHealth();

      if (token) {
        await loadCleaners();
        await loadBookings(1);
      }
    } catch (error) {
      if (!admin) signOut(false);
      notice(error.message, "error");
    } finally {
      loading(form, false);
    }
  });

  $("signout").addEventListener("click", () => signOut());
  let recruitmentPage = 1;
  let recruitmentListRequest = 0;
  let recruitmentDetailRequest = 0;
  const hiringLabels = {new:'New',under_review:'Under review',first_interview:'First interview',second_interview:'Second interview',trial_clean:'Trial clean',approved:'Approved',declined:'Declined'};
  function hiringText(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }
  async function showHiring(applicationId, host, isSelected) {
    const request = (host.hiringRequest || 0) + 1; host.hiringRequest = request;
    const live = () => isSelected() && host.hiringRequest === request;
    host.replaceChildren(hiringText('p', 'Loading hiring status…'));
    try {
      const state = await api(`/recruitment/admin/applications/${applicationId}/hiring`);
      if (!live()) return;
      host.replaceChildren();
      if (!state.enabled) {
        host.append(hiringText('p', 'Hiring updates are not enabled yet. Application viewing and downloads remain available.'));
        return;
      }
      host.append(hiringText('h3', 'Hiring status'), hiringText('p', `Current stage: ${hiringLabels[state.stage] || state.stage}`));
      const form = document.createElement('form');
      const stageLabel = hiringText('label', 'Stage');
      const select = document.createElement('select'); select.id = 'hiring-stage'; stageLabel.htmlFor = select.id;
      for (const stage of state.stages) {
        const option = hiringText('option', stage.label); option.value = stage.value; select.append(option);
      }
      select.value = state.stage;
      const noteLabel = hiringText('label', 'Reason for change (required)');
      const note = document.createElement('textarea'); note.id = 'hiring-note'; noteLabel.htmlFor = note.id;
      note.required = true; note.maxLength = 1000; note.rows = 3;
      const help = hiringText('p', 'Keep notes brief. Do not enter background-check details, medical information, identity documents, or passwords.');
      const warning = hiringText('p', 'Approved records a hiring decision only. It does not create or activate a cleaner account or authorize payments.');
      const save = hiringText('button', 'Save hiring status'); save.type = 'submit'; save.id = 'hiring-save';
      const reload = hiringText('button', 'Reload status'); reload.type = 'button';
      const message = hiringText('p', ''); message.setAttribute('role', 'status');
      form.append(stageLabel, select, noteLabel, note, help, warning, save, reload, message);
      host.append(form, hiringText('h3', 'Change history'));
      const history = document.createElement('ol'); host.append(history);
      function appendHistory(rows) {
        for (const item of rows) {
          const entry = document.createElement('li');
          entry.append(hiringText('p', `${hiringLabels[item.from_stage]} → ${hiringLabels[item.to_stage]} — ${item.actor_email} — ${new Date(item.created_at).toLocaleString()}`), hiringText('p', item.note));
          history.append(entry);
        }
      }
      appendHistory(state.history);
      if (!state.history.length) host.append(hiringText('p', 'No status changes yet. Submitted applications begin at New.'));
      let nextBefore = state.next_before;
      const older = hiringText('button', 'Load older changes'); older.type = 'button'; older.hidden = !nextBefore; host.append(older);
      older.addEventListener('click', async () => {
        older.disabled = true;
        try {
          const page = await api(`/recruitment/admin/applications/${applicationId}/hiring?before=${nextBefore}`);
          if (!live() || !host.contains(older)) return;
          appendHistory(page.history || []); nextBefore = page.next_before; older.hidden = !nextBefore;
        } catch (error) { if (live() && host.contains(older)) message.textContent = error.message; }
        finally { older.disabled = false; }
      });
      reload.addEventListener('click', () => { if (live()) showHiring(applicationId, host, isSelected); });
      let saving = false;
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (saving || !live()) return;
        if (select.value === state.stage) { message.textContent = 'Choose a different stage.'; return; }
        if (!note.value.trim()) { message.textContent = 'Enter a reason for the change.'; return; }
        if (['approved','declined'].includes(select.value) && !confirm(`Record ${hiringLabels[select.value]} for this application? This records a decision only; it does not activate a cleaner account.`)) return;
        const body = {stage:select.value, revision:state.revision, note:note.value.trim()};
        saving = true; save.disabled = true; reload.disabled = true; select.disabled = true; note.disabled = true;
        message.textContent = 'Saving…';
        try {
          await api(`/recruitment/admin/applications/${applicationId}/hiring`, {method:'PUT',body});
          if (!live()) return;
          $("recruitment-status").textContent = 'Hiring status saved.';
          await showHiring(applicationId, host, isSelected);
        } catch (error) {
          if (live() && host.contains(form)) message.textContent = `${error.message} Use Reload status to check the latest result before retrying.`;
        } finally {
          saving = false; save.disabled = false; reload.disabled = false; select.disabled = false; note.disabled = false;
        }
      });
    } catch (error) { if (live()) host.replaceChildren(hiringText('p', `Hiring status unavailable: ${error.message}`)); }
  }
  async function loadApplications(page = 1) {
    const initialToken = token;
    const listRequest = ++recruitmentListRequest;
    ++recruitmentDetailRequest;
    $("recruitment-detail").replaceChildren();
    $("recruitment-status").textContent = "Loading applications…";
    try {
      const data = await api(`/recruitment/admin/applications?page=${page}`);
      if (!token || token !== initialToken || listRequest !== recruitmentListRequest) return;
      recruitmentPage = data.page;
      $("recruitment-list").replaceChildren();
      $("recruitment-prev").disabled = page <= 1;
      $("recruitment-next").disabled = !data.has_more;
      $("recruitment-status").textContent = data.applications.length ? `Page ${page}` : "No submitted applications.";
      for (const item of data.applications) {
        const button = document.createElement('button'); button.type = 'button';
        button.textContent = `${item.first_name || ''} ${item.last_name || ''} — ${item.email}`;
        button.addEventListener('click', async () => {
          const detailRequest = ++recruitmentDetailRequest;
          const live = () => token && token === initialToken && listRequest === recruitmentListRequest && detailRequest === recruitmentDetailRequest;
          const detail = $("recruitment-detail"); detail.replaceChildren(hiringText('p','Loading application…'));
          try {
            const result = await api(`/recruitment/admin/applications/${item.id}`);
            if (!live()) return;
            detail.replaceChildren();
            const heading = hiringText('h3', `Application: ${result.application.email}`); detail.append(heading);
            const hiringHost = document.createElement('section'); detail.append(hiringHost);
            showHiring(item.id, hiringHost, live);
            const pre = document.createElement('pre'); pre.style.whiteSpace = 'pre-wrap';
            pre.textContent = JSON.stringify({email:result.application.email, submitted_at:result.application.submitted_at,...result.application.application_data},null,2); detail.append(pre);
            for (const file of result.files.filter(f => f.state === 'ready')) {
              const download = hiringText('button', `Get ${file.kind}: ${file.original_name}`); download.type = 'button';
              download.addEventListener('click', async () => {
                try {
                  const response = await api(`/recruitment/admin/applications/${item.id}/files/${file.id}`);
                  if (!live()) return;
                  const link = hiringText('a', 'Open private download (expires in 60 seconds)');
                  link.href = response.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; download.replaceWith(link);
                } catch(error) { if(live()) $("recruitment-status").textContent = error.message; }
              }); detail.append(download);
            }
          } catch(error) { if(live()) detail.replaceChildren(hiringText('p',error.message)); }
        });
        $("recruitment-list").append(button,document.createElement('br'));
      }
    } catch(error) { if(token === initialToken && listRequest === recruitmentListRequest) $("recruitment-status").textContent = error.message; }
  }
  $("recruitment-refresh").addEventListener('click',()=>loadApplications(1));
  $("recruitment-prev").addEventListener('click',()=>loadApplications(recruitmentPage-1));
  $("recruitment-next").addEventListener('click',()=>loadApplications(recruitmentPage+1));


  function makeCell(row, value) {
    const td = document.createElement("td");
    td.textContent = String(value ?? "—");
    row.append(td);
  }

  function humanTime(value) {
    if (!value) return "—";

    const time = new Date(value);

    return Number.isNaN(time.getTime())
      ? "—"
      : time.toLocaleString("en-US", {
          dateStyle: "medium",
          timeStyle: "short",
          timeZone: "America/New_York"
        }) + " ET";
  }

  async function loadHealth() {
    const button = $("refresh-health");
    button.disabled = true;

    try {
      const report = await api("/admin/financial-health");

      setText(
        "health-status",
        report.status === "ok" ? "OK" : "Attention required"
      );

      setText(
        "health-total",
        Number.isInteger(report.total_issues)
          ? report.total_issues
          : "—"
      );

      setText("health-time", humanTime(report.checked_at));

      $("count-grid").replaceChildren();

      for (const [key, label] of Object.entries(countLabels)) {
        const tile = document.createElement("div");
        tile.className = "count";

        const name = document.createElement("span");
        name.textContent = label;

        const value = document.createElement("strong");
        value.textContent = String(report.counts?.[key] ?? 0);

        tile.append(name, value);
        $("count-grid").append(tile);
      }

      const issues = Array.isArray(report.issues)
        ? report.issues
        : [];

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

      $("issue-empty").textContent =
        "No flagged local records in this report.";

      $("issue-truncated").hidden =
        report.issues_truncated !== true;

      notice(
        "Financial health report refreshed. Stripe has not been independently verified.",
        "ok"
      );
    } catch (error) {
      notice(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  $("refresh-health").addEventListener("click", loadHealth);

  function resetVerification() {
    selectedCleaner = null;
    $("verify-form").reset();
    $("verify-form").hidden = true;
    $("verify-result").hidden = true;
  }

  function chooseCleaner(cleaner) {
    if (
      !token ||
      cleaner.is_verified === true ||
      cleaner.account_status !== "active"
    ) {
      return;
    }

    resetVerification();

    selectedCleaner = cleaner.cleaner_profile_id;

    const name =
      `${cleaner.first_name || ""} ${cleaner.last_name || ""}`.trim() ||
      "Unnamed cleaner";

    $("verify-selection").textContent =
      `Selected: ${name} (${cleaner.email || "no email"}). Only continue after independent screening.`;

    $("verify-form").elements.namedItem("cleaner_profile_id").value =
      cleaner.cleaner_profile_id;

    $("verify-form").hidden = false;

    $("verify-form").scrollIntoView({
      behavior: "smooth",
      block: "nearest"
    });
  }

  async function loadCleaners() {
    const button = $("refresh-cleaners");
    button.disabled = true;

    $("cleaner-empty").textContent = "Loading cleaner accounts…";

    try {
      const result = await api("/admin/cleaners");

      if (!token) return;

      if (!Array.isArray(result.cleaners)) {
        throw new Error("Unexpected cleaner listing response.");
      }

      listedCleaners = result.cleaners;

      resetVerification();

      const pending = listedCleaners.filter(
        c => c.is_verified !== true
      );

      setText("cleaner-total", listedCleaners.length);
      setText("cleaner-pending", pending.length);

      setText(
        "cleaner-accepting",
        listedCleaners.filter(c => c.accepts_new_jobs === true).length
      );

      $("cleaner-limit-note").textContent =
        `Showing ${listedCleaners.length} profile(s) out of at most ${result.limit ?? 100} returned per request. Counts apply to displayed profiles only.`;

      const tbody = $("cleaner-rows");
      tbody.replaceChildren();

      for (const cleaner of listedCleaners) {
        const row = document.createElement("tr");
        const identity = document.createElement("td");

        const name = document.createElement("strong");

        name.textContent =
          `${cleaner.first_name || ""} ${cleaner.last_name || ""}`.trim() ||
          "Unnamed cleaner";

        const email = document.createElement("div");
        email.className = "subtle";
        email.textContent = cleaner.email || "—";

        const id = document.createElement("div");
        id.className = "subtle cleaner-id";
        id.textContent = cleaner.cleaner_profile_id || "—";

        identity.append(name, email, id);
        row.append(identity);

        makeCell(row, cleaner.account_status || "—");

        makeCell(
          row,
          cleaner.is_verified === true ? "Verified" : "Unverified"
        );

        makeCell(
          row,
          cleaner.accepts_new_jobs === true ? "Yes" : "No"
        );

        const actionCell = document.createElement("td");

        if (
          cleaner.is_verified !== true &&
          cleaner.account_status === "active" &&
          UUID.test(cleaner.cleaner_profile_id || "")
        ) {
          const action = document.createElement("button");

          action.type = "button";
          action.className = "secondary small-button";
          action.textContent = "Review";

          action.addEventListener("click", () => chooseCleaner(cleaner));

          actionCell.append(action);
        } else {
          actionCell.textContent =
            cleaner.is_verified === true
              ? "Already verified"
              : "Inactive account";
        }

        row.append(actionCell);
        tbody.append(row);
      }

      $("cleaner-table").hidden = listedCleaners.length === 0;
      $("cleaner-empty").hidden = listedCleaners.length !== 0;

      if (!listedCleaners.length) {
        $("cleaner-empty").textContent = "No cleaner profiles returned.";
      }
    } catch (error) {
      $("cleaner-rows").replaceChildren();
      $("cleaner-table").hidden = true;
      $("cleaner-empty").hidden = false;

      $("cleaner-empty").textContent =
        "Unable to load cleaner profiles. Try refreshing.";

      setText("cleaner-total", "—");
      setText("cleaner-pending", "—");
      setText("cleaner-accepting", "—");

      notice(error.message, "error");
    } finally {
      button.disabled = false;
    }
  }

  $("refresh-cleaners").addEventListener("click", loadCleaners);

  $("cancel-verification").addEventListener(
    "click",
    resetVerification
  );

  $("verify-form").addEventListener("submit", async event => {
    event.preventDefault();

    const form = event.currentTarget;

    const id = String(
      new FormData(form).get("cleaner_profile_id") || ""
    ).trim();

    const selected = listedCleaners.find(
      c => c.cleaner_profile_id === id
    );

    if (
      !UUID.test(id) ||
      selectedCleaner !== id ||
      !selected ||
      selected.is_verified === true ||
      selected.account_status !== "active"
    ) {
      notice(
        "Selection is no longer valid. Refresh and choose a cleaner again.",
        "error"
      );

      resetVerification();
      return;
    }

    if (!$("verify-confirm").checked) {
      notice(
        "Confirm that all independent screening requirements were completed.",
        "error"
      );
      return;
    }

    const name =
      `${selected.first_name || ""} ${selected.last_name || ""}`.trim() ||
      "Unnamed cleaner";

    if (!window.confirm(
      `VERIFY ${name} (${selected.email || "no email"})?\nProfile ID: ${id}\n\nThis makes an audited change in the connected database. It does NOT complete any screening or enable new-job acceptance.`
    )) {
      return;
    }

    loading(form, true);

    try {
      const result = await api(
        `/admin/cleaners/${encodeURIComponent(id)}/verify`,
        { method: "PATCH" }
      );

      resetVerification();

      notice(
        `Verification recorded for ${name}. Job acceptance was not enabled.`,
        "ok"
      );

      await loadCleaners();

      const target = $("verify-result");
      const p = document.createElement("p");

      p.textContent =
        `Profile ${result.cleaner?.id || id}: ${result.status}. Accepts new jobs: ${result.cleaner?.accepts_new_jobs === true ? "Yes" : "No"}.`;

      target.replaceChildren(p);
      target.hidden = false;
    } catch (error) {
      notice(error.message, "error");

      if (error.status === 409) {
        resetVerification();
        await loadCleaners();
      }
    } finally {
      loading(form, false);
    }
  });

  // Booking API: GET /api/admin/bookings?page=N&limit=50.
  // Every booking display value is inserted as text, never untrusted HTML.

  function bookingWallClock(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) {
      return null;
    }

    const value = String(time || "").slice(0, 5);

    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
      return null;
    }

    return `${date}T${value}`;
  }

  function easternClockNow() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(new Date());

    const values = Object.fromEntries(
      parts.map(part => [part.type, part.value])
    );

    return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
  }

  function bookingPrice(cents) {
    if (
      cents === null ||
      cents === undefined ||
      cents === ""
    ) {
      return "Not recorded";
    }

    const value = Number(cents);

    if (!Number.isSafeInteger(value) || value < 0) {
      return "Unavailable";
    }

    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD"
    }).format(value / 100);
  }

  function appendBookingTag(cell, label, kind = "") {
    const tag = document.createElement("span");

    tag.className = `booking-tag ${kind}`.trim();
    tag.textContent = label;

    cell.append(tag);
  }

  function updateBookingNavigation() {
    setText("booking-page-label", `Page ${bookingPage}`);

    $("booking-prev").disabled =
      !token || bookingPage <= 1;

    $("booking-next").disabled =
      !token || !bookingHasMore;
  }

  async function loadBookings(page = bookingPage) {
    if (!token) return;

    const requestId = ++bookingRequestId;
    const originalToken = token;

    const refresh = $("refresh-bookings");
    const prev = $("booking-prev");
    const next = $("booking-next");

    closeCrewPanel();

    refresh.disabled = true;
    prev.disabled = true;
    next.disabled = true;

    $("booking-empty").hidden = false;
    $("booking-empty").textContent = "Loading booking records…";

    try {
      const result = await api(
        `/admin/bookings?page=${encodeURIComponent(page)}&limit=50`
      );

      if (
        requestId !== bookingRequestId ||
        originalToken !== token
      ) {
        return;
      }

      if (
        !Array.isArray(result.bookings) ||
        result.read_only !== true
      ) {
        throw new Error(
          "Unexpected booking response; read-only listing required."
        );
      }

      const bookings = result.bookings;

      bookingPage =
        Number.isInteger(result.page) && result.page >= 1
          ? result.page
          : page;

      bookingHasMore = result.has_more === true;

      const now = easternClockNow();

      let requested = 0;
      let overdue = 0;
      let incomplete = 0;

      const tbody = $("booking-rows");
      tbody.replaceChildren();

      for (const booking of bookings) {
        const status = String(
          booking.status || "unknown"
        ).toLowerCase();

        const assigned = Number(booking.assigned_cleaners);
        const required = Number(booking.required_crew_size);

        const crewKnown =
          Number.isInteger(assigned) &&
          assigned >= 0 &&
          Number.isInteger(required) &&
          required >= 1;

        const active = [
          "requested",
          "accepted",
          "confirmed"
        ].includes(status);

        const underfilled =
          active && crewKnown && assigned < required;

        const clock = bookingWallClock(
          booking.scheduled_date,
          booking.start_time
        );

        const late =
          status === "requested" &&
          clock !== null &&
          clock < now;

        if (status === "requested") requested++;
        if (late) overdue++;
        if (underfilled) incomplete++;

        const row = document.createElement("tr");

        const serviceCell = document.createElement("td");
        const service = document.createElement("strong");

        service.textContent =
          booking.service_name || "Service not recorded";

        const bookingId = document.createElement("div");

        bookingId.className = "subtle booking-id";
        bookingId.textContent = booking.booking_id || "—";

        serviceCell.append(service, bookingId);
        row.append(serviceCell);

        const location = document.createElement("td");

        location.append(
          document.createTextNode(
            [booking.city, booking.state]
              .filter(Boolean)
              .join(", ") || "—"
          )
        );

        // Rhode Island is the active Phase 1 launch state.
        // Historical Massachusetts records remain visible.

        if (booking.state === "MA") {
          location.append(document.createElement("br"));

          appendBookingTag(
            location,
            "Outside active launch state",
            "legacy"
          );
        }

        row.append(location);

        const schedule = document.createElement("td");

        const start = booking.start_time
          ? String(booking.start_time).slice(0, 5)
          : "—";

        const end = booking.end_time
          ? String(booking.end_time).slice(0, 5)
          : "—";

        schedule.textContent =
          `${booking.scheduled_date || "—"} · ${start}–${end} ET`;

        row.append(schedule);

        const state = document.createElement("td");

        state.append(document.createTextNode(status));

        if (late) {
          state.append(document.createElement("br"));

          appendBookingTag(
            state,
            "Overdue request",
            "alert"
          );
        }

        row.append(state);

        const crew = document.createElement("td");

        crew.append(
          document.createTextNode(
            crewKnown
              ? `${assigned} of ${required} assigned`
              : "Not recorded"
          )
        );

        if (underfilled) {
          crew.append(document.createElement("br"));

          appendBookingTag(
            crew,
            "Crew incomplete",
            "alert"
          );
        }

        row.append(crew);

        makeCell(
          row,
          bookingPrice(booking.quoted_price_cents)
        );

        const actionCell = document.createElement("td");

        // Never show a write action for an expired,
        // fully staffed or legacy-area job.
        // Rhode Island is the active launch state.
        // Backend validation determines exact service-area eligibility.

        const canManage =
          localCrewUI &&
          UUID.test(booking.booking_id || "") &&
          booking.state === "RI" &&
          underfilled &&
          ["requested", "accepted"].includes(status) &&
          clock !== null &&
          clock > now;

        if (canManage) {
          const button = document.createElement("button");

          button.type = "button";
          button.className = "secondary small-button";
          button.textContent = "Manage crew";

          button.addEventListener(
            "click",
            () => openCrewPanel(booking)
          );

          actionCell.append(button);
        } else {
          actionCell.textContent = "—";
        }

        row.append(actionCell);
        tbody.append(row);
      }

      setText("booking-total", bookings.length);
      setText("booking-requested", requested);
      setText("booking-overdue", overdue);
      setText("booking-unfilled", incomplete);

      $("booking-limit-note").textContent =
        `Page ${bookingPage} · ${bookings.length} booking(s) shown · limit ${result.limit ?? 50} per page. Counts apply to this page only.`;

      $("booking-table").hidden = bookings.length === 0;
      $("booking-empty").hidden = bookings.length !== 0;

      if (bookings.length === 0) {
        $("booking-empty").textContent =
          "No bookings found on this page.";
      }
    } catch (error) {
      if (
        requestId !== bookingRequestId ||
        originalToken !== token
      ) {
        return;
      }

      $("booking-table").hidden = true;
      $("booking-rows").replaceChildren();
      $("booking-empty").hidden = false;

      $("booking-empty").textContent =
        "Unable to load bookings. Check the API and try again.";

      setText("booking-total", "—");
      setText("booking-requested", "—");
      setText("booking-overdue", "—");
      setText("booking-unfilled", "—");

      bookingHasMore = false;

      notice(error.message, "error");
    } finally {
      if (
        requestId === bookingRequestId &&
        originalToken === token
      ) {
        refresh.disabled = false;
        updateBookingNavigation();
      }
    }
  }

  $("refresh-bookings").addEventListener(
    "click",
    () => loadBookings(bookingPage)
  );

  $("booking-prev").addEventListener("click", () => {
    if (bookingPage > 1) {
      loadBookings(bookingPage - 1);
    }
  });

  $("booking-next").addEventListener("click", () => {
    if (bookingHasMore) {
      loadBookings(bookingPage + 1);
    }
  });

  function closeCrewPanel() {
    crewRequestId++;
    crewSelection = null;
    crewCandidates = [];

    $("crew-panel").hidden = true;
    $("crew-form").hidden = true;
    $("crew-form").reset();

    $("crew-cleaner").replaceChildren(
      new Option("Choose a cleaner", "")
    );

    $("crew-message").textContent =
      "Select a booking to review eligible cleaners.";
  }

  async function openCrewPanel(booking) {
    if (
      !token ||
      !localCrewUI ||
      crewSubmitting ||
      !UUID.test(booking.booking_id || "")
    ) {
      return;
    }

    closeCrewPanel();

    const requestId = ++crewRequestId;
    const initialToken = token;

    crewSelection = {
      id: booking.booking_id,
      date: booking.scheduled_date,
      start: booking.start_time,
      end: booking.end_time,
      city: booking.city,
      state: booking.state
    };

    $("crew-panel").hidden = false;

    setText(
      "crew-booking-summary",
      `${booking.service_name || "Cleaning"} · ${booking.city}, ${booking.state} · ${booking.scheduled_date} · ${booking.start_time}–${booking.end_time} ET · Booking ${booking.booking_id}`
    );

    $("crew-message").textContent =
      "Checking eligible cleaners and remaining crew position…";

    $("crew-panel").scrollIntoView({
      behavior: "smooth",
      block: "nearest"
    });

    try {
      const result = await api(
        `/admin/bookings/${encodeURIComponent(booking.booking_id)}/eligible-cleaners`
      );

      if (
        requestId !== crewRequestId ||
        initialToken !== token
      ) {
        return;
      }

      if (
        result.read_only !== true ||
        result.booking_id !== booking.booking_id ||
        !["lead", "second"].includes(result.open_role) ||
        !Array.isArray(result.cleaners)
      ) {
        throw new Error("Unexpected crew eligibility response.");
      }

      crewSelection.role = result.open_role;

      crewCandidates = result.cleaners.filter(
        c =>
          UUID.test(c.cleaner_profile_id || "") &&
          c.is_verified === true &&
          c.accepts_new_jobs === true
      );

      const select = $("crew-cleaner");

      select.replaceChildren(
        new Option("Choose a cleaner", "")
      );

      for (const c of crewCandidates) {
        const label =
          `${[c.first_name, c.last_name].filter(Boolean).join(" ") || "Unnamed cleaner"} (${c.cleaner_profile_id})`;

        select.append(
          new Option(label, c.cleaner_profile_id)
        );
      }

      setText(
        "crew-role",
        `Open position: ${result.open_role === "lead" ? "Lead cleaner" : "Second cleaner"}. The backend rechecks eligibility when you submit.`
      );

      $("crew-message").textContent = crewCandidates.length
        ? `${crewCandidates.length} eligible cleaner(s) found. Confirm actual agreement before assigning.`
        : "No eligible cleaners are available for this booking. No assignment can be made.";

      $("crew-form").hidden = crewCandidates.length === 0;
    } catch (error) {
      if (
        requestId !== crewRequestId ||
        initialToken !== token
      ) {
        return;
      }

      $("crew-form").hidden = true;

      $("crew-message").textContent =
        `Unable to retrieve candidates: ${error.message}`;

      notice(error.message, "error");
    }
  }

  $("crew-close").addEventListener("click", () => {
    if (!crewSubmitting) closeCrewPanel();
  });

  $("crew-cancel").addEventListener("click", () => {
    if (!crewSubmitting) closeCrewPanel();
  });

  $("crew-form").addEventListener("submit", async event => {
    event.preventDefault();

    if (
      crewSubmitting ||
      !localCrewUI ||
      !token ||
      !crewSelection
    ) {
      return;
    }

    const selection = crewSelection;
    const cleanerId = $("crew-cleaner").value;

    const cleaner = crewCandidates.find(
      c => c.cleaner_profile_id === cleanerId
    );

    if (
      !cleaner ||
      !UUID.test(selection.id) ||
      !$("crew-consent").checked
    ) {
      notice(
        "Select an eligible cleaner and confirm their consent to this exact assignment.",
        "error"
      );
      return;
    }

    const name =
      [cleaner.first_name, cleaner.last_name]
        .filter(Boolean)
        .join(" ") || "Unnamed cleaner";

    if (!window.confirm(
      `ASSIGN ${name} as ${selection.role.toUpperCase()}?\n\n${selection.city}, ${selection.state} · ${selection.date} · ${selection.start}–${selection.end} ET\nBooking: ${selection.id}\n\nThis writes an audited TEST assignment to the connected database. You must have actual cleaner consent. No payments or payouts occur.`
    )) {
      return;
    }

    const form = $("crew-form");

    crewSubmitting = true;

    const submit = $("crew-submit");

    submit.disabled = true;
    $("crew-close").disabled = true;
    $("crew-cancel").disabled = true;

    const thisRequest = crewRequestId;

    try {
      const result = await api(
        `/admin/bookings/${encodeURIComponent(selection.id)}/assign`,
        {
          method: "POST",
          body: {
            cleaner_profile_id: cleanerId,
            confirmed_cleaner_consent: true
          }
        }
      );

      if (result.status !== "assigned") {
        throw new Error(
          "Assignment response needs review; refresh bookings before retrying."
        );
      }

      closeCrewPanel();

      notice(
        `${name} assigned as ${result.crew_role}. Crew ${result.assigned_count}/${result.required_count}. No payment or payout performed.`,
        "ok"
      );

      await loadBookings(bookingPage);
    } catch (error) {
      if (
        thisRequest === crewRequestId &&
        token
      ) {
        $("crew-message").textContent =
          `Assignment was not confirmed: ${error.message}. Refresh the booking list before trying again.`;

        $("crew-form").hidden = true;
      }

      notice(error.message, "error");
    } finally {
      crewSubmitting = false;
      submit.disabled = false;
      $("crew-close").disabled = false;
      $("crew-cancel").disabled = false;
    }
  });

  async function diagnose(event, category) {
    event.preventDefault();

    const form = event.currentTarget;

    const id = String(
      new FormData(form).get("id") || ""
    ).trim();

    if (!UUID.test(id)) {
      notice(
        "Enter a valid local UUID (not a Stripe ID).",
        "error"
      );
      return;
    }

    loading(form, true);

    const target = $("diagnostic-result");

    target.hidden = false;
    target.replaceChildren();

    try {
      const endpoint = category === "payment"
        ? `/admin/payments/${id}/recovery-status`
        : `/admin/refunds/${id}/recovery-status`;

      const result = await api(endpoint);

      // Show a concise read-only overview;
      // never expose internal objects via unsafe HTML.

      const rows = category === "payment"
        ? [
            ["Status", result.status],
            ["Local payment", result.payment_id],
            ["Local booking", result.booking_id],
            ["Stripe status", result.stripe?.status],
            ["Reconciliation required", result.reconciliation_required],
            ["Read-only", result.read_only]
          ]
        : [
            ["Local refund operation", result.refund_operation_id],
            ["Local booking", result.booking_id],
            ["Stripe refund status", result.stripe?.refund_status],
            ["Reconciliation required", result.reconciliation_required],
            ["Identity match", result.identities_match],
            ["Read-only", result.read_only]
          ];

      for (const [label, value] of rows) {
        const line = document.createElement("p");

        line.textContent = `${label}: ${value ?? "—"}`;

        target.append(line);
      }

      notice(
        "Read-only sandbox diagnostic completed.",
        "ok"
      );
    } catch (error) {
      const p = document.createElement("p");

      p.textContent = error.status === 503
        ? `Diagnostic unavailable: ${error.message}. This is expected when disabled in production.`
        : error.message;

      target.append(p);

      notice(error.message, "error");
    } finally {
      loading(form, false);
    }
  }

  $("payment-form").addEventListener(
    "submit",
    event => diagnose(event, "payment")
  );

  $("refund-form").addEventListener(
    "submit",
    event => diagnose(event, "refund")
  );
})();
