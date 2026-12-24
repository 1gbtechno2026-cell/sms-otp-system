import type { BankParser } from "../types.js";
import { icici } from "./icici.js";
import { indusind } from "./indusind.js";
import { pineLabs } from "./pineLabs.js";
import { rbl } from "./rbl.js";
import { transcorp } from "./transcorp.js";

/**
 * Registered bank parsers. The first one whose matches() is true goes first; whatever it cannot
 * extract falls through to the generic rules. To support a new bank: add banks/<bank>.ts, list it
 * here, and add its real SMS to scripts/otpParseTest.ts.
 */
export const BANK_PARSERS: BankParser[] = [pineLabs, icici, transcorp, rbl, indusind];
