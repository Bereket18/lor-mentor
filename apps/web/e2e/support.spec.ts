import { test, expect, type Page } from "@playwright/test";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  PAYMENT_TICKET_SUBJECT,
  STUDENT_EMAIL,
  STUDENT_PASSWORD,
  SUPPORT_ENABLED,
  signIn,
} from "./support-helpers";

/**
 * Support centre UI tests against the seeded fixture database.
 *
 * Prereqs:
 *   - API on :4000 against a disposable database seeded with
 *     `npm run seed:support-fixtures` (apps/api), and the web app on :3000;
 *   - enable with:  E2E_RUN_SUPPORT=1 npm run e2e -- support
 *
 * The fixture accounts are printed by the seeder. Override with
 * E2E_SUPPORT_STUDENT_EMAIL / PASSWORD and E2E_SUPPORT_ADMIN_EMAIL / PASSWORD.
 *
 * What these tests prove that the unit suites cannot:
 *   - a real multipart upload of a browser-selected image survives the API's
 *     magic-byte check, sharp re-encode and authenticated thumbnail fetch;
 *   - the student thread never renders internal notes, even though the same
 *     ticket has one and the admin thread does render it.
 */
const INTERNAL_NOTE_SNIPPET = "Checked the CBE statement";

/** A 1×1 PNG; small enough to upload, real enough to pass the magic-byte check. */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test.skip(
  !SUPPORT_ENABLED,
  "Set E2E_RUN_SUPPORT=1 and seed the support fixtures (npm run seed:support-fixtures) to enable these tests.",
);

test.beforeEach(() => {
  test.setTimeout(120_000);
});

async function openPaymentTicketAsStudent(page: Page) {
  await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
  await page.goto("/support/tickets", { waitUntil: "networkidle" });
  await page
    .getByRole("link", { name: new RegExp(PAYMENT_TICKET_SUBJECT, "i") })
    .click();
  // A dev server compiles the dynamic route on first visit.
  await expect(page).toHaveURL(/\/support\/tickets\/[^/]+$/, {
    timeout: 45_000,
  });
  await expect(
    page.getByRole("heading", { name: PAYMENT_TICKET_SUBJECT }),
  ).toBeVisible({ timeout: 20_000 });
}

test.describe("student help centre", () => {
  test("the thread shows the staff reply but never the internal note", async ({
    page,
  }) => {
    await openPaymentTicketAsStudent(page);

    // The conversation the student is meant to see is there.
    await expect(
      page.getByText(/We have your transfer in the review queue/i),
    ).toBeVisible();
    // The seeded attachment renders through the authenticated endpoint.
    await expect(
      page.getByRole("button", { name: /open attachment 1/i }).first(),
    ).toBeVisible();

    // The staff-only note exists on this ticket (the admin test below proves
    // it), but neither its tab nor its body may appear for a student.
    await expect(
      page.getByRole("tab", { name: /internal notes/i }),
    ).toHaveCount(0);
    await expect(page.getByText(/internal notes/i)).toHaveCount(0);
    await expect(page.getByText(INTERNAL_NOTE_SNIPPET)).toHaveCount(0);
    await expect(page.getByText(/visible only to administrators/i)).toHaveCount(
      0,
    );
  });

  test("the admin inbox is out of reach for a student", async ({ page }) => {
    await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
    await page.goto("/admin/support", { waitUntil: "networkidle" });
    await expect(page).not.toHaveURL(/\/admin\/support/);
  });

  test("a browser-selected PNG uploads and renders as an attachment", async ({
    page,
  }) => {
    await openPaymentTicketAsStudent(page);

    // The reply below adds a message, so earlier runs leave extra thumbnails.
    const thumbnails = page.getByRole("button", {
      name: /open attachment \d+/i,
    });
    await expect(thumbnails.first()).toBeVisible();
    const before = await thumbnails.count();

    await page.locator('input[type="file"]').setInputFiles({
      name: "screenshot.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });

    // Client-side preview and a removable chip, sized for touch. The preview
    // must actually decode: naturalWidth stays 0 if the object URL was revoked
    // (the StrictMode bug), so this is the assertion that catches it.
    const preview = page.getByAltText("Preview of screenshot.png");
    await expect(preview).toBeVisible();
    await expect
      .poll(
        async () =>
          preview.evaluate((img: HTMLImageElement) => img.naturalWidth),
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await expect(
      page.getByRole("button", { name: "Remove screenshot.png" }),
    ).toBeVisible();
    await expect(page.getByText(/2 of 3 slots left/i)).toBeVisible();

    await page
      .getByLabel("Message")
      .fill("Attaching the bank screenshot you asked for.");
    await page.getByRole("button", { name: "Send reply" }).click();

    await expect(page.getByText(/Reply sent\./i)).toBeVisible({
      timeout: 20_000,
    });
    // The server re-encoded the image and the second thumbnail came back from
    // the authenticated blob endpoint, so the whole pipeline worked.
    await expect(thumbnails).toHaveCount(before + 1, { timeout: 20_000 });
    await expect(
      page.getByText(/Attaching the bank screenshot/i).first(),
    ).toBeVisible();
  });
});

test.describe("staff support inbox", () => {
  test("the admin thread shows the internal note and tabs are keyboard operable", async ({
    page,
  }) => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin/support", { waitUntil: "networkidle" });

    await page
      .getByRole("link", { name: new RegExp(PAYMENT_TICKET_SUBJECT, "i") })
      .first()
      .click();
    await expect(page).toHaveURL(/\/admin\/support\/[^/]+$/, {
      timeout: 45_000,
    });

    // The positive control for the student test: the note is here.
    const notesTab = page.getByRole("tab", { name: /internal notes/i });
    await expect(notesTab).toBeVisible();

    // Arrow keys move between tabs, as the ARIA tab pattern requires.
    const conversationTab = page.getByRole("tab", { name: /conversation/i });
    await conversationTab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(notesTab).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowLeft");
    await expect(conversationTab).toHaveAttribute("aria-selected", "true");

    // The reply composer carries the canned-reply picker beside Send.
    await expect(
      page.getByRole("combobox", { name: /insert a canned reply/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /send to student/i }),
    ).toBeVisible();

    await notesTab.click();
    await expect(page.getByText(INTERNAL_NOTE_SNIPPET)).toBeVisible();

    // The composer itself says who can see it, so a note cannot be mistaken
    // for a reply to the student.
    await expect(
      page.getByText(/Internal\. The student will not see this\./i),
    ).toBeVisible();

    // The student's phone is masked until an audited Reveal.
    await expect(page.getByText(/Phone number hidden/i)).toBeAttached();
    await expect(page.getByRole("link", { name: "+251911000111" })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: /^reveal$/i }).click();
    await expect(
      page.getByRole("link", { name: "+251911000111" }),
    ).toBeVisible();
    await expect(page.getByText(/revealed/i).first()).toBeVisible();

    // The first staff reply is stamped once and shown in the panel.
    const firstReply = page
      .getByText("First reply", { exact: true })
      .locator("..");
    await expect(firstReply).not.toContainText(/not answered yet/i);
    await expect(firstReply.locator("time")).toHaveAttribute(
      "title",
      /\d{2}:\d{2}/,
    );

    // "Open payment queue" carries the specific payment, and the payments
    // list highlights that row instead of dropping the admin at the top.
    const paymentLink = page.getByRole("link", {
      name: /open payment queue/i,
    });
    await expect(paymentLink).toHaveAttribute(
      "href",
      /\/admin\/payments\?payment=/,
    );
    const href = await paymentLink.getAttribute("href");
    const paymentId = new URL(href!, "http://localhost").searchParams.get(
      "payment",
    );
    expect(paymentId).toBeTruthy();
    await paymentLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/admin/payments\\?payment=${paymentId}`),
    );
    await expect(page.locator(`#payment-${paymentId}`)).toHaveAttribute(
      "style",
      /background/,
      { timeout: 20_000 },
    );
  });
});

test.describe("new ticket form", () => {
  test("starts without a topic, offers an earlier-ticket picker and hides it for a payment", async ({
    page,
  }) => {
    await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
    await page.goto("/support/new", { waitUntil: "networkidle" });
    await expect(page.locator("#ticket-subject")).toBeVisible({
      timeout: 45_000,
    });

    // No preselected topic: the topic cards are offered, none is chosen, and
    // the form will not send until one is.
    const topics = page.getByRole("group", { name: "Topic" });
    await expect(topics).toBeVisible();
    await expect(topics.getByRole("button", { pressed: true })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /send ticket/i }),
    ).toBeDisabled();

    // The old free-text reference box is gone; the student picks one of their
    // own earlier tickets instead.
    await expect(page.getByLabel(/reference/i)).toHaveCount(0);

    // Choosing a topic that is not about money reveals the earlier-ticket
    // picker.
    await topics.getByRole("button", { name: /account or sign-in/i }).click();
    const related = page.getByRole("combobox", { name: "Related ticket" });
    await expect(related).toBeVisible();
    await related.click();
    await expect(
      page.getByRole("option", { name: /T-\d{6}/ }).first(),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    // One link, not two: choosing a payment topic replaces the earlier-ticket
    // picker rather than asking for both.
    await topics.getByRole("button", { name: /payment or receipt/i }).click();
    await expect(
      page.getByRole("combobox", { name: "Related ticket" }),
    ).toHaveCount(0);
    const payment = page.getByRole("combobox", { name: "Related payment" });
    await expect(payment).toBeVisible();
    await payment.click();
    await page
      .getByRole("option")
      .filter({ hasNotText: /no payment/i })
      .first()
      .click();
    await expect(page.getByText(/Linked to /)).toBeVisible();
  });

  test("confirms the ticket after it is sent instead of redirecting", async ({
    page,
  }) => {
    await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);

    // The confirmation screen is the point of this test, so the create call is
    // answered locally. The seeded student already holds the maximum number of
    // open tickets, so a real create would be refused; stubbing the response
    // lets the screen be exercised without changing the fixture database.
    await page.route("**/api/v1/support/tickets*", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({
          id: "stub-ticket-id",
          ticketNumber: "T-000999",
          subject: "A question about my studies",
          category: "OTHER",
          status: "OPEN",
          messages: [],
        }),
      });
    });

    await page.goto("/support/new", { waitUntil: "networkidle" });
    await expect(page.locator("#ticket-subject")).toBeVisible({
      timeout: 45_000,
    });

    await page
      .getByRole("group", { name: "Topic" })
      .getByRole("button", { name: /something else/i })
      .click();
    await page.locator("#ticket-subject").fill("A question about my studies");
    await page
      .locator("#ticket-body")
      .fill("I would like to ask about my study plan for this term.");

    await page.getByRole("button", { name: /send ticket/i }).click();

    // A confirmation screen, not a jump into the thread: the student sees the
    // number and can open it deliberately.
    await expect(
      page.getByRole("heading", { name: /ticket sent/i }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/T-000999/)).toBeVisible();
    await expect(page).toHaveURL(/\/support\/new$/);
    await expect(
      page.getByRole("link", { name: /open the ticket/i }),
    ).toBeVisible();
  });

  test("the password and card warning appears once", async ({ page }) => {
    await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
    await page.goto("/support/new", { waitUntil: "networkidle" });
    await expect(page.locator("#ticket-subject")).toBeVisible({
      timeout: 45_000,
    });
    await expect(
      page.getByText(/never include your password or full card number/i),
    ).toHaveCount(1);
  });
});

test.describe("staff queue", () => {
  test("puts tickets that need an answer first, oldest first, with the wait on every row", async ({
    page,
  }) => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin/support", { waitUntil: "networkidle" });

    const queue = page.getByRole("region", { name: "Ticket queue" });
    const rows = queue.getByRole("listitem");
    await expect(rows.first()).toContainText(
      /wrong receipt attached to my last payment/i,
      { timeout: 45_000 },
    );
    await expect(rows.nth(1)).toContainText(
      /transfer is still marked pending/i,
    );

    // Both are OPEN, so both say how long the student has waited; the older
    // one comes first. (The exact age is unit-tested; a reply from another
    // test can move the younger ticket's clock, so only the label is checked.)
    await expect(rows.first()).toContainText(/waiting \d/i);
    await expect(rows.nth(1)).toContainText(/waiting /i);

    // The awaiting-student ticket reads from the college's side of the clock.
    await expect(rows.nth(2)).toContainText(/with student /i);
  });

  test("shows a live count on every status tab and a one-line preview", async ({
    page,
  }) => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin/support", { waitUntil: "networkidle" });
    const queue = page.getByRole("region", { name: "Ticket queue" });
    await expect(queue.getByRole("listitem").first()).toBeVisible({
      timeout: 45_000,
    });

    // The seeded fixtures hold five tickets: two open, one awaiting the
    // student, one resolved and one closed. The tabs carry the totals so the
    // shape of the queue is visible without opening a filter.
    const tabs = page.getByRole("group", { name: "Filter by status" });
    await expect(tabs.getByRole("button", { name: /^all/i })).toContainText(
      "5",
    );
    await expect(
      tabs.getByRole("button", { name: /needs an answer/i }),
    ).toContainText("2");
    await expect(
      tabs.getByRole("button", { name: /waiting for student/i }),
    ).toContainText("1");
    await expect(
      tabs.getByRole("button", { name: /^resolved/i }),
    ).toContainText("1");
    await expect(tabs.getByRole("button", { name: /^closed/i })).toContainText(
      "1",
    );

    // Each row previews the latest message in one line. The awaiting-student
    // ticket's newest message is a staff reply, so it is marked "You:"; that
    // ticket is left alone by every other test, so the preview is stable.
    const anatomyRow = queue
      .getByRole("listitem")
      .filter({ hasText: /anatomy model does not load/i });
    await expect(anatomyRow).toContainText(/You:/);
    await expect(anatomyRow).toContainText(/clear site data/i);

    // The wrong-receipt row's newest message is the student's own words, and
    // it has no assignee.
    const receiptRow = queue
      .getByRole("listitem")
      .filter({ hasText: /wrong receipt attached/i });
    await expect(receiptRow).toContainText(/cousin's receipt by mistake/i);
    await expect(receiptRow).toContainText(/unassigned/i);

    // The assignee is shown with an avatar; the seeded admin took the payment
    // ticket.
    const paymentRow = queue
      .getByRole("listitem")
      .filter({ hasText: /transfer is still marked pending/i });
    await expect(paymentRow).toContainText(/Dawit Tesfaye/);
  });

  test("the Filters popover applies as it changes", async ({ page }) => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin/support", { waitUntil: "networkidle" });
    const queue = page.getByRole("region", { name: "Ticket queue" });
    await expect(queue.getByRole("listitem").first()).toBeVisible({
      timeout: 45_000,
    });

    await page.getByRole("button", { name: /^filters/i }).click();
    await expect(page.getByText(/changes apply immediately/i)).toBeVisible();

    // Picking a category narrows the list at once: no Apply to forget.
    await page.getByRole("combobox", { name: "Filter by category" }).click();
    await page.getByRole("option", { name: "Course or materials" }).click();

    await expect(queue.getByRole("listitem")).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(queue.getByRole("listitem").first()).toContainText(
      /pharmacology slides/i,
    );
    // The trigger reports how many filters are live.
    await expect(page.getByRole("button", { name: /^filters/i })).toContainText(
      "1",
    );
  });

  test("filters apply on change and there is no Apply button", async ({
    page,
  }) => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin/support", { waitUntil: "networkidle" });
    const queue = page.getByRole("region", { name: "Ticket queue" });
    await expect(queue.getByRole("listitem").first()).toBeVisible({
      timeout: 45_000,
    });

    await expect(page.getByRole("button", { name: /^apply/i })).toHaveCount(0);

    // Typing is the filter: no second click, no submit.
    await page.locator("#admin-support-search").fill("password reset");
    const rows = queue.getByRole("listitem");
    await expect(rows).toHaveCount(1, { timeout: 15_000 });
    await expect(rows.first()).toContainText(
      /password reset email never arrives/i,
    );
  });

  test("admins have one support entry point and the help icon opens it", async ({
    page,
  }) => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin", { waitUntil: "networkidle" });

    // Exactly one support entry in the sidebar, and no student help-centre
    // link competing with it.
    await expect(page.locator('aside a[href="/admin/support"]')).toHaveCount(1);
    await expect(page.locator('aside a[href="/support"]')).toHaveCount(0);

    // The top-bar question mark is a direct link to the inbox, not a menu.
    const topbarHelp = page.locator('header a[aria-label="Support inbox"]');
    await expect(topbarHelp).toHaveCount(1);
    await topbarHelp.click();
    await expect(page).toHaveURL(/\/admin\/support$/, { timeout: 20_000 });
    await expect(
      page.getByRole("main").getByRole("heading", { name: "Support inbox" }),
    ).toBeVisible();
  });
});

test.describe("resolved ticket lifecycle", () => {
  /**
   * The whole path the bug report described, through the real UI:
   * resolve, hard refresh, list + counts + thread agree, a later staff reply
   * leaves it resolved, then a student reply reopens it.
   *
   * It ends with the payment ticket OPEN again, so the queue counts return to
   * their seeded shape. Run it with --workers=1: it mutates a shared fixture.
   */
  test("a resolved ticket stays resolved after a staff reply and reopens on the student reply", async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);

    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    await page.goto("/admin/support", { waitUntil: "networkidle" });

    const queue = page.getByRole("region", { name: "Ticket queue" });
    const row = queue
      .getByRole("listitem")
      .filter({ hasText: new RegExp(PAYMENT_TICKET_SUBJECT, "i") });
    await expect(row).toBeVisible({ timeout: 45_000 });

    const tabs = page.getByRole("group", { name: "Filter by status" });
    const openTab = tabs.getByRole("button", { name: /needs an answer/i });
    const resolvedTab = tabs.getByRole("button", { name: /^resolved/i });
    const tabCount = async (tab: typeof openTab) =>
      Number((await tab.innerText()).match(/\d+/)?.[0]);
    const openBefore = await tabCount(openTab);
    const resolvedBefore = await tabCount(resolvedTab);

    await row.getByRole("link").first().click();
    await expect(page).toHaveURL(/\/admin\/support\/[^/]+$/, {
      timeout: 45_000,
    });

    const status = page.getByRole("combobox", { name: "Ticket status" });
    await expect(status).toBeVisible({ timeout: 20_000 });
    await status.click();
    await page.getByRole("option", { name: "Resolved", exact: true }).click();
    await expect(page.getByText(/Ticket status updated/i)).toBeVisible({
      timeout: 20_000,
    });
    await expect(status).toContainText("Resolved");

    const adminTicketUrl = page.url();

    // Hard refresh: the thread must still read Resolved.
    await page.reload({ waitUntil: "networkidle" });
    await expect(
      page.getByRole("combobox", { name: "Ticket status" }),
    ).toContainText("Resolved", { timeout: 20_000 });

    // The list and the counts must agree with the thread.
    await page.goto("/admin/support", { waitUntil: "networkidle" });
    await expect(row).toContainText("Resolved", { timeout: 45_000 });
    await expect
      .poll(() => tabCount(openTab), { timeout: 20_000 })
      .toBe(openBefore - 1);
    await expect
      .poll(() => tabCount(resolvedTab), { timeout: 20_000 })
      .toBe(resolvedBefore + 1);

    // A staff reply after Resolved must not change it.
    await page.goto(adminTicketUrl, { waitUntil: "networkidle" });
    await page
      .getByLabel("Message")
      .fill("Following up after resolving; no action needed.");
    await page.getByRole("button", { name: /send to student/i }).click();
    await expect(page.getByText(/Reply sent to the student/i)).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByRole("combobox", { name: "Ticket status" }),
    ).toContainText("Resolved");

    // The student sees Resolved, and a reply reopens it.
    const studentContext = await browser.newContext();
    const studentPage = await studentContext.newPage();
    const studentPath = adminTicketUrl.replace(
      "/admin/support/",
      "/support/tickets/",
    );
    try {
      await signIn(studentPage, STUDENT_EMAIL, STUDENT_PASSWORD);
      await studentPage.goto(studentPath, { waitUntil: "networkidle" });
      await expect(
        studentPage.getByText("Resolved", { exact: true }).first(),
      ).toBeVisible({ timeout: 45_000 });
      await expect(
        studentPage.getByRole("heading", { name: "Reply to reopen" }),
      ).toBeVisible();

      await studentPage
        .getByLabel("Message")
        .fill("Thanks - one more question about this.");
      await studentPage.getByRole("button", { name: /send reply/i }).click();
      await expect(studentPage.getByText(/Reply sent\./i)).toBeVisible({
        timeout: 20_000,
      });
      await expect(
        studentPage
          .getByText("Waiting for the college", { exact: true })
          .first(),
      ).toBeVisible({ timeout: 20_000 });
    } finally {
      await studentContext.close();
    }

    // Back on the admin side the reopened ticket needs an answer again, and
    // the counts are back to where they started.
    await page.goto("/admin/support", { waitUntil: "networkidle" });
    await expect(row).toContainText("Needs an answer", { timeout: 45_000 });
    await expect
      .poll(() => tabCount(openTab), { timeout: 20_000 })
      .toBe(openBefore);
    await expect
      .poll(() => tabCount(resolvedTab), { timeout: 20_000 })
      .toBe(resolvedBefore);
  });
});
