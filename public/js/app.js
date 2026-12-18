
"use strict";

(() => {
  // Scrubado Phase 1 - Rhode Island.
  // Keep synchronized with src/services/serviceArea.js.

  const allowed = new Set([
    "02802",
    "02838",
    "02860",
    "02861",
    "02864",
    "02865",
    "02886",
    "02888",
    "02889",
    "02903",
    "02904",
    "02905",
    "02906",
    "02907",
    "02908",
    "02909",
    "02910",
    "02912",
    "02919",
    "02920",
    "02921"
  ]);

  window.ScrubadoCoverage = (zip) => allowed.has(zip);

  const year = document.getElementById("year");

  if (year) {
    year.textContent = new Date().getFullYear();
  }

  const zipForm = document.getElementById("zip-form");

  zipForm.addEventListener("submit", (event) => {
    event.preventDefault();

    const zip = document.getElementById("zip").value.trim();
    const feedback = document.getElementById("zip-feedback");

    feedback.className = "feedback";

    if (!/^\d{5}$/.test(zip)) {
      feedback.textContent = "Enter a valid five-digit ZIP code.";
      feedback.classList.add("error");
      return;
    }

    if (!allowed.has(zip)) {
      feedback.textContent =
        "That ZIP code is not currently within Scrubado's Rhode Island service area.";
      feedback.classList.add("error");
      return;
    }

    feedback.textContent =
      "Preliminary coverage confirmed. Complete the details below to request a quote.";

    feedback.classList.add("success");

    document.getElementById("quote-zip").value = zip;

    document.getElementById("instant-quote").scrollIntoView({
      behavior: "smooth"
    });
  });

  const dialog = document.getElementById("auth-dialog");
  const authForm = document.getElementById("auth-form");
  const authFeedback = document.getElementById("auth-feedback");

  let registering = false;

  function open() {
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  document.getElementById("account-button").addEventListener("click", () => {
    if (ScrubadoAPI.isSignedIn()) {
      ScrubadoAPI.signOut();
    } else {
      open();
    }
  });

  window.ScrubadoOpenLogin = open;

  document.getElementById("auth-close").addEventListener("click", () => {
    dialog.close();
  });

  document.getElementById("auth-switch").addEventListener("click", () => {
    registering = !registering;

    document.getElementById("register-fields").hidden = !registering;
    document.getElementById("auth-first").required = registering;
    document.getElementById("auth-last").required = registering;

    document.getElementById("auth-title").textContent = registering
      ? "Create customer account"
      : "Customer sign in";

    document.getElementById("auth-switch").textContent = registering
      ? "Already have an account? Sign in"
      : "Create an account";

    document.getElementById("auth-submit").textContent = registering
      ? "Register"
      : "Sign in";

    document.getElementById("auth-password").autocomplete = registering
      ? "new-password"
      : "current-password";

    authFeedback.textContent = "";
  });

  window.addEventListener("scrubado:session", () => {
    document.getElementById("auth-status").textContent =
      ScrubadoAPI.isSignedIn()
        ? "Signed in as customer"
        : "Sign in to save a quote";

    document.getElementById("account-button").textContent =
      ScrubadoAPI.isSignedIn()
        ? "Sign out"
        : "Sign in / Register";
  });

  authForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    authFeedback.textContent = "";

    const button = document.getElementById("auth-submit");
    button.disabled = true;

    const email = document.getElementById("auth-email").value.trim();
    const password = document.getElementById("auth-password").value;

    try {
      if (registering) {
        await ScrubadoAPI.register({
          email,
          password,
          first_name: document.getElementById("auth-first").value.trim(),
          last_name: document.getElementById("auth-last").value.trim()
        });
      }

      await ScrubadoAPI.login(email, password);

      authForm.reset();
      dialog.close();

    } catch (err) {
      authFeedback.textContent = err.message;
      authFeedback.className = "feedback error";

    } finally {
      button.disabled = false;
    }
  });
})();
