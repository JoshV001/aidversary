import { readFileSync } from "node:fs";
import { renderDebrief, reviewFindings } from "./review.mjs";

const findings = JSON.parse(readFileSync(new URL("./findings.json", import.meta.url), "utf8"));
const reviewed = reviewFindings(findings);
console.log(process.argv.includes("--json") ? JSON.stringify(reviewed, null, 2) : renderDebrief(reviewed));
