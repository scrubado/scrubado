
"use strict";

// Scrubado Phase 1 - Rhode Island.
// ZIP screening is preliminary and requires
// full address verification before confirmation.

const SERVICE_STATE = "RI";

const SERVICE_AREAS = Object.freeze({
  Providence: Object.freeze([
    "02903",
    "02904",
    "02905",
    "02906",
    "02907",
    "02908",
    "02909",
    "02912"
  ]),

  Cranston: Object.freeze([
    "02905",
    "02907",
    "02910",
    "02920",
    "02921"
  ]),

  Johnston: Object.freeze([
    "02919"
  ]),

  Warwick: Object.freeze([
    "02886",
    "02888",
    "02889"
  ]),

  Lincoln: Object.freeze([
    "02802",
    "02838",
    "02865"
  ]),

  Cumberland: Object.freeze([
    "02864"
  ]),

  Pawtucket: Object.freeze([
    "02860",
    "02861"
  ])
});

const ALLOWED_CITIES = Object.freeze(
  Object.keys(SERVICE_AREAS)
);

const ALLOWED_ZIPS = Object.freeze(
  [...new Set(Object.values(SERVICE_AREAS).flat())].sort()
);

const ZIP_SET = new Set(ALLOWED_ZIPS);

function isServedAddress(state, postalCode) {
  return (
    state === SERVICE_STATE &&
    typeof postalCode === "string" &&
    ZIP_SET.has(postalCode)
  );
}

module.exports = {
  SERVICE_STATE,
  SERVICE_AREAS,
  ALLOWED_CITIES,
  ALLOWED_ZIPS,
  isServedAddress
};
