import crypto from "crypto";

// No 0/O/1/I/L so IDs are easy to read aloud and type.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function generateCredentialId(date = new Date(), random = crypto.randomBytes) {
  const bytes = random(6);
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += ALPHABET[bytes[i] % ALPHABET.length];
  }
  const year = String(date.getUTCFullYear()).slice(-2);
  return `CNF-${year}-${suffix}`;
}

export function isCredentialIdFormat(value) {
  return /^CNF-\d{2}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(String(value || "").toUpperCase());
}
