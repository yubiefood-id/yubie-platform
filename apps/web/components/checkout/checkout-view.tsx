"use client";

import Link from "next/link";
import {useRouter} from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { PurchaseOptions } from "@/components/commerce/purchase-options";
import { LocationPicker } from "@/components/delivery/location-picker";
import { useCart, useCartDisplayLines } from "@/features/cart/cart-context";
import { trackEvent } from "@/lib/analytics";
import { formatRupiah } from "@/lib/format";
import { CHECKOUT_ATTEMPT_STORAGE_KEY, rememberRecoveredCheckout, storedAttemptForRequest, classifyCheckoutResponse, type HeldAttempt } from "@/lib/proxy-headers";

import {prepareCheckoutSession,timeoutSignal,withCheckoutLock,type CheckoutSessionReadiness} from "@/lib/checkout-session";
import type { DeliveryAddressInput, DeliveryPinInput, OrderDeliveryPoint } from "@yubie/domain";
type CheckoutPhase = "form" | "creating" | "redirecting" | "pending" | "unknown" | "exception" | "unavailable" | "stock_unavailable" | "error";
interface Quote {subtotalAmount:number;discountAmount:number;shippingAmount:number|null;totalAmount:number|null;stockAvailable:boolean;shippingAvailable:boolean}
/** ADR-014 courier delivery option: server-issued quote id is the ONLY thing
 *  the browser contributes; every amount shown here is display-only and
 *  re-derived server-side at payment-session creation. */
interface DeliveryOption {quoteId:string;courierCompany:string;courierName:string|null;courierServiceCode:string;courierServiceName:string|null;deliveryType:"now"|"scheduled";durationDescription:string|null;totalShippingIdr:number;providerAmountIdr:number;taxAmountIdr:number}
interface CourierRates {
  key: string;
  options: DeliveryOption[];
  note: string | null;
  expiresAt?: number;
  expired?: true;
}

const RATE_EXPIRED = "Opsi pengiriman kedaluwarsa. Periksa kembali ongkir.";
const PIN_RECONFIRM = "Konfirmasi ulang titik pengiriman atau lanjutkan dengan alamat manual.";

interface CheckoutFormState {
  email: string;
  name: string;
  phone: string;
  address: string;
  city: string;
  postalCode: string;
  notes: string;
}

const EMPTY_FORM: CheckoutFormState = { email: "", name: "", phone: "", address: "", city: "", postalCode: "", notes: "" };

/** Saved account address (subset) powering the checkout picker: the account
 *  side owns CRUD and the exactly-one-default invariant; checkout only reads. */
interface SavedAddress {
  id: string;
  isDefault: boolean;
  pin: OrderDeliveryPoint | null;
  address: { recipientName: string; recipientPhone: string; fullAddress: string; city: string; postalCode: string; building: string; rt: string; rw: string; notes: string };
}

const DELIVERY_NOTES_LIMIT = 240;

function savedDeliveryNotes(address: SavedAddress["address"]): string {
  const rtRw = [address.rt ? `RT ${address.rt}` : "", address.rw ? `RW ${address.rw}` : ""].filter(Boolean).join(" / ");
  return [address.building, rtRw, address.notes].filter(Boolean).join("; ");
}

/**
 * Live checkout state machine: idle → validating → creating checkout →
 * redirect to the provider-hosted page. If the backend is still in preview
 * mode (payments not yet enabled), the honest preview panel is shown — a
 * successful payment is never faked.
 */
export function CheckoutView() {
  const router=useRouter();
  const { hydrated, count, promoCode, applyPromo, clearPromo } = useCart();
  const lines = useCartDisplayLines();
  const [phase, setPhase] = useState<CheckoutPhase>("form");
  const [form, setForm] = useState<CheckoutFormState>(EMPTY_FORM);
  const [mode, setMode] = useState<"unknown" | "live" | "preview">("unknown");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [supportTrace, setSupportTrace] = useState<string | null>(null);
  // One logical checkout attempt = one idempotency key, bound to the cart it
  // was minted for. The key survives an ambiguous outcome so a retry dedupes
  // at the server; a definitive HTTP response closes the attempt.
  const attemptRef = useRef<HeldAttempt | null>(null);
  const submitting = useRef(false);
  // The guest checkout cookie is issued before the first submit so a lost
  // first response cannot leave the retry under a different guest identity.
  const sessionReadyRef = useRef<Promise<CheckoutSessionReadiness> | null>(null);
  const [admission,setAdmission]=useState<"loading"|"enabled"|"disabled"|"unavailable">("loading");
  const [quotation,setQuotation]=useState<{body:string;value:Quote|null;error:string|null}|null>(null);
  // Free-shipping quick picks come from the server's active coverage; the
  // checkout quote stays the only authority on whether a city actually ships.
  const [coveredCities,setCoveredCities]=useState<string[]>([]);
  // Courier delivery options arrive only when free city coverage does not
  // cover the destination; selection resets whenever the cart or address changes.
  const [rates, setRates] = useState<CourierRates | null>(null);
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [selectedQuoteId,setSelectedQuoteId]=useState<string|null>(null);
  const [mapsAvailable, setMapsAvailable] = useState(false);
  const [pinConfirmation, setPinConfirmation] = useState<{ pin: DeliveryPinInput; deadline: number } | null>(null);
  const [pinExpired, setPinExpired] = useState(false);
  const pin = pinConfirmation?.pin ?? null;
  const pinDeadline = pinConfirmation?.deadline;
  const [pickerRevision, setPickerRevision] = useState(0);
  // Saved account addresses for logged-in customers (null = not loaded/guest).
  const [savedAddresses,setSavedAddresses]=useState<SavedAddress[]|null>(null);
  const [selectedAddressId,setSelectedAddressId]=useState<string|null>(null);
  const checkoutCity = coveredCities.find(city => city.toLowerCase() === form.city.trim().toLowerCase()) ?? form.city.trim();
  const cartLines = lines.map(({ line }) => ({ productId: line.productId, sizeId: line.sizeId, quantity: line.quantity }));
  const delivery = {
    ...(form.name.trim() ? { name: form.name.trim() } : {}),
    phone: form.phone.trim(),
    address: form.address.trim(),
    city: checkoutCity,
    ...(form.postalCode.trim() ? { postalCode: form.postalCode.trim() } : {}),
    ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
    ...(pin ? { pin } : {}),
  };
  const requestBody = JSON.stringify({
    lines: cartLines,
    customerEmail: form.email.trim(),
    ...(delivery.name ? { customerName: delivery.name } : {}),
    delivery,
    ...(promoCode ? { promoCode } : {}),
  });
  const notesTooLong = form.notes.trim().length > DELIVERY_NOTES_LIMIT;
  const formValid = !notesTooLong && form.email.includes("@") && delivery.phone.length >= 8 && delivery.address.length >= 8 && checkoutCity.length >= 2;
  const quoteKey = JSON.stringify([quoteRevision, requestBody]);
  const quote = quotation?.body === quoteKey ? quotation.value : null;
  const quoteError = quotation?.body === quoteKey ? quotation.error : null;
  const recover=useCallback(async()=>{
    let attemptKey:string|null=null;
    try{const held=JSON.parse(localStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY)??"null");if(typeof held?.key==="string")attemptKey=held.key;}catch{/* Server-owned current attempt is still recoverable. */}
    const response=await fetch("/api/checkout/current",{headers:attemptKey?{"idempotency-key":attemptKey}:{},cache:"no-store",signal:timeoutSignal(10000)});const body=await response.json();
    if(!response.ok||!body.ok)throw new Error("Recovery unavailable");
    if(body.data?.checkoutToken){
      try{rememberRecoveredCheckout(localStorage,body.data.checkoutToken);}catch{/* Storage access must not block authoritative recovery. */}
      router.replace(`/checkout/success?checkout=${encodeURIComponent(body.data.checkoutToken)}`);return true;}
    if(body.data?.state==="reconciliation_exception"){setPhase("exception");return true;}
    return false;
  },[router]);

  useEffect(() => { if (hydrated && count > 0) trackEvent("begin_checkout", { item_count: count }); }, [hydrated, count]);
  useEffect(() => {
    let active=true;
    // Every coverage field is untrusted JSON: normalize through explicit type
    // guards so no `any` escapes Array.isArray's unknown->any[] narrowing.
    const asRecord=(value:unknown):Record<string,unknown>|null=>typeof value==="object"&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:null;
    const cityList=(value:unknown):string[]=>Array.isArray(value)?value.filter((entry):entry is string=>typeof entry==="string"&&entry.trim().length>=2&&entry.trim().length<=80):[];
    const policyCities=(value:unknown):string[]=>{
      if(typeof value!=="object"||value===null||!("cities" in value))return[];
      return cityList(value.cities);
    };
    fetch("/api/shipping/coverage",{cache:"no-store"}).then(async response=>{
      if(!active||!response.ok)return;
      const body=asRecord(await response.json().catch(()=>null));
      const data=asRecord(body&&body.ok===true?body.data:null);
      const rawPolicies=data?.policies;
      const policies:unknown[]=Array.isArray(rawPolicies)?rawPolicies:[];
      if(active)setCoveredCities(policies.flatMap(policyCities).slice(0,20));
    }).catch(()=>{/* Manual entry stays fully available. */});
    return()=>{active=false;};
  },[]);
  /** Canonicalize a provider city to the exact approved coverage string so the
   *  dropdown always receives a selectable value; unmatched cities keep the
   *  provider spelling and surface through the "Kota lain…" path below. */
  const coveredCitiesRef=useRef<string[]>([]);
  useEffect(()=>{coveredCitiesRef.current=coveredCities;},[coveredCities]);
  const canonicalCity=useCallback((city:string|undefined):string|null=>{
    const trimmed=city?.trim();
    if(!trimmed)return null;
    return coveredCitiesRef.current.find((covered)=>covered.toLowerCase()===trimmed.toLowerCase())??trimmed;
  },[]);
  useEffect(() => {
    if (pinDeadline === undefined) return;
    const expire = () => {
      if (Date.now() < pinDeadline) return;
      setPinConfirmation(null);
      setPinExpired(true);
      setQuoteRevision(value => value + 1);
    };
    const timer = setTimeout(expire, Math.max(0, pinDeadline - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [pinDeadline]);

  const confirmLocation = (
    confirmed: DeliveryPinInput | null,
    selection?: { label: string; address?: Partial<Pick<DeliveryAddressInput, "city" | "postalCode">> },
    deadline?: number,
  ) => {
    setPinConfirmation(confirmed && deadline !== undefined ? { pin: confirmed, deadline } : null);
    setPinExpired(false);
    setQuoteRevision(value => value + 1);
    if (!selection) return;
    const savedPin = savedAddresses?.find(row => row.id === selectedAddressId)?.pin;
    const reconfirmingSaved = !!savedPin && confirmed?.latitude === savedPin.latitude && confirmed.longitude === savedPin.longitude;
    if (!reconfirmingSaved) setSelectedAddressId(null);
    setForm(current => ({
      ...current,
      address: reconfirmingSaved ? current.address : selection.label.trim().length <= 240 ? selection.label.trim() : "",
      city: canonicalCity(selection.address?.city) ?? (reconfirmingSaved ? current.city : ""),
      postalCode: selection.address?.postalCode?.trim() || (reconfirmingSaved ? current.postalCode : ""),
      // Never carry saved building instructions into a different confirmed destination.
      notes: !reconfirmingSaved && selectedAddressId ? "" : current.notes,
    }));
  };
  /** Explicit saved-address pick: fills the delivery fields from one account record — the customer's one-tap full
   *  fill for logged-in users. Manual edits afterwards stay free-form. */
  const applySavedAddress=useCallback((row:SavedAddress)=>{
    setForm(form=>({...form,
      name:row.address.recipientName?.trim()||form.name,
      phone:row.address.recipientPhone?.trim()||form.phone,
      address:row.address.fullAddress?.trim()||form.address,
      city:canonicalCity(row.address.city)??form.city,
      postalCode:row.address.postalCode?.trim()||form.postalCode,
      notes:savedDeliveryNotes(row.address)}));
    setPinConfirmation(null);
    setPinExpired(false);
    setQuoteRevision(value => value + 1);
    setPickerRevision(value => value + 1);
    setSelectedAddressId(row.id);
  },[canonicalCity]);
  // Logged-in convenience: load saved addresses once; the DEFAULT address
  // auto-applies on load (fill-empty-only, so nothing typed is overwritten) —
  // "the account default is the checkout default until changed".
  useEffect(()=>{
    let active=true;
    void (async()=>{
      const response=await fetch("/api/auth/session",{cache:"no-store"}).catch(()=>null);
      const payload=await response?.json().catch(()=>null);
      if(!active||!response?.ok)return;
      setMapsAvailable(payload?.data?.mapsAvailable === true);
      if(payload?.data?.authenticated!==true)return;
      const email = payload.data.user?.email;
      if (typeof email === "string") setForm(current => current.email ? current : { ...current, email });
      const addressesResponse=await fetch("/api/account/addresses",{cache:"no-store"}).catch(()=>null);
      const addressesPayload=await addressesResponse?.json().catch(()=>null);
      if(!active||!addressesResponse?.ok||addressesPayload?.ok!==true||!Array.isArray(addressesPayload.data))return;
      const rows=(addressesPayload.data as unknown[]).map((entry):SavedAddress|null=>{
        if(typeof entry!=="object"||entry===null)return null;
        const record=entry as Record<string,unknown>;
        const address=typeof record.address==="object"&&record.address!==null?record.address as Record<string,unknown>:null;
        const text=(value:unknown)=>typeof value==="string"?value.trim():"";
        if(typeof record.id!=="string"||!address)return null;
        const point = record.pin as Partial<OrderDeliveryPoint> | null | undefined;
        const pin = point && typeof point.latitude === "number" && typeof point.longitude === "number" &&
          Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180
          ? { latitude: point.latitude, longitude: point.longitude } : null;
        return {id:record.id,isDefault:record.isDefault===true,pin,
          address:{recipientName:text(address.recipientName),recipientPhone:text(address.recipientPhone),fullAddress:text(address.fullAddress),city:text(address.city),postalCode:text(address.postalCode),building:text(address.building),rt:text(address.rt),rw:text(address.rw),notes:text(address.notes)}};
      }).filter((row):row is SavedAddress=>row!==null);
      if(!active||rows.length===0)return;
      setSavedAddresses(rows);
      const preferred=rows.find(row=>row.isDefault)??rows[0];
      if(!preferred)return;
      setForm(form=>({...form,
        ...(form.name.trim()===""&&preferred.address.recipientName?{name:preferred.address.recipientName}:{}),
        ...(form.phone.trim()===""&&preferred.address.recipientPhone?{phone:preferred.address.recipientPhone}:{}),
        ...(form.address.trim()===""&&preferred.address.fullAddress?{address:preferred.address.fullAddress}:{}),
        ...(form.city.trim()===""&&preferred.address.city?{city:canonicalCity(preferred.address.city)??preferred.address.city}:{}),
        ...(form.postalCode.trim()===""&&preferred.address.postalCode?{postalCode:preferred.address.postalCode}:{}),
        ...(form.notes.trim()===""&&form.address.trim()===""&&form.city.trim()===""&&form.postalCode.trim()===""?{notes:savedDeliveryNotes(preferred.address)}:{})}));
      setSelectedAddressId(preferred.id);
    })();
    return()=>{active=false;};
  },[canonicalCity]);
  useEffect(() => {
    let active=true;
    sessionReadyRef.current=withCheckoutLock(prepareCheckoutSession);
    void sessionReadyRef.current.then(async ready=>{
      if(!active)return;
      setAdmission(ready.ready?ready.admission:"unavailable");
      if(!ready.ready)return;
      // Recovery and the held-attempt inspection are best-effort: a transient
      // /current failure or blocked storage (iOS "Block All Cookie") must
      // never flip an already-resolved admission back to unavailable — the
      // form stays fillable and the pay button keeps its own honest gate.
      try{
        if(await recover())return;
        const held=localStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY)??sessionStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY);
        if(held){if(!localStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY))localStorage.setItem(CHECKOUT_ATTEMPT_STORAGE_KEY,held);setPhase("unknown");}
      }catch{/* Automatic recovery is optional; manual checkout continues. */}
    }).catch(()=>{if(active)setAdmission("unavailable");});
    return()=>{active=false;};
  }, [recover]);
  useEffect(()=>{
    if(!formValid||!lines.length)return;
    const abort=new AbortController();
    const timer=setTimeout(()=>{void fetch("/api/checkout/quote",{method:"POST",headers:{"content-type":"application/json"},body:requestBody,cache:"no-store",signal:abort.signal}).then(async response=>{
      const result=await response.json();if(abort.signal.aborted)return;
      const success = response.ok && result.ok;
      const error = result.code === "DELIVERY_PIN_INVALID" ? PIN_RECONFIRM : "Harga, promo, atau pengiriman belum dapat diverifikasi.";
      setQuotation({body:quoteKey,value:success?result.data:null,error:success?null:error});
    }).catch(()=>{if(!abort.signal.aborted)setQuotation({body:quoteKey,value:null,error:"Ringkasan checkout belum dapat diperoleh."});});},250);
    return()=>{abort.abort();clearTimeout(timer);};
  },[requestBody,quoteKey,formValid,lines.length]);
  const needsCourier = Boolean(formValid && lines.length && quote?.stockAvailable && !quote.shippingAvailable);
  const ratesBody = JSON.stringify({ lines: cartLines, delivery });
  const ratesKey = needsCourier && (delivery.postalCode || pin) ? JSON.stringify([quoteRevision, ratesBody]) : null;
  const currentRates = ratesKey !== null && rates?.key === ratesKey ? rates : null;
  const deliveryOptions = currentRates?.options ?? [];
  const rateDeadline = currentRates?.expiresAt;
  useEffect(() => {
    if (rateDeadline === undefined) return;
    const expire = () => {
      if (Date.now() < rateDeadline) return;
      setRates(current => current?.key === ratesKey && current?.expiresAt === rateDeadline
        ? { key: current.key, options: [], note: RATE_EXPIRED, expired: true }
        : current);
    };
    const timer = setTimeout(expire, Math.max(0, rateDeadline - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [ratesKey, rateDeadline]);
  const deliveryNote = needsCourier && !ratesKey ? "Masukkan kode pos untuk menghitung ongkir." : currentRates?.note;
  useEffect(() => {
    if (!ratesKey) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      void fetch("/api/shipping/rates", {
        method: "POST", headers: { "content-type": "application/json" }, body: ratesBody, cache: "no-store", signal: abort.signal,
      }).then(async response => {
        const result = await response.json();
        if (abort.signal.aborted) return;
        if (response.ok && result.ok && result.data?.shipping?.mode === "courier" && Array.isArray(result.data.shipping.options)) {
          const expiresAt = Date.parse(result.data.shipping.validUntil);
          if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
            setRates({ key: ratesKey, options: [], note: RATE_EXPIRED, expired: true });
            return;
          }
          const options: DeliveryOption[] = result.data.shipping.options;
          setRates({ key: ratesKey, options, note: null, expiresAt });
          setSelectedQuoteId(options[0]?.quoteId ?? null);
          return;
        }
        const note = result.code === "DELIVERY_PIN_INVALID" ? PIN_RECONFIRM
          : result.data?.shipping?.reason === "missing_postal_code" ? "Masukkan kode pos untuk menghitung ongkir."
          : "Belum ada layanan kurir untuk alamat ini.";
        setRates({ key: ratesKey, options: [], note });
      }).catch(() => {
        if (!abort.signal.aborted) setRates({ key: ratesKey, options: [], note: "Opsi pengiriman belum dapat diperoleh." });
      });
    }, 300);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [ratesKey, ratesBody]);

  if (!hydrated) return <div className="checkout-page" aria-busy="true"><p className="cart-loading">Memuat checkout…</p></div>;

  if (count === 0 || lines.length === 0) {
    return <div className="checkout-page empty-cart">
      <div className="slice-mark" aria-hidden="true">✦</div>
      <h1>Tidak ada yang bisa di-checkout.</h1>
      <p>Keranjang Anda kosong. Pilih produk Yubie terlebih dahulu.</p>
      <Link className="button primary" href="/products">Lihat produk <span>→</span></Link>
    </div>;
  }

  const subtotal = quote?.subtotalAmount??lines.reduce((sum,item)=>sum+item.lineTotal,0);
  const selectedOption = deliveryOptions.find(option => option.quoteId === selectedQuoteId) ?? null;
  const courierShippingIdr=selectedOption?selectedOption.totalShippingIdr:null;
  const canPay=!pinExpired&&admission==="enabled"&&!!quote?.stockAvailable&&(!!quote?.shippingAvailable||courierShippingIdr!==null)&&(typeof quote?.totalAmount==="number"||courierShippingIdr!==null);
  const displayShipping=quote?.shippingAvailable?quote.shippingAmount:courierShippingIdr;
  const total=quote?(quote.totalAmount??(courierShippingIdr!==null?subtotal-(quote.discountAmount??0)+courierShippingIdr:null)):null;
  const hasFlour=lines.some(({line})=>line.productId==="flour");
  const submit=async(event?:React.FormEvent)=>{
    event?.preventDefault();
    if (submitting.current || !formValid || !canPay || phase === "redirecting") return;
    if (pinDeadline !== undefined && Date.now() >= pinDeadline) return;
    if (!quote?.shippingAvailable && rateDeadline !== undefined && Date.now() >= rateDeadline) return;
    submitting.current = true;
    setPhase("creating");setErrorMessage(null);setSupportTrace(null);let submitted=false;
    try{
      const ready=await(sessionReadyRef.current??=withCheckoutLock(prepareCheckoutSession));
      if(!ready.ready||ready.admission!=="enabled"){setAdmission(ready.ready ? "disabled" : "unavailable");setPhase("unavailable");return;}
      await withCheckoutLock(async()=>{
        if(await recover())return;
        if(localStorage.getItem(CHECKOUT_ATTEMPT_STORAGE_KEY)){setPhase("unknown");return;}
        const attempt=await storedAttemptForRequest(localStorage,requestBody,crypto.randomUUID());attemptRef.current=attempt;
        const trace = crypto.randomUUID();
        setSupportTrace(trace);
        submitted=true;
        const response=await fetch("/api/checkout",{method:"POST",headers:{"content-type":"application/json","idempotency-key":attempt.key,"x-request-id":trace},body:JSON.stringify({...JSON.parse(requestBody),...(selectedOption?{shippingQuoteId:selectedOption.quoteId}:{})}),cache:"no-store",signal:timeoutSignal(20000)});
        const payload=await response.json().catch(()=>null);const outcome=classifyCheckoutResponse(response.status,payload);
        const responseId = response.headers.get("x-request-id");
        if (responseId && /^[A-Za-z0-9_-]{1,64}$/.test(responseId)) setSupportTrace(responseId);
        if(outcome==="redirect"){
          if(typeof payload.data.checkoutToken==="string")localStorage.setItem(CHECKOUT_ATTEMPT_STORAGE_KEY,JSON.stringify({...attempt,checkoutToken:payload.data.checkoutToken}));
          trackEvent("add_payment_info",{item_count:count,value:payload.data.totalAmount});setMode("live");setPhase("redirecting");window.location.assign(payload.data.redirectUrl);return;
        }
        if(outcome==="pending"){setPhase("unknown");return;}
        if(outcome==="unavailable"){localStorage.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);setPhase("unavailable");setAdmission("disabled");return;}
        if(outcome==="preview"){localStorage.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);setMode("preview");setPhase("form");return;}
        if(outcome==="quote_stale"||outcome==="shipping_unavailable"){
          localStorage.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);setPhase("form");
          setQuoteRevision(value => value + 1);
          setErrorMessage(outcome==="shipping_unavailable" ? "Pengiriman belum tersedia untuk alamat ini. Periksa kota dan kode pos." : "Opsi pengiriman sudah berubah. Pilih ulang layanan kurir.");return;
        }
        if(outcome==="sold_out"||outcome==="invalid"||outcome==="provider_refused"){
          if (await recover()) return;
          if (payload?.code === "DELIVERY_PIN_INVALID") {
            setPinConfirmation(null);
            setPinExpired(true);
            setQuoteRevision(value => value + 1);
            setPickerRevision(value => value + 1);
          }
          localStorage.removeItem(CHECKOUT_ATTEMPT_STORAGE_KEY);
          setPhase(outcome==="sold_out"?"stock_unavailable":"error");setErrorMessage(outcome==="sold_out"?"Stok item berubah. Keranjang tetap tersimpan; periksa varian dan jumlahnya.":outcome==="provider_refused"?"Penyedia pembayaran menolak permintaan. Hubungi Yubie jika masalah berulang.":payload?.code === "DELIVERY_PIN_INVALID" ? PIN_RECONFIRM : "Data checkout belum valid. Periksa kembali isian Anda.");return;
        }
        setPhase("unknown");
      });
    }catch{
      setPhase(submitted||attemptRef.current?"unknown":"unavailable");
      if(!submitted&&!attemptRef.current)setErrorMessage("Sesi checkout belum dapat disiapkan. Pesanan belum dikirim.");
    } finally {
      submitting.current = false;
    }
  };

  const busy = phase === "creating" || phase === "redirecting";
  const coveredCityMatch = coveredCities.find((city) => city.toLowerCase() === form.city.trim().toLowerCase()) ?? null;
  const editDestination = (field: "address" | "city" | "postalCode", value: string) => {
    setForm(current => ({ ...current, [field]: value, ...(selectedAddressId !== null && current[field] !== value ? { notes: "" } : {}) }));
    setSelectedAddressId(null);
    setPinConfirmation(null);
    setPinExpired(false);
    setQuoteRevision(revision => revision + 1);
    setPickerRevision(revision => revision + 1);
  };

  return <div className="checkout-page">
    <header><span className="eyebrow">CHECKOUT</span><h1>Checkout</h1></header>
    <div className="checkout-grid">
      <section aria-label="Detail checkout">
        {mode === "preview" && <div className="checkout-status" role="status">
          <strong>Mode pembayaran demo sedang aktif.</strong>
          <p>Pesanan telah divalidasi, tetapi halaman pembayaran belum dibuat karena konfigurasi pembayaran produksi belum aktif.</p>
          {hasFlour && <PurchaseOptions productSlug="yubie-flour" productId="flour" placement="checkout" />}
        </div>}
        {(admission==="disabled"||admission==="unavailable"||phase==="unavailable")&&<div className="checkout-status" role="status"><strong>Pembayaran belum tersedia.</strong><p>{admission === "disabled" ? "Pembayaran baru belum dibuka." : "Ketersediaan pembayaran belum dapat diperiksa."} Isi keranjang tetap tersimpan. Status pesanan yang sudah ada tetap dapat diperiksa.</p><button className="button warm" type="button" onClick={()=>window.location.reload()}>Periksa ketersediaan</button></div>}
        {phase==="exception"&&<div className="checkout-status" role="alert"><strong>Status pesanan perlu ditinjau.</strong><p>Jangan membuat pembayaran baru. Tim Yubie perlu merekonsiliasi percobaan yang sudah ada.</p></div>}
        {(phase === "pending"||phase==="unknown") && <div className="checkout-status" role="status">
          <strong>Status pembayaran belum dapat dipastikan.</strong>
          <p>Kami belum menerima kepastian dari penyedia pembayaran. Jangan membuat pesanan atau pembayaran kedua. Tombol di bawah melanjutkan percobaan yang sama.</p>
          <button className="button primary full" type="button" onClick={() => {void recover().catch(()=>setErrorMessage("Status belum dapat diperoleh. Jangan melakukan pembayaran kedua."));}}>Cek status</button>
          {errorMessage&&<p role="alert">{errorMessage}</p>}
          <PurchaseOptions productSlug="yubie-flour" productId="flour" placement="checkout" />
        </div>}
        {mode !== "live" && !["pending","unknown","exception"].includes(phase) && <form className="checkout-form" onSubmit={submit} noValidate>
          {/* Typing is never gated on admission: on browsers where the session
              probe fails (no Web Locks/AbortSignal.timeout on iOS <16.4, blocked
              storage, flaky mobile network) the customer can still fill the
              form; only the pay button below carries the admission gate. */}
          <fieldset disabled={busy}>
            <legend>1 · Kontak</legend>
            <label>Email<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} autoComplete="email" required aria-invalid={!form.email.includes("@")} />{phase !== "creating" && form.email.length > 3 && !form.email.includes("@") && <small>Masukkan email yang valid.</small>}</label>
            <p className="checkout-note">Sudah punya akun? <Link href="/login?next=/checkout">Lanjut dengan Google</Link> — atau lanjut sebagai tamu.</p>
          </fieldset>
          <fieldset disabled={busy}>
            <legend>2 · Pengiriman</legend>
            {savedAddresses!==null&&savedAddresses.length>0&&<div className="saved-addresses">
              <span className="checkout-note strong">Alamat tersimpan</span>
              <ul className="address-list saved-address-list">
                {savedAddresses.map(row=><li key={row.id} className={selectedAddressId===row.id?"selected":""}>
                  <button type="button" className="saved-address-option" aria-pressed={selectedAddressId===row.id} onClick={()=>applySavedAddress(row)}>
                    <span className="saved-address-label">{row.address.fullAddress}<span className="address-default">{row.isDefault?"Utama":null}</span></span>
                    <span className="saved-address-meta">{row.address.recipientName} · {row.address.city} {row.address.postalCode}</span>
                  </button>
                </li>)}
              </ul>
            </div>}
            <LocationPicker key={pickerRevision} available={mapsAvailable} pin={pin} savedPoint={savedAddresses?.find(row => row.id === selectedAddressId)?.pin} onConfirm={confirmLocation} manualId="checkout-address" />
            <label>No. WhatsApp<input type="tel" inputMode="tel" maxLength={24} value={form.phone} onChange={event => setForm({ ...form, phone: event.target.value })} autoComplete="tel" required /></label>
            <details className="wide">
              <summary>Detail tambahan</summary>
              <label>Nama penerima<input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} autoComplete="name" maxLength={80} /></label>
            </details>
            <label className="wide"><span id="checkout-delivery-notes-label">Catatan pengiriman (opsional)</span><textarea id="checkout-delivery-notes" aria-labelledby="checkout-delivery-notes-label" rows={2} maxLength={DELIVERY_NOTES_LIMIT} value={form.notes} onChange={event => setForm(current => ({ ...current, notes: event.target.value }))} aria-invalid={notesTooLong} aria-describedby="checkout-delivery-notes-hint" /></label>
            <small id="checkout-delivery-notes-hint" className="checkout-note wide">{notesTooLong ? "Catatan alamat tersimpan melebihi 240 karakter. Ringkas catatan sebelum melanjutkan." : "Rumah, gedung, unit, RT/RW, atau petunjuk kurir. Catatan alamat tersimpan dikosongkan jika tujuan diubah; periksa kembali petunjuk kurir."}</small>
            <label className="wide">Alamat lengkap<textarea id="checkout-address" rows={3} maxLength={240} value={form.address} onChange={event => editDestination("address", event.target.value)} autoComplete="street-address" required /></label>
            <label>Kode pos<input value={form.postalCode} maxLength={12} onChange={event => editDestination("postalCode", event.target.value)} inputMode="numeric" autoComplete="postal-code" /></label>
            <label>Kota / Kabupaten<input list="checkout-covered-cities" value={form.city} onChange={event => editDestination("city", event.target.value)} onBlur={() => setForm(current => ({ ...current, city: canonicalCity(current.city) ?? "" }))} autoComplete="address-level2" maxLength={80} required /></label>
            <datalist id="checkout-covered-cities">{[...new Set(coveredCities)].map(city => <option key={city} value={city} />)}</datalist>
            <small className="city-hint wide" role="status">
              {form.city.trim()===""
                ? "Kota pengiriman terisi otomatis dari lokasi, pencarian alamat, atau alamat tersimpan di atas."
                : coveredCityMatch
                  ? `Gratis ongkir dapat berlaku di ${coveredCityMatch}. Lihat hasil verifikasi alamat di ringkasan pesanan.`
                  : coveredCities.length===0
                    ? "Gratis ongkir berlaku untuk kota tertentu — ketersediaan diverifikasi otomatis dari alamat Anda."
                    : `Gratis ongkir (Rp0) saat ini tersedia untuk: ${coveredCities.join(", ")}. Di luar area itu, ongkir kurir dihitung otomatis dari alamat lengkap.`}
            </small>
            {deliveryOptions.length>0&&<div className="courier-options" role="radiogroup" aria-label="Pilihan layanan kurir">
              {deliveryOptions.map(option=><label key={option.quoteId} className="courier-option">
                <input type="radio" name="yubie-courier" checked={selectedQuoteId===option.quoteId} onChange={()=>setSelectedQuoteId(option.quoteId)} />
                <span className="courier-name">{option.courierServiceName??option.courierServiceCode}{option.courierCompany?` · ${option.courierCompany}`:""}</span>
                <span className="courier-eta">{option.durationDescription??(option.deliveryType==="now"?"Instan":"Terjadwal")}</span>
                <span className="courier-price">{formatRupiah(option.totalShippingIdr)}</span>
              </label>)}
            </div>}
            {pinExpired && <p className="checkout-note" role="status">{PIN_RECONFIRM}</p>}
            {deliveryNote&&<p className="checkout-note" role="status">{deliveryNote}</p>}
            {currentRates?.expired && <button className="button warm" type="button" onClick={() => setQuoteRevision(value => value + 1)}>Periksa kembali ongkir</button>}
          </fieldset>
          <fieldset disabled={busy}>
            <legend>3 · Pembayaran</legend>
            <p className="checkout-note">Anda akan diarahkan ke halaman pembayaran aman milik penyedia pembayaran untuk menyelesaikan transaksi.</p>
            <p className="checkout-note">Dengan melanjutkan pemesanan, Anda menyetujui <Link href="/terms">Syarat &amp; Ketentuan Yubie</Link> dan telah membaca <Link href="/privacy">Kebijakan Privasi</Link> serta <Link href="/refund-policy">Kebijakan Pengembalian Dana</Link>.</p>
          </fieldset>
          {(errorMessage||quoteError)&&<p className="checkout-error" role="alert">{errorMessage??quoteError}</p>}
          {quote&&!quote.stockAvailable&&<p role="status">Stok item belum tersedia atau belum terverifikasi.</p>}
          <button className="button primary full" type="submit" disabled={!formValid || !canPay || busy}>
            {busy ? "Menyiapkan pembayaran…" : total===null?"Pembayaran belum tersedia":`Bayar ${formatRupiah(total)} →`}
          </button>
        </form>}
        {mode === "live" && <div className="checkout-status" role="status"><strong>Mengalihkan ke halaman pembayaran…</strong><p>Jika tidak terbuka otomatis, kembali ke halaman ini dan coba lagi.</p></div>}
      </section>
      <aside aria-label="Ringkasan pesanan">
        <span className="eyebrow">RINGKASAN PESANAN</span>
        {lines.map(({ line, product, size, lineTotal }) => <div key={`${line.productId}-${line.sizeId}`}><span>{product.name} · {size.label} × {line.quantity}</span><span>{formatRupiah(lineTotal)}</span></div>)}
        <div><span>Subtotal</span><span>{formatRupiah(subtotal)}</span></div>
        <form className="promo-form" onSubmit={(event) => { event.preventDefault(); const data = new FormData(event.currentTarget); applyPromo(String(data.get("promo") ?? "")); }}>
          <label htmlFor="checkout-promo">Kode promo</label>
          <div><input id="checkout-promo" name="promo" defaultValue={promoCode ?? ""} placeholder="Masukkan kode promo" autoCapitalize="characters" /><button type="submit">Terapkan</button></div>
        </form>
        {!!quote?.discountAmount&&<div className="discount-row"><span>Diskon terverifikasi <button type="button" onClick={clearPromo}>Hapus</button></span><span>−{formatRupiah(quote.discountAmount)}</span></div>}
        {displayShipping!==null&&displayShipping!==undefined&&<div><span>Ongkir</span><span>{displayShipping===0?"Gratis":formatRupiah(displayShipping)}</span></div>}
        <div className="total"><span>Total final</span><span>{total===null?"Belum tersedia":formatRupiah(total)}</span></div>
        {quote?.shippingAvailable&&quote.shippingAmount===0&&total!==null&&<p className="checkout-note free-shipping" role="status">🚚 Gratis ongkir ke {checkoutCity} — termasuk dalam total.</p>}
        <p>Ongkir dan total final diverifikasi oleh server sebelum halaman pembayaran dibuat.</p>
        <Link className="button warm full" href="/cart">Kembali ke keranjang</Link>
      </aside>
    </div>
    {supportTrace && phase !== "redirecting" && <p className="checkout-note">Kode bantuan: {supportTrace}</p>}
  </div>;
}
