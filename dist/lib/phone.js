/** Digits only; drops a leading 91 (12 digits) or 0 (11 digits). Callers validate the final length. */
export function normalizePhone(raw) {
    let d = String(raw || "").replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("91"))
        d = d.slice(2);
    if (d.length === 11 && d.startsWith("0"))
        d = d.slice(1);
    return d;
}
