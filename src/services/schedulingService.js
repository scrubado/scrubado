"use strict";

const { estimateJob, scheduledEnd } = require("./durationService");

/**
 * Read-only cleaner matching.
 * No booking, assignment, hold, or payment is created.
 */
async function findAvailableCleaners(db, quote, date, startTime) {
  const schedule = estimateJob(quote);
  const endTime = scheduledEnd(startTime, schedule.estimated_minutes);

  const result = await db.query(`
    SELECT
      cp.id AS cleaner_profile_id,
      u.first_name,
      u.last_name
    FROM cleaner_profiles cp
    JOIN users u ON u.id = cp.user_id
    WHERE u.role = 'cleaner'
      AND u.status = 'active'
      AND cp.is_verified = true
      AND cp.accepts_new_jobs = true

      AND EXISTS (
        SELECT 1
        FROM cleaner_availability av
        WHERE av.cleaner_id = cp.id
          AND av.is_available = true
          AND av.available_date = $1::date
          AND av.start_time <= $2::time
          AND av.end_time >= $3::time
      )

      AND NOT EXISTS (
        SELECT 1
        FROM bookings b
        LEFT JOIN booking_cleaners bc
          ON bc.booking_id = b.id
          AND bc.cleaner_id = cp.id
          AND bc.assignment_status = 'assigned'
        WHERE b.scheduled_date = $1::date
          AND b.status IN (
            'requested', 'accepted', 'confirmed', 'in_progress'
          )
          AND b.start_time < $3::time
          AND b.end_time > $2::time
          AND (
            bc.id IS NOT NULL
            OR b.cleaner_id = cp.id
          )
      )
    ORDER BY u.last_name, u.first_name, cp.id
    LIMIT 101
  `, [date, startTime, endTime]);

  // A capped result is not proof that all eligible cleaners were found.
  const truncated = result.rows.length > 100;
  const cleaners = result.rows.slice(0, 100);

  return {
    scheduled_date: date,
    start_time: startTime,
    end_time: endTime,
    estimated_minutes: schedule.estimated_minutes,
    required_crew_size: schedule.required_crew_size,
    available_cleaners: cleaners,
    available_count: cleaners.length,
    truncated,
    crew_available:
      cleaners.length >= schedule.required_crew_size,
    read_only: true
  };
}

module.exports = { findAvailableCleaners };
