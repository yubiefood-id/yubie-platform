import { expect, test } from "@playwright/test";
import {syntheticCommerceReads} from "../support/synthetic-commerce.js";

/**
 * Guest checkout location activation + free-shipping quick picks.
 * Everything Google is intercepted: geolocation via addInitScript, the
 * reverse-geocode proxy via route fulfillment, coverage via route fulfillment.
 * No real Maps credential ever enters the mock tier.
 */
const REVERSE_BODY = {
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
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
      value: (success: PositionCallback) => success({ coords: { latitude: -6.4817, longitude: 106.8543, accuracy: 30, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() } as GeolocationPosition),
      configurable: true,
    });
  });
  await page.route("**/api/checkout/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { ready: true, admission: "enabled" } }) });
  });
  await page.route("**/api/auth/session", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { authenticated: false, csrfToken: "0".repeat(64), mapsAvailable: true } }) });
  });
  await page.route("**/api/shipping/coverage", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { policies: [{ policy: "free_promotional", amount: 0, cities: ["Kabupaten Bogor"] }] } }) });
  });
  await page.route("**/api/locations/reverse-geocode", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(REVERSE_BODY) });
  });
  await page.route("**/api/locations/confirm", route => route.fulfill({ json: { ok: true, data: { validationToken: "synthetic-proof", selection: REVERSE_BODY.data } } }));
  await page.route("**/api/checkout/quote", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: { subtotalAmount: 9000, discountAmount: 0, shippingAmount: 0, totalAmount: 9000, currency: "IDR", stockAvailable: true, shippingAvailable: true } }) });
  });
});

test("manual city works when Maps is unavailable and payment admission is disabled", async ({ page }) => {
  await page.route("**/api/auth/session", route => route.fulfill({ json: { ok: true, data: { authenticated: false, mapsAvailable: false } } }));
  await page.route("**/api/checkout/session", route => route.fulfill({ json: { ok: true, data: { ready: true, admission: "disabled" } } }));
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
  await page.getByLabel("Email").fill("manual@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByLabel("Alamat lengkap").fill("Jl. Manual No. 9");
  const quoteRequest = page.waitForRequest("**/api/checkout/quote");
  await page.getByLabel("Kota / Kabupaten", { exact: true }).fill("kabupaten bogor");
  expect((await quoteRequest).postDataJSON().delivery.city).toBe("Kabupaten Bogor");
  await expect(page.getByText(/Gratis ongkir ke Kabupaten Bogor/)).toBeVisible();
  await expect(page.getByText("Pembayaran baru belum dibuka.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: /Bayar Rp/ })).toBeDisabled();
});

test("GPS waits for confirmation before filling the delivery address", async ({ page }) => {
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
  await page.getByLabel("Email").fill("browser-test@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");

  await page.getByRole("button", { name: "Gunakan lokasi saya" }).click();
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("");
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();

  await expect(page.getByRole("textbox", { name: "Alamat lengkap" })).toHaveValue(/Cibinong/);
  await expect(page.getByRole("textbox", { name: "Kode pos" })).toHaveValue("16911");
  await expect(page.getByText(/Gratis ongkir dapat berlaku di Kabupaten Bogor/)).toBeVisible();
  await expect(page.getByText(/Gratis ongkir ke Kabupaten Bogor/)).toBeVisible();
});

for (const [scenario, message] of [
  [1, /Izin lokasi ditolak/],
  [3, /Waktu mencari lokasi habis/],
  [500, /Lokasi belum cukup akurat/],
] as const) {
  test(`GPS outcome ${scenario} preserves manual entry`, async ({ page }) => {
    await page.goto("/products");
    await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
    await page.goto("/checkout");
    await page.evaluate(value => {
      Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
        configurable: true,
        value: (success: PositionCallback, failure: PositionErrorCallback) => {
          if (value === 500) success({ coords: { latitude: -6.48, longitude: 106.85, accuracy: 500 } } as GeolocationPosition);
          else failure({ code: value } as GeolocationPositionError);
        },
      });
    }, scenario);
    await page.getByRole("button", { name: "Gunakan lokasi saya" }).click();
    await expect(page.getByText(message)).toBeVisible();
    const confirm = page.getByRole("button", { name: "Konfirmasi titik pengiriman" });
    if (scenario === 500) await expect(confirm).toBeDisabled();
    else await expect(confirm).toHaveCount(0);
    await page.getByRole("button", { name: "Masukkan alamat manual" }).click();
    await expect(page.getByLabel("Alamat lengkap")).toBeFocused();
  });
}

test("a changed address immediately drops the previous courier option", async ({ page }) => {
  await page.route("**/api/checkout/quote", route => route.fulfill({ json: { ok: true, data: {
    subtotalAmount: 9000, discountAmount: 0, shippingAmount: null, totalAmount: null, stockAvailable: true, shippingAvailable: false,
  } } }));
  await page.route("**/api/shipping/rates", route => {
    const address = route.request().postDataJSON().delivery.address;
    const options = address === "Jl. Courier No. 9" ? [{ quoteId: "quote-first", courierCompany: "JNE", courierServiceCode: "REG", courierServiceName: "Reguler", totalShippingIdr: 12000 }] : [];
    return route.fulfill({ json: { ok: true, data: { shipping: { mode: options.length ? "courier" : "unavailable", options, validUntil: new Date(Date.now() + 600_000).toISOString() } } } });
  });
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
  await page.getByLabel("Email").fill("manual@example.invalid");
  await page.getByLabel("No. WhatsApp").fill("080000000000");
  await page.getByLabel("Alamat lengkap").fill("Jl. Courier No. 9");
  await page.getByLabel("Kota / Kabupaten").fill("Kota Bandung");
  await page.getByLabel("Kode pos").fill("40115");
  await expect(page.getByRole("radio", { name: /Reguler/ })).toBeChecked();
  await page.getByLabel("Alamat lengkap").fill("Jl. Courier No. 10");
  // The old quote disappears while the replacement quote is still pending.
  await expect(page.getByRole("radio", { name: /Reguler/ })).toHaveCount(0, { timeout: 200 });
  await expect(page.getByRole("button", { name: "Pembayaran belum tersedia", exact: true })).toBeDisabled();
});

test("a late pin confirmation cannot overwrite a manually edited address", async ({ page }) => {
  let complete: () => void = () => {};
  const pending = new Promise<void>(resolve => { complete = resolve; });
  await page.route("**/api/locations/confirm", async route => {
    await pending;
    await route.fulfill({ json: { ok: true, data: { validationToken: "synthetic-proof", selection: REVERSE_BODY.data } } });
  });
  await page.goto("/products");
  await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
  await page.goto("/checkout");
  await page.getByRole("button", { name: "Gunakan lokasi saya" }).click();
  const requested = page.waitForRequest("**/api/locations/confirm");
  await page.getByRole("button", { name: "Konfirmasi titik pengiriman" }).click();
  await requested;
  await page.getByLabel("Alamat lengkap").fill("Jl. Manual No. 99");
  const responded = page.waitForResponse("**/api/locations/confirm");
  complete();
  await (await responded).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByLabel("Alamat lengkap")).toHaveValue("Jl. Manual No. 99");
  await expect(page.getByText(/Titik pengiriman sudah dikonfirmasi/)).toHaveCount(0);
});

for (const ratesAvailable of [true, false]) {
  test(`manual postal checkout without Maps: ${ratesAvailable ? "authoritative courier quote" : "unavailable courier blocks payment"}`, async ({ page }) => {
    await page.route("**/api/auth/session", route => route.fulfill({ json: { ok: true, data: { authenticated: false, mapsAvailable: false } } }));
    await page.route("**/api/checkout/quote", route => route.fulfill({ json: { ok: true, data: {
      subtotalAmount: 9000, discountAmount: 0, shippingAmount: null, totalAmount: null, stockAvailable: true, shippingAvailable: false,
    } } }));
    await page.route("**/api/shipping/rates", route => {
      expect(route.request().postDataJSON().delivery).toMatchObject({ address: "Jl. Manual No. 9", city: "Kota Bandung", postalCode: "40115" });
      expect(route.request().postDataJSON().delivery).not.toHaveProperty("pin");
      return route.fulfill({ json: { ok: true, data: { shipping: ratesAvailable
        ? { mode: "courier", options: [{ quoteId: "postal-quote", courierCompany: "JNE", courierServiceCode: "REG", courierServiceName: "Reguler", totalShippingIdr: 12000 }], validUntil: new Date(Date.now() + 600000).toISOString() }
        : { mode: "unavailable", options: [] },
      } } });
    });
    let submissions = 0;
    await page.route("**/api/checkout", route => {
      submissions++;
      return route.fulfill({ status: 400, json: { ok: false, code: "PAYMENT_CREATE_REFUSED" } });
    });
    await page.goto("/products");
    await page.getByRole("button", { name: "Tambah", exact: true }).first().click();
    await page.goto("/checkout");
    await page.getByLabel("Email").fill("postal@example.invalid");
    await page.getByLabel("No. WhatsApp").fill("080000000000");
    await page.getByLabel("Alamat lengkap").fill("Jl. Manual No. 9");
    await page.getByLabel("Kota / Kabupaten").fill("Kota Bandung");
    const ratesResponse = page.waitForResponse("**/api/shipping/rates");
    await page.getByLabel("Kode pos").fill("40115");
    await ratesResponse;
    const submit = page.locator("form.checkout-form button[type=submit]");
    if (ratesAvailable) {
      await expect(page.getByRole("radio", { name: /Reguler/ })).toBeChecked();
      await expect(submit).toBeEnabled();
      const request = page.waitForRequest(req => req.url().endsWith("/api/checkout") && req.method() === "POST");
      await submit.click();
      const body = (await request).postDataJSON();
      expect(body.shippingQuoteId).toBe("postal-quote");
      expect(body.delivery).toMatchObject({ address: "Jl. Manual No. 9", city: "Kota Bandung", postalCode: "40115" });
      expect(body.delivery).not.toHaveProperty("pin");
      await expect.poll(() => submissions).toBe(1);
    } else {
      await expect(page.getByText("Belum ada layanan kurir untuk alamat ini.")).toBeVisible();
      await expect(submit).toBeDisabled();
      await page.locator("form.checkout-form").evaluate(form => (form as HTMLFormElement).requestSubmit());
      expect(submissions).toBe(0);
    }
  });
}
