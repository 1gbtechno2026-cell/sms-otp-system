/** A regex whose capture group 1 is the value, plus a label for diagnosing which rule fired. */
export interface Pattern {
  why: string;
  re: RegExp;
}

/**
 * One bank's SMS format. Add a file under banks/ and register it in banks/index.ts.
 * Every field except name/matches is optional: anything a bank parser does not supply
 * falls back to the generic rules in otpParse.ts, so a bank file only lists what is special.
 */
export interface BankParser {
  name: string;
  /** Does this SMS belong to this bank? Looks at the sender id and the body. */
  matches(sms: string, sender?: string): boolean;
  otp?: Pattern[];
  cardLast4?: Pattern[];
  amount?: Pattern[];
}
