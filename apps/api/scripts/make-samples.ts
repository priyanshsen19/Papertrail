import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../src/config.ts";
import { partlyScanned, scannedLetter, travelPolicy, vendorProposalWithInjection } from "./samples.ts";

const out = path.join(repoRoot, "samples");
fs.mkdirSync(out, { recursive: true });
const files: [string, Uint8Array][] = [
  ["northwind-travel-policy-v1.pdf", await travelPolicy(1)],
  ["northwind-travel-policy-v2.pdf", await travelPolicy(2)],
  ["brightline-proposal-with-injection.pdf", await vendorProposalWithInjection()],
  ["scanned-letter-no-text.pdf", await scannedLetter()],
  ["inspection-summary-partly-scanned.pdf", await partlyScanned()],
];
for (const [name, data] of files) {
  fs.writeFileSync(path.join(out, name), data);
  console.log("wrote", path.join("samples", name));
}
