import { expect, test } from "@playwright/test";

// Must be the web app's own key (WEB_API_KEY): the console shows only that key's data.
const API = process.env.API_URL ?? "http://localhost:3000";
const KEY = process.env.E2E_API_KEY;
const stamp = Date.now();
const insurer = `E2E General ${stamp}`;

const EMAIL = `Insured Name: Kavita Rao ${stamp}
Mobile: 98450 12345
Pincode: 560034
Reg No: KA 03 MN 4321
Make: Hyundai
Model: Creta
Mfg Year: 2022
Fuel: Diesel
IDV: 9.5 lakh
NCB: 20%
Policy Expiry: 20/02/2027`;

test.beforeAll(async ({ request }) => {
  test.skip(!KEY, "E2E_API_KEY not set");
  const res = await request.post(`${API}/v1/insurers`, {
    headers: { authorization: `Bearer ${KEY}` },
    data: {
      name: insurer,
      line: "motor",
      mapping: [
        { target: "VehicleRegNo", field: "registrationNumber", required: true },
        { target: "Manufacturer", field: "make", format: "upper", required: true },
        { target: "Variant", field: "variant", required: true },
        { target: "PrevPolicyEndDate", field: "previousPolicyExpiry", format: "dd/mm/yyyy" },
        { target: "IDV", field: "idv", format: "rupees" },
      ],
    },
  });
  expect(res.status()).toBe(201);
});

test("a pasted email is read, corrected, approved and pre-fills an insurer quote form", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Paste an email by hand").click();
  await page.getByLabel("From").fill("rm@broker.example");
  await page.getByLabel("Subject").fill("Creta renewal");
  await page.getByLabel("Email text").fill(EMAIL);
  await page.getByRole("button", { name: "Read submission" }).click();
  await page.waitForURL(/\/submissions\/\d+$/);

  // The worker reads it in the background; the page says so until it is done.
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole("heading", { name: new RegExp(`Kavita Rao ${stamp}`) })).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.locator('input[name="f:registrationNumber"]')).toHaveValue("KA03MN4321");
  await expect(page.getByText("from “Reg No: KA 03 MN 4321”")).toBeVisible();

  await page.locator('input[name="f:variant"]').fill("SX(O)");
  await page.getByLabel("Your name").fill("E2E Reviewer");
  await page.getByRole("button", { name: "Save corrections" }).click();
  await expect(page.getByRole("cell", { name: "SX(O)" })).toBeVisible();

  await page.getByLabel("Approver").fill("E2E Reviewer");
  await page.getByRole("button", { name: "Approve for insurers" }).click();
  await expect(page.getByText("approved by E2E Reviewer")).toBeVisible();

  await page.getByRole("combobox", { name: "Insurer", exact: true }).selectOption({ label: insurer });
  await page.getByRole("button", { name: "Show values" }).click();
  await expect(page.getByRole("cell", { name: "HYUNDAI" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "20/02/2027" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "9,50,000" })).toBeVisible();
  const json = JSON.parse((await page.locator("details pre").textContent()) ?? "{}") as Record<string, string>;

  // The payload drives a portal form by field name: here a stand-in for the insurer's quote page.
  await page.setContent(
    `<form>${Object.keys(json)
      .map((k) => `<label>${k}<input name="${k}"></label>`)
      .join("")}</form>`,
  );
  for (const [name, value] of Object.entries(json)) await page.locator(`input[name="${name}"]`).fill(value);
  await expect(page.locator('input[name="VehicleRegNo"]')).toHaveValue("KA03MN4321");
  await expect(page.locator('input[name="Variant"]')).toHaveValue("SX(O)");
});
