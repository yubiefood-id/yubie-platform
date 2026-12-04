import { expect, test } from "@playwright/test";
import {syntheticCommerceReads} from "../support/synthetic-commerce.js";

/**
 * Address search (Places autocomplete → details) and the logged-in prefill at
 * checkout. All location APIs are stubbed; no payment is ever submitted — the
 * Enter-key guard test pins that pressing Enter inside the search box picks a
 * suggestion instead of paying.
 */
const SUGGESTIONS = [
  { id: "place-1", label: "Jl. Raya Cibinong No. 1, Cibinong, Kabupaten Bogor, Jawa Barat" },
  { id: "place-2", label: "Jl. Raya Cibinong No. 20, Cibinong, Kabupaten Bogor, Jawa Barat" },
];
const DETAILS = {
  ok: true,
  data: {
    label: "Jl. Raya Cibinong No. 1, Cibinong, Kabupaten Bogor, Jawa Barat 16911",
    latitude: -6.4817,
    longitude: 106.8543,
    address: { province: "Jawa Barat", city: "Kabupaten Bogor", district: "Cibinong", postalCode: "16911" },
  },
};

test.beforeEach(async ({ page, context }) => {
  await syntheticCommerceReads(context);
  await context.route("https://maps.googleapis.com/maps/api/js?**", route => route.abort());
  await page.addInitScript(() => sessionStorage.setItem("yubie.promo.dismissed.v1", "1"));
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { authenticated: false, csrfToken: "0".repeat(64), mapsAvailable: true } }) });
  });
  await page.route("**/api/locations/confirm", route => route.fulfill({ json: { ok: true, data: { validationToken: "synthetic-proof", selection: DETAILS.data } } }));
  await page.route("**/api/shipping/coverage", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { policies: [{ policy: "free_promotional", amount: 0, cities: ["Kabupaten Bogor"] }] } }) });
  });
  await page.route("**/api/checkout/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { ready: true, admission: "enabled" } }) });
  });
  await page.route("**/api/checkout/quote", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { subtotalAmount: 9000, discountAmount: 0, shippingAmount: 0, totalAmount: 9000, currency: "IDR", stockAvailable: true, shippingAvailable: true } }) });
  });
});

async function openCheckout(page: import("@playwright/test").Page) {
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
}

test("searching an address and picking a suggestion fills every delivery field", async ({ page }) => {
  await page.route("**/api/locations/autocomplete", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: SUGGESTIONS }) });
  });
  await page.route("**/api/locations/details", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(DETAILS) });
  });
  await openCheckout(page);

  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  const search = page.getByLabel("Cari lokasi di Indonesia");
  await search.fill("Jl. Raya Cibinong");
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).waitFor();
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).getByRole("button").first().click();
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("");
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();

  await expect(page.getByRole("textbox", { name: "Alamat lengkap" })).toHaveValue(/Jl\. Raya Cibinong No\. 1/);
  await expect(page.getByRole("textbox", { name: "Kode pos" })).toHaveValue("16911");
  await expect(page.getByLabel("Kota / Kabupaten")).toHaveValue("Kabupaten Bogor");
  await expect(page.getByText(/Gratis ongkir dapat berlaku di Kabupaten Bogor/)).toBeVisible();
});

test("a Maps-adjusted point requires confirmation before it can enter a quote", async ({ page }) => {
  const adjusted = { ...DETAILS.data, latitude: -6.49, longitude: 106.86 };
  const quotePins: unknown[] = [];
  await page.route("**/api/locations/autocomplete", route => route.fulfill({ json: { ok: true, data: SUGGESTIONS } }));
  await page.route("**/api/locations/details", route => route.fulfill({ json: DETAILS }));
  await page.route("**/api/locations/confirm", route => route.fulfill({ json: { ok: true, data: { validationToken: "adjusted-proof", selection: adjusted } } }));
  await page.route("**/api/checkout/quote", route => {
    quotePins.push(route.request().postDataJSON().delivery.pin);
    return route.fulfill({ json: { ok: true, data: { subtotalAmount: 9000, shippingAmount: 0, totalAmount: 9000, stockAvailable: true, shippingAvailable: true } } });
  });
  await openCheckout(page);
  await page.getByLabel("Email").fill("adjusted@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  await page.getByLabel("Cari lokasi di Indonesia").fill("Jl. Raya Cibinong");
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();
  await expect(page.getByRole("button", { name: "Konfirmasi titik alamat", exact: true })).toBeVisible();
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("");
  expect(quotePins).toHaveLength(0);
  await page.getByRole("button", { name: "Konfirmasi titik alamat", exact: true }).click();
  await expect.poll(() => quotePins.at(-1)).toMatchObject({
    latitude: adjusted.latitude, longitude: adjusted.longitude, confirmed: true, validationToken: "adjusted-proof",
  });
});

test("Enter inside the search box picks a suggestion and never submits a payment", async ({ page }) => {
  let checkouts = 0;
  await page.route("**/api/checkout", async (route) => { checkouts++; await route.abort(); });
  await page.route("**/api/locations/autocomplete", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: SUGGESTIONS }) });
  });
  await page.route("**/api/locations/details", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(DETAILS) });
  });
  await openCheckout(page);
  // Make the form fully payable first so Enter WOULD pay without the guard.
  await page.getByLabel("Email").fill("search-enter@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByLabel("Alamat lengkap").fill("Jl. Manual No. 1");
  await page.getByLabel("Kota / Kabupaten").fill("Kabupaten Bogor");
  await expect(page.getByRole("button", { name: /^Bayar Rp/ })).toBeEnabled();

  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  const search = page.getByLabel("Cari lokasi di Indonesia");
  await search.fill("Jl. Raya Cibinong");
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).waitFor();
  await search.press("Enter");

  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("Jl. Manual No. 1");
  await expect(page.getByRole("button", { name: "Konfirmasi titik pengiriman" })).toBeVisible();
  expect(checkouts).toBe(0);
});

test("when the location service is inactive the search degrades honestly and manual entry stays", async ({ page }) => {
  await page.route("**/api/locations/autocomplete", async (route) => {
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, code: "LOCATION_UNAVAILABLE" }) });
  });
  await openCheckout(page);

  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  const search = page.getByLabel("Cari lokasi di Indonesia");
  await search.fill("Jl. Raya Cibinong");
  await expect(page.getByText("Pencarian belum tersedia. Masukkan alamat secara manual.")).toBeVisible();
  await page.getByRole("textbox", { name: "Alamat lengkap" }).fill("Jl. Manual No. 9");
  await expect(page.getByRole("textbox", { name: "Alamat lengkap" })).toHaveValue("Jl. Manual No. 9");
});

test("a logged-in customer gets name and WhatsApp prefilled from the default saved address", async ({ page }) => {
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { authenticated: true, csrfToken: "0".repeat(64), mapsAvailable: true, user: { email: "saved@example.invalid" } } }) });
  });
  await page.route("**/api/account/addresses", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [
      { id: "a2", isDefault: false, pin: null, address: { recipientName: "Penerima Kedua", recipientPhone: "+6289999999999", fullAddress: "Jl. Kedua No. 2, Cibinong", city: "Kabupaten Bogor", postalCode: "16915" } },
      { id: "a1", isDefault: true, pin: null, address: { recipientName: "Penerima Utama", recipientPhone: "+6281234567890", fullAddress: "Jl. Utama No. 1, Cibinong", city: "Kabupaten Bogor", postalCode: "16911" } },
    ] }) });
  });
  await openCheckout(page);

  await expect(page.getByLabel("Nama penerima")).toHaveValue("Penerima Utama");
  await expect(page.getByLabel("No. WhatsApp")).toHaveValue("+6281234567890");
  // The default address now fills EVERY delivery field (the account default is
  // the checkout default) and the picker shows it selected with the badge.
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue(/Jl\. Utama No\. 1/);
  await expect(page.getByRole("textbox", { name: "Kode pos" })).toHaveValue("16911");
  await expect(page.getByText(/Gratis ongkir dapat berlaku di Kabupaten Bogor/)).toBeVisible();
  const picker = page.locator(".saved-addresses");
  await expect(picker).toBeVisible();
  await expect(picker.locator(".address-default", { hasText: "Utama" })).toBeVisible();
  await expect(picker.locator("li.selected")).toContainText("Jl. Utama No. 1");
});

test("the account prefill never overwrites what the customer already typed", async ({ page }) => {
  let releaseAddresses: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => { releaseAddresses = resolve; });
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { authenticated: true, csrfToken: "0".repeat(64), mapsAvailable: true } }) });
  });
  await page.route("**/api/account/addresses", async (route) => {
    await gate;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [
      { id: "a1", isDefault: true, pin: null, address: { recipientName: "Penerima Utama", recipientPhone: "+6281234567890", fullAddress: "Jl. Utama No. 1, Cibinong", city: "Kabupaten Bogor", postalCode: "16911" } },
    ] }) });
  });
  await openCheckout(page);
  await page.getByText("Detail tambahan").click();
  await page.getByLabel("Nama penerima").fill("Nama Saya Sendiri");
  releaseAddresses!();

  await expect(page.getByLabel("No. WhatsApp")).toHaveValue("+6281234567890");
  await expect(page.getByLabel("Nama penerima")).toHaveValue("Nama Saya Sendiri");
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("Jl. Utama No. 1, Cibinong");
});

test("picking another saved address switches every field", async ({ page }) => {
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { authenticated: true, csrfToken: "0".repeat(64), mapsAvailable: true } }) });
  });
  await page.route("**/api/account/addresses", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [
      { id: "a2", isDefault: false, pin: null, address: { recipientName: "Penerima Kedua", recipientPhone: "+6289999999999", fullAddress: "Jl. Kedua No. 2, Cibinong", city: "Kabupaten Bogor", postalCode: "16915" } },
      { id: "a1", isDefault: true, pin: null, address: { recipientName: "Penerima Utama", recipientPhone: "+6281234567890", fullAddress: "Jl. Utama No. 1, Cibinong", city: "Kabupaten Bogor", postalCode: "16911" } },
    ] }) });
  });
  await openCheckout(page);
  await expect(page.getByLabel("Nama penerima")).toHaveValue("Penerima Utama");

  await page.locator(".saved-address-option").filter({ hasText: "Jl. Kedua No. 2" }).click();

  await expect(page.getByLabel("Nama penerima")).toHaveValue("Penerima Kedua");
  await expect(page.getByLabel("No. WhatsApp")).toHaveValue("+6289999999999");
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("Jl. Kedua No. 2, Cibinong");
  await expect(page.getByRole("textbox", { name: "Kode pos" })).toHaveValue("16915");
  await expect(page.locator(".saved-addresses li.selected")).toContainText("Jl. Kedua No. 2");
});

test("saved supplemental delivery details survive reconfirmation and checkout submission", async ({ page }) => {
  await page.route("**/api/auth/session", route => route.fulfill({ json: { ok: true, data: {
    authenticated: true, csrfToken: "0".repeat(64), mapsAvailable: true, user: { email: "saved@example.invalid" },
  } } }));
  const street = DETAILS.data.label;
  await page.route("**/api/account/addresses", route => route.fulfill({ json: { ok: true, data: [
    { id: "a1", isDefault: true, pin: { latitude: DETAILS.data.latitude, longitude: DETAILS.data.longitude },
      address: { recipientName: "Penerima Uji", recipientPhone: "+12025550100", fullAddress: street,
        city: "Kabupaten Bogor", postalCode: "16911", building: "Unit 7", rt: "002", rw: "003", notes: "Titip ke resepsionis" } },
    { id: "a2", isDefault: false, pin: null, address: { recipientName: "Penerima Kedua", recipientPhone: "+12025550100",
      fullAddress: "Jl. Kedua No. 2, Cibinong", city: "Kabupaten Bogor", postalCode: "16915" } },
  ] } }));
  await page.route("**/api/checkout", route => route.fulfill({ status: 400, json: { ok: false, code: "PAYMENT_CREATE_REFUSED" } }));
  await openCheckout(page);
  const notes = page.getByLabel("Catatan pengiriman (opsional)", { exact: true });
  await expect(notes).toHaveValue("Unit 7; RT 002 / RW 003; Titip ke resepsionis");
  await page.locator(".saved-address-option").filter({ hasText: "Jl. Kedua No. 2" }).click();
  await expect(notes).toHaveValue("");
  await page.locator(".saved-address-option").filter({ hasText: street }).click();
  await expect(notes).toHaveValue("Unit 7; RT 002 / RW 003; Titip ke resepsionis");
  await page.getByLabel("Alamat lengkap").fill("Jl. Tujuan Baru No. 10");
  await expect(notes).toHaveValue("");
  await page.locator(".saved-address-option").filter({ hasText: street }).click();
  await expect(notes).toHaveValue("Unit 7; RT 002 / RW 003; Titip ke resepsionis");
  await page.getByRole("button", { name: "Periksa titik tersimpan" }).click();
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman", exact: true }).click();
  await expect(page.getByText(/Titik pengiriman sudah dikonfirmasi/)).toBeVisible();
  await notes.fill("Unit 7; RT 002 / RW 003; Hubungi resepsionis");
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue(street);
  await expect(page.getByText(/Titik pengiriman sudah dikonfirmasi/)).toBeVisible();
  const pay = page.getByRole("button", { name: /^Bayar Rp/ });
  await expect(pay).toBeEnabled();
  const submitted = page.waitForRequest(request => request.url().endsWith("/api/checkout") && request.method() === "POST");
  await pay.click();
  expect((await submitted).postDataJSON().delivery).toMatchObject({
    address: street, notes: "Unit 7; RT 002 / RW 003; Hubungi resepsionis",
    pin: { latitude: DETAILS.data.latitude, longitude: DETAILS.data.longitude, confirmed: true, validationToken: "synthetic-proof" },
  });
});

test("over-limit combined saved notes are visible and block payment until edited", async ({ page }) => {
  await page.route("**/api/auth/session", route => route.fulfill({ json: { ok: true, data: {
    authenticated: true, mapsAvailable: false, user: { email: "saved@example.invalid" },
  } } }));
  const original = "Unit 7; " + "x".repeat(240);
  await page.route("**/api/account/addresses", route => route.fulfill({ json: { ok: true, data: [
    { id: "a1", isDefault: true, pin: null, address: { recipientName: "Penerima Uji", recipientPhone: "+12025550100",
      fullAddress: "Jl. Manual No. 9", city: "Kabupaten Bogor", postalCode: "16911", building: "Unit 7", notes: "x".repeat(240) } },
  ] } }));
  let submissions = 0;
  await page.route("**/api/checkout", route => { submissions++; return route.abort(); });
  await openCheckout(page);
  const notes = page.getByLabel("Catatan pengiriman (opsional)", { exact: true });
  await expect(notes).toHaveValue(original);
  await expect(page.getByText(/Catatan alamat tersimpan melebihi 240 karakter/)).toBeVisible();
  await expect(page.locator("form.checkout-form button[type=submit]")).toBeDisabled();
  expect(submissions).toBe(0);
  await notes.fill("Unit 7; Titip ke resepsionis");
  await expect(notes).toHaveAttribute("aria-invalid", "false");
  await expect(page.getByRole("button", { name: /^Bayar Rp/ })).toBeEnabled();
});
