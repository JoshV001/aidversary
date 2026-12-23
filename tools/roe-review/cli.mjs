import { readFileSync } from "node:fs";
import { fingerprintRecord, reviewRecord } from "./review.mjs";

function readJson(file, label) {
  let contents;
  try {
    contents = readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`Could not read the local ${label} (${error.code ?? "read error"}).`);
  }
  try {
    return JSON.parse(contents);
  } catch {
    throw new Error(`The local ${label} is not valid JSON.`);
  }
}

function main(args) {
  const [command, file, policyFile, option, evaluatedAt] = args;
  const isPath = (value) => value && !value.startsWith("-");
  const fingerprint = command === "fingerprint" && args.length === 2;
  const review = command === "review" && isPath(policyFile) &&
    (args.length === 3 || (args.length === 5 && option === "--at"));
  if (!isPath(file) || (!fingerprint && !review)) {
    console.error("Usage: node tools/roe-review/cli.mjs fingerprint <record.json>");
    console.error("       node tools/roe-review/cli.mjs review <record.json> <policy.json> [--at <UTC timestamp>]");
    return 2;
  }

  try {
    const record = readJson(file, "record");
    const result = fingerprint ? fingerprintRecord(record) :
      reviewRecord(record, readJson(policyFile, "policy"), evaluatedAt);
    console.log(JSON.stringify(result, null, 2));
    return (fingerprint ? result.issues.length === 0 : result.status === "approved") ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
