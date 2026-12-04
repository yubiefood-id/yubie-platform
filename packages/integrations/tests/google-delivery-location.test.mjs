import test from 'node:test';import assert from 'node:assert/strict';
import * as integrations from '../dist/index.js';
const token='00000000-0000-4000-8000-000000000001';
test('Places New requests are minimal, Indonesia-restricted and use fixed endpoints',async()=>{
 const captured=[];const provider=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async(url,init)=>{captured.push({url,init});return Response.json({suggestions:[{placePrediction:{placeId:'ChIJ_synthetic',text:{text:'Lokasi uji'}}}]});}});
 const rows=await provider.autocomplete({query:'Alamat uji',sessionToken:token});assert.deepEqual(rows,[{id:'ChIJ_synthetic',label:'Lokasi uji'}]);
 const body=JSON.parse(captured[0].init.body);assert.deepEqual(body.includedRegionCodes,['id']);assert.equal(body.sessionToken,token);assert.equal(captured[0].url,'https://places.googleapis.com/v1/places:autocomplete');assert.equal(captured[0].init.redirect,'error');
 assert.equal(captured[0].init.headers['X-Goog-FieldMask'],'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text');
});
test('foreign, invalid and unavailable locations never become approved Indonesian delivery results',async()=>{
 const provider=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async()=>Response.json({id:'ChIJ_synthetic',formattedAddress:'Synthetic',location:{latitude:1,longitude:103},addressComponents:[{types:['country'],shortText:'SG'}]})});
 assert.equal(await provider.details({placeId:'ChIJ_synthetic',sessionToken:token}),null);
 await assert.rejects(()=>provider.details({placeId:'https://internal.invalid/private',sessionToken:token}),/LOCATION_REQUEST_INVALID/);
 const down=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async()=>{throw Error('secret provider response');}});await assert.rejects(()=>down.autocomplete({query:'Alamat',sessionToken:token}),e=>e.message==='LOCATION_PROVIDER_UNAVAILABLE');
});

test('reverse preview returns only approved fields, excluding internal caller context',async()=>{
 const provider=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async()=>Response.json({status:'OK',results:[{formatted_address:'Lokasi sintetis',place_id:'ChIJ_synthetic',address_components:[{types:['country'],short_name:'ID'}]}]})});
 const result=await provider.reverse({latitude:-6.9,longitude:107.6,browser:'private-binding',ip:'private-context',action:'reverse'});
 assert.deepEqual(Object.keys(result).sort(),['countryCode','label','latitude','longitude','placeId']);
});

test('reverse preview exposes structured Indonesian administrative parts',async()=>{
 const provider=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async()=>Response.json({status:'OK',results:[{formatted_address:'Jl. Contoh No. 1, Cibinong, Kabupaten Bogor, Jawa Barat 16911',address_components:[
  {types:['street_number'],long_name:'1'},{types:['route'],long_name:'Jalan Contoh'},
  
  {types:['administrative_area_level_3'],long_name:'Cibinong'},
  {types:['administrative_area_level_2'],long_name:'Kabupaten Bogor'},
  {types:['administrative_area_level_1'],long_name:'Jawa Barat'},
  {types:['postal_code'],long_name:'16911'},
  {types:['country'],short_name:'ID',long_name:'Indonesia'},
 ]}]})});
 const result=await provider.reverse({latitude:-6.48,longitude:106.85});
 assert.equal(result.address.city,'Kabupaten Bogor');
 assert.equal(result.address.province,'Jawa Barat');
 assert.equal(result.address.district,'Cibinong');
 assert.equal(result.address.postalCode,'16911');
});

test('reverse structured address stays undefined when Google returns no administrative parts',async()=>{
 const provider=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async()=>Response.json({status:'OK',results:[{formatted_address:'Lokasi sintetis',address_components:[{types:['country'],short_name:'ID'}]}]})});
 const result=await provider.reverse({latitude:-6.9,longitude:107.6});
 assert.equal(result.address,undefined);
});

test('places details also expose structured parts from the New API component shape',async()=>{
 const provider=new integrations.GoogleDeliveryLocationProvider({apiKey:'synthetic',fetchFn:async()=>Response.json({id:'ChIJ_synthetic',formattedAddress:'Pondok Cina, Kabupaten Bogor',location:{latitude:-6.37,longitude:106.83},addressComponents:[
  {types:['administrative_area_level_2'],text:'Kabupaten Bogor',languageCode:'id'},
  {types:['administrative_area_level_1'],text:'Jawa Barat',languageCode:'id'},
  {types:['postal_code'],text:'16436',languageCode:'id'},
  {types:['country'],text:'Indonesia',shortText:'ID'},
 ]})});
 const result=await provider.details({placeId:'ChIJ_synthetic',sessionToken:token});
 assert.equal(result.address.city,'Kabupaten Bogor');
 assert.equal(result.address.province,'Jawa Barat');
 assert.equal(result.address.postalCode,'16436');
});

test("reverse geocoding prefers a precise street result and keeps locality results as previews", async () => {
  const country = { types: ["country"], short_name: "ID" };
  const locality = { formatted_address: "Kabupaten Bogor", types: ["locality"], geometry: { location_type: "APPROXIMATE" }, address_components: [country] };
  const street = { formatted_address: "Jl. Contoh No. 1", types: ["street_address"], geometry: { location_type: "ROOFTOP", location: { lat: -6.49, lng: 106.86 } }, address_components: [country] };
  const results = [locality, { ...street, geometry: { location_type: "ROOFTOP" } }, { ...street, partial_match: true }];
  const provider = new integrations.GoogleDeliveryLocationProvider({ apiKey: "synthetic", fetchFn: async () => Response.json({ status: "OK", results }) });
  const input = { latitude: -6.48, longitude: 106.85 };
  const approximate = await provider.reverse(input);
  assert.equal(approximate.label, locality.formatted_address);
  assert.equal(approximate.streetLevel, undefined);
  results.push(street);
  const precise = await provider.reverse(input);
  assert.equal(precise.label, street.formatted_address);
  assert.equal(precise.streetLevel, true);
  assert.deepEqual({ latitude: precise.latitude, longitude: precise.longitude }, { latitude: -6.49, longitude: 106.86 });
});
