
"use strict";

(() => {
  const section = document.getElementById("booking-request");
  const form = document.getElementById("booking-form");
  const review = document.getElementById("booking-review");
  const success = document.getElementById("booking-success");
  const feedback = document.getElementById("booking-feedback");
  const confirm = document.getElementById("booking-dev-confirm");
  const submit = document.getElementById("booking-submit");

  const local = [
    "localhost",
    "127.0.0.1",
    "::1",
    "[::1]"
  ].includes(location.hostname);

  let savedQuote = null;
  let prepared = null;
  let working = false;
  let checkingAvailability = false;
  let availabilityChecked = false;
  let lookupVersion = 0;

  const $ = (id) => document.getElementById(id);

  function clear() {
    lookupVersion++;
    checkingAvailability = false;
    availabilityChecked = false;

    savedQuote = null;
    prepared = null;

    section.hidden = true;
    review.hidden = true;
    success.hidden = true;

    feedback.textContent = "";
    confirm.checked = false;
    submit.disabled = true;
  }

  function status(message, error = false) {
    feedback.textContent = message;
    feedback.className =
      `feedback ${error ? "error" : "success"}`;
  }

  function label(parent, name, value) {
    const row = document.createElement("div");
    row.className = "quote-line";

    const a = document.createElement("span");
    a.textContent = name;

    const b = document.createElement("strong");
    b.textContent = value;

    row.append(a, b);
    parent.append(row);
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }

    const date = new Date(`${value}T12:00:00Z`);

    return (
      !Number.isNaN(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
    );
  }

  function preparedData() {
    if (!savedQuote || !ScrubadoAPI.isSignedIn()) {
      throw Error("Sign in and save a new quote first.");
    }

    if (
      new Date(savedQuote.expires_at).getTime() <= Date.now()
    ) {
      throw Error(
        "This quote expired. Save a new quote before requesting a booking."
      );
    }

    const fd = new FormData(form);

    // Scrubado Phase 1 - Rhode Island.
    const body = {
      quote_id: savedQuote.quote_id,
      scheduled_date: String(
        fd.get("scheduled_date") || ""
      ),
      start_time: String(
        fd.get("start_time") || ""
      ),
      address_line1: String(
        fd.get("address_line1") || ""
      ).trim(),
      address_line2: String(
        fd.get("address_line2") || ""
      ).trim(),
      city: String(
        fd.get("city") || ""
      ).trim(),
      state: "RI",
      postal_code: String(
        fd.get("postal_code") || ""
      ).trim(),
      customer_notes: String(
        fd.get("customer_notes") || ""
      ).trim()
    };

    if (
      body.postal_code !== savedQuote.postal_code ||
      !window.ScrubadoCoverage(body.postal_code)
    ) {
      throw Error("Address ZIP must match the saved quote.");
    }

    if (
      !validDate(body.scheduled_date) ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(body.start_time)
    ) {
      throw Error("Enter a valid date and time.");
    }

    if (
      !body.address_line1 ||
      body.address_line1.length > 200 ||
      !body.city ||
      body.city.length > 100 ||
      body.address_line2.length > 200 ||
      body.customer_notes.length > 2000
    ) {
      throw Error("Please review the address and optional notes.");
    }

    // Scheduling validity is enforced by the server
    // in America/New_York.
    // Browser timezone must not override the server check.

    return body;
  }

  window.addEventListener(
    "scrubado:quote-cleared",
    clear
  );

  window.addEventListener(
    "scrubado:session",
    clear
  );

  window.addEventListener(
    "scrubado:quote-saved",
    (event) => {
      clear();

      const value = event.detail;

      if (
        !value?.quote_id ||
        !value?.expires_at ||
        !window.ScrubadoCoverage(value.postal_code)
      ) {
        return;
      }

      savedQuote = value;

      form.reset();

      $("booking-zip").value = value.postal_code;

      section.hidden = false;

      $("booking-quote-summary").textContent =
        `Saved quote ${value.quote_id} · ${
          (value.customer_total_cents / 100).toLocaleString(
            "en-US",
            {
              style: "currency",
              currency: "USD"
            }
          )
        } · Expires ${
          new Date(value.expires_at).toLocaleString()
        }`;

      // Requests can be reviewed and submitted in
      // production once enabled server-side.

      $("booking-dev-controls").hidden = false;
      $("booking-prod-note").hidden = true;

      if (!local) {
        submit.textContent = "Submit Booking Request";

        const acknowledgment = confirm.closest("label");

        if (acknowledgment) {
          acknowledgment.replaceChildren(
            confirm,
            document.createTextNode(
              " I understand this is an unconfirmed request; no cleaner is assigned, no time is reserved, and no payment will be taken."
            )
          );
        }

        const heading = review.querySelector("h2, h3");

        if (heading) {
          heading.textContent =
            "Review your cleaning request";
        }
      }

      // If a quote is invalid by the time the user
      // schedules, the server rejects it.
    }
  );

  form.addEventListener("input", () => {
    lookupVersion++;

    checkingAvailability = false;
    availabilityChecked = false;

    prepared = null;

    review.hidden = true;
    confirm.checked = false;
    submit.disabled = true;
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    const requestVersion = ++lookupVersion;

    checkingAvailability = false;
    availabilityChecked = false;

    prepared = null;

    review.hidden = true;
    success.hidden = true;

    confirm.checked = false;
    submit.disabled = true;

    try {
      const request = preparedData();

      prepared = request;

      const details = $("booking-review-details");

      details.replaceChildren();

      label(details, "Quote", request.quote_id);

      label(
        details,
        "Address",
        [
          request.address_line1,
          request.address_line2,
          request.city,
          request.state,
          request.postal_code
        ].filter(Boolean).join(", ")
      );

      label(
        details,
        "Requested start (Eastern)",
        `${request.scheduled_date} at ${request.start_time}`
      );

      if (request.customer_notes) {
        label(
          details,
          "Notes",
          request.customer_notes
        );
      }

      review.hidden = false;
      checkingAvailability = true;

      status("Checking cleaner availability…");

      review.scrollIntoView({
        behavior: "smooth",
        block: "nearest"
      });

      const availability =
        await ScrubadoAPI.checkAvailability({
          quote_id: request.quote_id,
          scheduled_date: request.scheduled_date,
          start_time: request.start_time
        });

      // Discard stale results if the form, quote,
      // or session changed mid-request.

      if (requestVersion !== lookupVersion) {
        return;
      }

      if (
        availability.status !== "ok" ||
        availability.read_only !== true ||
        !Array.isArray(availability.available_cleaners)
      ) {
        throw Error(
          "Unexpected availability response. Please try again."
        );
      }

      label(
        details,
        "Estimated duration",
        `${availability.estimated_minutes} minutes`
      );

      label(
        details,
        "Scheduled end (Eastern)",
        availability.end_time
      );

      label(
        details,
        "Cleaners required",
        String(availability.required_crew_size)
      );

      label(
        details,
        "Eligible cleaners found",
        String(availability.available_count)
      );

      label(
        details,
        "Availability",
        availability.crew_available
          ? "Matching crew found (not reserved)"
          : "No complete matching crew found"
      );

      if (availability.truncated) {
        label(
          details,
          "Results",
          "Showing at most 100 eligible cleaners"
        );
      }

      availabilityChecked = true;

      status(
        availability.crew_available
          ? "Matching cleaners found. You may submit an unconfirmed request; no time has been reserved."
          : "No matching crew found. You may still submit an unconfirmed request for admin review; no appointment is guaranteed."
      );

    } catch (err) {
      if (requestVersion !== lookupVersion) {
        return;
      }

      status(
        err.message ||
        "Availability check failed. Please try again.",
        true
      );

    } finally {
      if (requestVersion === lookupVersion) {
        checkingAvailability = false;
      }
    }
  });

  confirm.addEventListener("change", () => {
    submit.disabled =
      !confirm.checked ||
      !prepared ||
      !availabilityChecked ||
      working ||
      checkingAvailability;
  });

  submit.addEventListener("click", async () => {
    if (
      !confirm.checked ||
      !prepared ||
      !availabilityChecked ||
      working ||
      checkingAvailability
    ) {
      return;
    }

    working = true;
    submit.disabled = true;
    submit.textContent = "Submitting request…";

    try {
      // Re-read and compare the exact reviewed
      // payload before submission.

      const current = preparedData();

      if (
        JSON.stringify(current) !== JSON.stringify(prepared)
      ) {
        throw Error(
          "Your details changed. Review the request again."
        );
      }

      const data = await ScrubadoAPI.createBooking(
        local
          ? current
          : {
              ...current,
              acknowledged_unconfirmed: true
            }
      );

      if (
        data?.status !== "created" ||
        !data?.booking?.id
      ) {
        throw Error("Unexpected booking response.");
      }

      success.replaceChildren();

      const h = document.createElement("h3");

      h.textContent = local
        ? "Development booking request created"
        : "Booking request received — awaiting review";

      const p = document.createElement("p");

      p.textContent =
        `Booking ID: ${data.booking.id} · Status: ${data.booking.status}. No cleaner assigned and no payment charged.`;

      const note = document.createElement("p");

      note.className = "note";

      note.textContent =
        data.disclaimer ||
        "Development-only booking; verification pending.";

      success.append(h, p, note);

      success.hidden = false;
      review.hidden = true;

      savedQuote = null;
      prepared = null;

      status(
        local
          ? "Local test booking saved. Your quote is now used."
          : "Booking request received. Your appointment is not yet confirmed."
      );

    } catch (err) {
      status(
        err.message || "Booking request failed.",
        true
      );

    } finally {
      working = false;

      submit.textContent = local
        ? "Submit LOCAL test request"
        : "Submit Booking Request";

      submit.disabled = true;
      confirm.checked = false;
    }
  });
})();
