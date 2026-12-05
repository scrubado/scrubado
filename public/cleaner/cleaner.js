"use strict";
(() => {
  // Token is kept in memory, not persistent browser storage.
  let token = null;
  let cleaner = null;
  let slots = [];
  let savingPreference = false;
  const $ = (id) => document.getElementById(id);
  const message = (text, error = false) => {
    $("message").textContent = text;
    $("message").classList.toggle("error", error);
  };
  async function api(path, method = "GET", data = undefined, auth = true) {
    const headers = { Accept: "application/json" };
    if (data !== undefined) headers["Content-Type"] = "application/json";
    if (auth) {
      if (!token) throw new Error("Sign in as a cleaner first.");
      headers.Authorization = `Bearer ${token}`;
    }
    let res;
    try {
      res = await fetch(`/api${path}`, {
        method, headers, cache: "no-store", credentials: "same-origin",
        ...(data === undefined ? {} : { body: JSON.stringify(data) })
      });
    } catch { throw new Error("Couldn't reach the Scrubado API."); }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (auth && res.status === 401) signOut();
      const error = new Error(body.error || `Request failed (${res.status})`);
      error.status = res.status;
      throw error;
    }
    return body;
  }
  function signOut() {
    token = null; cleaner = null; slots = [];
    savingPreference = false;
    $("accept-new-jobs").checked = false;
    $("accept-new-jobs").disabled = true;
    $("save-job-preferences").disabled = true;
    $("accepts-jobs").textContent = "—";
    $("dashboard").hidden = true;
    $("auth-panel").hidden = false;
    $("login-form").reset();
    $("verification").textContent = "—";
  }
  function syncJobPreference() {
    const checkbox = $("accept-new-jobs");
    const save = $("save-job-preferences");
    const active = !!cleaner;
    const verified = active && cleaner.is_verified === true;
    const saved = active && cleaner.accepts_new_jobs === true;
    $("accepts-jobs").textContent = active ? (saved ? "Yes" : "No") : "—";
    checkbox.disabled = !verified || savingPreference;
    if (!active || savingPreference) {
      save.disabled = true;
      if (!active) checkbox.checked = false;
    } else {
      save.disabled = !verified || checkbox.checked === saved;
    }
  }

  $("accept-new-jobs").addEventListener("change", syncJobPreference);
  $("save-job-preferences").addEventListener("click", async () => {
    if (!cleaner || !cleaner.is_verified || savingPreference) return;
    const wanted = $("accept-new-jobs").checked;
    if (wanted === (cleaner.accepts_new_jobs === true)) return;
    const session = token;
    savingPreference = true;
    syncJobPreference();
    try {
      const data = await api("/cleaner/job-preferences", "PATCH", { accepts_new_jobs: wanted });
      if (data.status !== "ok" || typeof data.cleaner?.accepts_new_jobs !== "boolean") {
        throw new Error("Unexpected preference update response.");
      }
      if (token !== session || !cleaner) return;
      cleaner.accepts_new_jobs = data.cleaner.accepts_new_jobs;
      $("accept-new-jobs").checked = cleaner.accepts_new_jobs;
      message(cleaner.accepts_new_jobs ? "You are now accepting new jobs." : "You have paused new job requests.");
    } catch (error) {
      if (token === session && cleaner) message(error.message, true);
    } finally {
      savingPreference = false;
      syncJobPreference();
    }
  });

  function switchForm(register) {
    $("login-form").hidden = register;
    $("register-form").hidden = !register;
    $("show-register").hidden = register;
    $("auth-title").textContent = register ? "Create cleaner account" : "Cleaner sign in";
    message("");
  }
  $("show-register").addEventListener("click", () => switchForm(true));
  $("show-login").addEventListener("click", () => switchForm(false));
  $("register-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const button = event.currentTarget.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const data = await api("/auth/register/cleaner", "POST", Object.fromEntries(f), false);
      switchForm(false);
      message(data.onboarding_status === "pending_verification" ? "Cleaner account created. Sign in to manage your calendar. Job discovery requires verification." : "Account created. Sign in.");
    } catch (error) { message(error.message, true); }
    finally { button.disabled = false; }
  });
  $("login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const button = event.currentTarget.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const login = await api("/auth/login", "POST", { email: f.get("email"), password: f.get("password") }, false);
      if (login.user?.role !== "cleaner" || !login.access_token) throw new Error("Use a cleaner account to access this portal.");
      token = login.access_token;
      const me = await api("/auth/cleaner/me");
      cleaner = me.user;
      $("account-name").textContent = `${cleaner.first_name || "Cleaner"} ${cleaner.last_name || ""}`.trim();
      $("verification").textContent = cleaner.is_verified ? "Verified" : "Pending review";
      $("accept-new-jobs").checked = cleaner.accepts_new_jobs === true;
      syncJobPreference();
      $("dashboard").hidden = false;
      $("auth-panel").hidden = true;
      message("Signed in successfully.");
      await Promise.all([loadAvailability(), loadJobs()]);
    } catch (error) { if (!cleaner) signOut(); message(error.message, true); }
    finally { button.disabled = false; }
  });
  $("signout").addEventListener("click", () => { signOut(); message("Signed out."); });

  function localToday() {
    // en-CA generally yields ISO order, but formatToParts avoids locale quirks.
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
    const part = (type) => parts.find(p => p.type === type).value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  }
  function addDays(dateString, days) {
    const date = new Date(`${dateString}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }
  const today = localToday();
  $("avail-date").min = today;
  $("avail-date").max = addDays(today, 90);
  $("avail-date").value = today;

  function renderRows() {
    const container = $("window-rows");
    container.replaceChildren();
    slots.forEach((slot, index) => {
      const row = document.createElement("div"); row.className = "window-row";
      for (const [key, label] of [["start_time", "Start"], ["end_time", "End"]]) {
        const field = document.createElement("label"); field.textContent = label;
        const input = document.createElement("input"); input.type = "time"; input.required = true;
        input.value = slot[key];
        input.addEventListener("change", () => { slots[index][key] = input.value; });
        field.append(input); row.append(field);
      }
      const remove = document.createElement("button"); remove.type = "button";
      remove.className = "secondary remove"; remove.textContent = "Remove";
      remove.addEventListener("click", () => { slots.splice(index, 1); renderRows(); });
      row.append(remove); container.append(row);
    });
  }
  function chooseDate() {
    const date = $("avail-date").value;
    slots = window.availabilityCache?.filter(x => x.date === date && x.is_available !== false)
      .map(x => ({ start_time: x.start_time.slice(0, 5), end_time: x.end_time.slice(0, 5) })) || [];
    renderRows();
  }
  $("avail-date").addEventListener("change", chooseDate);
  $("add-window").addEventListener("click", () => {
    if (slots.length >= 4) return message("A day can have up to four availability windows.", true);
    slots.push({ start_time: "09:00", end_time: "13:00" }); renderRows();
  });
  async function loadAvailability() {
    try {
      const data = await api("/cleaner/availability");
      window.availabilityCache = Array.isArray(data.availability) ? data.availability : [];
      const list = $("availability-list"); list.replaceChildren();
      if (!window.availabilityCache.length) {
        const p = document.createElement("p"); p.className = "empty"; p.textContent = "No availability saved yet."; list.append(p);
      }
      for (const row of window.availabilityCache) {
        if (row.is_available === false) continue;
        const item = document.createElement("div"); item.className = "slot";
        const date = document.createElement("strong"); date.textContent = row.date;
        const hours = document.createElement("span"); hours.textContent = `${row.start_time.slice(0,5)}–${row.end_time.slice(0,5)}`;
        item.append(date, hours); list.append(item);
      }
      chooseDate();
    } catch (error) { message(`Calendar: ${error.message}`, true); }
  }
  function validateWindows(windows) {
    if (!Array.isArray(windows) || windows.length > 4) throw new Error("At most four time windows allowed.");
    const ordered = [...windows].sort((a, b) => a.start_time.localeCompare(b.start_time));
    for (const [i, w] of ordered.entries()) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(w.start_time) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(w.end_time) || w.start_time >= w.end_time) throw new Error("Every window needs valid start and end times.");
      if (i && w.start_time < ordered[i-1].end_time) throw new Error("Time windows must not overlap.");
    }
    return ordered;
  }
  async function saveDay(windows) {
    const date = $("avail-date").value;
    if (!date || date < today || date > addDays(today, 90)) throw new Error("Choose a date within the next 90 days.");
    const result = await api("/cleaner/availability", "PUT", { date, windows: validateWindows(windows) });
    message(result.message || "Availability saved.");
    await loadAvailability();
  }
  $("availability-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try { await saveDay(slots); } catch (error) { message(error.message, true); }
  });
  $("clear-day").addEventListener("click", async () => {
    if (!confirm("Clear availability for this day? Existing assignments cannot be uncovered.")) return;
    try { await saveDay([]); } catch (error) { message(error.message, true); }
  });
  async function loadJobs() {
    const container = $("jobs-list"); container.replaceChildren();
    if (!cleaner?.is_verified) {
      $("job-count").textContent = "—";
      const p = document.createElement("p"); p.className = "empty";
      p.textContent = "Cleaner verification is pending. You can set your availability now; available jobs appear after approval.";
      container.append(p); return;
    }
    try {
      const data = await api("/cleaner/jobs");
      $("job-count").textContent = String(data.count ?? data.jobs?.length ?? 0);
      if (typeof data.cleaner?.accepts_new_jobs === "boolean" && cleaner) {
        // Keep the preference status current after a job-list refresh.
        const wasDirty = $("accept-new-jobs").checked !== (cleaner.accepts_new_jobs === true);
        cleaner.accepts_new_jobs = data.cleaner.accepts_new_jobs;
        if (!wasDirty && !savingPreference) $("accept-new-jobs").checked = cleaner.accepts_new_jobs;
        syncJobPreference();
      }
      if (!Array.isArray(data.jobs) || !data.jobs.length) {
        const p = document.createElement("p"); p.className = "empty"; p.textContent = "No available requests at this time."; container.append(p); return;
      }
      for (const job of data.jobs) {
        const article = document.createElement("article"); article.className = "job";
        const title = document.createElement("h3"); title.textContent = job.service_name || "Cleaning request";
        const place = document.createElement("p"); place.textContent = `${job.city || "Southern Massachusetts"}, ${job.state || "MA"}`;
        const when = document.createElement("p"); when.className = "meta";
        when.textContent = `${job.scheduled_date} · ${job.start_time}${job.end_time ? `–${job.end_time}` : ""} Eastern`;
        const crew = document.createElement("p"); crew.textContent = `Crew required: ${job.required_crew_size || "—"} · Status: ${job.status || "requested"}`;
        article.append(title, place, when, crew); container.append(article);
      }
    } catch (error) {
      $("job-count").textContent = "—";
      const p = document.createElement("p"); p.className = "empty";
      p.textContent = error.status === 403 ? "Cleaner verification is required to browse jobs." : error.message;
      container.append(p);
    }
  }
  $("refresh-jobs").addEventListener("click", loadJobs);
  renderRows();
})();
