import ConsultationAvailability from "../model/consultationAvailability.model.js";
import { getDateKey, isValidTimeZone } from "./programCalendar.js";

export const DEFAULT_AVAILABLE_DAYS = [0, 1, 2, 3, 4, 5, 6];

export const getConsultationAvailability = async () => {
  const availability = await ConsultationAvailability.findOneAndUpdate(
    { key: "global" },
    { $setOnInsert: { availableDays: DEFAULT_AVAILABLE_DAYS } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  ).lean();
  return availability;
};

export const validateConsultationDay = async ({ requestedDateTime, requestedDate, timeZone }) => {
  if (!requestedDateTime || !requestedDate || !/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) {
    return { valid: false, message: "Please select a valid consultation date." };
  }
  if (!timeZone || !isValidTimeZone(timeZone)) {
    return { valid: false, message: "Please select your consultation time zone again." };
  }
  const appointment = new Date(requestedDateTime);
  if (Number.isNaN(appointment.getTime())) {
    return { valid: false, message: "Please select a valid consultation time." };
  }
  if (getDateKey(appointment, timeZone) !== requestedDate) {
    return { valid: false, message: "The selected consultation date does not match the appointment time." };
  }

  const [year, month, day] = requestedDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return { valid: false, message: "Please select a valid consultation date." };
  }

  const availability = await getConsultationAvailability();
  if ((availability.unavailableDates || []).includes(requestedDate)) {
    return { valid: false, message: "The doctor is not available on the selected date. Please choose another date." };
  }
  if (!availability.availableDays.includes(date.getUTCDay())) {
    return { valid: false, message: "The doctor is not available on the selected day. Please choose another date." };
  }
  return { valid: true };
};
