import test from 'node:test';
import assert from 'node:assert/strict';
import * as app from '../dist/index.js';
test('quote uses catalog prices and refuses unapproved shipping without creating state',async()=>{
 assert.equal(typeof app.quoteCheckout,'function');
 const repos={inventory:{canFulfill:async()=>false}};
 const quote=await app.quoteCheckout({lines:[{productId:'flour',sizeId:'250g',quantity:2}]},{tx:{run:async(_name,fn)=>fn(repos)},clock:{now:()=>new Date().toISOString()}});
 assert.equal(quote.ok,true);assert.equal(quote.value.subtotalAmount,70000);
 assert.equal(quote.value.totalAmount,null);assert.equal(quote.value.shippingAvailable,false);assert.equal(quote.value.stockAvailable,false);
});
test('quote never clamps a tampered quantity into an accepted purchase',async()=>{
 assert.equal(typeof app.priceCheckoutLines,'function');
 assert.throws(()=>app.priceCheckoutLines([{productId:'flour',sizeId:'250g',quantity:0}]),/quantity/);
 assert.throws(()=>app.priceCheckoutLines([{productId:'flour',sizeId:'250g',quantity:21}]),/quantity/);
});

test("city coverage is priced only when the HTTP boundary verified the delivery", async () => {
  const lines = [{ productId: "flour", sizeId: "250g", quantity: 2 }];
  const repos = { shipping: { authorize: async () => ({ amount: 0 }) }, inventory: { canFulfill: async () => true } };
  const deps = { tx: { run: async (_name, fn) => fn(repos) }, clock: { now: () => "2026-11-30T00:00:00Z" } };
  for (const verifiedCityCoverage of [false, true]) {
    const quote = await app.quoteCheckout({ lines, city: "Kota Bandung", verifiedCityCoverage }, deps);
    assert.equal(quote.value.shippingAvailable, verifiedCityCoverage);
    assert.equal(quote.value.totalAmount, verifiedCityCoverage ? 70000 : null);
  }
});
