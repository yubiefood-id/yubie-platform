"use client";
import { useEffect, useRef, useState } from "react";
import { DELIVERY_PIN_PROOF_TTL_MS, type DeliveryAddressInput, type DeliveryPinInput, type OrderDeliveryPoint } from "@yubie/domain";
import { CustomerRequestError, customerRequest } from "@/lib/customer-api";
import { DeliveryMap } from "./delivery-map";
interface Suggestion { id: string; label: string; }
interface Selection {
  label: string; latitude: number; longitude: number;
  address?: Partial<Pick<DeliveryAddressInput, "city" | "province" | "district" | "postalCode">>;
}
function locationFailure(error: unknown, fallback: string): string {
  if (!(error instanceof CustomerRequestError)) return fallback;
  const message = error.code === "RATE_LIMITED"
    ? "Terlalu banyak pencarian lokasi. Coba lagi nanti atau masukkan alamat manual."
    : error.code === "LOCATION_OUTSIDE_SERVICE_AREA"
      ? "Titik ini belum dapat dikonfirmasi untuk pengiriman di Indonesia."
      : fallback;
  return error.trace ? `${message} Kode bantuan: ${error.trace}.` : message;
}
type Candidate = Omit<DeliveryPinInput, "confirmed">;
interface ResolvedPoint {
  pin: DeliveryPinInput;
  selection: Selection;
  proofDeadline: number;
}

export function LocationPicker({ available, pin, savedPoint, onConfirm, manualId }: { available: boolean; savedPoint?: OrderDeliveryPoint | null | undefined; pin?: DeliveryPinInput | null | undefined; onConfirm(pin: DeliveryPinInput | null, selection?: Selection, proofDeadline?: number): void; manualId: string }) {
  const [candidate, setCandidate] = useState<Candidate | null>(null), [message, setMessage] = useState("");
  const [resolvedPoint, setResolvedPoint] = useState<ResolvedPoint | null>(null);
  const [search, setSearch] = useState(""), [searching, setSearching] = useState(false), [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]), [preview, setPreview] = useState("");
  const sessionToken = useRef<string | null>(null), active = useRef(true), generation = useRef(0);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    if (!available || !searching || search.trim().length < 3) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      sessionToken.current ??= crypto.randomUUID();
      customerRequest<Suggestion[]>("/api/locations/autocomplete", "POST", { query: search, sessionToken: sessionToken.current })
        .then(rows => { if (!cancelled) setSuggestions(rows); })
        .catch(error => { if (!cancelled) { setSuggestions([]); setMessage(locationFailure(error, "Pencarian belum tersedia. Masukkan alamat secara manual.")); } });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [available, search, searching]);

  const locate = () => {
    setResolvedPoint(null);
    if (!navigator.geolocation) { setMessage("Perangkat ini belum mendukung lokasi. Masukkan alamat manual."); return; }
    const current = ++generation.current;
    setBusy(true); setMessage(""); setCandidate(null); setPreview(""); onConfirm(null);
    navigator.geolocation.getCurrentPosition(async position => {
      if (!active.current || current !== generation.current) return;
      const next: Candidate = { latitude: position.coords.latitude, longitude: position.coords.longitude, source: "device", accuracyMeters: position.coords.accuracy };
      setCandidate(next);
      setMessage(position.coords.accuracy > 250 ? "Lokasi belum cukup akurat. Sesuaikan pin di peta atau masukkan alamat manual." : "Periksa titik pengiriman sebelum mengonfirmasi.");
      if (available) {
        try { const result = await customerRequest<Selection | null>("/api/locations/reverse-geocode", "POST", { latitude: next.latitude, longitude: next.longitude }); if (active.current && current === generation.current) setPreview(result?.label ?? ""); } catch { /* Manual fields remain available. */ }
      }
      if (active.current && current === generation.current) setBusy(false);
    }, error => {
      if (!active.current || current !== generation.current) return;
      setBusy(false);
      setMessage(error.code === 1 ? "Izin lokasi ditolak. Cari alamat atau masukkan secara manual."
        : error.code === 3 ? "Waktu mencari lokasi habis. Coba lagi atau masukkan alamat manual."
          : "Lokasi perangkat tidak dapat diperoleh. Cari alamat atau masukkan secara manual.");
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 });
  };
  const choose = async (suggestion: Suggestion) => {
    setResolvedPoint(null);
    const current = ++generation.current; setBusy(true); setSearching(false); setSuggestions([]); setCandidate(null); setPreview(""); onConfirm(null);
    try {
      const result = await customerRequest<Selection | null>("/api/locations/details", "POST", { placeId: suggestion.id, sessionToken: sessionToken.current });
      if (!active.current || current !== generation.current) return;
      if (!result) { setMessage("Lokasi belum ditemukan di area pengiriman. Masukkan alamat Indonesia secara manual."); return; }
      setCandidate({ latitude: result.latitude, longitude: result.longitude, source: "google" }); setPreview(result.label); setMessage("Periksa titik pengiriman sebelum mengonfirmasi.");
    } catch (error) { if (active.current && current === generation.current) setMessage(locationFailure(error, "Lokasi belum dapat dipilih. Masukkan alamat secara manual.")); }
    finally { sessionToken.current = null; if (active.current && current === generation.current) setBusy(false); }
  };
  const manual = () => {
    setResolvedPoint(null);
    generation.current++; setBusy(false); setSearching(false); setSuggestions([]); setCandidate(null); setPreview(""); onConfirm(null);
    document.getElementById(manualId)?.focus();
  };
  const moved = (point: { latitude: number; longitude: number }) => {
    setResolvedPoint(null);
    generation.current++; setBusy(false); setCandidate({ latitude: point.latitude, longitude: point.longitude, source: "map" }); setPreview(""); setMessage(""); onConfirm(null);
  };
  const confirm = async () => {
    if (!candidate || !available) return;
    if (resolvedPoint) {
      setResolvedPoint(null);
      if (Date.now() < resolvedPoint.proofDeadline) {
        onConfirm(resolvedPoint.pin, resolvedPoint.selection, resolvedPoint.proofDeadline);
        setCandidate(null); setPreview(""); setMessage("");
        return;
      }
    }
    const current = ++generation.current; setBusy(true); setMessage("");
    const proofDeadline = Date.now() + DELIVERY_PIN_PROOF_TTL_MS;
    try {
      const proof = await customerRequest<{ validationToken: string; selection?: Selection }>("/api/locations/confirm", "POST", { latitude: candidate.latitude, longitude: candidate.longitude });
      if (!active.current || current !== generation.current) return;
      const selection = proof.selection;
      if (selection && (selection.latitude !== candidate.latitude || selection.longitude !== candidate.longitude)) {
        const adjusted: Candidate = { latitude: selection.latitude, longitude: selection.longitude, source: "map" };
        setCandidate(adjusted);
        setPreview(selection.label);
        setResolvedPoint({ pin: { ...adjusted, confirmed: true, validationToken: proof.validationToken }, selection, proofDeadline });
        setMessage("Alamat yang ditemukan memiliki titik berbeda. Periksa dan konfirmasi titik alamat.");
        return;
      }
      onConfirm({ ...candidate, confirmed: true, validationToken: proof.validationToken }, selection, proofDeadline); setCandidate(null); setPreview("");
    } catch (error) { if (active.current && current === generation.current) setMessage(locationFailure(error, "Titik belum dapat dikonfirmasi. Pilih titik lain atau gunakan alamat manual.")); }
    finally { if (active.current && current === generation.current) setBusy(false); }
  };
  return <div className="location-picker">
    <div className="location-actions">
      <button type="button" className="button primary" onClick={locate} disabled={busy}>Gunakan lokasi saya</button>
      <button type="button" className="button warm" onClick={() => setSearching(true)} disabled={!available || busy}>Cari alamat di Google Maps</button>
      {available && savedPoint && !candidate && !pin && <button type="button" className="button warm" onClick={() => moved(savedPoint)} disabled={busy}>Periksa titik tersimpan</button>}
      <button type="button" className="text-button" onClick={manual}>Masukkan alamat manual</button>
    </div>
    {!available && <p className="checkout-note">Peta belum tersedia. Alamat manual tetap bisa digunakan.</p>}
    {searching && <div className="location-search"><label htmlFor={manualId + "-search"}>Cari lokasi di Indonesia</label><input id={manualId + "-search"} type="search" value={search} maxLength={160} onChange={event => { setSearch(event.target.value); setSuggestions([]); }}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); if (suggestions[0]) void choose(suggestions[0]); }
        if (event.key === "Escape") { setSearching(false); setSuggestions([]); }
      }} autoComplete="off" />
      {suggestions.length > 0 && <ul aria-label="Hasil pencarian lokasi">{suggestions.map(row => <li key={row.id}><button type="button" onClick={() => choose(row)}>{row.label}</button></li>)}</ul>}
      <p className="maps-attribution">Google Maps</p>
    </div>}
    {busy && <p role="status">Mencari lokasi…</p>}
    {message && <p role="status">{message}</p>}
    {candidate && <>
      {available && <DeliveryMap point={candidate} onChange={moved} />}
      {preview && <p className="location-preview">Perkiraan lokasi: {preview}<span className="maps-attribution">Google Maps</span></p>}
      <button type="button" className="button warm" disabled={!available || busy || (candidate.accuracyMeters ?? 0) > 250} onClick={confirm}>{resolvedPoint ? "Konfirmasi titik alamat" : "Konfirmasi titik pengiriman"}</button>
    </>}
    {pin && <p role="status">Titik pengiriman sudah dikonfirmasi. <button type="button" className="text-button" onClick={() => moved(pin)}>Ubah titik</button> <button type="button" className="text-button" onClick={manual}>Hapus titik</button></p>}
  </div>;
}
