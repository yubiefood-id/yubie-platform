export function subtotal(cents) {
  let total = 0;
  for (const value of cents) {
    total += value;
  }
  return total;
}
