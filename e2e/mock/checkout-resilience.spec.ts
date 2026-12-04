import { expect, test } from "@playwright/test";
import {syntheticCommerceReads} from "../support/synthetic-commerce.js";

/**
 * Checkout must stay FILLABLE on real phones even when the checkout-session
 * probe fails. Production incident 2026-10-31: every input sat inside
 * fieldsets gated on admission, and the admission chain permanently resolved
 * "unavailable" on Safari/iOS < 16.4 (no navigator.locks / AbortSignal.timeout),
 * with blocked storage, or on a transient /api/checkout/session failure over
 * cellular — a frozen form that looked identical to an enabled one. These
 * tests pin the regression: typing is never gated on admission; only the pay
 * button is. No payment is ever submitted here.
 */

test.beforeEach(async ({ page, context }) => {
  await syntheticCommerceReads(context);
  await context.route("https://maps.googleapis.com/maps/api/js?**", route => route.abort());
  await page.addInitScript(() => sessionStorage.setItem("yubie.promo.dismissed.v1", "1"));
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { authenticated: false, csrfToken: "0".repeat(64), mapsAvailable: true } }) });
  });
  await page.route("**/api/shipping/coverage", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { policies: [{ policy: "free_promotional", amount: 0, cities: ["Kabupaten Bogor"] }] } }) });
  });
  await page.route("**/api/locations/autocomplete", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [{ id: "place-1", label: "Jl. Raya Cibinong No. 1, Cibinong, Kabupaten Bogor, Jawa Barat" }] }) });
  });
  await page.route("**/api/locations/details", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { label: "Jl. Raya Cibinong No. 1, Cibinong, Kabupaten Bogor, Jawa Barat 16911", latitude: -6.4817, longitude: 106.8543, address: { province: "Jawa Barat", city: "Kabupaten Bogor", district: "Cibinong", postalCode: "16911" } } }) });
  });
  await page.route("**/api/locations/confirm", route => route.fulfill({ json: { ok: true, data: {
    validationToken: "synthetic-proof",
    selection: { label: "Jl. Raya Cibinong No. 1, Cibinong", latitude: -6.4817, longitude: 106.8543, address: { city: "Kabupaten Bogor", postalCode: "16911" } },
  } } }));
  await page.route("**/api/checkout/quote", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { subtotalAmount: 9000, discountAmount: 0, shippingAmount: 0, totalAmount: 9000, currency: "IDR", stockAvailable: true, shippingAvailable: true } }) });
  });
});

test("inputs stay fillable when the checkout session probe fails", async ({ page }) => {
  await page.route("**/api/checkout/session", async (route) => {
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false }) });
  });
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");

  await expect(page.getByText("Pembayaran belum tersedia.")).toBeVisible();
  await page.getByLabel("Email").fill("mobile-user@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByLabel("Alamat lengkap").fill("Jl. Raya Cibinong No. 1");
  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  const search = page.getByLabel("Cari lokasi di Indonesia");
  await search.fill("Jl. Raya Cibinong");
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();
  await expect(page.getByLabel("Email")).toHaveValue("mobile-user@example.invalid");
  await expect(page.getByText(/Gratis ongkir dapat berlaku di Kabupaten Bogor/)).toBeVisible();
  await expect(page.getByText(/Gratis ongkir ke Kabupaten Bogor/)).toBeVisible();
  // The pay button — not the fields — carries the admission gate.
  const pay = page.getByRole("button", { name: /^Bayar/ });
  await expect(pay).toBeDisabled();
});

test("legacy mobile browsers (no Web Locks, no AbortSignal.timeout) can complete the form", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "locks", { get: () => undefined, configurable: true });
    Object.defineProperty(AbortSignal, "timeout", { value: undefined, configurable: true });
  });
  await page.route("**/api/checkout/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { ready: true, admission: "enabled" } }) });
  });
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");

  await page.getByLabel("Email").fill("legacy-ios@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByLabel("Alamat lengkap").fill("Jl. Raya Cibinong No. 1");
  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  const search = page.getByLabel("Cari lokasi di Indonesia");
  await search.fill("Jl. Raya Cibinong");
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();
  await expect(page.getByText(/Gratis ongkir dapat berlaku di Kabupaten Bogor/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Bayar Rp/ })).toBeEnabled();
  // The fallback timer must not abort the settled session/quote requests.
  await expect(page.getByText("Pembayaran belum tersedia.")).toHaveCount(0);
});

test("upstream refusal has a distinct message and opaque support trace", async ({ page }) => {
  let submissions = 0;
  await page.route("**/api/checkout", route => {
    submissions++;
    return route.fulfill({ status: 400, headers: { "x-request-id": "test-payment-trace" }, json: { ok: false, code: "PAYMENT_CREATE_REFUSED" } });
  });
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
  await page.getByLabel("Email").fill("refusal@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByLabel("Alamat lengkap").fill("Jl. Raya Cibinong No. 1");
  await page.getByLabel("Kota / Kabupaten").fill("Kabupaten Bogor");
  await page.getByRole("button", { name: /^Bayar Rp/ }).click();
  await expect(page.getByRole("alert")).toContainText("Penyedia pembayaran menolak permintaan.");
  await expect(page.getByText("Kode bantuan: test-payment-trace")).toBeVisible();
  expect(submissions).toBe(1);
});

test("an expired coordinate quote disables payment until the customer chooses manual delivery", async ({ page }) => {
  await page.route("**/api/checkout/quote", route => {
    const hasPin = Boolean(route.request().postDataJSON().delivery.pin);
    return route.fulfill({ json: { ok: true, data: {
      subtotalAmount: 9000, discountAmount: 0, shippingAmount: hasPin ? 0 : null, totalAmount: hasPin ? 9000 : null,
      stockAvailable: true, shippingAvailable: hasPin,
    } } });
  });
  await page.route("**/api/shipping/rates", route => route.fulfill({ json: { ok: true, data: { shipping: {
    mode: "courier", validUntil: new Date(Date.now() + 600_000).toISOString(), options: [{ quoteId: "manual-quote", courierCompany: "JNE", courierServiceCode: "REG", courierServiceName: "Reguler", totalShippingIdr: 12000 }],
  } } } }));
  await page.clock.install();
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
  await page.getByLabel("Email").fill("expiry@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByRole("button", { name: "Cari alamat di Google Maps" }).click();
  await page.getByLabel("Cari lokasi di Indonesia").fill("Jl. Raya Cibinong");
  await page.getByRole("list", { name: "Hasil pencarian lokasi" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();

  const pay = page.locator("form.checkout-form").getByRole("button", { name: /^Bayar|^Pembayaran belum tersedia$/ });
  await expect(pay).toBeEnabled();
  await page.clock.fastForward(300_001);
  await expect(page.getByText("Konfirmasi ulang titik pengiriman atau lanjutkan dengan alamat manual.")).toBeVisible();
  await expect(pay).toBeDisabled();
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue(/Jl. Raya Cibinong/);
  await page.getByRole("button", { name: "Masukkan alamat manual" }).click();
  await expect(pay).toBeEnabled();
  await expect(pay).toContainText(/21[.\s]?000/);
  await page.clock.fastForward(600_001);
  await expect(page.getByText("Opsi pengiriman kedaluwarsa. Periksa kembali ongkir.")).toBeVisible();
  await expect(pay).toBeDisabled();
});
