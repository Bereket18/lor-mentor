import { expect, test } from "@playwright/test";
import { formatDisplayDate, formatDisplayDateTime } from "../src/lib/dates";

/**
 * Every date the student sees is rendered in Addis Ababa time (UTC+3, no DST)
 * so the same instant prints the same day on a UTC API host and a local
 * machine. The message tooltip additionally needs the time of day.
 */
test.describe("display dates", () => {
  test("formats the day in Addis Ababa time, not the host time zone", () => {
    // 22:30 UTC is already the next day in Addis (01:30).
    expect(formatDisplayDate("2026-01-31T22:30:00.000Z")).toBe("01 Feb 2026");
  });

  test("dates alone never print a time", () => {
    expect(formatDisplayDate("2026-01-31T10:05:00.000Z")).toBe("31 Jan 2026");
  });

  test("formats a message instant with the full date and time", () => {
    expect(formatDisplayDateTime("2026-01-31T10:05:00.000Z")).toBe(
      "31 Jan 2026, 13:05",
    );
  });

  test("a missing or invalid value degrades to a dash", () => {
    expect(formatDisplayDate(null)).toBe("—");
    expect(formatDisplayDateTime(undefined)).toBe("—");
    expect(formatDisplayDate("not a date")).toBe("—");
    expect(formatDisplayDateTime("not a date")).toBe("—");
  });
});