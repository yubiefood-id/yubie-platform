import test from 'node:test';import assert from 'node:assert/strict';
import {issueCustomerPinToken,verifyCustomerPin} from '../dist/customer-security.js';
test('country-selection proof is bound to point and browser, expires, and cannot be forged',()=>{
 let now=Date.parse('2026-10-23T12:00:00Z');const ctx={clock:{now:()=>new Date(now).toISOString()}};
 const point={latitude:-6.9,longitude:107.6,source:'device',confirmed:true};const browser='synthetic-browser-binding';
 const validationToken=issueCustomerPinToken(point,browser,ctx);
 assert.equal(verifyCustomerPin({...point,validationToken},browser,ctx),true);
 assert.equal(verifyCustomerPin({...point,validationToken},'other-browser',ctx),false);
 assert.equal(verifyCustomerPin({...point,latitude:40,validationToken},browser,ctx),false);
 assert.equal(verifyCustomerPin({...point,validationToken:validationToken+'x'},browser,ctx),false);
 now+=300_001;assert.equal(verifyCustomerPin({...point,validationToken},browser,ctx),false);
 assert.equal(verifyCustomerPin({...point,validationToken},browser,ctx,undefined,{allowExpired:true}),true);
 assert.equal(verifyCustomerPin({...point,validationToken},'other-browser',ctx,undefined,{allowExpired:true}),false);
});

test("checkout proof binds the point to the provider's city, postcode and address for coverage", () => {
  const ctx = { clock: { now: () => "2026-10-23T12:00:00.000Z" } };
  const point = { latitude: -6.9, longitude: 107.6, source: "map", confirmed: true };
  const browser = "synthetic-browser-binding";
  const validationToken = issueCustomerPinToken({ ...point, label: "Jl. Fixture No. 1", streetLevel: true, address: { city: "Kota Bandung", postalCode: "40115" } }, browser, ctx);
  assert.equal(verifyCustomerPin({ ...point, validationToken }, browser, ctx, "  KOTA BANDUNG "), true);
  assert.equal(verifyCustomerPin({ ...point, validationToken }, browser, ctx, "Kabupaten Bogor"), false);
  assert.equal(verifyCustomerPin({ ...point, validationToken }, browser, ctx, "Kota Bandung", { postalCode: "40115" }), true);
  assert.equal(verifyCustomerPin({ ...point, validationToken }, browser, ctx, "Kota Bandung", { postalCode: "16911" }), false);
  assert.equal(verifyCustomerPin({ ...point, validationToken }, browser, ctx, "Kota Bandung", { address: " jl. fixture  no. 1 " }), true);
  assert.equal(verifyCustomerPin({ ...point, validationToken }, browser, ctx, "Kota Bandung", { address: "Jl. Fixture No. 2" }), false);
  const localityToken = issueCustomerPinToken({ ...point, label: "Kota Bandung" }, browser, ctx);
  assert.equal(verifyCustomerPin({ ...point, validationToken: localityToken }, browser, ctx), true);
  assert.equal(verifyCustomerPin({ ...point, validationToken: localityToken }, browser, ctx, undefined, { address: "Kota Bandung" }), false);
});
