
"use strict";

/**
 * Scrubado Cleaner Recruitment Portal
 * public/apply/apply.js
 */

// DOM references

const form = document.getElementById("cleanerApplication");
const headshot = document.getElementById("headshot");
const preview = document.getElementById("headshotPreview");
const headshotError = document.getElementById("headshotError");

const resume = document.getElementById("resume");
const resumeError = document.getElementById("resumeError");
const workHistory = document.getElementById("workHistory");

const formStatus = document.getElementById("formStatus");
const submitButton = document.getElementById("submitButton");
const currentYear = document.getElementById("currentYear");

const brandImage = document.querySelector(".brand-img");
const brandWord = document.querySelector(".brand-word");

// Configuration

const CONFIG = Object.freeze({
    maxFileSize: 5 * 1024 * 1024,
    submissionsEnabled: false,
    allowedImageTypes: Object.freeze([
        "image/jpeg",
        "image/png",
        "image/webp"
    ]),
    allowedResumeExtensions: Object.freeze([
        "pdf",
        "docx"
    ])
});

let previewUrl = null;

// Copyright year

if (currentYear) {
    currentYear.textContent = new Date().getFullYear();
}

// Logo fallback

function showBrandFallback() {
    if (brandImage) {
        brandImage.style.display = "none";
    }

    if (brandWord) {
        brandWord.style.display = "inline";
    }
}

if (brandImage) {
    brandImage.addEventListener("error", showBrandFallback);

    if (brandImage.complete && brandImage.naturalWidth === 0) {
        showBrandFallback();
    }
}

// Headshot preview

function clearHeadshotPreview() {
    preview.onload = null;
    preview.onerror = null;

    if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        previewUrl = null;
    }

    preview.removeAttribute("src");
    preview.style.display = "none";
}

function rejectHeadshot(message) {
    headshot.value = "";
    headshot.setCustomValidity(message);
    headshotError.textContent = message;

    clearHeadshotPreview();
}

function validateHeadshot() {
    clearHeadshotPreview();

    headshotError.textContent = "";
    headshot.setCustomValidity("");

    const file = headshot.files[0];

    if (!file) {
        return false;
    }

    if (!CONFIG.allowedImageTypes.includes(file.type)) {
        rejectHeadshot(
            "Please upload a JPG, PNG or WebP image."
        );

        return false;
    }

    if (
        file.size === 0 ||
        file.size > CONFIG.maxFileSize
    ) {
        rejectHeadshot(
            "Your headshot must be a nonempty image no larger than 5 MB."
        );

        return false;
    }

    previewUrl = URL.createObjectURL(file);

    preview.onload = function () {
        preview.style.display = "block";
    };

    preview.onerror = function () {
        rejectHeadshot(
            "This image could not be opened. Please select another."
        );
    };

    preview.src = previewUrl;

    return true;
}

headshot.addEventListener("change", validateHeadshot);

// Work history validation

function validateWorkHistory() {
    const hasResume =
        resume.files.length > 0 &&
        resume.validity.valid;

    workHistory.required = !hasResume;

    if (!hasResume && !workHistory.value.trim()) {
        workHistory.setCustomValidity(
            "Enter your work history or upload a résumé."
        );

        return false;
    }

    workHistory.setCustomValidity("");

    return true;
}

// Optional résumé upload

function validateResume() {
    resumeError.textContent = "";
    resume.setCustomValidity("");

    const file = resume.files[0];

    if (file) {
        const extension = file.name
            .split(".")
            .pop()
            .toLowerCase();

        if (
            !CONFIG.allowedResumeExtensions.includes(extension)
        ) {
            resume.value = "";

            resumeError.textContent =
                "Please upload a PDF or DOCX file.";

        } else if (
            file.size === 0 ||
            file.size > CONFIG.maxFileSize
        ) {
            resume.value = "";

            resumeError.textContent =
                "Your résumé must be nonempty and no larger than 5 MB.";
        }
    }

    return validateWorkHistory();
}

resume.addEventListener("change", validateResume);

workHistory.addEventListener(
    "input",
    validateWorkHistory
);

// Required checkbox groups

function validateCheckboxGroup(name, message) {
    const inputs = Array.from(
        form.querySelectorAll(
            'input[name="' + name + '"]'
        )
    );

    if (inputs.length === 0) {
        return false;
    }

    const hasSelection = inputs.some(
        input => input.checked
    );

    inputs[0].setCustomValidity(
        hasSelection ? "" : message
    );

    return hasSelection;
}

// Rhode Island service areas

function validateServiceAreas() {
    return validateCheckboxGroup(
        "service_areas",
        "Select at least one service area."
    );
}

form.querySelectorAll(
    'input[name="service_areas"]'
).forEach(function (input) {
    input.addEventListener(
        "change",
        validateServiceAreas
    );
});

// Weekly availability

function validateAvailableDays() {
    return validateCheckboxGroup(
        "available_days",
        "Select at least one available day."
    );
}

form.querySelectorAll(
    'input[name="available_days"]'
).forEach(function (input) {
    input.addEventListener(
        "change",
        validateAvailableDays
    );
});

// Application submission
//
// Submission remains blocked until the secure recruitment
// API, database and private upload storage are implemented.
//
// Never report a successful submission without confirmation
// from the backend.

function handleSubmission(event) {
    event.preventDefault();

    formStatus.textContent =
        "Recruitment submissions are not yet enabled.";
}

form.addEventListener(
    "submit",
    handleSubmission
);

// Release temporary image resources

window.addEventListener("pagehide", function (event) {
    if (!event.persisted) {
        clearHeadshotPreview();
    }
});

// Initialize recruitment page

function initializeApplication() {
    validateWorkHistory();
    validateServiceAreas();
    validateAvailableDays();

    submitButton.disabled = true;

    if (!CONFIG.submissionsEnabled) {
        formStatus.textContent =
            "Recruitment submissions are not yet enabled.";
    }
}

initializeApplication();
