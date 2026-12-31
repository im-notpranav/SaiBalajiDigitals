/** The states and union territories by their GST code, the first two digits of a GSTIN. Same as apps/api/src/utils/states.ts. */
const BY_CODE: Record<string, string> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};

/** The states SBD works in, at the top of the dropdown (owner, 2026-12-31). */
const FIRST = ["Telangana", "Andhra Pradesh", "Karnataka"];

/** As the dropdown lists them: those three, then the others A to Z. */
export const STATES: readonly string[] = [...FIRST, ...Object.values(BY_CODE).filter((s) => !FIRST.includes(s)).sort((a, b) => a.localeCompare(b, "en"))];

const keyOf = (raw: string) => raw.toLowerCase().replace(/&/g, "and").replace(/[^a-z]/g, "");
const BY_NAME = new Map(STATES.map((s) => [keyOf(s), s]));

/** The state as the list spells it ("telangana", "Tamilnadu"), or null when it is not in the list. */
export const stateOf = (raw: string | null | undefined): string | null => BY_NAME.get(keyOf(raw ?? "")) ?? null;

/** The state a GSTIN belongs to: 36... is Telangana. 25 and 28 are the old codes of two that changed. */
export function stateOfGstin(gstin: string | null | undefined): string | null {
  const code = (gstin ?? "").trim().slice(0, 2);
  return BY_CODE[code === "25" ? "26" : code === "28" ? "37" : code] ?? null;
}
