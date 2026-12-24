/**
 * 4-8 digits that are not part of a longer digit run. The look-arounds matter: without them a
 * pattern matches an 8-digit slice out of ECOM_5276533398459828604 and returns a wrong OTP.
 */
export const D = String.raw `(?<!\d)(\d{4,8})(?!\d)`;
