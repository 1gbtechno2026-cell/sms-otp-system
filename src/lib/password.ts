import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, keylen: number, opts: object) => Promise<Buffer>;
const N = 16384, r = 8, p = 1, KEYLEN = 64;

/** One-way scrypt hash: "scrypt$N$r$p$<salt b64>$<hash b64>". The password cannot be read back. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, rr, pp, saltB64, hashB64] = stored.split("$");
  if (alg !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, { N: +n, r: +rr, p: +pp });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

let dummy: Promise<string> | undefined;
/**
 * Verified against when the phone is unknown, so "no such account" costs the same time as "wrong password".
 * Created lazily: NO top-level await anywhere in the server (Hostinger's loader require()s the entry file,
 * which fails for modules with top-level await — see src/tests/hostinger.test.ts).
 */
export const getDummyHash = () => (dummy ??= hashPassword(randomBytes(8).toString("hex")));
